/**
 * Decides which obstacle, if any, to announce for each detection result.
 * Pure logic with no Expo imports, so it can be unit tested in Node. The
 * speech and haptic calls happen in useObstacleDetection.ts.
 *
 * Rules:
 *   - At most one announcement per result: the most urgent one.
 *   - The same tracked object is not announced again within its cooldown,
 *     unless it became more urgent (e.g. started approaching, or moved from
 *     the side into the path).
 *   - Untracked objects are de-duplicated by label + position instead.
 *   - A short global gap keeps warnings from talking over each other.
 *   - Only "urgent" warnings may interrupt speech (and thus a navigation
 *     instruction); everything else waits or is skipped while speech is busy.
 */
import type { HapticCue } from "../services/hapticPatterns";
import type { SpeechPriority } from "../services/speechQueue";
import type { Verbosity } from "../settings/settingsModel";
import type { DetectedObstacle, DetectionResult, Position } from "./protocol";

export type Announcement = {
  text: string;
  speech: SpeechPriority;
  haptic: HapticCue | null;
  /** What was announced, for logs and tests. */
  key: string;
};

export type AnnouncerOptions = {
  now?: () => number;
  /** Same object, same urgency. */
  trackCooldownMs?: number;
  /** Untracked objects with the same label and position. */
  labelCooldownMs?: number;
  /** Between any two obstacle announcements. */
  globalGapMs?: number;
  /** Between "path obstructed" announcements for the same blockage. */
  blockedCooldownMs?: number;
  /** Minimum confidence for an unconfirmed (single-frame) object. */
  unconfirmedMinConfidence?: number;
};

const DEFAULTS = {
  trackCooldownMs: 10_000,
  labelCooldownMs: 8_000,
  globalGapMs: 2_500,
  blockedCooldownMs: 12_000,
  unconfirmedMinConfidence: 0.75,
};

const PLACE: Record<Position, string> = {
  center: "ahead",
  slightly_left: "slightly to your left",
  slightly_right: "slightly to your right",
  left: "to your left",
  right: "to your right",
};

/** Level of urgency, higher is more urgent. */
function urgencyOf(o: DetectedObstacle): number {
  const base = o.priority === "high" ? 2 : o.priority === "medium" ? 1 : 0;
  const pathBonus = o.in_path ? 0.5 : 0;
  const approachBonus = o.approaching ? 1 : 0;
  return base + pathBonus + approachBonus;
}

function isUrgent(o: DetectedObstacle): boolean {
  return (
    o.priority === "high" &&
    o.in_path &&
    o.proximity === "near" &&
    (o.approaching || o.category === "vehicle" || o.category === "obstacle")
  );
}

export function hapticFor(o: DetectedObstacle): HapticCue {
  if (o.position === "left" || o.position === "slightly_left") return "obstacleLeft";
  if (o.position === "right" || o.position === "slightly_right") return "obstacleRight";
  return "obstacleAhead";
}

export function describe(o: DetectedObstacle): string {
  const name = o.label.charAt(0).toUpperCase() + o.label.slice(1);
  const verb = o.approaching && o.category !== "obstacle" ? " approaching" : "";
  return `${name}${verb} ${PLACE[o.position]}.`;
}

function wanted(o: DetectedObstacle, verbosity: Verbosity, minConfidence: number): boolean {
  if (!o.confirmed && o.confidence < minConfidence) return false;
  if (o.priority === "high") return true;
  if (o.priority === "medium") {
    if (verbosity === "minimal") return false;
    return verbosity === "detailed" || o.in_path;
  }
  return false; // low priority is never spoken
}

type Memory = { at: number; urgency: number };

export class ObstacleAnnouncer {
  private readonly now: () => number;
  private readonly o: typeof DEFAULTS;
  private readonly byTrack = new Map<number, Memory>();
  private readonly byLabel = new Map<string, Memory>();
  private lastAnnouncedAt = -Infinity;
  private lastBlockedAt = -Infinity;
  private blockedKey: string | null = null;

  constructor(options: AnnouncerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.o = { ...DEFAULTS, ...stripUndefined(options) };
  }

  reset(): void {
    this.byTrack.clear();
    this.byLabel.clear();
    this.lastAnnouncedAt = -Infinity;
    this.lastBlockedAt = -Infinity;
    this.blockedKey = null;
  }

  /**
   * Returns what to say for this result, or null. Call once per result.
   * speechBusy: true while navigation (or anything else) is speaking, so
   * non-urgent warnings are skipped instead of queued behind it.
   */
  next(
    result: DetectionResult,
    verbosity: Verbosity = "normal",
    speechBusy = false
  ): Announcement | null {
    const now = this.now();
    this.forgetOld(now);

    const candidates = result.detections
      .filter((o) => wanted(o, verbosity, this.o.unconfirmedMinConfidence))
      .sort((a, b) => urgencyOf(b) - urgencyOf(a) || b.priority_score - a.priority_score);

    const blocked = this.blockedAnnouncement(result, now);

    for (const o of candidates) {
      const urgent = isUrgent(o);
      if (!urgent && now - this.lastAnnouncedAt < this.o.globalGapMs) return null;
      if (!urgent && speechBusy && o.priority !== "high") continue;
      if (!this.isNew(o, now)) continue;

      // A blockage says more than "chair ahead" when the chair is the blocker.
      const isBlocker = o.track_id !== null && result.path.blocking_track_ids.includes(o.track_id);
      if (blocked && isBlocker) return this.commit(blocked, now, o);

      this.remember(o, now);
      this.lastAnnouncedAt = now;
      return {
        text: describe(o),
        speech: urgent ? "hazard" : o.priority === "high" ? "direction" : "info",
        haptic: o.priority === "high" ? hapticFor(o) : null,
        key: o.track_id !== null ? `track:${o.track_id}` : `label:${o.label}:${o.position}`,
      };
    }

    if (blocked && now - this.lastAnnouncedAt >= this.o.globalGapMs) {
      return this.commit(blocked, now, null);
    }
    return null;
  }

  private blockedAnnouncement(result: DetectionResult, now: number): Announcement | null {
    const path = result.path;
    if (path.status !== "blocked") {
      this.blockedKey = null;
      return null;
    }
    const key = [...path.blocking_track_ids].sort().join(",") || path.blocking_labels.join(",");
    const sameBlockage = key === this.blockedKey;
    if (sameBlockage && now - this.lastBlockedAt < this.o.blockedCooldownMs) return null;

    const what = path.blocking_labels[0];
    const text = sameBlockage
      ? "Path still obstructed."
      : what
        ? `Path appears obstructed by a ${what}.`
        : "Path appears obstructed.";
    return { text, speech: "direction", haptic: "obstacleAhead", key: `blocked:${key}` };
  }

  private commit(a: Announcement, now: number, o: DetectedObstacle | null): Announcement {
    this.blockedKey = a.key.slice("blocked:".length);
    this.lastBlockedAt = now;
    this.lastAnnouncedAt = now;
    if (o) this.remember(o, now);
    return a;
  }

  private isNew(o: DetectedObstacle, now: number): boolean {
    const urgency = urgencyOf(o);
    const memory =
      o.track_id !== null
        ? this.byTrack.get(o.track_id)
        : this.byLabel.get(`${o.label}:${o.position}`);
    if (!memory) return true;
    if (urgency > memory.urgency) return true; // became more urgent
    const cooldown = o.track_id !== null ? this.o.trackCooldownMs : this.o.labelCooldownMs;
    return now - memory.at >= cooldown;
  }

  private remember(o: DetectedObstacle, now: number): void {
    const memory = { at: now, urgency: urgencyOf(o) };
    if (o.track_id !== null) this.byTrack.set(o.track_id, memory);
    // Also remember by label, so a lost-and-refound track is not re-announced at once.
    this.byLabel.set(`${o.label}:${o.position}`, memory);
  }

  private forgetOld(now: number): void {
    const horizon = Math.max(this.o.trackCooldownMs, this.o.labelCooldownMs) * 3;
    for (const map of [this.byTrack, this.byLabel] as Map<unknown, Memory>[]) {
      for (const [k, v] of map) if (now - v.at > horizon) map.delete(k);
    }
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

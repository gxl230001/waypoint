/**
 * Turns per-frame path status into navigation events. This is the seam for
 * future obstacle-aware rerouting. Pure logic, unit tested in Node.
 *
 *   started     the walking corridor became blocked
 *   persistent  it stayed blocked for the server's persistence window
 *               (WAYPOINT_VISION_PERSISTENT_BLOCK_S, default 3 s)
 *   cleared     it is no longer blocked (after a short grace period, so one
 *               missed detection does not end the obstruction)
 *
 * What it deliberately does NOT do: pick a new direction. Object detection
 * cannot tell a sidewalk from a road, a ramp from stairs, or see a drop-off,
 * so it must never steer the user. A navigation engine that has map data
 * can subscribe to these events and decide whether to request a new route.
 */
import type { DetectionResult } from "./protocol";

export type ObstructionEvent = {
  kind: "started" | "persistent" | "cleared";
  labels: string[];
  /** All blockers are people/animals/vehicles, which usually move on. */
  likelyTemporary: boolean;
  blockedForS: number;
};

export interface NavigationObstructionHandler {
  onObstruction(event: ObstructionEvent): void;
}

const CLEAR_GRACE_MS = 1500;

export class ObstructionMonitor {
  private blocked = false;
  private persistentSent = false;
  private lastBlockedAt = 0;
  private labels: string[] = [];
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  reset(): void {
    this.blocked = false;
    this.persistentSent = false;
    this.labels = [];
  }

  update(result: DetectionResult): ObstructionEvent | null {
    const now = this.now();
    const path = result.path;
    if (path.status === "blocked") {
      this.lastBlockedAt = now;
      this.labels = path.blocking_labels;
      const base = {
        labels: path.blocking_labels,
        likelyTemporary: path.likely_temporary,
        blockedForS: path.blocked_for_s,
      };
      if (!this.blocked) {
        this.blocked = true;
        this.persistentSent = false;
        if (path.persistent) {
          this.persistentSent = true;
          return { kind: "persistent", ...base };
        }
        return { kind: "started", ...base };
      }
      if (path.persistent && !this.persistentSent) {
        this.persistentSent = true;
        return { kind: "persistent", ...base };
      }
      return null;
    }
    if (this.blocked && now - this.lastBlockedAt >= CLEAR_GRACE_MS) {
      this.blocked = false;
      this.persistentSent = false;
      return { kind: "cleared", labels: this.labels, likelyTemporary: false, blockedForS: 0 };
    }
    return null;
  }
}

/**
 * Demo turn-by-turn guidance that checks the user is actually following it.
 * Pure logic with no Expo imports, so it can be unit tested in Node. The
 * sensor binding lives in useGuidedRoute.ts.
 *
 * Telemetry:
 *   Steps   come from the accelerometer. Each footfall is a short spike in
 *           the size of the acceleration vector. Using the size means the
 *           phone can be held in any orientation, and the sign difference
 *           between iOS and Android does not matter.
 *   Turns   come from the gyroscope. The rotation rate is projected on the
 *           "up" direction (from a low-passed accelerometer, i.e. gravity),
 *           which gives the turn rate of the body whatever way the phone is
 *           held. Integrated over time it is the change in heading.
 */
import type { HapticCue } from "../services/hapticPatterns";

export type Vec3 = { x: number; y: number; z: number };

export type RouteLeg =
  | { kind: "walk"; steps: number }
  | { kind: "turn"; direction: "left" | "right" };

export const DEMO_ROUTE: readonly RouteLeg[] = [
  { kind: "walk", steps: 10 },
  { kind: "turn", direction: "right" },
  { kind: "walk", steps: 3 },
];

export type RoutePhase = "idle" | "walking" | "turning" | "arrived";

export type RouteSnapshot = {
  phase: RoutePhase;
  legIndex: number;
  /** Steps counted in the current walk leg. */
  steps: number;
  /** Steps the current walk leg needs, 0 for turns. */
  targetSteps: number;
  /** Degrees turned since the current leg began. Positive is right. */
  turnedDeg: number;
  /** What the screen shows now. */
  instruction: string;
  /** Steps counted over the whole route. */
  totalSteps: number;
};

export type GuidanceEvent = {
  text: string;
  cue: HapticCue;
  /** Hazard-like corrections should cut in; normal directions wait their turn. */
  urgent?: boolean;
};

export type GuidedRouteOptions = {
  /** +1 if the accelerometer reads +1 g on z when the phone lies face up (Android), -1 if it reads -1 g (iOS). */
  accelUpSign: 1 | -1;
  /** Spike above the walking baseline, in g, that counts as a step. */
  stepThresholdG?: number;
  /** Shortest time between two steps. People rarely step faster than 3 per second. */
  minStepIntervalMs?: number;
  /** Heading change that completes a turn. */
  turnCompleteDeg?: number;
  /** Heading drift during a walk leg that triggers a "face forward" correction. */
  offCourseDeg?: number;
  /** Seconds without progress before the instruction is repeated. */
  reminderMs?: number;
};

const DEFAULTS = {
  stepThresholdG: 0.12,
  minStepIntervalMs: 300,
  turnCompleteDeg: 65,
  offCourseDeg: 50,
  reminderMs: 12000,
};

/** Re-arm the step detector once the spike falls back below this. */
const STEP_REARM_G = 0.04;
/** Ignore tiny rotations so gyro noise does not slowly add up. */
const GYRO_DEADBAND_RAD_S = 0.03;
/** Gaps longer than this (paused app, dropped samples) are not integrated. */
const MAX_DT_S = 0.2;

const RAD_TO_DEG = 180 / Math.PI;

function walkInstruction(steps: number, first: boolean): string {
  const noun = steps === 1 ? "step" : "steps";
  return first
    ? `Walk straight ahead ${steps} ${noun}.`
    : `Now walk forward ${steps} ${noun}.`;
}

function turnInstruction(direction: "left" | "right"): string {
  return `Turn ${direction}.`;
}

export const ARRIVED_TEXT = "You have arrived at your destination.";

export class GuidedRoute {
  private readonly route: readonly RouteLeg[];
  private readonly opts: Required<GuidedRouteOptions>;
  private readonly emit: (event: GuidanceEvent) => void;

  private phase: RoutePhase = "idle";
  private legIndex = 0;
  private steps = 0;
  private totalSteps = 0;
  /** Heading change since the current leg began, degrees, positive = right. */
  private legHeadingDeg = 0;
  private offCourseWarned = false;
  private wrongWayWarned = false;
  private lastProgressMs = 0;
  private instruction = "";

  // Sensor state
  private gravity: Vec3 | null = null;
  private magSmooth = 1;
  private magBaseline = 1;
  private stepArmed = true;
  private lastStepMs = -Infinity;
  private lastGyroMs: number | null = null;

  constructor(
    route: readonly RouteLeg[],
    options: GuidedRouteOptions,
    emit: (event: GuidanceEvent) => void
  ) {
    this.route = route;
    this.opts = { ...DEFAULTS, ...options };
    this.emit = emit;
  }

  start(nowMs: number, intro = ""): void {
    this.phase = "idle";
    this.legIndex = 0;
    this.totalSteps = 0;
    this.gravity = null;
    this.lastGyroMs = null;
    this.stepArmed = true;
    this.lastStepMs = -Infinity;
    this.enterLeg(0, nowMs, intro);
  }

  stop(): void {
    this.phase = "idle";
    this.instruction = "";
  }

  snapshot(): RouteSnapshot {
    const leg = this.route[this.legIndex];
    return {
      phase: this.phase,
      legIndex: this.legIndex,
      steps: this.steps,
      targetSteps: this.phase === "walking" && leg?.kind === "walk" ? leg.steps : 0,
      turnedDeg: this.legHeadingDeg,
      instruction: this.instruction,
      totalSteps: this.totalSteps,
    };
  }

  /** The instruction for the current leg, for "repeat". */
  currentInstruction(): string {
    return this.instruction;
  }

  /** Accelerometer reading in g. */
  onAccelerometer(a: Vec3, nowMs: number): void {
    if (!finite(a)) return;

    // Gravity estimate for the turn projection. Slow low-pass.
    const up: Vec3 = {
      x: a.x * this.opts.accelUpSign,
      y: a.y * this.opts.accelUpSign,
      z: a.z * this.opts.accelUpSign,
    };
    this.gravity = this.gravity
      ? lerp(this.gravity, up, 0.1)
      : up;

    // Step detection on the size of the acceleration.
    const mag = Math.hypot(a.x, a.y, a.z);
    this.magSmooth += (mag - this.magSmooth) * 0.5;
    this.magBaseline += (mag - this.magBaseline) * 0.02;
    const spike = this.magSmooth - this.magBaseline;

    if (this.stepArmed && spike > this.opts.stepThresholdG) {
      this.stepArmed = false;
      if (nowMs - this.lastStepMs >= this.opts.minStepIntervalMs) {
        this.lastStepMs = nowMs;
        this.onStep(nowMs);
      }
    } else if (!this.stepArmed && spike < STEP_REARM_G) {
      this.stepArmed = true;
    }

    this.checkReminder(nowMs);
  }

  /** Gyroscope reading in rad/s. */
  onGyroscope(w: Vec3, nowMs: number): void {
    if (!finite(w)) return;
    const prev = this.lastGyroMs;
    this.lastGyroMs = nowMs;
    if (prev === null || this.gravity === null) return;

    const dt = (nowMs - prev) / 1000;
    if (dt <= 0 || dt > MAX_DT_S) return;

    const g = this.gravity;
    const gNorm = Math.hypot(g.x, g.y, g.z);
    if (gNorm < 0.5) return; // free fall or garbage

    // Counter-clockwise about "up" is positive in a right-handed frame,
    // and that is a left turn. Flip it so right is positive.
    const yawRate = (w.x * g.x + w.y * g.y + w.z * g.z) / gNorm;
    if (Math.abs(yawRate) < GYRO_DEADBAND_RAD_S) return;
    this.addHeading(-yawRate * dt * RAD_TO_DEG, nowMs);
  }

  /** Dev and simulator testing: count one step without sensors. */
  simulateStep(nowMs: number): void {
    this.onStep(nowMs);
  }

  /** Dev and simulator testing: turn by this many degrees (positive = right). */
  simulateTurn(deg: number, nowMs: number): void {
    this.addHeading(deg, nowMs);
  }

  private enterLeg(index: number, nowMs: number, prefix = ""): void {
    this.legIndex = index;
    this.steps = 0;
    this.legHeadingDeg = 0;
    this.offCourseWarned = false;
    this.wrongWayWarned = false;
    this.lastProgressMs = nowMs;

    const leg = this.route[index];
    if (!leg) {
      this.phase = "arrived";
      this.instruction = ARRIVED_TEXT;
      this.emit({ text: ARRIVED_TEXT, cue: "arrived" });
      return;
    }

    if (leg.kind === "walk") {
      this.phase = "walking";
      this.instruction = walkInstruction(leg.steps, index === 0);
      this.emit({ text: `${prefix}${this.instruction}`, cue: "straight" });
    } else {
      this.phase = "turning";
      this.instruction = turnInstruction(leg.direction);
      this.emit({ text: `${prefix}${this.instruction}`, cue: leg.direction });
    }
  }

  private onStep(nowMs: number): void {
    if (this.phase !== "walking") return; // steps while turning do not count
    const leg = this.route[this.legIndex];
    if (leg?.kind !== "walk") return;

    this.steps += 1;
    this.totalSteps += 1;
    this.lastProgressMs = nowMs;

    const left = leg.steps - this.steps;
    if (left <= 0) {
      this.enterLeg(this.legIndex + 1, nowMs, "Good. ");
      return;
    }
    // A short count-down near the end of longer legs.
    if (leg.steps >= 6 && (left === 5 || left === 2)) {
      this.emit({ text: `${left} more steps.`, cue: "straight" });
    }
  }

  private addHeading(deg: number, nowMs: number): void {
    if (this.phase !== "walking" && this.phase !== "turning") return;
    this.legHeadingDeg += deg;

    if (this.phase === "turning") {
      const leg = this.route[this.legIndex];
      if (leg?.kind !== "turn") return;
      const sign = leg.direction === "right" ? 1 : -1;
      const progress = this.legHeadingDeg * sign;

      if (progress >= this.opts.turnCompleteDeg) {
        this.enterLeg(this.legIndex + 1, nowMs, "Good. ");
      } else if (progress <= -45 && !this.wrongWayWarned) {
        this.wrongWayWarned = true;
        const other = leg.direction === "right" ? "left" : "right";
        this.emit({
          text: `That is ${other}. Turn back and turn ${leg.direction}.`,
          cue: "offRoute",
          urgent: true,
        });
      } else if (progress > -15 && this.wrongWayWarned) {
        this.wrongWayWarned = false;
      }
      return;
    }

    // Walking: hold the heading the leg started with.
    const drift = Math.abs(this.legHeadingDeg);
    if (drift >= this.opts.offCourseDeg && !this.offCourseWarned) {
      this.offCourseWarned = true;
      const back = this.legHeadingDeg > 0 ? "left" : "right";
      this.emit({
        text: `You are turning off course. Turn ${back} and face forward.`,
        cue: "offRoute",
        urgent: true,
      });
    } else if (drift < this.opts.offCourseDeg / 2 && this.offCourseWarned) {
      this.offCourseWarned = false;
      this.emit({ text: "Back on course. Keep going.", cue: "straight" });
    }
  }

  private checkReminder(nowMs: number): void {
    if (this.phase !== "walking" && this.phase !== "turning") return;
    if (nowMs - this.lastProgressMs < this.opts.reminderMs) return;
    this.lastProgressMs = nowMs;
    const leg = this.route[this.legIndex];
    let text = this.instruction;
    if (leg?.kind === "walk") {
      const left = leg.steps - this.steps;
      text = `Keep walking straight. ${left} more ${left === 1 ? "step" : "steps"}.`;
    }
    this.emit({ text, cue: leg?.kind === "turn" ? leg.direction : "straight" });
  }
}

function finite(v: Vec3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function lerp(a: Vec3, b: Vec3, k: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    z: a.z + (b.z - a.z) * k,
  };
}

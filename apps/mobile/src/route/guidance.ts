/**
 * Follows a recorded route as the user walks. Pure logic with no Expo imports,
 * so it can be unit tested in Node. useRouteGuidance.ts feeds it real steps and
 * compass headings.
 *
 * This replays a walk from step counts and compass headings. It does not know
 * where the user actually is and cannot detect obstacles.
 */
import type { Verbosity } from "../settings/settingsModel";
import {
  checkVeerCue,
  formatLegStartInstruction,
  formatTurnDirection,
  NEXT_LEG_ALIGNMENT_DEG,
  signedAngleDelta,
} from "./core";
import type { Route } from "./types";

/** Walking this far after "turn now" moves on even if the compass disagrees. */
export const STEPS_TO_FORCE_NEXT_LEG = 4;
export const VEER_COOLDOWN_MS = 6000;
const TURN_WARNING_STEPS = 5;

export type Arrow = "left" | "right" | "straight" | "around" | "arrived";

export type GuidanceState = {
  route: Route;
  legIndex: number;
  stepsInLeg: number;
  phase: "walking" | "turning" | "arrived";
  /** Steps taken since "turn now" was said. */
  stepsWhileTurning: number;
  lastVeerAtMs: number;
};

export type GuidanceCue = {
  text: string;
  haptic: "left" | "right" | "straight" | "arrived" | "offRoute" | null;
};

export type GuidanceResult = { state: GuidanceState; cues: GuidanceCue[] };

export type GuidanceView = {
  arrow: Arrow;
  instruction: string;
  stepsRemaining: number;
};

export function startGuidance(route: Route): GuidanceResult | null {
  if (route.legs.length === 0) return null;
  const state: GuidanceState = {
    route,
    legIndex: 0,
    stepsInLeg: 0,
    phase: "walking",
    stepsWhileTurning: 0,
    lastVeerAtMs: Number.NEGATIVE_INFINITY,
  };
  return {
    state,
    cues: [
      {
        text: `Starting ${route.name}. ${formatLegStartInstruction(route.legs[0])}.`,
        haptic: "straight",
      },
    ],
  };
}

function turnArrow(turnDeg: number): Arrow {
  const direction = formatTurnDirection(turnDeg);
  if (direction === "turn around") return "around";
  if (direction === "straight") return "straight";
  return turnDeg > 0 ? "right" : "left";
}

function turnPhrase(turnDeg: number): string {
  const direction = formatTurnDirection(turnDeg);
  return direction === "turn around" ? "Turn around" : `Turn ${direction}`;
}

function turnHaptic(turnDeg: number): GuidanceCue["haptic"] {
  return turnDeg > 0 ? "right" : "left";
}

function steps(n: number): string {
  return n === 1 ? "1 step" : `${n} steps`;
}

function nextLeg(state: GuidanceState, carried: number, verbosity: Verbosity): GuidanceResult {
  const legIndex = state.legIndex + 1;
  const leg = state.route.legs[legIndex];
  const next: GuidanceState = {
    ...state,
    legIndex,
    stepsInLeg: carried,
    stepsWhileTurning: 0,
    phase: "walking",
  };
  const remaining = Math.max(1, leg.steps - carried);
  const text =
    verbosity === "minimal"
      ? `Walk ${steps(remaining)}.`
      : `${formatLegStartInstruction({ ...leg, steps: remaining })}.`;
  return { state: next, cues: [{ text, haptic: "straight" }] };
}

/**
 * Adds newly counted steps. Phones report steps in batches, so cues fire when a
 * threshold is crossed, not only when the count lands exactly on it.
 */
export function addSteps(
  state: GuidanceState,
  delta: number,
  verbosity: Verbosity = "normal"
): GuidanceResult {
  if (delta <= 0 || state.phase === "arrived") return { state, cues: [] };

  if (state.phase === "turning") {
    const walked = state.stepsWhileTurning + delta;
    if (walked >= STEPS_TO_FORCE_NEXT_LEG) return nextLeg(state, walked, verbosity);
    return { state: { ...state, stepsWhileTurning: walked }, cues: [] };
  }

  const leg = state.route.legs[state.legIndex];
  const before = leg.steps - state.stepsInLeg;
  const stepsInLeg = state.stepsInLeg + delta;
  const remaining = leg.steps - stepsInLeg;
  const walking = { ...state, stepsInLeg };

  if (remaining <= 0) {
    if (state.legIndex === state.route.legs.length - 1) {
      return {
        state: { ...walking, phase: "arrived" },
        cues: [{ text: "You have arrived.", haptic: "arrived" }],
      };
    }
    const turn = leg.turnAfterDeg ?? 0;
    if (turnArrow(turn) === "straight") return nextLeg(walking, -remaining, verbosity);
    return {
      state: { ...walking, phase: "turning", stepsWhileTurning: 0 },
      cues: [{ text: `${turnPhrase(turn)} now.`, haptic: turnHaptic(turn) }],
    };
  }

  const cues: GuidanceCue[] = [];
  const crossed = (mark: number) => before > mark && remaining <= mark;
  const turn = leg.turnAfterDeg;

  if (
    verbosity !== "minimal" &&
    turn !== null &&
    turnArrow(turn) !== "straight" &&
    crossed(TURN_WARNING_STEPS)
  ) {
    cues.push({ text: `${turnPhrase(turn)} in ${steps(remaining)}.`, haptic: null });
  } else if (verbosity === "detailed" && (crossed(10) || crossed(3))) {
    cues.push({ text: `${steps(remaining)} remaining.`, haptic: null });
  }

  return { state: walking, cues };
}

/** Uses a compass reading to confirm a turn, or to warn about drifting. */
export function addHeading(
  state: GuidanceState,
  headingDeg: number,
  nowMs: number,
  verbosity: Verbosity = "normal"
): GuidanceResult {
  if (state.phase === "turning") {
    const target = state.route.legs[state.legIndex + 1].headingDeg;
    if (Math.abs(signedAngleDelta(headingDeg, target)) <= NEXT_LEG_ALIGNMENT_DEG) {
      return nextLeg(state, state.stepsWhileTurning, verbosity);
    }
    return { state, cues: [] };
  }

  if (state.phase !== "walking" || verbosity === "minimal") return { state, cues: [] };

  // Only after the first steps on a leg, while the user is still settling in.
  if (state.stepsInLeg < 2 || nowMs - state.lastVeerAtMs < VEER_COOLDOWN_MS) {
    return { state, cues: [] };
  }
  const veer = checkVeerCue(state.route.legs[state.legIndex].headingDeg, headingDeg);
  if (!veer) return { state, cues: [] };
  return {
    state: { ...state, lastVeerAtMs: nowMs },
    cues: [{ text: `${veer.text}.`, haptic: "offRoute" }],
  };
}

/** What the navigation screen shows. */
export function guidanceView(state: GuidanceState): GuidanceView {
  if (state.phase === "arrived") {
    return { arrow: "arrived", instruction: "You have arrived", stepsRemaining: 0 };
  }
  const leg = state.route.legs[state.legIndex];
  const turn = leg.turnAfterDeg;
  if (state.phase === "turning" && turn !== null) {
    return { arrow: turnArrow(turn), instruction: `${turnPhrase(turn)} now`, stepsRemaining: 0 };
  }
  const remaining = Math.max(0, leg.steps - state.stepsInLeg);
  const then = turn === null ? "Then you arrive" : `Then ${turnPhrase(turn).toLowerCase()}`;
  // The arrow shows what to do right now; switch to the turn when it is close.
  const arrow = turn !== null && remaining <= TURN_WARNING_STEPS ? turnArrow(turn) : "straight";
  return {
    arrow,
    instruction: `Keep walking ${steps(remaining)}\n${then}`,
    stepsRemaining: remaining,
  };
}

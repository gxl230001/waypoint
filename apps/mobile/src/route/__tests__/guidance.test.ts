import assert from "node:assert/strict";
import test from "node:test";
import {
  addHeading,
  addSteps,
  guidanceView,
  startGuidance,
  type GuidanceState,
} from "../guidance";
import type { Route } from "../types";

const route: Route = {
  id: "route_test",
  name: "Hallway",
  createdAt: "2026-01-01T00:00:00.000Z",
  version: 1,
  totalSteps: 30,
  legs: [
    { steps: 20, headingDeg: 0, turnAfterDeg: 90 },
    { steps: 10, headingDeg: 90, turnAfterDeg: null },
  ],
};

const begin = () => startGuidance(route)!.state;
const texts = (r: { cues: { text: string }[] }) => r.cues.map((c) => c.text);

test("a route with no legs cannot be followed", () => {
  assert.equal(startGuidance({ ...route, legs: [] }), null);
});

test("warns before a turn even when steps arrive in a batch", () => {
  const result = addSteps(begin(), 17);
  assert.deepEqual(texts(result), ["Turn right in 3 steps."]);
  assert.equal(guidanceView(result.state).arrow, "right");
});

test("says turn now, then moves on when the compass lines up", () => {
  const turning = addSteps(begin(), 20);
  assert.deepEqual(texts(turning), ["Turn right now."]);
  assert.equal(addHeading(turning.state, 10, 0).state.phase, "turning");
  const next = addHeading(turning.state, 85, 0);
  assert.equal(next.state.legIndex, 1);
  assert.match(texts(next)[0], /Walk straight, 10 steps/);
});

test("walking on after the turn moves ahead even if the compass disagrees", () => {
  const turning = addSteps(begin(), 20).state;
  const next = addSteps(turning, 4).state;
  assert.equal(next.legIndex, 1);
  assert.equal(next.stepsInLeg, 4);
});

test("arrives at the end of the last leg and stays arrived", () => {
  let state: GuidanceState = addSteps(begin(), 20).state;
  state = addHeading(state, 90, 0).state;
  const end = addSteps(state, 12);
  assert.deepEqual(texts(end), ["You have arrived."]);
  assert.equal(guidanceView(end.state).arrow, "arrived");
  assert.deepEqual(addSteps(end.state, 5).cues, []);
});

test("veer warnings point back to the route and are rate limited", () => {
  const walking = addSteps(begin(), 5).state;
  const first = addHeading(walking, 40, 10_000);
  assert.deepEqual(texts(first), ["Veer left."]);
  assert.deepEqual(addHeading(first.state, 40, 12_000).cues, []);
});

test("detail level changes how much is said", () => {
  assert.deepEqual(addSteps(begin(), 17, "minimal").cues, []);
  assert.deepEqual(texts(addSteps(begin(), 10, "detailed")), ["10 steps remaining."]);
  assert.deepEqual(addHeading(addSteps(begin(), 5).state, 40, 0, "minimal").cues, []);
});

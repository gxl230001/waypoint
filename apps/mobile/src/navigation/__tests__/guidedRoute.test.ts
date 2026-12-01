// Run from apps/mobile:  npx tsx --test src/navigation/__tests__/guidedRoute.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import {
  ARRIVED_TEXT,
  DEMO_ROUTE,
  GuidedRoute,
  type GuidanceEvent,
} from "../guidedRoute";

const DT = 20; // ms, 50 Hz

function setup(accelUpSign: 1 | -1 = 1) {
  const events: GuidanceEvent[] = [];
  const route = new GuidedRoute(DEMO_ROUTE, { accelUpSign }, (e) => events.push(e));
  let t = 0;
  route.start(t);

  /** Phone held upright in portrait: gravity along device y. */
  const still = () => ({ x: 0, y: 1 * accelUpSign, z: 0 });

  function stand(ms: number) {
    for (let end = t + ms; t < end; t += DT) {
      route.onAccelerometer(still(), t);
      route.onGyroscope({ x: 0, y: 0, z: 0 }, t);
    }
  }

  /** One footfall: a short spike in acceleration, then a calm half second. */
  function step() {
    for (let i = 0; i < 4; i++, t += DT) {
      route.onAccelerometer({ x: 0, y: 1.4 * accelUpSign, z: 0.1 }, t);
    }
    stand(500);
  }

  /** Rotate the body about vertical. Positive degrees is a right turn. */
  function turn(deg: number, ms = 1000) {
    // Up is +y in device frame (after sign fix). Right turn = clockwise from
    // above = negative rotation about up.
    const rate = (-(deg * Math.PI) / 180 / ms) * 1000;
    for (let end = t + ms; t < end; t += DT) {
      route.onAccelerometer(still(), t);
      route.onGyroscope({ x: 0, y: rate, z: 0 }, t);
    }
  }

  stand(1000); // let the gravity and baseline filters settle
  return { route, events, step, turn, stand };
}

for (const sign of [1, -1] as const) {
  test(`full demo route completes (accelUpSign ${sign})`, () => {
    const { route, events, step, turn } = setup(sign);
    assert.equal(route.snapshot().phase, "walking");
    assert.equal(events[0].text, "Walk straight ahead 10 steps.");

    for (let i = 0; i < 9; i++) step();
    assert.equal(route.snapshot().steps, 9);
    assert.equal(route.snapshot().phase, "walking");
    step();
    assert.equal(route.snapshot().phase, "turning");
    assert.match(events.at(-1)!.text, /Turn right/);
    assert.equal(events.at(-1)!.cue, "right");

    turn(90);
    assert.equal(route.snapshot().phase, "walking");
    assert.equal(route.snapshot().targetSteps, 3);
    assert.match(events.at(-1)!.text, /walk forward 3 steps/);

    step();
    step();
    step();
    assert.equal(route.snapshot().phase, "arrived");
    assert.equal(events.at(-1)!.text, ARRIVED_TEXT);
    assert.equal(events.at(-1)!.cue, "arrived");
  });
}

test("standing still counts no steps", () => {
  const { route, stand } = setup();
  stand(5000);
  assert.equal(route.snapshot().steps, 0);
});

test("steps while turning do not count, and a left turn is corrected", () => {
  const { route, events, step, turn } = setup();
  for (let i = 0; i < 10; i++) step();
  step();
  step();
  assert.equal(route.snapshot().phase, "turning");
  assert.equal(route.snapshot().totalSteps, 10);

  turn(-60);
  assert.equal(route.snapshot().phase, "turning");
  assert.match(events.at(-1)!.text, /That is left/);
  assert.equal(events.at(-1)!.urgent, true);

  turn(60 + 90);
  assert.equal(route.snapshot().phase, "walking");
});

test("drifting off course during a walk leg is called out", () => {
  const { route, events, turn, step } = setup();
  step();
  turn(70);
  assert.match(events.at(-1)!.text, /off course\. Turn left/);
  turn(-60);
  assert.match(events.at(-1)!.text, /Back on course/);
  assert.equal(route.snapshot().phase, "walking");
});

test("a reminder repeats the direction when nothing happens", () => {
  const { events, stand } = setup();
  const before = events.length;
  stand(13000);
  assert.ok(events.length > before);
  assert.match(events.at(-1)!.text, /10 more steps/);
});

test("simulated input drives the route without sensors", () => {
  const events: GuidanceEvent[] = [];
  const route = new GuidedRoute(DEMO_ROUTE, { accelUpSign: 1 }, (e) => events.push(e));
  route.start(0, "Headed to X. ");
  assert.equal(events[0].text, "Headed to X. Walk straight ahead 10 steps.");
  for (let i = 0; i < 10; i++) route.simulateStep(i * 500);
  route.simulateTurn(90, 6000);
  for (let i = 0; i < 3; i++) route.simulateStep(7000 + i * 500);
  assert.equal(route.snapshot().phase, "arrived");
});

import assert from "node:assert/strict";
import test from "node:test";
import { moveBy, positionOnRoute, routePath, STRIDE_METERS } from "../geo";
import type { Route } from "../types";

const origin = { latitude: 32.99, longitude: -96.75 };
const route: Route = {
  id: "r",
  name: "L shape",
  createdAt: "2026-01-01T00:00:00.000Z",
  version: 1,
  totalSteps: 30,
  legs: [
    { steps: 20, headingDeg: 0, turnAfterDeg: 90 },
    { steps: 10, headingDeg: 90, turnAfterDeg: null },
  ],
};

test("north changes latitude only and east changes longitude only", () => {
  const north = moveBy(origin, 100, 0);
  assert.ok(north.latitude > origin.latitude);
  assert.ok(Math.abs(north.longitude - origin.longitude) < 1e-9);
  const east = moveBy(origin, 100, 90);
  assert.ok(east.longitude > origin.longitude);
  assert.ok(Math.abs(east.latitude - origin.latitude) < 1e-9);
});

test("the path has a point for the start and each leg end", () => {
  const path = routePath(route, origin);
  assert.equal(path.length, 3);
  const meters = (path[1].latitude - path[0].latitude) * 111_320;
  assert.ok(Math.abs(meters - 20 * STRIDE_METERS) < 0.001);
});

test("progress stays on the path and does not run past a leg", () => {
  const path = routePath(route, origin);
  assert.deepEqual(positionOnRoute(route, origin, 0, 0), path[0]);
  assert.deepEqual(positionOnRoute(route, origin, 0, 99), path[1]);
});

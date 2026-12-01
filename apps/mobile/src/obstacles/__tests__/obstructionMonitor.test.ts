// Run from apps/mobile:  npx tsx --test src/obstacles/__tests__/obstructionMonitor.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { ObstructionMonitor } from "../obstructionMonitor";
import { result } from "./fixtures";

const blocked = (persistent: boolean, temporary = false) =>
  result([], {
    status: "blocked",
    blocking_labels: ["chair"],
    blocking_track_ids: [4],
    blocked_for_s: persistent ? 3.2 : 0.5,
    persistent,
    likely_temporary: temporary,
  });

test("reports started, persistent and cleared once each", () => {
  let t = 0;
  const monitor = new ObstructionMonitor(() => t);
  assert.equal(monitor.update(blocked(false))?.kind, "started");
  assert.equal(monitor.update(blocked(false)), null);
  const persistent = monitor.update(blocked(true));
  assert.equal(persistent?.kind, "persistent");
  assert.deepEqual(persistent?.labels, ["chair"]);
  assert.equal(monitor.update(blocked(true)), null);
  t += 500;
  assert.equal(monitor.update(result([])), null, "grace period: one clear frame is not enough");
  t += 1500;
  assert.equal(monitor.update(result([]))?.kind, "cleared");
  assert.equal(monitor.update(result([])), null);
});

test("passes through whether the blockage is likely temporary", () => {
  const monitor = new ObstructionMonitor(() => 0);
  assert.equal(monitor.update(blocked(true, true))?.likelyTemporary, true);
});

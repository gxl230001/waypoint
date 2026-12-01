// Run from apps/mobile:  npx tsx --test src/obstacles/__tests__/announcer.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { ObstacleAnnouncer, describe, hapticFor } from "../announcer";
import { obstacle, result } from "./fixtures";

function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

test("announces a person directly ahead", () => {
  const announcer = new ObstacleAnnouncer({ now: clock().now });
  const a = announcer.next(result([obstacle()]));
  assert.equal(a?.text, "Person ahead.");
  assert.equal(a?.haptic, "obstacleAhead");
});

test("phrases positions and approach", () => {
  assert.equal(describe(obstacle({ label: "chair", category: "obstacle", position: "slightly_left" })),
    "Chair slightly to your left.");
  assert.equal(describe(obstacle({ position: "right", approaching: true })),
    "Person approaching to your right.");
  assert.equal(hapticFor(obstacle({ position: "slightly_right" })), "obstacleRight");
  assert.equal(hapticFor(obstacle({ position: "left" })), "obstacleLeft");
});

test("does not repeat the same tracked obstacle within the cooldown", () => {
  const c = clock();
  const announcer = new ObstacleAnnouncer({ now: c.now, trackCooldownMs: 10_000, globalGapMs: 1000 });
  assert.ok(announcer.next(result([obstacle()])));
  for (let i = 0; i < 8; i++) {
    c.advance(1000);
    assert.equal(announcer.next(result([obstacle()])), null);
  }
  c.advance(2500); // 10.5 s after the first announcement
  assert.equal(announcer.next(result([obstacle()]))?.text, "Person ahead.");
});

test("re-announces sooner when the same obstacle becomes more urgent", () => {
  const c = clock();
  const announcer = new ObstacleAnnouncer({ now: c.now, globalGapMs: 1000 });
  announcer.next(result([obstacle({ priority: "medium", in_path: true })]));
  c.advance(1500);
  const a = announcer.next(result([obstacle({ approaching: true })]));
  assert.equal(a?.text, "Person approaching ahead.");
});

test("enforces a global gap between different obstacles", () => {
  const c = clock();
  const announcer = new ObstacleAnnouncer({ now: c.now, globalGapMs: 2500 });
  assert.ok(announcer.next(result([obstacle({ track_id: 1 })])));
  c.advance(1000);
  assert.equal(announcer.next(result([obstacle({ track_id: 2, label: "chair", category: "obstacle", proximity: "mid" })])), null);
  c.advance(2000);
  assert.ok(announcer.next(result([obstacle({ track_id: 2, label: "chair", category: "obstacle", proximity: "mid" })])));
});

test("urgent obstacles bypass the global gap and interrupt speech", () => {
  const c = clock();
  const announcer = new ObstacleAnnouncer({ now: c.now, globalGapMs: 5000 });
  announcer.next(result([obstacle({ track_id: 1, position: "left", in_path: false, priority: "medium" })], {}, 1), "detailed");
  c.advance(500);
  const urgent = announcer.next(result([obstacle({ track_id: 2, label: "chair", category: "obstacle" })]), "normal", true);
  assert.equal(urgent?.speech, "hazard");
});

test("picks the most urgent obstacle and skips low priority", () => {
  const announcer = new ObstacleAnnouncer({ now: clock().now });
  const a = announcer.next(result([
    obstacle({ track_id: 1, label: "bench", category: "obstacle", priority: "low", in_path: false, position: "left" }),
    obstacle({ track_id: 2, label: "chair", category: "obstacle", priority: "medium", proximity: "mid" }),
    obstacle({ track_id: 3, priority: "high", approaching: true }),
  ]));
  assert.equal(a?.key, "track:3");
  const quiet = new ObstacleAnnouncer({ now: clock().now });
  assert.equal(quiet.next(result([obstacle({ priority: "low" })])), null);
});

test("verbosity controls medium-priority warnings", () => {
  const medium = obstacle({ priority: "medium", proximity: "mid", in_path: false, position: "slightly_left" });
  assert.equal(new ObstacleAnnouncer({ now: clock().now }).next(result([medium]), "minimal"), null);
  assert.equal(new ObstacleAnnouncer({ now: clock().now }).next(result([medium]), "normal"), null);
  assert.ok(new ObstacleAnnouncer({ now: clock().now }).next(result([medium]), "detailed"));
});

test("ignores unconfirmed low-confidence detections", () => {
  const announcer = new ObstacleAnnouncer({ now: clock().now });
  assert.equal(announcer.next(result([obstacle({ confirmed: false, confidence: 0.5 })])), null);
  assert.ok(announcer.next(result([obstacle({ confirmed: false, confidence: 0.9 })])));
});

test("does not talk over navigation for non-urgent medium warnings", () => {
  const announcer = new ObstacleAnnouncer({ now: clock().now });
  const medium = obstacle({ priority: "medium", proximity: "mid" });
  assert.equal(announcer.next(result([medium]), "normal", true), null);
  assert.ok(announcer.next(result([medium]), "normal", false));
});

test("announces an obstructed path once, then a reminder after the cooldown", () => {
  const c = clock();
  const announcer = new ObstacleAnnouncer({ now: c.now, blockedCooldownMs: 12_000, trackCooldownMs: 60_000 });
  const blocked = (frame: number) => result(
    [obstacle({ track_id: 7, label: "table", category: "obstacle" })],
    { status: "blocked", blocking_track_ids: [7], blocking_labels: ["table"] },
    frame,
  );
  assert.equal(announcer.next(blocked(1))?.text, "Path appears obstructed by a table.");
  c.advance(5000);
  assert.equal(announcer.next(blocked(2)), null);
  c.advance(8000);
  assert.equal(announcer.next(blocked(3))?.text, "Path still obstructed.");
});

test("untracked objects are de-duplicated by label and position", () => {
  const c = clock();
  const announcer = new ObstacleAnnouncer({ now: c.now, labelCooldownMs: 8000, globalGapMs: 1000 });
  const untracked = obstacle({ track_id: null, label: "chair", category: "obstacle" });
  assert.ok(announcer.next(result([untracked])));
  c.advance(3000);
  assert.equal(announcer.next(result([untracked])), null);
  c.advance(6000);
  assert.ok(announcer.next(result([untracked])));
});

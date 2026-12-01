// Run from apps/mobile:  npx tsx --test src/obstacles/__tests__/streamClient.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { choosePictureSize, type VisionStreamConfig } from "../config";
import { parseServerMessage, streamUrl } from "../protocol";
import { VisionStreamClient, type DeliveredResult, type SocketLike } from "../streamClient";
import { obstacle, result } from "./fixtures";

const CONFIG: VisionStreamConfig = {
  targetFps: 5,
  captureWidth: 640,
  jpegQuality: 0.5,
  responseTimeoutMs: 3000,
  maxResultAgeMs: 1500,
  reconnectMinMs: 500,
  reconnectMaxMs: 8000,
};

class FakeSocket implements SocketLike {
  readyState = 1;
  sent: string[] = [];
  closed = false;
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  receive(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
}

function setup(config: VisionStreamConfig = CONFIG) {
  let t = 1_000_000;
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; at: number }[] = [];
  const results: DeliveredResult[] = [];
  const states: string[] = [];
  const client = new VisionStreamClient({
    url: "ws://x/api/v1/vision/stream",
    config,
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    onResult: (r) => results.push(r),
    onStateChange: (s) => states.push(s),
    now: () => t,
    setTimer: (fn, ms) => {
      const timer = { fn, at: t + ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (h) => {
      const i = timers.indexOf(h as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const advance = (ms: number) => {
    t += ms;
    for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
      if (timer.at <= t) {
        timers.splice(timers.indexOf(timer), 1);
        timer.fn();
      }
    }
  };
  const ready = (s: FakeSocket) =>
    s.receive({ type: "ready", protocol: 1, session_id: "abc", model: "yolox_s",
      input_size: { width: 640, height: 640 }, max_image_bytes: 1 });
  return { client, sockets, results, states, advance, ready, now: () => t };
}

test("builds the WebSocket URL from the API URL", () => {
  assert.equal(streamUrl("http://192.168.1.5:8000/"), "ws://192.168.1.5:8000/api/v1/vision/stream");
  assert.equal(streamUrl("https://api.example.com"), "wss://api.example.com/api/v1/vision/stream");
});

test("parses only well-formed server messages", () => {
  assert.equal(parseServerMessage("nope"), null);
  assert.equal(parseServerMessage(JSON.stringify({ type: "mystery" })), null);
  assert.equal(parseServerMessage(JSON.stringify({ type: "detections", frame_id: 1 })), null);
  assert.equal(parseServerMessage(JSON.stringify(result([])))?.type, "detections");
});

test("picks the smallest camera size at or above the target width", () => {
  const sizes = ["3840x2160", "1920x1080", "1280x720", "640x480", "Photo", "High"];
  assert.equal(choosePictureSize(sizes, 640), "640x480");
  assert.equal(choosePictureSize(sizes, 1000), "1280x720");
  assert.equal(choosePictureSize(sizes, 5000), "3840x2160");
  assert.equal(choosePictureSize(["Photo"], 640), undefined);
});

test("waits for the server's ready message before sending", () => {
  const { client, sockets, ready } = setup();
  client.start();
  assert.equal(client.readyForFrame(), false);
  ready(sockets[0]);
  assert.equal(client.getState(), "connected");
  assert.equal(client.readyForFrame(), true);
});

test("keeps at most one frame in flight and respects the target fps", () => {
  const { client, sockets, ready, advance, results } = setup();
  client.start();
  ready(sockets[0]);
  const id = client.sendFrame("AAAA", 1_000_000)!;
  assert.equal(JSON.parse(sockets[0].sent[0]).frame_id, id);
  advance(500);
  assert.equal(client.readyForFrame(), false, "previous frame still in flight");
  sockets[0].receive(result([obstacle()], {}, id));
  assert.equal(results.length, 1);
  assert.equal(client.readyForFrame(), true, "200 ms (5 fps) has passed");
  client.sendFrame("BBBB", 1_000_500);
  advance(50);
  sockets[0].receive(result([], {}, id + 1));
  assert.equal(client.readyForFrame(), false, "fast reply, but fps cap not reached yet");
  advance(160);
  assert.equal(client.readyForFrame(), true);
});

test("adapts: the frame rate follows the round-trip time", () => {
  const { client, sockets, ready, advance } = setup();
  client.start();
  ready(sockets[0]);
  // Server replies 400 ms after each frame. At 5 fps 20 frames would fit in
  // 4 s; one-in-flight pacing should send about 10.
  const replies: { id: number; at: number }[] = [];
  let sent = 0;
  for (let elapsed = 0; elapsed < 4000; elapsed += 10) {
    for (const r of replies.filter((r) => r.at <= elapsed)) {
      replies.splice(replies.indexOf(r), 1);
      sockets[0].receive(result([], {}, r.id));
    }
    if (client.readyForFrame()) {
      replies.push({ id: client.sendFrame("A", 0)!, at: elapsed + 400 });
      sent += 1;
    }
    advance(10);
  }
  assert.ok(sent >= 9 && sent <= 11, `sent ${sent}`);
});

test("discards stale and out-of-order results", () => {
  const { client, sockets, ready, results } = setup();
  client.start();
  ready(sockets[0]);
  sockets[0].receive(result([], {}, 5));
  sockets[0].receive(result([], {}, 3));
  sockets[0].receive({ ...result([], {}, 6), stale: true });
  assert.deepEqual(results.map((r) => r.frame_id), [5]);
});

test("flags results that arrive too late to announce", () => {
  const { client, sockets, ready, results, advance, now: clock } = setup();
  client.start();
  ready(sockets[0]);
  const id = client.sendFrame("A", clock())!;
  advance(2000);
  sockets[0].receive(result([], {}, id));
  assert.equal(results[0].tooOld, true);
  assert.equal(results[0].ageMs, 2000);
});

test("measures round trip, server and network time separately", () => {
  const { client, sockets, ready, advance, now: clock } = setup();
  client.start();
  ready(sockets[0]);
  const id = client.sendFrame("A", clock())!;
  advance(120);
  sockets[0].receive({ ...result([], {}, id), timings: { inference_ms: 30, server_total_ms: 45 } });
  assert.equal(client.stats.roundTripMs, 120);
  assert.equal(client.stats.serverMs, 45);
  assert.equal(client.stats.networkMs, 75);
  assert.equal(client.stats.inferenceMs, 30);
});

test("a dropped or failed frame frees the slot for the next one", () => {
  const { client, sockets, ready, advance } = setup();
  client.start();
  ready(sockets[0]);
  const a = client.sendFrame("A", 0)!;
  advance(300);
  sockets[0].receive({ type: "dropped", frame_id: a, reason: "superseded" });
  assert.equal(client.readyForFrame(), true);
  const b = client.sendFrame("B", 0)!;
  advance(300);
  sockets[0].receive({ type: "error", frame_id: b, code: "bad_image", message: "x" });
  assert.equal(client.readyForFrame(), true);
  assert.equal(client.stats.framesDropped, 1);
});

test("gives up on an unanswered frame after the timeout", () => {
  const { client, sockets, ready, advance } = setup();
  client.start();
  ready(sockets[0]);
  client.sendFrame("A", 0);
  advance(2999);
  assert.equal(client.readyForFrame(), false);
  advance(2);
  assert.equal(client.readyForFrame(), true);
  assert.equal(client.stats.timeouts, 1);
});

test("reconnects with backoff after the connection drops", () => {
  const { client, sockets, ready, advance, states } = setup();
  client.start();
  ready(sockets[0]);
  sockets[0].drop();
  assert.equal(client.getState(), "reconnecting");
  assert.equal(client.readyForFrame(), false);
  advance(499);
  assert.equal(sockets.length, 1);
  advance(1);
  assert.equal(sockets.length, 2);
  sockets[1].drop();
  advance(999);
  assert.equal(sockets.length, 2, "second attempt waits twice as long");
  advance(1);
  assert.equal(sockets.length, 3);
  ready(sockets[2]);
  assert.equal(client.getState(), "connected");
  assert.ok(states.includes("reconnecting"));
});

test("reconnects when the socket looks open but nothing comes back", () => {
  const { client, sockets, ready, advance } = setup();
  client.start();
  ready(sockets[0]);
  client.sendFrame("A", 0);
  advance(3001);
  assert.equal(client.readyForFrame(), true); // first timeout
  client.sendFrame("B", 0);
  advance(3001);
  assert.equal(client.readyForFrame(), false); // second timeout: reconnect
  assert.equal(sockets[0].closed, true);
  advance(500);
  assert.equal(sockets.length, 2);
});

test("stop closes the socket and stops reconnecting", () => {
  const { client, sockets, ready, advance } = setup();
  client.start();
  ready(sockets[0]);
  client.stop();
  assert.equal(sockets[0].closed, true);
  assert.equal(client.getState(), "idle");
  advance(10_000);
  assert.equal(sockets.length, 1);
});

test("reports the backend as unavailable when the model is not loaded", () => {
  const { client, sockets } = setup();
  client.start();
  sockets[0].receive({ type: "error", frame_id: null, code: "unavailable", message: "no model" });
  assert.equal(client.getState(), "unavailable");
});

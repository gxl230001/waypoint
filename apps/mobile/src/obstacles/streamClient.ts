/**
 * WebSocket client for streaming camera frames to the backend.
 * Pure logic with an injected socket factory and clock, so it can be unit
 * tested in Node. The camera binding lives in useObstacleDetection.ts.
 *
 * Pacing (adaptive frame sampling):
 *   At most one frame is in flight. A new frame is captured only after the
 *   previous result came back (or timed out) AND at least 1/targetFps has
 *   passed. So the real rate is min(targetFps, 1 / round-trip time): a slow
 *   network or busy server automatically gets fewer frames, and no queue of
 *   outdated frames can build up anywhere.
 *
 * Staleness:
 *   Results for a frame older than one already delivered are discarded, as
 *   are results the server marked stale. Results that arrive later than
 *   maxResultAgeMs after capture are delivered with tooOld=true, so the UI
 *   can show them but nothing is announced from an outdated view.
 */
import type { VisionStreamConfig } from "./config";
import {
  parseServerMessage,
  type DetectionResult,
  type FrameMessage,
  type ServerMessage,
} from "./protocol";

export type SocketLike = {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
};

export type ConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "unavailable";

export type StreamStats = {
  /** Phone-measured send-to-result time, smoothed. Includes network + server. */
  roundTripMs: number | null;
  /** Server-reported time from receiving the frame to sending the result. */
  serverMs: number | null;
  /** Model execution only (ONNX Runtime run). */
  inferenceMs: number | null;
  /** roundTripMs - serverMs: network transfer plus phone-side overhead. */
  networkMs: number | null;
  /** Results received per second over the last few seconds. */
  resultsPerSecond: number;
  framesSent: number;
  framesDropped: number;
  timeouts: number;
  errors: number;
};

export type DeliveredResult = DetectionResult & {
  /** Capture to arrival, in ms. */
  ageMs: number;
  tooOld: boolean;
};

export type StreamClientOptions = {
  url: string;
  config: VisionStreamConfig;
  createSocket: (url: string) => SocketLike;
  onResult: (result: DeliveredResult) => void;
  onStateChange?: (state: ConnectionState, detail?: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

const OPEN = 1;
const SMOOTHING = 0.3;
const RATE_WINDOW_MS = 3000;
/** Consecutive unanswered frames before the socket is assumed dead. */
const MAX_TIMEOUTS_BEFORE_RECONNECT = 2;

type Sent = { sentAt: number; capturedAt: number };

function smooth(prev: number | null, next: number): number {
  return prev === null ? next : prev + SMOOTHING * (next - prev);
}

export class VisionStreamClient {
  private readonly opts: StreamClientOptions;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  private socket: SocketLike | null = null;
  private running = false;
  private state: ConnectionState = "idle";
  private reconnectAttempts = 0;
  private reconnectTimer: unknown = null;

  private nextFrameId = 1;
  private inFlight: number | null = null;
  private lastSentAt = -Infinity;
  private lastDeliveredId = 0;
  private consecutiveTimeouts = 0;
  private readonly sent = new Map<number, Sent>();
  private readonly resultTimes: number[] = [];

  sessionId: string | null = null;
  readonly stats: StreamStats = {
    roundTripMs: null,
    serverMs: null,
    inferenceMs: null,
    networkMs: null,
    resultsPerSecond: 0,
    framesSent: 0,
    framesDropped: 0,
    timeouts: 0,
    errors: 0,
  };

  constructor(opts: StreamClientOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  getState(): ConnectionState {
    return this.state;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.reconnectAttempts = 0;
    this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.reconnectTimer !== null) this.clearTimer(this.reconnectTimer);
    this.reconnectTimer = null;
    this.closeSocket();
    this.inFlight = null;
    this.sent.clear();
    this.setState("idle");
  }

  /** True when the caller should capture and send a frame now. */
  readyForFrame(): boolean {
    if (this.state !== "connected" || !this.socket || this.socket.readyState !== OPEN) {
      return false;
    }
    const now = this.now();
    if (this.inFlight !== null) {
      const sent = this.sent.get(this.inFlight);
      if (sent && now - sent.sentAt < this.opts.config.responseTimeoutMs) return false;
      // No answer in time: give up on that frame.
      this.sent.delete(this.inFlight);
      this.inFlight = null;
      this.stats.timeouts += 1;
      this.consecutiveTimeouts += 1;
      if (this.consecutiveTimeouts >= MAX_TIMEOUTS_BEFORE_RECONNECT) {
        // The socket looks open but nothing comes back (e.g. Wi-Fi dropped).
        this.consecutiveTimeouts = 0;
        this.closeSocket();
        this.scheduleReconnect("No response from the server.");
        return false;
      }
    }
    return now - this.lastSentAt >= 1000 / this.opts.config.targetFps;
  }

  /** Milliseconds until a frame may be sent, for scheduling the next capture. */
  msUntilNextFrame(): number {
    return Math.max(0, this.lastSentAt + 1000 / this.opts.config.targetFps - this.now());
  }

  /**
   * Sends one JPEG (base64). capturedAt is when the camera took it.
   * Returns the frame id, or null if it could not be sent.
   */
  sendFrame(imageBase64: string, capturedAt: number): number | null {
    if (!this.socket || this.socket.readyState !== OPEN || this.state !== "connected") {
      return null;
    }
    const frameId = this.nextFrameId++;
    const message: FrameMessage = {
      type: "frame",
      frame_id: frameId,
      timestamp_ms: capturedAt,
      image_b64: imageBase64,
    };
    try {
      this.socket.send(JSON.stringify(message));
    } catch {
      this.stats.errors += 1;
      return null;
    }
    const now = this.now();
    this.sent.set(frameId, { sentAt: now, capturedAt });
    this.inFlight = frameId;
    this.lastSentAt = now;
    this.stats.framesSent += 1;
    // Never keep bookkeeping for more than a handful of frames.
    if (this.sent.size > 8) {
      const oldest = Math.min(...this.sent.keys());
      this.sent.delete(oldest);
    }
    return frameId;
  }

  /** Clears tracking state on the server, e.g. when navigation restarts. */
  resetTracking(): void {
    if (this.socket && this.socket.readyState === OPEN) {
      this.socket.send(JSON.stringify({ type: "reset" }));
    }
  }

  // ---- internals ---------------------------------------------------------

  private setState(state: ConnectionState, detail?: string): void {
    if (state === this.state && detail === undefined) return;
    this.state = state;
    this.opts.onStateChange?.(state, detail);
  }

  private connect(): void {
    if (!this.running) return;
    this.setState(this.reconnectAttempts === 0 ? "connecting" : "reconnecting");
    let socket: SocketLike;
    try {
      socket = this.opts.createSocket(this.opts.url);
    } catch (e) {
      this.scheduleReconnect(e instanceof Error ? e.message : "Could not open socket.");
      return;
    }
    this.socket = socket;
    socket.onmessage = (ev) => {
      if (this.socket !== socket) return;
      const message = parseServerMessage(ev.data);
      if (message) this.handleMessage(message);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.scheduleReconnect("Connection closed.");
    };
    socket.onerror = () => {
      if (this.socket !== socket) return;
      this.stats.errors += 1;
    };
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    try {
      socket.close();
    } catch {
      /* already closed */
    }
  }

  private scheduleReconnect(reason: string): void {
    this.inFlight = null;
    this.sent.clear();
    if (!this.running) return;
    if (this.state !== "unavailable") this.setState("reconnecting", reason);
    const { reconnectMinMs, reconnectMaxMs } = this.opts.config;
    const delay = Math.min(reconnectMaxMs, reconnectMinMs * 2 ** this.reconnectAttempts);
    this.reconnectAttempts += 1;
    if (this.reconnectTimer !== null) this.clearTimer(this.reconnectTimer);
    this.reconnectTimer = this.setTimer(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private handleMessage(message: ServerMessage): void {
    switch (message.type) {
      case "ready":
        this.sessionId = message.session_id;
        this.reconnectAttempts = 0;
        this.consecutiveTimeouts = 0;
        this.lastDeliveredId = 0;
        this.setState("connected", `Model ${message.model}`);
        return;
      case "dropped":
        this.stats.framesDropped += 1;
        this.settle(message.frame_id);
        return;
      case "error":
        this.stats.errors += 1;
        if (message.code === "unavailable") {
          this.setState("unavailable", message.message);
        }
        if (message.frame_id !== null) this.settle(message.frame_id);
        return;
      case "detections":
        this.handleResult(message);
        return;
      default:
        return;
    }
  }

  private settle(frameId: number): Sent | undefined {
    const sent = this.sent.get(frameId);
    this.sent.delete(frameId);
    if (this.inFlight === frameId) this.inFlight = null;
    return sent;
  }

  private handleResult(result: DetectionResult): void {
    const sent = this.settle(result.frame_id);
    this.consecutiveTimeouts = 0;
    const now = this.now();

    if (sent) {
      const rtt = now - sent.sentAt;
      const server = result.timings.server_total_ms;
      this.stats.roundTripMs = smooth(this.stats.roundTripMs, rtt);
      if (typeof server === "number") {
        this.stats.serverMs = smooth(this.stats.serverMs, server);
        this.stats.networkMs = smooth(this.stats.networkMs, Math.max(0, rtt - server));
      }
      if (typeof result.timings.inference_ms === "number") {
        this.stats.inferenceMs = smooth(this.stats.inferenceMs, result.timings.inference_ms);
      }
    }
    this.resultTimes.push(now);
    while (this.resultTimes.length && now - this.resultTimes[0] > RATE_WINDOW_MS) {
      this.resultTimes.shift();
    }
    this.stats.resultsPerSecond = (this.resultTimes.length * 1000) / RATE_WINDOW_MS;

    if (result.stale || result.frame_id <= this.lastDeliveredId) return;
    this.lastDeliveredId = result.frame_id;
    const capturedAt = sent?.capturedAt ?? result.client_timestamp_ms ?? now;
    const ageMs = now - capturedAt;
    this.opts.onResult({ ...result, ageMs, tooOld: ageMs > this.opts.config.maxResultAgeMs });
  }
}

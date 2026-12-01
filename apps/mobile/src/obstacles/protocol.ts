/**
 * Message shapes for the obstacle detection WebSocket
 * (backend/routers/vision.py). Keep in sync with contracts/vision_stream.md.
 *
 * Pure types and parsing, no Expo imports, so it can be unit tested in Node.
 */

export type Position =
  | "left"
  | "slightly_left"
  | "center"
  | "slightly_right"
  | "right";
export type Proximity = "near" | "mid" | "far";
export type Priority = "low" | "medium" | "high";
export type Category = "moving" | "vehicle" | "obstacle" | "small" | "other";
export type PathStatus = "clear" | "caution" | "blocked";

export type DetectedObstacle = {
  /** Stable within one connection; null for untracked low-confidence boxes. */
  track_id: number | null;
  class_name: string;
  /** Spoken name, e.g. "table" for "dining table". */
  label: string;
  category: Category;
  confidence: number;
  /** Normalised 0..1, top-left origin. */
  bounding_box: { x: number; y: number; width: number; height: number };
  position: Position;
  horizontal_offset: number;
  in_path: boolean;
  /** Image-space heuristic, NOT a measured distance. */
  proximity: Proximity;
  relative_depth: number | null;
  priority: Priority;
  priority_score: number;
  /** Seen in at least two frames; filters one-frame flicker. */
  confirmed: boolean;
  approaching: boolean;
  track_age_s: number;
};

export type PathInfo = {
  status: PathStatus;
  corridor_coverage: number;
  blocking_track_ids: number[];
  blocking_labels: string[];
  blocked_for_s: number;
  persistent: boolean;
  likely_temporary: boolean;
  /** Always null: detection alone cannot decide where it is safe to walk. */
  safe_direction: null;
};

export type DetectionResult = {
  type: "detections";
  frame_id: number;
  session_id: string;
  client_timestamp_ms: number | null;
  server_received_ms: number;
  server_sent_ms: number;
  stale: boolean;
  model: string;
  image: { width: number; height: number };
  timings: Record<string, number>;
  detections: DetectedObstacle[];
  path: PathInfo;
  dropped_frames?: number;
};

export type ServerMessage =
  | {
      type: "ready";
      protocol: number;
      session_id: string;
      model: string;
      input_size: { width: number; height: number };
      max_image_bytes: number;
    }
  | DetectionResult
  | { type: "dropped"; frame_id: number; reason: string }
  | { type: "error"; frame_id: number | null; code: string; message: string }
  | { type: "pong"; t?: number; server_ms: number }
  | { type: "reset_ok" };

export type FrameMessage = {
  type: "frame";
  frame_id: number;
  timestamp_ms: number;
  image_b64: string;
};

const KNOWN_TYPES = new Set([
  "ready",
  "detections",
  "dropped",
  "error",
  "pong",
  "reset_ok",
]);

/** Parses one server message. Returns null for anything malformed. */
export function parseServerMessage(raw: unknown): ServerMessage | null {
  if (typeof raw !== "string") return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const type = (data as { type?: unknown }).type;
  if (typeof type !== "string" || !KNOWN_TYPES.has(type)) return null;
  if (type === "detections") {
    const d = data as Partial<DetectionResult>;
    if (
      typeof d.frame_id !== "number" ||
      !Array.isArray(d.detections) ||
      typeof d.path !== "object" ||
      d.path === null
    ) {
      return null;
    }
  }
  return data as ServerMessage;
}

/** http(s)://host:port -> ws(s)://host:port/api/v1/vision/stream */
export function streamUrl(apiUrl: string): string {
  const base = apiUrl.trim().replace(/\/+$/, "");
  const ws = base.replace(/^http(s?):\/\//i, (_m, s: string) => `ws${s}://`);
  return `${ws}/api/v1/vision/stream`;
}

import type { DetectedObstacle, DetectionResult, PathInfo } from "../protocol";

export function obstacle(overrides: Partial<DetectedObstacle> = {}): DetectedObstacle {
  return {
    track_id: 1,
    class_name: "person",
    label: "person",
    category: "moving",
    confidence: 0.9,
    bounding_box: { x: 0.4, y: 0.2, width: 0.2, height: 0.7 },
    position: "center",
    horizontal_offset: 0,
    in_path: true,
    proximity: "near",
    relative_depth: null,
    priority: "high",
    priority_score: 0.8,
    confirmed: true,
    approaching: false,
    track_age_s: 1,
    ...overrides,
  };
}

export function result(
  detections: DetectedObstacle[],
  path: Partial<PathInfo> = {},
  frameId = 1
): DetectionResult {
  return {
    type: "detections",
    frame_id: frameId,
    session_id: "s",
    client_timestamp_ms: 0,
    server_received_ms: 0,
    server_sent_ms: 0,
    stale: false,
    model: "yolox_s",
    image: { width: 640, height: 480 },
    timings: { inference_ms: 30, server_total_ms: 40 },
    detections,
    path: {
      status: "clear",
      corridor_coverage: 0,
      blocking_track_ids: [],
      blocking_labels: [],
      blocked_for_s: 0,
      persistent: false,
      likely_temporary: false,
      safe_direction: null,
      ...path,
    },
  };
}

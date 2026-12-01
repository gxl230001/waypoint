# Vision stream contract (protocol version 1)

Producer: `backend/routers/vision.py` and `backend/vision/engine.py`.
Consumer: `apps/mobile/src/obstacles/` (`protocol.ts` mirrors these types).

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/v1/vision/status` | Model, providers, settings, load and latency stats. `{"enabled": false, "reason": ...}` when no model is loaded. |
| `POST` | `/api/v1/vision/detect` | One frame. Multipart: `image` (JPEG/PNG/WebP, max 2 MB), optional `frame_id`, `timestamp_ms`, `session_id` (`^[A-Za-z0-9_-]{8,80}$`, enables tracking across requests). |
| `WS` | `/api/v1/vision/stream` | Continuous frames. What the app uses. |

HTTP errors: `400` bad image, `413` too large, `422` bad field, `503` model not
loaded or server busy (`Retry-After: 1`), `504` inference timeout.

## WebSocket messages

All server messages are JSON text. Each connection is its own session: its
tracker and obstruction timer are never shared with another connection.

### Client to server

```jsonc
// A frame (text). timestamp_ms = capture time, epoch ms.
{"type": "frame", "frame_id": 12, "timestamp_ms": 1764570000123, "image_b64": "<base64 JPEG>"}
// Same frame as binary: uint32 big-endian header length, JSON header, raw JPEG bytes.
// Header: {"frame_id": 12, "timestamp_ms": 1764570000123}
{"type": "ping", "t": 123}   // -> {"type": "pong", "t": 123, "server_ms": ...}
{"type": "reset"}            // clears tracking -> {"type": "reset_ok"}
```

### Server to client

```jsonc
{"type": "ready", "protocol": 1, "session_id": "…", "model": "yolox_s",
 "input_size": {"width": 640, "height": 640}, "max_image_bytes": 2097152}

{"type": "dropped", "frame_id": 11, "reason": "superseded"}   // newer frame arrived first
{"type": "error", "frame_id": 12, "code": "bad_image" | "bad_message" | "busy" | "timeout" | "inference_failed" | "unavailable", "message": "…"}
```

Every frame gets exactly one answer: `detections`, `dropped` or `error`.

```jsonc
{
  "type": "detections",
  "frame_id": 12,
  "session_id": "…",
  "client_timestamp_ms": 1764570000123,
  "server_received_ms": 1764570000160.2,
  "server_sent_ms": 1764570000195.9,
  "stale": false,            // an older frame finished after a newer one; ignore it
  "model": "yolox_s",
  "image": {"width": 640, "height": 480},
  "timings": {"queue_ms": 0.1, "decode_ms": 2.9, "preprocess_ms": 1.1, "inference_ms": 27.2,
              "postprocess_ms": 0.4, "analyzers_ms": 0, "tracking_ms": 0.2, "server_total_ms": 32.4},
  "detections": [            // sorted by priority_score, highest first
    {
      "track_id": 3,          // null = untracked low-confidence box
      "class_name": "chair",  // COCO name
      "label": "chair",       // spoken name ("table" for "dining table")
      "category": "obstacle", // moving | vehicle | obstacle | small | other
      "confidence": 0.86,
      "bounding_box": {"x": 0.42, "y": 0.55, "width": 0.21, "height": 0.30},  // normalised, top-left origin
      "position": "center",   // left | slightly_left | center | slightly_right | right
      "horizontal_offset": 0.025,  // box centre minus 0.5
      "in_path": true,        // overlaps the walking corridor
      "proximity": "near",    // near | mid | far — image heuristic, NOT metres
      "relative_depth": null, // 0 nearest .. 1 farthest, only when a depth analyzer runs
      "priority": "high",     // low | medium | high
      "priority_score": 0.71,
      "confirmed": true,      // seen in >= 2 frames
      "approaching": false,   // box growing and moving down over ~1 s
      "track_age_s": 2.4
    }
  ],
  "path": {
    "status": "blocked",      // clear | caution | blocked
    "corridor_coverage": 0.8,
    "blocking_track_ids": [3],
    "blocking_labels": ["chair"],
    "blocked_for_s": 3.4,
    "persistent": true,       // blocked >= WAYPOINT_VISION_PERSISTENT_BLOCK_S
    "likely_temporary": false,// all blockers are people/animals/vehicles
    "safe_direction": null    // always null: detection alone never picks a direction
  },
  "analysis": {},             // per-analyzer extras (none in v1)
  "dropped_frames": 0         // WebSocket only: frames superseded so far
}
```

## Client rules

- Keep at most one frame in flight; send the next after the answer (or after a
  timeout). This is what keeps latency low and prevents stale queues.
- Discard results whose `frame_id` is lower than one already handled, and any
  with `stale: true`.
- Do not announce results that are old relative to capture time.

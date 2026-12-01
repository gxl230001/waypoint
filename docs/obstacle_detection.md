# Obstacle detection

The phone streams small camera frames to the FastAPI backend. The backend
runs an object detector, tracks objects between frames, decides what is in
the walking path, and sends back structured results. The phone turns those
results into speech and haptics. **No model runs on the phone.**

```
iPhone (Expo)                                   FastAPI backend
─────────────                                   ───────────────
CameraView ─ takePictureAsync (640 px, q 0.5)
   │  one frame in flight, ≤ EXPO_PUBLIC_VISION_FPS
   ▼
VisionStreamClient ── WS /api/v1/vision/stream ──► receive → latest-frame slot
   ▲                                                  │  (older waiting frame → "dropped")
   │                                                  ▼
   │                                 thread pool: decode → letterbox → YOLOX (ONNX Runtime)
   │                                              → decode grids → filter → class-aware NMS
   │                                                  ▼
   │                                 event loop: per-session tracker → walking-path priority
   │                                              → path status → JSON
   └──────────── detections + path + timings ◄───────┘
   ▼
ObstacleAnnouncer (cooldowns, urgency) → speech queue + haptic cue
ObstructionMonitor → App.handleObstruction (rerouting seam)
```

## 1. Model selection

| Model | Input | COCO mAP 50-95 | Params | FLOPs | ONNX file | CPU infer p50* | CoreML p50* | License |
|---|---|---|---|---|---|---|---|---|
| YOLOX-Nano | 416 | 25.8 | 0.91 M | 1.08 G | 3.7 MB | 4.9 ms | 2.3 ms | Apache-2.0 |
| YOLOX-Tiny | 416 | 32.8 | 5.06 M | 6.45 G | 20.2 MB | 8.5 ms | 3.1 ms | Apache-2.0 |
| **YOLOX-S** (selected) | 640 | **40.5** | 9.0 M | 26.8 G | 35.9 MB | **25.9 ms** | **7.1 ms** | Apache-2.0 |
| YOLOX-M | 640 | 46.9 | 25.3 M | 73.8 G | 101.3 MB | 58.2 ms | 12.1 ms | Apache-2.0 |
| YOLO11n | 640 | 39.5 | 2.6 M | 6.5 G | – | not tested | – | AGPL-3.0 / paid Enterprise |
| YOLO11s | 640 | 47.0 | 9.4 M | 21.6 G | – | not tested | – | AGPL-3.0 / paid Enterprise |
| PP-PicoDet-S | 416 | 32.5 | 1.18 M | 1.65 G | – | not tested | – | Apache-2.0 |
| PP-PicoDet-L | 640 | 42.6 | 5.80 M | 16.81 G | – | not tested | – | Apache-2.0 |

\* Measured here: Apple M4 Pro, ONNX Runtime 1.32, `python scripts/benchmark_vision.py models`.
mAP, params and FLOPs are the publishers' numbers (YOLOX README, Ultralytics
YOLO11 docs, PaddleDetection PicoDet README).

**Why YOLOX-S:**

- **License.** Apache-2.0 for code and weights: fine for a commercial app.
  YOLO11 is more accurate per FLOP, but it is AGPL-3.0. A network service
  built on it would have to release its source under AGPL, or the team would
  have to buy an Ultralytics Enterprise license. It was not used.
- **Official ONNX checkpoints.** Megvii publishes ready-made ONNX files, so
  nothing needs converting. PP-PicoDet has similar accuracy per FLOP, but it
  ships as Paddle models. Converting needs PaddlePaddle plus `paddle2onnx`
  (pinned to 0.9.2) plus `onnxsim`, and the export has optional NMS variants.
  That is a heavier toolchain for no accuracy gain over YOLOX-S at the same
  backend cost, so it was assessed from published numbers only.
- **Accuracy where it matters.** For safety, a missed person or chair is
  worse than a few extra milliseconds. YOLOX-S has +7.7 mAP over Tiny and
  +14.7 over Nano. On the test living-room image it found 3 chairs, the
  person, the table and the plant. Nano found 2 chairs and lower confidences.
- **Latency budget.** The phone needs 5–10 results per second. YOLOX-S on CPU
  gives about 36 FPS on one worker, enough for several users. YOLOX-M would
  cost about 2× the CPU for +6 mAP. Switch with one variable
  (`WAYPOINT_VISION_MODEL=yolox_m`) if the server has a GPU or Apple Silicon.

**Source and download.** `backend/scripts/download_vision_models.py` fetches
the files from
`https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/<name>.onnx`
and checks each one against a pinned SHA-256. Files go to
`backend/models/vision/`, which is git-ignored, the same as the repo's other
generated model files. The 36 MB binary is not committed.

**Classes.** YOLOX is trained on COCO-80. The obstacle-relevant classes are
mapped to categories in `backend/vision/classes.py`:

- moving: person, bicycle, dog, …
- vehicle: car, bus, truck, motorcycle, …
- obstacle: chair, bench, dining table, couch, potted plant, fire hydrant, stop sign, suitcase, …
- small: backpack, bottle, …

Other classes are reported, but they never raise a high-priority warning.
**COCO has no stairs, curbs, poles, walls or doors** (see Limitations).

## 2. Backend

| File | Responsibility |
|---|---|
| `backend/vision/config.py` | Environment-driven settings |
| `backend/vision/image_io.py` | Validates and decodes JPEG/PNG/WebP. Pillow draft-mode decoding, EXIF rotation, size and decompression-bomb limits |
| `backend/vision/detector.py` | ONNX Runtime session and provider selection. Letterbox (BGR, 0–255, pad 114, top-left). Grid/stride decoding. Objectness pre-filter. Class-aware NMS. Maps boxes back to normalised coordinates |
| `backend/vision/tracking.py` | ByteTrack-style tracker (two-stage high/low-confidence IoU matching, damped velocity, approach detection) |
| `backend/vision/priority.py` | Walking corridor, position, proximity, priority, path status |
| `backend/vision/analyzers.py` | Plug-in interface for depth and segmentation (none enabled yet) |
| `backend/vision/session.py` | Per-session state (tracker, obstruction timer). Bounded LRU with idle expiry |
| `backend/vision/engine.py` | Loads the model once, runs inference in a bounded thread pool, applies timeouts and back-pressure, builds the response |
| `backend/routers/vision.py` | `GET /status`, `POST /detect`, `WS /stream` |
| `backend/main.py` | Loads the engine in the FastAPI lifespan. If loading fails, the rest of the API still works and vision returns 503 |

**Concurrency and load control**

- The model is loaded and warmed up once, at startup.
- Inference runs in a `ThreadPoolExecutor` with `WAYPOINT_VISION_MAX_CONCURRENT`
  workers. The event loop never blocks.
- At most `max_concurrent + max_queue` frames are admitted. Extra frames get
  `busy` (HTTP 503) at once instead of waiting in a queue.
- A frame that waited longer than the timeout is skipped. Capacity is
  released when the worker actually finishes, so timeouts cannot cause
  pile-ups.
- WebSocket: the server keeps only the newest waiting frame per connection.
  An older waiting frame is answered with `dropped`.
- A result that finishes out of order is marked `stale` and is not fed to
  the tracker.

**GPU / accelerators.** `WAYPOINT_VISION_PROVIDERS` is an ordered list.
Providers that are not installed are skipped with a warning, and
`CPUExecutionProvider` is always the fallback.

- Apple Silicon: `CoreMLExecutionProvider`. It is included in the macOS wheel.
  It is 3.6× faster for YOLOX-S, and its outputs matched CPU to within 0.003
  confidence on the test images.
- NVIDIA: install `onnxruntime-gpu` instead of `onnxruntime`, then set
  `CUDAExecutionProvider`. This was not tested here (no NVIDIA GPU).

### Environment variables (backend)

| Variable | Default | Meaning |
|---|---|---|
| `WAYPOINT_VISION_ENABLED` | `1` | `0` disables loading the model |
| `WAYPOINT_VISION_MODEL` | `yolox_s` | `yolox_nano`, `yolox_tiny`, `yolox_s`, `yolox_m` |
| `WAYPOINT_VISION_MODEL_PATH` | `models/vision/<model>.onnx` | Explicit path |
| `WAYPOINT_VISION_PROVIDERS` | `CPUExecutionProvider` | e.g. `CoreMLExecutionProvider,CPUExecutionProvider` |
| `WAYPOINT_VISION_THREADS` | `0` (auto) | ONNX Runtime intra-op threads. Lower it to leave CPU for other users |
| `WAYPOINT_VISION_MAX_CONCURRENT` | `1` | Simultaneous inferences |
| `WAYPOINT_VISION_MAX_QUEUE` | `4` | Extra frames admitted while busy |
| `WAYPOINT_VISION_TIMEOUT_S` | `2.0` | Per-frame inference timeout |
| `WAYPOINT_VISION_SCORE_THRESHOLD` | `0.35` | Minimum confidence |
| `WAYPOINT_VISION_NMS_THRESHOLD` | `0.45` | NMS IoU |
| `WAYPOINT_VISION_MAX_IMAGE_BYTES` | `2097152` | Upload limit |
| `WAYPOINT_VISION_CORRIDOR_HALF_WIDTH` | `0.20` | Walking corridor half-width (fraction of image width) |
| `WAYPOINT_VISION_NEAR_BOTTOM` | `0.80` | Box bottom below this counts as "near" |
| `WAYPOINT_VISION_FAR_BOTTOM` | `0.45` | Box bottom above this (and small) counts as "far" |
| `WAYPOINT_VISION_PERSISTENT_BLOCK_S` | `3.0` | Seconds blocked before `persistent: true` |
| `WAYPOINT_VISION_ANALYZERS` | (none) | Future depth/segmentation stages |

The full message format is in [`contracts/vision_stream.md`](../contracts/vision_stream.md).

## 3. Walking path and priority

The phone is assumed to be held upright and pointing forward. Then:

- **Corridor.** A vertical band, x = 0.30–0.70. A box is `in_path` when it
  covers at least 25% of the corridor, or of itself if it is narrower.
- **Position.** Taken from the box centre: `center` (±0.12), `slightly_left/right` (±0.30), `left/right`.
- **Proximity.** `near` when the box bottom is at ≥ 80% of image height, or
  the box is tall (≥ 45%) or large (≥ 18% of the area). `far` when the box is
  small and high in the frame. Otherwise `mid`. **This is a heuristic, not a
  distance.** The API never returns metres.
- **Score.** Category weight × closeness × path factor × confidence. Rising to
  1.5× when the tracker sees the box growing and moving down (`approaching`).
  This is relative motion: it fires both when someone walks toward the user
  and when the user walks toward a chair.
  - high ≥ 0.55, medium ≥ 0.25, otherwise low.
  - Unknown classes are capped at medium.
- **Path.**
  - `blocked`: near, in-path obstacles cover ≥ 60% of the corridor, or one
    of them is high priority.
  - `caution`: medium/high things are in the path but not near.
  - `clear`: neither.
  - `persistent` is set after 3 s blocked. `likely_temporary` is set when
    every blocker is a person, animal or vehicle.

Objects behind the user are never in the image, so they are never reported.

## 4. Audio and haptics (phone)

The phone owns all user feedback. The work is split across these files:

- `useObstacleDetection.ts`: the hook that ties camera, client and feedback together.
- `ObstacleAnnouncer` (`announcer.ts`): decides what to say.
- `speechQueue` and `haptics`: the existing services that play it.

What gets said:

- **One warning per result.** It is the most urgent object, ranked by
  priority, plus in-path, plus approaching.
- **Phrases.** "Person ahead.", "Chair slightly to your left.",
  "Person approaching to your right.", "Path appears obstructed by a table.",
  "Path still obstructed."
- **Cooldowns.**
  - The same track: 10 s. It is said again sooner if it becomes more urgent.
  - Untracked objects with the same label and position: 8 s.
  - Between any two warnings: 2.5 s.
  - The same blockage: 12 s.
- **Flicker filter.** Objects seen in only one frame need ≥ 75% confidence.
- **Verbosity** (the existing setting).
  - minimal: high priority only.
  - normal: high, plus medium when in the path.
  - detailed: all medium.

How each warning is spoken (speech priorities):

| Warning | Speech priority | Effect |
|---|---|---|
| Urgent: high priority, near, in path, and approaching, a vehicle, or furniture | `hazard` | Interrupts current speech |
| Other high priority | `direction` | Waits for the current navigation instruction |
| Medium priority | `info` | Skipped while anything else is speaking |

**Haptics.** Three new cues. Each starts with an error buzz, which no
navigation cue uses, so it never feels like a turn instruction. The tail
shows the side:

- `obstacleLeft`: two light taps.
- `obstacleRight`: one heavy tap.
- `obstacleAhead`: a second buzz.

Haptics follow the existing on/off setting.

## 5. Rerouting (prepared, not automatic)

`ObstructionMonitor` turns path status into `started`, `persistent` and
`cleared` events. `App.handleObstruction` is where the navigation engine
plugs in.

Today it logs the event. When a blockage is persistent, it tells the user
either "it may clear; wait or step around carefully" (people and vehicles)
or "use your cane or ask for help" (furniture).

**It never suggests a direction.** Object detection cannot tell a sidewalk
from a road, see a drop-off, or spot stairs. The backend's
`path.safe_direction` is always `null` for that reason.

A future map-based router can subscribe to these events and request an
alternative route. Only map data, plus segmentation (below), should decide
where it is safe to walk.

## 6. Frame transmission (phone)

- Camera: `expo-camera` `CameraView` (works in Expo Go).
- Capture size: the smallest available picture size ≥ `EXPO_PUBLIC_VISION_WIDTH`
  (640 → `640x480`). JPEG quality is `EXPO_PUBLIC_VISION_JPEG_QUALITY` (0.5),
  which gives about 35 KB per frame. The shutter sound and animation are off.
  Each photo's cache file is deleted right after it is read.
- Transport: base64 JSON over one WebSocket. The backend also accepts binary
  frames.
  - Base64 is used because `takePictureAsync` already returns it. Turning it
    back into bytes in JavaScript would cost more phone CPU than the 33%
    size overhead costs on LAN Wi-Fi.
  - The WebSocket was chosen over HTTP for continuous use: one connection, no
    per-frame headers or multipart parsing, and it lets the server push
    `dropped` notices.
  - HTTP `POST /detect` is kept for scripts and one-off checks. Its server
    time was the same in benchmarks.
- Pacing: one frame in flight, at most `EXPO_PUBLIC_VISION_FPS` (default 5).
  The effective rate is therefore min(fps, 1 / round trip). Results that are
  out of order or more than 1.5 s old (capture to arrival) are shown but
  never announced.
- Network loss: if two frames in a row go unanswered, or the socket closes,
  the client reconnects with backoff (0.5 s, then 1, 2, 4, up to 8 s). Status
  shows in the dev view.
- Lifecycle: the camera and the socket run only while their screen wants
  them:
  - User view: while navigating, with the "Obstacle warnings" setting on.
  - Dev view: after "Start Obstacle Detection".
  - Everything stops when the app goes to the background or the screen
    changes.

## 7. Performance (measured)

Setup: Apple M4 Pro (12 cores), macOS, Python 3.11, ONNX Runtime 1.32, YOLOX-S,
phone-like 640 px JPEGs (mean 34 KB), server and client on the same machine.
"Transport" below is loopback only.

| Scenario | FPS | Round trip p50 | Server total p50 | Model inference p50 | Transport + encoding p50 |
|---|---|---|---|---|---|
| WebSocket, 1 client, CPU | 28.4 | 34.3 ms | 32.4 ms | 27.2 ms | 1.3 ms |
| WebSocket, 1 client, CoreML | 82.7 | 12.0 ms | 10.3 ms | 7.3 ms | 1.4 ms |
| WebSocket, 4 clients, CPU, `max_concurrent=1` | 8.2 each (32.6 total) | 116.5 ms | 114.4 ms | 26.6 ms | 1.4 ms |
| HTTP multipart, sequential, CPU | – | 35.1 ms | 34.0 ms | – | – |
| HTTP multipart, sequential, CoreML | – | 11.1 ms | 10.1 ms | – | – |

Other measurements:

- **Server per-frame breakdown (CPU):**
  - decode ≈ 3–5 ms
  - letterbox ≈ 1 ms
  - post-processing < 1 ms
  - tracking and priority ≈ 0.2 ms
- **Memory:**
  - YOLOX-S alone: about 290 MB peak RSS on CPU, 362 MB with CoreML.
  - The full backend process: about 780 MB RSS. Most of that is TensorFlow,
    loaded by the existing fall-detection model.
- **CPU:** a single CPU stream used about 580% of the cores (ONNX Runtime
  spreads one inference across cores). Set `WAYPOINT_VISION_THREADS` to cap it.
- **Detection confidence:** mean confidence of kept detections was 0.71
  (YOLOX-S) on the sample images.
- **Not measured here:** the iPhone's Wi-Fi network latency and its
  `takePictureAsync` time. Both depend on the phone and the network.
  - The dev view shows them live: results per second, round trip, model
    time, server time, and network time (round trip minus server).
  - On typical home Wi-Fi, expect the camera capture (not the backend) to
    limit the rate to about 3–6 FPS.

Reproduce:

```bash
cd backend
python scripts/benchmark_vision.py models
uvicorn main:app --port 8000 &   # in another terminal
python scripts/benchmark_vision.py api --url http://127.0.0.1:8000
```

## 8. Tests

The backend tests are in `backend/tests/test_vision.py` (49 tests). They
cover:

- decoding, EXIF rotation, and size limits
- letterbox maths
- grid decoding
- confidence filtering, NMS, and class-aware NMS
- mapping boxes back to the original image
- prioritisation scenarios
- tracker identity, low-score association, approach detection, and session
  isolation
- back-pressure and timeouts
- stale frames
- real inference on COCO images (people, chairs, a crowd)
- concurrent frames
- HTTP validation
- the WebSocket protocol (text and binary frames, errors, latest-frame-wins,
  per-connection isolation)

Real-model tests skip, with a hint, when the model is missing. CI downloads it.

Mobile tests are in `apps/mobile/src/obstacles/__tests__/` (29 tests):

- announcer cooldowns, urgency, verbosity, and blocked paths
- stream client pacing, adaptive rate, staleness, latency split, timeouts,
  and reconnect backoff
- the obstruction monitor

Run them:

```bash
cd backend && python scripts/download_vision_models.py --samples && pytest -q
cd apps/mobile && npm test && npm run typecheck
```

## 9. Known limitations

- **No stairs, curbs, poles, walls, doors or drop-offs.** COCO does not have
  them. These are among the most important hazards for this app, and
  today's system will not warn about them. The app's disclaimer says so.
  Closing the gap needs one of:
  - a detector fine-tuned on stairs, curbs and poles. YOLOX training is
    Apache-2.0; check each dataset's license.
  - a walkable-surface segmentation model (below).
- **Proximity is a guess** from where a box sits and how big it is. A large
  far object and a small near one can look alike. Calibrated distance needs
  depth estimation plus validation.
- The corridor assumes the phone is held upright and pointing forward. A
  tilted or pocketed phone gives meaningless positions.
- `approaching` cannot separate the user's own motion from the object's.
- `takePictureAsync` is a photo API. It is slower than a video frame
  processor and limits the frame rate to roughly 3–6 FPS on the phone.
  `react-native-vision-camera` frame processors would be faster, but they
  need a development build instead of Expo Go.
- The backend does not authenticate clients. CORS is open, as before. Add
  auth before exposing it beyond a trusted LAN.
- Accuracy has only been checked on COCO images. Field testing with real
  walking footage is still needed.

## 10. Next steps: segmentation and depth

Both plug in through `backend/vision/analyzers.py`. Implement `analyze()`,
register it in `REGISTRY`, and enable it with `WAYPOINT_VISION_ANALYZERS=depth`.
Depth results feed `relative_depth`, which already overrides the box-based
proximity.

**Depth (monocular, relative).**

| Model | License | Notes |
|---|---|---|
| Depth Anything V2 Small | Apache-2.0 | Small only. Base, Large and Giant are CC-BY-NC-4.0. ~25 M params. Community ONNX exports exist, or export from PyTorch. Outputs relative inverse depth |
| MiDaS v2.1 Small | MIT | Official ONNX release. Older and less accurate, but simple |

Report depth only as relative ("nearest in view") unless it has been
calibrated against measured distances.

**Walkable-surface segmentation.** For sidewalk, road, curb and stairs,
licensing is the hard part:

- **SegFormer:** NVIDIA's non-commercial license. Avoid.
- **Models trained on Mapillary Vistas** (which has curb classes): the
  dataset is CC BY-NC-SA. Avoid.
- **Cityscapes-trained models,** e.g. PP-LiteSeg (Apache-2.0 code), which
  has road and sidewalk classes: the dataset terms restrict commercial use.
  Clear this before shipping.
- The commercially clean route is to fine-tune a light Apache or MIT
  segmenter on permissively licensed or self-collected data.

**Tracking.** The current tracker uses ByteTrack's two-stage association
without its Kalman filter. If tracking proves unstable in field tests, the
reference ByteTrack implementation is MIT-licensed and can replace
`tracking.py` without changing the API.

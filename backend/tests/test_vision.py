"""Obstacle detection tests. Run from backend/:  pytest -q tests/test_vision.py

Tests marked "model" need the real ONNX model and sample images:
    python scripts/download_vision_models.py --samples
They are skipped (with that hint) when the files are missing.
"""

import asyncio
import base64
import io
import json
import struct
import sys
import threading
import time
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from vision import detector as det  # noqa: E402
from vision.classes import COCO_CLASSES  # noqa: E402
from vision.config import CorridorConfig, VisionConfig  # noqa: E402
from vision.detector import Detection  # noqa: E402
from vision.engine import VisionBusy, VisionEngine, VisionTimeout  # noqa: E402
from vision.image_io import ImageDecodeError, decode_base64, decode_image  # noqa: E402
from vision.priority import assess, assess_path, horizontal_position  # noqa: E402
from vision.session import SessionStore  # noqa: E402
from vision.tracking import Tracker, TrackInfo  # noqa: E402

BACKEND = Path(__file__).resolve().parent.parent
MODEL = BACKEND / "models" / "vision" / "yolox_s.onnx"
SAMPLES = BACKEND / "models" / "vision" / "samples"
LIVING_ROOM = SAMPLES / "coco_000000000139.jpg"  # people, chairs, table, tv
GROUP = SAMPLES / "coco_000000001000.jpg"  # many people

needs_model = pytest.mark.skipif(
    not (MODEL.exists() and LIVING_ROOM.exists() and GROUP.exists()),
    reason="run: python scripts/download_vision_models.py --samples",
)

DECODE = dict(max_bytes=2 * 1024 * 1024, max_pixels=4096 * 4096, max_side=1280)
CORRIDOR = CorridorConfig()


def jpeg_bytes(width=320, height=240, color=(200, 30, 30), exif_orientation=None) -> bytes:
    image = Image.new("RGB", (width, height), color)
    buf = io.BytesIO()
    if exif_orientation:
        exif = Image.Exif()
        exif[0x0112] = exif_orientation
        image.save(buf, format="JPEG", exif=exif.tobytes())
    else:
        image.save(buf, format="JPEG")
    return buf.getvalue()


def make_det(cls="person", score=0.9, x=0.4, y=0.3, w=0.2, h=0.6) -> Detection:
    return Detection(class_id=COCO_CLASSES.index(cls), class_name=cls, score=score,
                     x=x, y=y, width=w, height=h)


NO_TRACK = TrackInfo(track_id=0, confirmed=False, age_s=0.0, approaching=False, growth_rate=0.0)


# ---- image decoding ---------------------------------------------------------


def test_decode_jpeg_returns_rgb_array():
    image = decode_image(jpeg_bytes(320, 240, (200, 30, 30)), **DECODE)
    assert image.shape == (240, 320, 3) and image.dtype == np.uint8
    r, g, b = image[120, 160]
    assert r > 150 and g < 80 and b < 80  # channel order is RGB


def test_decode_png():
    buf = io.BytesIO()
    Image.new("RGB", (64, 48), (0, 255, 0)).save(buf, format="PNG")
    assert decode_image(buf.getvalue(), **DECODE).shape == (48, 64, 3)


def test_decode_applies_exif_rotation():
    # Orientation 6 = rotate 90 degrees: a landscape file is shown portrait.
    image = decode_image(jpeg_bytes(320, 240, exif_orientation=6), **DECODE)
    assert image.shape[:2] == (320, 240)


def test_decode_downscales_large_images():
    image = decode_image(jpeg_bytes(3000, 2000), **DECODE)
    assert max(image.shape[:2]) <= 1280


@pytest.mark.parametrize("data,message", [
    (b"", "Empty"),
    (b"not an image at all", "decode"),
    (jpeg_bytes()[:200], "decode"),
])
def test_decode_rejects_bad_bytes(data, message):
    with pytest.raises(ImageDecodeError, match=message):
        decode_image(data, **DECODE)


def test_decode_rejects_oversized_and_tiny():
    with pytest.raises(ImageDecodeError, match="too large"):
        decode_image(jpeg_bytes(), max_bytes=100, max_pixels=10**8, max_side=1280)
    with pytest.raises(ImageDecodeError, match="too small"):
        decode_image(jpeg_bytes(8, 8), **DECODE)
    with pytest.raises(ImageDecodeError, match="dimensions"):
        decode_image(jpeg_bytes(400, 400), max_bytes=10**7, max_pixels=1000, max_side=1280)


def test_decode_rejects_unsupported_format():
    buf = io.BytesIO()
    Image.new("RGB", (32, 32)).save(buf, format="BMP")
    with pytest.raises(ImageDecodeError, match="Unsupported"):
        decode_image(buf.getvalue(), **DECODE)


def test_base64_decoding():
    raw = jpeg_bytes()
    assert decode_base64(base64.b64encode(raw).decode(), 10**7) == raw
    assert decode_base64("data:image/jpeg;base64," + base64.b64encode(raw).decode(), 10**7) == raw
    with pytest.raises(ImageDecodeError):
        decode_base64("!!!not base64!!!", 10**7)
    with pytest.raises(ImageDecodeError, match="too large"):
        decode_base64("A" * 1000, 100)


# ---- preprocessing ----------------------------------------------------------


def test_letterbox_keeps_aspect_and_pads_bottom_right():
    image = np.zeros((240, 320, 3), dtype=np.uint8)
    image[..., 0] = 255  # pure red in RGB
    prep = det.letterbox(image, (640, 640))
    assert prep.tensor.shape == (1, 3, 640, 640) and prep.tensor.dtype == np.float32
    assert prep.ratio == pytest.approx(2.0)
    # Model expects BGR, 0..255, no normalisation: red is channel 2.
    assert prep.tensor[0, 2, 10, 10] == 255 and prep.tensor[0, 0, 10, 10] == 0
    # Below the resized 480 rows is padding with value 114.
    assert np.all(prep.tensor[0, :, 500, 10] == 114)
    assert (prep.orig_width, prep.orig_height) == (320, 240)


# ---- output decoding, filtering, NMS ----------------------------------------


def synthetic_output(input_hw, entries):
    """Raw YOLOX head output with chosen anchors set. entries: (anchor, cls, obj, cls_p, raw_wh)."""
    grids, _ = det._grids(input_hw)
    raw = np.zeros((grids.shape[0], 85), dtype=np.float32)
    raw[:, 2:4] = -5.0
    for anchor, cls, obj, cls_p, raw_wh in entries:
        raw[anchor, 0:2] = 0.5
        raw[anchor, 2:4] = raw_wh
        raw[anchor, 4] = obj
        raw[anchor, 5 + cls] = cls_p
    return raw


def test_decode_outputs_applies_grid_and_stride():
    hw = (416, 416)
    raw = synthetic_output(hw, [(0, 0, 0.9, 0.9, (0.0, 0.0))])
    raw[1, 0:2] = 0.5  # second anchor on stride 8 = grid (1, 0)
    out = det.decode_outputs(raw, hw)
    assert out[0, 0:2].tolist() == pytest.approx([4.0, 4.0])  # (0 + .5) * 8
    assert out[0, 2:4].tolist() == pytest.approx([8.0, 8.0])  # exp(0) * 8
    assert out[1, 0] == pytest.approx(12.0)  # (1 + .5) * 8
    # First stride-16 anchor comes after the 52*52 stride-8 anchors.
    first16 = (416 // 8) ** 2
    raw[first16, 0:2] = 0.0
    assert det.decode_outputs(raw, hw)[first16, 0:2].tolist() == pytest.approx([0.0, 0.0])
    with pytest.raises(ValueError):
        det.decode_outputs(raw[:10], hw)


def test_decode_candidates_matches_full_decode():
    hw = (416, 416)
    raw = synthetic_output(hw, [(5, 0, 0.9, 0.9, (1.0, 1.0)), (900, 2, 0.2, 0.9, (1.0, 1.0))])
    full = det.decode_outputs(raw, hw)
    subset = det.decode_candidates(raw, hw, 0.5)
    assert subset.shape[0] == 1 and np.allclose(subset[0], full[5])


def test_nms_suppresses_overlaps_and_keeps_best():
    boxes = np.array([[0, 0, 10, 10], [1, 1, 11, 11], [50, 50, 60, 60]], dtype=np.float32)
    scores = np.array([0.8, 0.9, 0.7], dtype=np.float32)
    assert det.nms(boxes, scores, 0.5).tolist() == [1, 2]
    assert det.nms(np.empty((0, 4)), np.empty(0), 0.5).size == 0


def test_multiclass_nms_keeps_overlapping_boxes_of_different_classes():
    boxes = np.array([[0, 0, 10, 10], [1, 1, 11, 11]], dtype=np.float32)
    scores = np.array([0.9, 0.8], dtype=np.float32)
    assert sorted(det.multiclass_nms(boxes, scores, np.array([0, 56]), 0.5).tolist()) == [0, 1]
    assert det.multiclass_nms(boxes, scores, np.array([0, 0]), 0.5).tolist() == [0]


def test_postprocess_filters_by_confidence_and_maps_to_normalised_coords():
    hw = (640, 640)
    grids, strides = det._grids(hw)
    # Anchor on the stride-32 grid near the centre of the model input.
    s32_start = (640 // 8) ** 2 + (640 // 16) ** 2
    anchor = s32_start + 5 * 20 + 7  # grid x=7, y=5
    raw = synthetic_output(hw, [
        (anchor, COCO_CLASSES.index("chair"), 0.95, 0.9, (np.log(2.0), np.log(3.0))),
        (100, 0, 0.3, 0.5, (0.0, 0.0)),  # score 0.15: filtered out
    ])
    image = np.zeros((480, 640, 3), dtype=np.uint8)  # ratio 1.0, padded below
    prep = det.letterbox(image, hw)
    found = det.postprocess(det.decode_outputs(raw, hw), prep,
                            score_threshold=0.35, nms_threshold=0.45, max_detections=10)
    assert len(found) == 1
    d = found[0]
    assert d.class_name == "chair" and d.score == pytest.approx(0.855, abs=1e-3)
    cx, cy, w, h = (7.5 * 32), (5.5 * 32), 64.0, 96.0
    assert d.x == pytest.approx((cx - w / 2) / 640)
    assert d.y == pytest.approx((cy - h / 2) / 480)
    assert d.width == pytest.approx(w / 640)
    assert d.height == pytest.approx(h / 480)


def test_postprocess_clips_boxes_to_image():
    hw = (416, 416)
    raw = synthetic_output(hw, [(0, 0, 0.99, 0.99, (np.log(8.0), np.log(8.0)))])
    prep = det.letterbox(np.zeros((416, 416, 3), dtype=np.uint8), hw)
    [d] = det.postprocess(det.decode_outputs(raw, hw), prep,
                          score_threshold=0.3, nms_threshold=0.45, max_detections=10)
    assert d.x == 0 and d.y == 0 and 0 < d.width <= 1 and 0 < d.height <= 1


# ---- prioritisation ---------------------------------------------------------


def test_horizontal_positions():
    assert horizontal_position(0.5) == "center"
    assert horizontal_position(0.3) == "slightly_left"
    assert horizontal_position(0.75) == "slightly_right"
    assert horizontal_position(0.05) == "left"
    assert horizontal_position(0.95) == "right"


def test_person_directly_ahead_and_close_is_high_priority():
    o = assess(make_det("person", 0.9, x=0.4, y=0.2, w=0.2, h=0.75), NO_TRACK, CORRIDOR)
    assert (o.position, o.in_path, o.proximity, o.priority) == ("center", True, "near", "high")


def test_chair_directly_ahead_is_high_priority():
    o = assess(make_det("chair", 0.85, x=0.38, y=0.45, w=0.25, h=0.4), NO_TRACK, CORRIDOR)
    assert o.in_path and o.priority == "high"


def test_chair_far_to_the_left_is_low_priority():
    o = assess(make_det("chair", 0.9, x=0.0, y=0.5, w=0.12, h=0.25), NO_TRACK, CORRIDOR)
    assert o.position == "left" and not o.in_path and o.priority == "low"


def test_distant_object_in_path_is_not_high_priority():
    o = assess(make_det("chair", 0.9, x=0.47, y=0.3, w=0.05, h=0.08), NO_TRACK, CORRIDOR)
    assert o.in_path and o.proximity == "far" and o.priority == "low"


def test_unknown_class_never_alarms():
    o = assess(make_det("laptop", 0.95, x=0.3, y=0.3, w=0.4, h=0.7), NO_TRACK, CORRIDOR)
    assert o.category == "other" and o.priority != "high"


def test_approaching_object_is_promoted():
    det_mid = make_det("person", 0.9, x=0.42, y=0.35, w=0.12, h=0.35)
    still = assess(det_mid, NO_TRACK, CORRIDOR)
    moving = assess(det_mid, TrackInfo(3, True, 2.0, True, 0.5), CORRIDOR)
    assert moving.priority_score > still.priority_score


def test_relative_depth_overrides_box_heuristic():
    small_box = make_det("chair", 0.9, x=0.45, y=0.3, w=0.08, h=0.1)
    assert assess(small_box, NO_TRACK, CORRIDOR, relative_depth=0.1).proximity == "near"


def test_path_blocked_by_near_obstacle():
    obstacles = [assess(make_det("chair", 0.9, x=0.25, y=0.4, w=0.5, h=0.55), NO_TRACK, CORRIDOR)]
    path = assess_path(obstacles, CORRIDOR)
    assert path.status == "blocked" and path.corridor_coverage == pytest.approx(1.0)


def test_path_clear_when_objects_are_off_to_the_side():
    obstacles = [assess(make_det("chair", 0.9, x=0.0, y=0.5, w=0.15, h=0.3), NO_TRACK, CORRIDOR),
                 assess(make_det("person", 0.9, x=0.88, y=0.2, w=0.1, h=0.6), NO_TRACK, CORRIDOR)]
    assert assess_path(obstacles, CORRIDOR).status == "clear"


# ---- tracking ---------------------------------------------------------------


def test_tracker_keeps_identity_across_frames():
    tracker = Tracker()
    a = tracker.update([make_det("person", 0.9, x=0.40)], now=0.0)[0]
    b = tracker.update([make_det("person", 0.9, x=0.42)], now=0.2)[0]
    assert a.track_id == b.track_id and not a.confirmed and b.confirmed


def test_tracker_low_score_second_pass_keeps_identity():
    tracker = Tracker()
    first = tracker.update([make_det("person", 0.9)], now=0.0)[0]
    # Partly occluded: below the high threshold, still matched to the track.
    second = tracker.update([make_det("person", 0.38, x=0.41)], now=0.2)[0]
    assert second.track_id == first.track_id


def test_tracker_does_not_start_tracks_from_low_scores():
    assert Tracker().update([make_det("person", 0.38)], now=0.0)[0].track_id == 0


def test_tracker_separates_classes_and_expires_tracks():
    tracker = Tracker()
    p, c = tracker.update([make_det("person"), make_det("chair")], now=0.0)
    assert p.track_id != c.track_id
    later = tracker.update([make_det("person")], now=5.0)[0]
    assert later.track_id not in (p.track_id, c.track_id)


def test_tracker_detects_approach():
    tracker = Tracker()
    info = None
    for i in range(8):
        size = 0.1 + 0.04 * i
        info = tracker.update([make_det("person", 0.9, x=0.5 - size / 2, y=0.9 - size * 2,
                                        w=size, h=size * 2)], now=i * 0.2)[0]
    assert info.approaching and info.growth_rate > 0


def test_tracker_static_object_is_not_approaching():
    tracker = Tracker()
    for i in range(8):
        info = tracker.update([make_det("chair", 0.9)], now=i * 0.2)[0]
    assert not info.approaching


def test_sessions_do_not_share_tracking_state():
    store = SessionStore(max_sessions=10, ttl_s=60)
    a, b = store.get("session-aaaa"), store.get("session-bbbb")
    ta = a.tracker.update([make_det("person")], now=0.0)[0]
    a.tracker.update([make_det("person")], now=0.2)
    tb = b.tracker.update([make_det("person")], now=0.2)[0]
    assert ta.track_id == 1 and tb.track_id == 1  # independent id spaces
    assert len(a.tracker.tracks) == 1 and len(b.tracker.tracks) == 1
    assert not tb.confirmed  # b's first sighting, regardless of a's history


def test_session_store_is_bounded():
    store = SessionStore(max_sessions=2, ttl_s=60)
    for sid in ("session-1111", "session-2222", "session-3333"):
        store.get(sid)
    assert len(store) == 2


# ---- engine with a fake detector (load control) -----------------------------


class SlowDetector:
    input_hw = (416, 416)
    providers = ["CPUExecutionProvider"]

    def __init__(self, delay=0.2):
        self.delay = delay
        self.running = 0
        self.max_running = 0
        self.lock = threading.Lock()

    def detect(self, image):
        with self.lock:
            self.running += 1
            self.max_running = max(self.max_running, self.running)
        time.sleep(self.delay)
        with self.lock:
            self.running -= 1
        return [make_det("person")], {"preprocess_ms": 0.0, "inference_ms": self.delay * 1000,
                                      "postprocess_ms": 0.0}


def test_engine_limits_concurrency_and_rejects_overload():
    slow = SlowDetector(0.2)
    engine = VisionEngine(VisionConfig(max_concurrent=1, max_queue=1, timeout_s=5), slow)
    frame = jpeg_bytes()

    async def run():
        return await asyncio.gather(*(engine.process_frame(frame) for _ in range(4)),
                                    return_exceptions=True)

    results = asyncio.run(run())
    ok = [r for r in results if isinstance(r, dict)]
    busy = [r for r in results if isinstance(r, VisionBusy)]
    assert len(ok) == 2 and len(busy) == 2
    assert slow.max_running == 1
    assert engine.in_flight == 0
    engine.shutdown()


def test_engine_timeout_does_not_leak_capacity():
    slow = SlowDetector(0.3)
    engine = VisionEngine(VisionConfig(max_concurrent=1, max_queue=1, timeout_s=0.05), slow)
    with pytest.raises(VisionTimeout):
        asyncio.run(engine.process_frame(jpeg_bytes()))
    time.sleep(0.4)  # the worker finishes in the background
    assert engine.in_flight == 0
    engine.shutdown()


def test_engine_marks_out_of_order_frames_stale():
    engine = VisionEngine(VisionConfig(), SlowDetector(0.0))
    session = engine.sessions.get("session-stale")

    async def run():
        new = await engine.process_frame(jpeg_bytes(), frame_id=2, client_timestamp_ms=2000,
                                         session=session)
        old = await engine.process_frame(jpeg_bytes(), frame_id=1, client_timestamp_ms=1000,
                                         session=session)
        return new, old

    new, old = asyncio.run(run())
    assert not new["stale"] and old["stale"]
    assert old["detections"][0]["track_id"] is None
    engine.shutdown()


# ---- real model --------------------------------------------------------------


@pytest.fixture(scope="module")
def real_engine():
    if not MODEL.exists():
        pytest.skip("run: python scripts/download_vision_models.py --samples")
    engine = VisionEngine.load(VisionConfig(model_path=MODEL, max_queue=16))
    yield engine
    engine.shutdown()


@needs_model
def test_model_loads_with_expected_io(real_engine):
    assert real_engine.detector.input_hw == (640, 640)
    assert "CPUExecutionProvider" in real_engine.detector.providers


@needs_model
def test_real_inference_finds_people_and_chairs(real_engine):
    image = decode_image(LIVING_ROOM.read_bytes(), **DECODE)
    detections, timings = real_engine.detector.detect(image)
    names = [d.class_name for d in detections]
    assert "person" in names and names.count("chair") >= 2
    for d in detections:
        assert d.score >= 0.35
        assert 0 <= d.x <= 1 and 0 <= d.y <= 1
        assert d.x + d.width <= 1.0001 and d.y + d.height <= 1.0001
    assert timings["inference_ms"] > 0


@needs_model
def test_real_inference_counts_a_crowd(real_engine):
    detections, _ = real_engine.detector.detect(decode_image(GROUP.read_bytes(), **DECODE))
    people = [d for d in detections if d.class_name == "person"]
    assert len(people) >= 5 and max(d.score for d in people) > 0.85


@needs_model
def test_real_engine_handles_concurrent_frames(real_engine):
    data = LIVING_ROOM.read_bytes()

    async def run():
        return await asyncio.gather(*(real_engine.process_frame(data, frame_id=i) for i in range(6)))

    results = asyncio.run(run())
    assert [r["frame_id"] for r in results] == list(range(6))
    assert all(len(r["detections"]) > 0 for r in results)


# ---- HTTP and WebSocket API --------------------------------------------------


@pytest.fixture()
def api(monkeypatch):
    if not MODEL.exists():
        pytest.skip("run: python scripts/download_vision_models.py --samples")
    monkeypatch.setenv("WAYPOINT_VISION_MODEL_PATH", str(MODEL))
    from main import app
    with TestClient(app) as client:
        yield client


def test_status_and_detect_when_vision_disabled(monkeypatch):
    monkeypatch.setenv("WAYPOINT_VISION_ENABLED", "0")
    from main import app
    with TestClient(app) as client:
        assert client.get("/api/v1/vision/status").json()["enabled"] is False
        r = client.post("/api/v1/vision/detect", files={"image": ("a.jpg", jpeg_bytes(), "image/jpeg")})
        assert r.status_code == 503
        with client.websocket_connect("/api/v1/vision/stream") as ws:
            assert ws.receive_json()["code"] == "unavailable"


@needs_model
def test_http_detect_returns_structured_result(api):
    r = api.post("/api/v1/vision/detect",
                 files={"image": ("room.jpg", LIVING_ROOM.read_bytes(), "image/jpeg")},
                 data={"frame_id": "7", "timestamp_ms": "1234.5"})
    assert r.status_code == 200
    body = r.json()
    assert body["frame_id"] == 7 and body["client_timestamp_ms"] == 1234.5
    assert body["image"] == {"width": 640, "height": 426}
    first = body["detections"][0]
    assert set(first) >= {"class_name", "confidence", "bounding_box", "position", "priority",
                          "in_path", "proximity", "track_id"}
    assert set(first["bounding_box"]) == {"x", "y", "width", "height"}
    scores = [d["priority_score"] for d in body["detections"]]
    assert scores == sorted(scores, reverse=True)
    assert body["path"]["status"] in {"clear", "caution", "blocked"}
    assert body["path"]["safe_direction"] is None
    assert body["timings"]["inference_ms"] > 0


@needs_model
def test_http_detect_rejects_invalid_input(api):
    r = api.post("/api/v1/vision/detect", files={"image": ("x.jpg", b"garbage", "image/jpeg")})
    assert r.status_code == 400
    big = b"\xff" * (2 * 1024 * 1024 + 10)
    r = api.post("/api/v1/vision/detect", files={"image": ("x.jpg", big, "image/jpeg")})
    assert r.status_code == 413
    r = api.post("/api/v1/vision/detect", files={"image": ("x.jpg", jpeg_bytes(), "image/jpeg")},
                 data={"session_id": "../../etc"})
    assert r.status_code == 422


@needs_model
def test_http_session_id_enables_tracking(api):
    ids = []
    for i in range(2):
        r = api.post("/api/v1/vision/detect",
                     files={"image": ("room.jpg", LIVING_ROOM.read_bytes(), "image/jpeg")},
                     data={"frame_id": str(i), "timestamp_ms": str(1000 + i), "session_id": "http-session-1"})
        ids.append({d["track_id"] for d in r.json()["detections"] if d["track_id"]})
    assert ids[0] and ids[0] == ids[1]


@needs_model
def test_websocket_stream_protocol(api):
    b64 = base64.b64encode(LIVING_ROOM.read_bytes()).decode()
    with api.websocket_connect("/api/v1/vision/stream") as ws:
        ready = ws.receive_json()
        assert ready["type"] == "ready" and ready["model"] == "yolox_s"

        ws.send_json({"type": "ping", "t": 1})
        assert ws.receive_json()["type"] == "pong"

        ws.send_json({"type": "frame", "frame_id": 1, "timestamp_ms": 1000, "image_b64": b64})
        first = ws.receive_json()
        assert first["type"] == "detections" and first["frame_id"] == 1
        assert first["session_id"] == ready["session_id"]

        # Binary framing: 4-byte header length, JSON header, raw JPEG.
        header = json.dumps({"frame_id": 2, "timestamp_ms": 1100}).encode()
        ws.send_bytes(struct.pack(">I", len(header)) + header + LIVING_ROOM.read_bytes())
        second = ws.receive_json()
        assert second["frame_id"] == 2
        # Same objects, same session: same track ids, now confirmed.
        assert {d["track_id"] for d in first["detections"]} == {d["track_id"] for d in second["detections"]}
        assert any(d["confirmed"] for d in second["detections"])

        ws.send_json({"type": "frame", "frame_id": 3, "image_b64": "%%%"})
        assert ws.receive_json()["code"] == "bad_message"
        ws.send_json({"type": "frame", "frame_id": 4, "image_b64": base64.b64encode(b"junk").decode()})
        err = ws.receive_json()
        assert err["type"] == "error" and err["frame_id"] == 4 and err["code"] == "bad_image"
        ws.send_text("not json")
        assert ws.receive_json()["code"] == "bad_message"
        ws.send_json({"type": "reset"})
        assert ws.receive_json()["type"] == "reset_ok"


@needs_model
def test_websocket_latest_frame_wins(api):
    b64 = base64.b64encode(GROUP.read_bytes()).decode()
    with api.websocket_connect("/api/v1/vision/stream") as ws:
        ws.receive_json()
        for i in range(1, 6):
            ws.send_json({"type": "frame", "frame_id": i, "timestamp_ms": 1000 + i, "image_b64": b64})
        answered: dict[int, str] = {}
        while 5 not in answered:
            msg = ws.receive_json()
            answered[msg["frame_id"]] = msg["type"]
        # Every frame got exactly one answer, some were skipped as superseded,
        # and the newest frame was processed.
        assert set(answered) == {1, 2, 3, 4, 5}
        assert answered[5] == "detections"
        assert "dropped" in answered.values()


@needs_model
def test_websocket_sessions_are_isolated(api):
    b64 = base64.b64encode(LIVING_ROOM.read_bytes()).decode()
    with api.websocket_connect("/api/v1/vision/stream") as a, \
         api.websocket_connect("/api/v1/vision/stream") as b:
        sa, sb = a.receive_json()["session_id"], b.receive_json()["session_id"]
        assert sa != sb
        for i in range(3):
            a.send_json({"type": "frame", "frame_id": i, "timestamp_ms": 1000 + i, "image_b64": b64})
            a.receive_json()
        b.send_json({"type": "frame", "frame_id": 0, "timestamp_ms": 1000, "image_b64": b64})
        first_b = b.receive_json()
        assert not any(d["confirmed"] for d in first_b["detections"])

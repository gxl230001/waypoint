"""Runs the vision pipeline without blocking the FastAPI event loop.

    decode -> detect (ONNX) -> analyzers   in a worker thread (CPU heavy)
    track -> prioritise -> build response  on the event loop (sub-millisecond)

Load control:
  - A fixed thread pool of max_concurrent workers runs model inference, so a
    burst of frames can never start more ONNX runs than the machine handles.
  - At most max_concurrent + max_queue frames may be admitted at once. Beyond
    that, submit() raises VisionBusy immediately instead of queueing frames
    that will be stale by the time they run.
  - A frame that waited in the queue longer than the timeout is skipped
    without running inference.
  - The admitted count is released when the worker actually finishes, not
    when the caller times out, so timeouts cannot cause pile-ups.
"""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field


from .analyzers import AnalyzerOutput, FrameAnalyzer, build_analyzers
from .config import VisionConfig
from .detector import Detection, YoloxDetector
from .image_io import decode_image
from .priority import AssessedObstacle, assess, assess_path
from .session import SessionStore, VisionSession
from .tracking import TrackInfo

logger = logging.getLogger("uvicorn.error")


class VisionBusy(RuntimeError):
    """Too many frames in flight. The client should send its next frame later."""


class VisionTimeout(RuntimeError):
    pass


@dataclass
class FrameWork:
    detections: list[Detection]
    width: int
    height: int
    analysis: AnalyzerOutput
    timings: dict[str, float]


@dataclass
class EngineStats:
    frames: int = 0
    rejected_busy: int = 0
    timeouts: int = 0
    errors: int = 0
    inference_ms_total: float = 0.0
    server_ms_total: float = 0.0
    lock: threading.Lock = field(default_factory=threading.Lock)

    def snapshot(self) -> dict:
        n = max(self.frames, 1)
        return {
            "frames": self.frames,
            "rejected_busy": self.rejected_busy,
            "timeouts": self.timeouts,
            "errors": self.errors,
            "avg_inference_ms": round(self.inference_ms_total / n, 2) if self.frames else None,
            "avg_server_ms": round(self.server_ms_total / n, 2) if self.frames else None,
        }


def _epoch_ms() -> float:
    return time.time() * 1000.0


class VisionEngine:
    def __init__(self, config: VisionConfig, detector: YoloxDetector,
                 analyzers: list[FrameAnalyzer] | None = None) -> None:
        self.config = config
        self.detector = detector
        self.analyzers = analyzers or []
        self.sessions = SessionStore(config.max_sessions, config.session_ttl_s)
        self.stats = EngineStats()
        self._executor = ThreadPoolExecutor(
            max_workers=config.max_concurrent, thread_name_prefix="vision"
        )
        self._admitted = 0
        self._admit_lock = threading.Lock()

    @classmethod
    def load(cls, config: VisionConfig) -> "VisionEngine":
        if not config.model_path.exists():
            raise FileNotFoundError(
                f"Vision model not found at {config.model_path}. "
                "Run: python scripts/download_vision_models.py"
            )
        started = time.perf_counter()
        detector = YoloxDetector(
            str(config.model_path),
            providers=config.providers,
            intra_op_threads=config.intra_op_threads,
            inter_op_threads=config.inter_op_threads,
            score_threshold=config.score_threshold,
            nms_threshold=config.nms_threshold,
            max_detections=config.max_detections,
        )
        detector.warmup()
        analyzers = build_analyzers(config.analyzers, config)
        logger.info(
            "[vision] loaded %s (%dx%d) on %s in %.0f ms",
            config.model_name, detector.input_hw[1], detector.input_hw[0],
            detector.providers[0], (time.perf_counter() - started) * 1000,
        )
        return cls(config, detector, analyzers)

    def shutdown(self) -> None:
        self._executor.shutdown(wait=False, cancel_futures=True)

    @property
    def in_flight(self) -> int:
        return self._admitted

    def status(self) -> dict:
        return {
            "enabled": True,
            "model": self.config.model_name,
            "model_file": self.config.model_path.name,
            "input_size": {"width": self.detector.input_hw[1], "height": self.detector.input_hw[0]},
            "execution_providers": self.detector.providers,
            "analyzers": [a.name for a in self.analyzers],
            "score_threshold": self.config.score_threshold,
            "max_concurrent": self.config.max_concurrent,
            "max_queue": self.config.max_queue,
            "timeout_s": self.config.timeout_s,
            "active_sessions": len(self.sessions),
            "in_flight": self._admitted,
            "stats": self.stats.snapshot(),
        }

    # ---- worker thread --------------------------------------------------

    def _run(self, image_bytes: bytes, enqueued: float) -> FrameWork:
        waited = time.perf_counter() - enqueued
        if waited > self.config.timeout_s:
            raise VisionTimeout("Frame waited too long in the queue.")
        t0 = time.perf_counter()
        image = decode_image(
            image_bytes,
            max_bytes=self.config.max_image_bytes,
            max_pixels=self.config.max_image_pixels,
            max_side=self.config.decode_max_side,
        )
        t1 = time.perf_counter()
        detections, timings = self.detector.detect(image)
        analysis = AnalyzerOutput()
        t2 = time.perf_counter()
        for analyzer in self.analyzers:
            out = analyzer.analyze(image, detections)
            if out.relative_depths is not None:
                analysis.relative_depths = out.relative_depths
            if out.extra:
                analysis.extra[analyzer.name] = out.extra
        t3 = time.perf_counter()
        timings.update({
            "queue_ms": waited * 1000,
            "decode_ms": (t1 - t0) * 1000,
            "analyzers_ms": (t3 - t2) * 1000,
        })
        h, w = image.shape[:2]
        return FrameWork(detections, w, h, analysis, timings)

    def _release(self, _future) -> None:
        with self._admit_lock:
            self._admitted -= 1

    # ---- event loop -----------------------------------------------------

    async def infer(self, image_bytes: bytes) -> FrameWork:
        """Runs decode + detection in the pool. Raises VisionBusy, VisionTimeout,
        ImageDecodeError."""
        with self._admit_lock:
            if self._admitted >= self.config.max_concurrent + self.config.max_queue:
                self.stats.rejected_busy += 1
                raise VisionBusy("Vision backend is busy.")
            self._admitted += 1
        try:
            future = self._executor.submit(self._run, image_bytes, time.perf_counter())
        except RuntimeError:
            with self._admit_lock:
                self._admitted -= 1
            raise
        future.add_done_callback(self._release)
        try:
            return await asyncio.wait_for(asyncio.wrap_future(future), self.config.timeout_s)
        except asyncio.TimeoutError as error:
            self.stats.timeouts += 1
            raise VisionTimeout("Inference timed out.") from error
        except VisionTimeout:
            self.stats.timeouts += 1
            raise

    async def process_frame(
        self,
        image_bytes: bytes,
        *,
        frame_id: int | None = None,
        client_timestamp_ms: float | None = None,
        session: VisionSession | None = None,
        received_ms: float | None = None,
    ) -> dict:
        received_ms = received_ms if received_ms is not None else _epoch_ms()
        started = time.perf_counter()
        try:
            work = await self.infer(image_bytes)
        except (VisionBusy, VisionTimeout):
            raise
        except Exception:
            self.stats.errors += 1
            raise

        t_track = time.perf_counter()
        now = time.monotonic()
        stale = False
        if session is not None:
            session.frames += 1
            ts = client_timestamp_ms
            if ts is not None and session.last_frame_ts is not None and ts < session.last_frame_ts:
                stale = True  # an older frame finished after a newer one
            if not stale:
                infos = session.tracker.update(work.detections, now)
                if ts is not None:
                    session.last_frame_ts = ts
                session.last_frame_id = frame_id
            else:
                infos = [_untracked() for _ in work.detections]
        else:
            infos = [_untracked() for _ in work.detections]

        depths = work.analysis.relative_depths or [None] * len(work.detections)
        obstacles = [
            assess(d, info, self.config.corridor, depth)
            for d, info, depth in zip(work.detections, infos, depths)
        ]
        obstacles.sort(key=lambda o: -o.priority_score)
        path = assess_path(obstacles, self.config.corridor)

        blocked_for = 0.0
        if session is not None and not stale:
            if path.status == "blocked":
                session.blocked_since = session.blocked_since or now
                blocked_for = now - session.blocked_since
            else:
                session.blocked_since = None
        elif session is not None and session.blocked_since is not None:
            blocked_for = now - session.blocked_since

        tracking_ms = (time.perf_counter() - t_track) * 1000
        server_ms = (time.perf_counter() - started) * 1000
        timings = {k: round(v, 2) for k, v in work.timings.items()}
        timings["tracking_ms"] = round(tracking_ms, 2)
        timings["server_total_ms"] = round(server_ms, 2)

        with self.stats.lock:
            self.stats.frames += 1
            self.stats.inference_ms_total += work.timings["inference_ms"]
            self.stats.server_ms_total += server_ms

        blocking_moving = [o for o in path.blocking if o.category in ("moving", "vehicle")]
        return {
            "type": "detections",
            "frame_id": frame_id,
            "session_id": session.session_id if session else None,
            "client_timestamp_ms": client_timestamp_ms,
            "server_received_ms": round(received_ms, 1),
            "server_sent_ms": round(_epoch_ms(), 1),
            "stale": stale,
            "model": self.config.model_name,
            "image": {"width": work.width, "height": work.height},
            "timings": timings,
            "detections": [_serialize(o) for o in obstacles],
            "path": {
                "status": path.status,
                "corridor_coverage": path.corridor_coverage,
                "blocking_track_ids": [o.track.track_id for o in path.blocking if o.track.track_id],
                "blocking_labels": [o.label for o in path.blocking],
                "blocked_for_s": round(blocked_for, 2),
                "persistent": path.status == "blocked"
                and blocked_for >= self.config.persistent_block_s,
                # A blocking person or bike will likely move; furniture won't.
                "likely_temporary": bool(path.blocking)
                and len(blocking_moving) == len(path.blocking),
                # Detection alone cannot tell where it is safe to walk, so the
                # backend never suggests a direction. See docs (rerouting).
                "safe_direction": None,
            },
            "analysis": work.analysis.extra,
        }


def _untracked() -> TrackInfo:
    return TrackInfo(track_id=0, confirmed=False, age_s=0.0, approaching=False, growth_rate=0.0)


def _serialize(o: AssessedObstacle) -> dict:
    d = o.detection
    return {
        "track_id": o.track.track_id or None,
        "class_name": d.class_name,
        "label": o.label,
        "category": o.category,
        "confidence": round(d.score, 4),
        "bounding_box": {
            "x": round(d.x, 4),
            "y": round(d.y, 4),
            "width": round(d.width, 4),
            "height": round(d.height, 4),
        },
        "position": o.position,
        "horizontal_offset": o.horizontal_offset,
        "in_path": o.in_path,
        "proximity": o.proximity,
        "relative_depth": o.relative_depth,
        "priority": o.priority,
        "priority_score": o.priority_score,
        "confirmed": o.track.confirmed,
        "approaching": o.track.approaching,
        "track_age_s": round(o.track.age_s, 2),
    }


__all__ = ["VisionEngine", "VisionBusy", "VisionTimeout"]

"""Vision settings, read from environment variables once at startup.

Every knob has a safe default so the backend runs with no configuration.
See docs/obstacle_detection.md for what each one does.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

MODELS_DIR = Path(__file__).resolve().parent.parent / "models" / "vision"


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return float(raw)
    except ValueError as error:
        raise ValueError(f"{name} must be a number, got {raw!r}") from error


def _env_int(name: str, default: int) -> int:
    return int(_env_float(name, default))


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _env_list(name: str, default: list[str]) -> list[str]:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return [item.strip() for item in raw.split(",") if item.strip()]


@dataclass(frozen=True)
class CorridorConfig:
    """The part of the image the user is assumed to walk into.

    The phone is held upright and pointed forward, so the walking path is a
    vertical band around the image centre. Objects are judged by how much of
    their box overlaps that band and by how low (closer) the box reaches.
    These are heuristics, not measured distances.
    """

    # Half-width of the walking corridor as a fraction of image width.
    half_width: float = 0.20
    # Boxes whose centre is outside this band are "far left/right".
    side_band: float = 0.38
    # Box bottom edge below this line (0 top .. 1 bottom) is "near".
    near_bottom: float = 0.80
    # Box bottom edge above this line is "far"; ignored unless it is large.
    far_bottom: float = 0.45
    # Box height fraction that counts as "large in frame".
    large_height: float = 0.45
    # Box area fraction that counts as "large in frame".
    large_area: float = 0.18
    # Corridor overlap fraction (of box width) needed to be "in path".
    min_overlap: float = 0.25


@dataclass(frozen=True)
class VisionConfig:
    enabled: bool = True
    model_name: str = "yolox_s"
    model_path: Path = MODELS_DIR / "yolox_s.onnx"
    # Execution providers to try, in order. Unavailable ones are skipped and
    # CPUExecutionProvider is always appended as the fallback.
    providers: list[str] = field(default_factory=lambda: ["CPUExecutionProvider"])
    intra_op_threads: int = 0  # 0 lets ONNX Runtime pick
    inter_op_threads: int = 1
    # How many inferences may run at once across all clients. One keeps a
    # small server responsive; raise it on machines with many cores or a GPU.
    max_concurrent: int = 1
    # Frames waiting beyond this are rejected (HTTP) or dropped (WebSocket).
    max_queue: int = 4
    timeout_s: float = 2.0
    score_threshold: float = 0.35
    nms_threshold: float = 0.45
    max_detections: int = 50
    max_image_bytes: int = 2 * 1024 * 1024
    max_image_pixels: int = 4096 * 4096
    # Frames are downscaled to at most this many pixels on the long side
    # before letterboxing. Larger frames waste decode time.
    decode_max_side: int = 1280
    corridor: CorridorConfig = field(default_factory=CorridorConfig)
    # Seconds a path must stay blocked before it is reported as persistent.
    persistent_block_s: float = 3.0
    # Sessions idle longer than this are dropped (tracker state freed).
    session_ttl_s: float = 120.0
    max_sessions: int = 64
    # Optional post-detection stages, e.g. ["depth"]. See vision/analyzers.py.
    analyzers: list[str] = field(default_factory=list)

    @staticmethod
    def from_env() -> "VisionConfig":
        model_name = os.environ.get("WAYPOINT_VISION_MODEL", "yolox_s").strip()
        model_path = Path(
            os.environ.get("WAYPOINT_VISION_MODEL_PATH", str(MODELS_DIR / f"{model_name}.onnx"))
        )
        corridor = CorridorConfig(
            half_width=_env_float("WAYPOINT_VISION_CORRIDOR_HALF_WIDTH", CorridorConfig.half_width),
            near_bottom=_env_float("WAYPOINT_VISION_NEAR_BOTTOM", CorridorConfig.near_bottom),
            far_bottom=_env_float("WAYPOINT_VISION_FAR_BOTTOM", CorridorConfig.far_bottom),
        )
        return VisionConfig(
            enabled=_env_bool("WAYPOINT_VISION_ENABLED", True),
            model_name=model_name,
            model_path=model_path,
            providers=_env_list("WAYPOINT_VISION_PROVIDERS", ["CPUExecutionProvider"]),
            intra_op_threads=_env_int("WAYPOINT_VISION_THREADS", 0),
            max_concurrent=max(1, _env_int("WAYPOINT_VISION_MAX_CONCURRENT", 1)),
            max_queue=max(1, _env_int("WAYPOINT_VISION_MAX_QUEUE", 4)),
            timeout_s=_env_float("WAYPOINT_VISION_TIMEOUT_S", 2.0),
            score_threshold=_env_float("WAYPOINT_VISION_SCORE_THRESHOLD", 0.35),
            nms_threshold=_env_float("WAYPOINT_VISION_NMS_THRESHOLD", 0.45),
            max_image_bytes=_env_int("WAYPOINT_VISION_MAX_IMAGE_BYTES", 2 * 1024 * 1024),
            corridor=corridor,
            persistent_block_s=_env_float("WAYPOINT_VISION_PERSISTENT_BLOCK_S", 3.0),
            analyzers=_env_list("WAYPOINT_VISION_ANALYZERS", []),
        )

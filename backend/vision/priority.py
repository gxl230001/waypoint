"""Walking-path relevance: where an object is, and how much it matters.

All of this is image-space heuristics. A box low in the frame and large is
probably close, but box size is NOT a distance: a large far wall and a small
near cup can look alike. Responses therefore say "proximity": near/mid/far,
never metres. A depth analyzer, when added, can refine proximity through the
relative_depth field without changing the API.

The camera only sees what is in front of the phone. Objects behind or beside
the user are never in the image, so they are never reported.
"""

from __future__ import annotations

from dataclasses import dataclass

from .classes import category_of, display_name
from .config import CorridorConfig
from .detector import Detection
from .tracking import TrackInfo

PRIORITY_LEVELS = ("low", "medium", "high")

# Base weights by category, used for sorting and the priority level.
CATEGORY_WEIGHT = {"moving": 1.0, "vehicle": 1.0, "obstacle": 0.9, "small": 0.5, "other": 0.3}


@dataclass(frozen=True)
class AssessedObstacle:
    detection: Detection
    track: TrackInfo
    label: str
    category: str
    position: str  # left | slightly_left | center | slightly_right | right
    horizontal_offset: float  # box centre, -0.5 (left edge) .. 0.5 (right edge)
    in_path: bool
    corridor_overlap: float
    proximity: str  # near | mid | far
    priority: str  # low | medium | high
    priority_score: float
    relative_depth: float | None = None


def horizontal_position(center_x: float) -> str:
    offset = center_x - 0.5
    if abs(offset) <= 0.12:
        return "center"
    if abs(offset) <= 0.30:
        return "slightly_left" if offset < 0 else "slightly_right"
    return "left" if offset < 0 else "right"


def corridor_overlap(x: float, width: float, cfg: CorridorConfig) -> float:
    """Fraction of the corridor (or of the box, if narrower) that the box covers."""
    left, right = 0.5 - cfg.half_width, 0.5 + cfg.half_width
    inter = max(0.0, min(x + width, right) - max(x, left))
    return inter / max(min(width, right - left), 1e-6)


def proximity_of(d: Detection, cfg: CorridorConfig, relative_depth: float | None = None) -> str:
    if relative_depth is not None:
        # 0 = nearest in frame, 1 = farthest. Only relative, never metres.
        return "near" if relative_depth < 0.33 else "mid" if relative_depth < 0.66 else "far"
    bottom = d.y + d.height
    area = d.width * d.height
    if bottom >= cfg.near_bottom or d.height >= cfg.large_height or area >= cfg.large_area:
        return "near"
    if bottom < cfg.far_bottom and d.height < cfg.large_height / 2:
        return "far"
    return "mid"


def assess(
    d: Detection, track: TrackInfo, cfg: CorridorConfig, relative_depth: float | None = None
) -> AssessedObstacle:
    category = category_of(d.class_name)
    center_x = d.x + d.width / 2
    position = horizontal_position(center_x)
    overlap = corridor_overlap(d.x, d.width, cfg)
    in_path = overlap >= cfg.min_overlap
    proximity = proximity_of(d, cfg, relative_depth)

    closeness = {"near": 1.0, "mid": 0.6, "far": 0.25}[proximity]
    path_factor = 1.0 if in_path else (0.45 if position.startswith("slightly") else 0.15)
    score = CATEGORY_WEIGHT[category] * closeness * path_factor * (0.5 + 0.5 * d.score)
    if track.approaching:
        score = min(1.0, score * 1.5 + 0.1)

    if score >= 0.55:
        level = "high"
    elif score >= 0.25:
        level = "medium"
    else:
        level = "low"
    # Unknown classes are reported but never alarm on their own.
    if category == "other" and level == "high":
        level = "medium"

    return AssessedObstacle(
        detection=d,
        track=track,
        label=display_name(d.class_name),
        category=category,
        position=position,
        horizontal_offset=round(center_x - 0.5, 4),
        in_path=in_path,
        corridor_overlap=round(overlap, 4),
        proximity=proximity,
        priority=level,
        priority_score=round(score, 4),
        relative_depth=relative_depth,
    )


@dataclass(frozen=True)
class PathAssessment:
    status: str  # clear | caution | blocked
    blocking: list[AssessedObstacle]
    # Share of the corridor's width covered by near, in-path boxes.
    corridor_coverage: float


def assess_path(obstacles: list[AssessedObstacle], cfg: CorridorConfig) -> PathAssessment:
    """Blocked = something near sits in the corridor and covers most of it,
    or several near things together do. Caution = something in the path that
    is not (yet) close."""
    def blocks(o: AssessedObstacle) -> bool:
        if not (o.in_path and o.proximity == "near"):
            return False
        # Unknown classes only block when they fill a big part of the view.
        return o.category != "other" or o.detection.width * o.detection.height >= cfg.large_area * 2

    near_in_path = [o for o in obstacles if blocks(o)]
    left, right = 0.5 - cfg.half_width, 0.5 + cfg.half_width
    spans = sorted(
        (max(o.detection.x, left), min(o.detection.x + o.detection.width, right))
        for o in near_in_path
    )
    covered, cursor = 0.0, left
    for start, end in spans:
        start = max(start, cursor)
        if end > start:
            covered += end - start
            cursor = end
    coverage = covered / (right - left)

    if near_in_path and (coverage >= 0.6 or any(o.priority == "high" for o in near_in_path)):
        status = "blocked"
    elif any(o.in_path and o.priority in ("medium", "high") for o in obstacles):
        status = "caution"
    else:
        status = "clear"
    blocking = sorted(near_in_path, key=lambda o: -o.priority_score) if status == "blocked" else []
    return PathAssessment(status=status, blocking=blocking, corridor_coverage=round(coverage, 4))

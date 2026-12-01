"""Optional extra vision stages that run after object detection.

Depth estimation and walkable-surface segmentation are planned but NOT part
of the MVP (see docs/obstacle_detection.md for the researched candidates).
This module defines the interface they plug into so they can be added one
at a time, each behind its own environment flag, without touching the
router, the tracker, or the mobile app.

An analyzer:
  - is constructed once at startup (load its ONNX session in __init__),
  - runs in the inference worker thread, after detection, on the same frame,
  - returns an AnalyzerOutput. relative_depths (one per detection, 0 = nearest
    in this frame, 1 = farthest) feeds the prioritiser's proximity; extra is
    passed through to the client under "analysis.<name>".

Nothing here fabricates results: with no analyzers registered the pipeline
is detection-only and says so in /api/v1/vision/status.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

import numpy as np

from .detector import Detection


@dataclass
class AnalyzerOutput:
    relative_depths: list[float | None] | None = None
    extra: dict = field(default_factory=dict)


class FrameAnalyzer(Protocol):
    name: str

    def analyze(self, image_rgb: np.ndarray, detections: list[Detection]) -> AnalyzerOutput: ...


# name -> factory(config) -> FrameAnalyzer. Empty until a stage is implemented.
REGISTRY: dict[str, object] = {}


def build_analyzers(names: list[str], config) -> list[FrameAnalyzer]:
    analyzers: list[FrameAnalyzer] = []
    for name in names:
        factory = REGISTRY.get(name)
        if factory is None:
            raise ValueError(
                f"Vision analyzer {name!r} is not implemented. "
                f"Available: {sorted(REGISTRY) or 'none'}."
            )
        analyzers.append(factory(config))  # type: ignore[operator]
    return analyzers

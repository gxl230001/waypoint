"""Per-session multi-object tracking.

A small ByteTrack-style tracker in pure numpy:
  1. Predict where each live track should be now (constant velocity, damped).
  2. Match confident detections to tracks by IoU (same class only).
  3. Match the remaining low-confidence detections to still-unmatched tracks.
     This second pass is ByteTrack's key idea: a person who is partly hidden
     for a frame keeps their identity instead of being re-announced.
  4. Confident detections left over start new tracks.
  5. Tracks unseen for too long are removed.

Full ByteTrack also runs a Kalman filter; at 3-10 FPS from a hand-held phone
a damped velocity model is accurate enough and has no extra dependency.

One Tracker instance belongs to exactly one client session. It is never
shared, so tracking state cannot leak between users.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field

import numpy as np

from .detector import Detection


@dataclass(frozen=True)
class TrackerConfig:
    high_score: float = 0.5
    match_iou: float = 0.3
    low_match_iou: float = 0.4
    # Seconds a track survives without being matched.
    max_unseen_s: float = 1.5
    # Matches needed before a track is "confirmed" (filters one-frame flicker).
    min_hits: int = 2
    # Box area growth over the approach window that counts as "approaching".
    approach_growth: float = 1.25
    approach_window_s: float = 1.0
    history: int = 12


@dataclass
class Track:
    track_id: int
    class_id: int
    class_name: str
    box: np.ndarray  # xyxy normalised
    score: float
    first_seen: float
    last_seen: float
    hits: int = 1
    velocity: np.ndarray = field(default_factory=lambda: np.zeros(4, dtype=np.float32))
    history: deque = field(default_factory=deque)  # (t, area, bottom)

    def predicted(self, now: float) -> np.ndarray:
        dt = min(max(now - self.last_seen, 0.0), 1.0)
        return self.box + self.velocity * dt * 0.7


@dataclass(frozen=True)
class TrackInfo:
    track_id: int
    confirmed: bool
    age_s: float
    approaching: bool
    # Relative growth of the box area per second; >0 means getting bigger.
    growth_rate: float


def _xyxy(d: Detection) -> np.ndarray:
    return np.array([d.x, d.y, d.x + d.width, d.y + d.height], dtype=np.float32)


def iou_matrix(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    if a.size == 0 or b.size == 0:
        return np.zeros((len(a), len(b)), dtype=np.float32)
    x1 = np.maximum(a[:, None, 0], b[None, :, 0])
    y1 = np.maximum(a[:, None, 1], b[None, :, 1])
    x2 = np.minimum(a[:, None, 2], b[None, :, 2])
    y2 = np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    area_a = (a[:, 2] - a[:, 0]) * (a[:, 3] - a[:, 1])
    area_b = (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1])
    return inter / np.maximum(area_a[:, None] + area_b[None, :] - inter, 1e-9)


def _greedy_match(
    iou: np.ndarray, det_idx: list[int], trk_idx: list[int], threshold: float,
    det_cls: np.ndarray, trk_cls: np.ndarray,
) -> tuple[list[tuple[int, int]], list[int], list[int]]:
    """Greedy highest-IoU-first matching. Returns (pairs, unmatched dets, unmatched tracks)."""
    pairs: list[tuple[int, int]] = []
    if not det_idx or not trk_idx:
        return pairs, det_idx, trk_idx
    sub = iou[np.ix_(det_idx, trk_idx)].copy()
    same_class = det_cls[det_idx][:, None] == trk_cls[trk_idx][None, :]
    sub[~same_class] = 0.0
    used_d: set[int] = set()
    used_t: set[int] = set()
    for flat in np.argsort(-sub, axis=None):
        di, ti = np.unravel_index(flat, sub.shape)
        if sub[di, ti] < threshold:
            break
        if di in used_d or ti in used_t:
            continue
        used_d.add(int(di))
        used_t.add(int(ti))
        pairs.append((det_idx[di], trk_idx[ti]))
    return (
        pairs,
        [d for i, d in enumerate(det_idx) if i not in used_d],
        [t for i, t in enumerate(trk_idx) if i not in used_t],
    )


class Tracker:
    def __init__(self, config: TrackerConfig | None = None) -> None:
        self.config = config or TrackerConfig()
        self.tracks: list[Track] = []
        self._next_id = 1
        self.last_time: float | None = None

    def reset(self) -> None:
        self.tracks.clear()
        self.last_time = None

    def update(self, detections: list[Detection], now: float) -> list[TrackInfo]:
        """Assigns a track to every detection (same order as the input)."""
        cfg = self.config
        self.tracks = [t for t in self.tracks if now - t.last_seen <= cfg.max_unseen_s]

        det_boxes = np.array([_xyxy(d) for d in detections], dtype=np.float32).reshape(-1, 4)
        det_scores = np.array([d.score for d in detections], dtype=np.float32)
        det_cls = np.array([d.class_id for d in detections], dtype=np.int64)
        trk_boxes = np.array([t.predicted(now) for t in self.tracks], dtype=np.float32).reshape(-1, 4)
        trk_cls = np.array([t.class_id for t in self.tracks], dtype=np.int64)
        iou = iou_matrix(det_boxes, trk_boxes)

        high = [i for i in range(len(detections)) if det_scores[i] >= cfg.high_score]
        low = [i for i in range(len(detections)) if det_scores[i] < cfg.high_score]
        all_tracks = list(range(len(self.tracks)))

        pairs, unmatched_high, free_tracks = _greedy_match(
            iou, high, all_tracks, cfg.match_iou, det_cls, trk_cls
        )
        low_pairs, _unmatched_low, _ = _greedy_match(
            iou, low, free_tracks, cfg.low_match_iou, det_cls, trk_cls
        )

        assigned: dict[int, Track] = {}
        for det_i, trk_i in pairs + low_pairs:
            track = self.tracks[trk_i]
            box = det_boxes[det_i]
            dt = now - track.last_seen
            if dt > 1e-3:
                # Smooth the velocity so one noisy box does not swing it.
                track.velocity = 0.6 * track.velocity + 0.4 * (box - track.box) / dt
            track.box = box
            track.score = float(det_scores[det_i])
            track.last_seen = now
            track.hits += 1
            assigned[det_i] = track

        for det_i in unmatched_high:
            d = detections[det_i]
            track = Track(
                track_id=self._next_id,
                class_id=d.class_id,
                class_name=d.class_name,
                box=det_boxes[det_i],
                score=d.score,
                first_seen=now,
                last_seen=now,
            )
            self._next_id += 1
            self.tracks.append(track)
            assigned[det_i] = track

        infos: list[TrackInfo] = []
        for i in range(len(detections)):
            track = assigned.get(i)
            if track is None:
                # Low-confidence detection with no track: report it untracked.
                infos.append(TrackInfo(track_id=0, confirmed=False, age_s=0.0,
                                       approaching=False, growth_rate=0.0))
                continue
            box = track.box
            area = float((box[2] - box[0]) * (box[3] - box[1]))
            track.history.append((now, area, float(box[3])))
            while len(track.history) > cfg.history:
                track.history.popleft()
            growth_rate, approaching = self._approach(track, now)
            infos.append(TrackInfo(
                track_id=track.track_id,
                confirmed=track.hits >= cfg.min_hits,
                age_s=now - track.first_seen,
                approaching=approaching,
                growth_rate=growth_rate,
            ))
        self.last_time = now
        return infos

    def _approach(self, track: Track, now: float) -> tuple[float, bool]:
        """Box getting bigger and lower in frame over ~1 s = getting closer.

        This is relative motion: it fires both when a person walks toward the
        user and when the user walks toward a chair. Both deserve a warning.
        """
        cfg = self.config
        old = [h for h in track.history if now - h[0] >= cfg.approach_window_s * 0.5]
        if not old or track.hits < cfg.min_hits:
            return 0.0, False
        t0, area0, bottom0 = old[-1]
        _, area1, bottom1 = track.history[-1]
        dt = max(now - t0, 1e-3)
        if area0 <= 1e-6:
            return 0.0, False
        ratio = area1 / area0
        rate = (ratio - 1.0) / dt
        approaching = ratio >= cfg.approach_growth and bottom1 >= bottom0 - 0.02
        return rate, approaching

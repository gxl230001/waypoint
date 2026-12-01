"""YOLOX object detection with ONNX Runtime.

Model: official YOLOX ONNX exports (Apache-2.0), COCO-80 classes.
    https://github.com/Megvii-BaseDetection/YOLOX/tree/main/demo/ONNXRuntime

Input contract of those exports (YOLOX >= 0.1.1rc0):
    - BGR channel order, float32, values 0..255 (no mean/std normalisation)
    - letterbox: resize keeping aspect ratio, paste at the TOP-LEFT of a
      canvas filled with 114, shape (1, 3, H, W)
Output: (1, N, 85) = [cx, cy, w, h] grid offsets + objectness + 80 class
probabilities (sigmoid already applied). Boxes must be decoded with the
stride grids (8, 16, 32) before use; that is what decode_outputs does.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass

import numpy as np
import onnxruntime as ort
from PIL import Image

from .classes import COCO_CLASSES

logger = logging.getLogger("uvicorn.error")

STRIDES = (8, 16, 32)
PAD_VALUE = 114


@dataclass(frozen=True)
class Detection:
    class_id: int
    class_name: str
    score: float
    # Normalised to the original image, 0..1, top-left origin.
    x: float
    y: float
    width: float
    height: float


@dataclass(frozen=True)
class PreprocessResult:
    tensor: np.ndarray  # (1, 3, H, W) float32
    ratio: float  # model pixels per original pixel
    orig_width: int
    orig_height: int


def letterbox(image_rgb: np.ndarray, input_hw: tuple[int, int]) -> PreprocessResult:
    """RGB uint8 (H, W, 3) -> YOLOX input tensor. See module docstring."""
    in_h, in_w = input_hw
    h, w = image_rgb.shape[:2]
    ratio = min(in_h / h, in_w / w)
    new_w, new_h = max(1, int(round(w * ratio))), max(1, int(round(h * ratio)))
    if (new_w, new_h) != (w, h):
        resized = np.asarray(
            Image.fromarray(image_rgb).resize((new_w, new_h), Image.Resampling.BILINEAR)
        )
    else:
        resized = image_rgb
    canvas = np.full((in_h, in_w, 3), PAD_VALUE, dtype=np.uint8)
    canvas[:new_h, :new_w] = resized[:, :, ::-1]  # RGB -> BGR
    tensor = np.ascontiguousarray(canvas.transpose(2, 0, 1)[None], dtype=np.float32)
    return PreprocessResult(tensor=tensor, ratio=ratio, orig_width=w, orig_height=h)


_grid_cache: dict[tuple[int, int], tuple[np.ndarray, np.ndarray]] = {}


def _grids(input_hw: tuple[int, int]) -> tuple[np.ndarray, np.ndarray]:
    if input_hw not in _grid_cache:
        grids, strides = [], []
        for stride in STRIDES:
            gh, gw = input_hw[0] // stride, input_hw[1] // stride
            xv, yv = np.meshgrid(np.arange(gw), np.arange(gh))
            grids.append(np.stack((xv, yv), 2).reshape(-1, 2))
            strides.append(np.full((gh * gw, 1), stride))
        _grid_cache[input_hw] = (
            np.concatenate(grids).astype(np.float32),
            np.concatenate(strides).astype(np.float32),
        )
    return _grid_cache[input_hw]


def decode_outputs(raw: np.ndarray, input_hw: tuple[int, int]) -> np.ndarray:
    """(N, 85) raw head output -> (N, 85) with boxes in input pixels (cx, cy, w, h)."""
    grids, strides = _grids(input_hw)
    if raw.shape[0] != grids.shape[0]:
        raise ValueError(f"Model produced {raw.shape[0]} anchors, expected {grids.shape[0]}.")
    return decode_outputs_subset(raw, grids, strides)


def decode_candidates(raw: np.ndarray, input_hw: tuple[int, int], min_objectness: float) -> np.ndarray:
    """decode_outputs, but only for anchors that can pass the score threshold.
    Typically leaves a few dozen of the 8400 rows."""
    grids, strides = _grids(input_hw)
    if raw.shape[0] != grids.shape[0]:
        raise ValueError(f"Model produced {raw.shape[0]} anchors, expected {grids.shape[0]}.")
    keep = raw[:, 4] >= min_objectness
    return decode_outputs_subset(raw[keep], grids[keep], strides[keep])


def decode_outputs_subset(raw: np.ndarray, grids: np.ndarray, strides: np.ndarray) -> np.ndarray:
    out = raw.astype(np.float32, copy=True)
    out[:, :2] = (out[:, :2] + grids) * strides
    # Clip before exp so a corrupt output cannot overflow to inf.
    out[:, 2:4] = np.exp(np.clip(out[:, 2:4], -10.0, 10.0)) * strides
    return out


def nms(boxes_xyxy: np.ndarray, scores: np.ndarray, iou_threshold: float) -> np.ndarray:
    """Greedy non-maximum suppression. Returns kept indices, best first."""
    if boxes_xyxy.size == 0:
        return np.empty(0, dtype=np.int64)
    x1, y1, x2, y2 = boxes_xyxy.T
    areas = np.maximum(0.0, x2 - x1) * np.maximum(0.0, y2 - y1)
    order = scores.argsort()[::-1]
    keep: list[int] = []
    while order.size > 0:
        i = int(order[0])
        keep.append(i)
        rest = order[1:]
        xx1 = np.maximum(x1[i], x1[rest])
        yy1 = np.maximum(y1[i], y1[rest])
        xx2 = np.minimum(x2[i], x2[rest])
        yy2 = np.minimum(y2[i], y2[rest])
        inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        iou = inter / np.maximum(areas[i] + areas[rest] - inter, 1e-9)
        order = rest[iou <= iou_threshold]
    return np.asarray(keep, dtype=np.int64)


def multiclass_nms(
    boxes_xyxy: np.ndarray, scores: np.ndarray, class_ids: np.ndarray, iou_threshold: float
) -> np.ndarray:
    """Class-aware NMS: boxes of different classes never suppress each other."""
    if boxes_xyxy.size == 0:
        return np.empty(0, dtype=np.int64)
    # Shift every class into its own coordinate range, then run one NMS.
    offset = class_ids.astype(np.float32)[:, None] * (boxes_xyxy.max() + 1.0)
    return nms(boxes_xyxy + offset, scores, iou_threshold)


def postprocess(
    decoded: np.ndarray,
    prep: PreprocessResult,
    *,
    score_threshold: float,
    nms_threshold: float,
    max_detections: int,
    class_names: tuple[str, ...] = COCO_CLASSES,
) -> list[Detection]:
    """Decoded (N, 85) -> filtered, NMS'd detections in normalised coordinates."""
    # score = objectness * class prob <= objectness, so anchors with low
    # objectness can be dropped before the expensive per-class argmax.
    decoded = decoded[decoded[:, 4] >= score_threshold]
    if decoded.shape[0] == 0:
        return []
    obj = decoded[:, 4]
    cls_scores = decoded[:, 5:]
    class_ids = cls_scores.argmax(axis=1)
    scores = obj * cls_scores[np.arange(len(class_ids)), class_ids]

    mask = scores >= score_threshold
    if not mask.any():
        return []
    boxes = decoded[mask, :4]
    scores = scores[mask]
    class_ids = class_ids[mask]

    xyxy = np.empty_like(boxes)
    xyxy[:, 0] = boxes[:, 0] - boxes[:, 2] / 2
    xyxy[:, 1] = boxes[:, 1] - boxes[:, 3] / 2
    xyxy[:, 2] = boxes[:, 0] + boxes[:, 2] / 2
    xyxy[:, 3] = boxes[:, 1] + boxes[:, 3] / 2
    # Undo the letterbox scale (padding is bottom/right, so no offset).
    xyxy /= prep.ratio
    w, h = prep.orig_width, prep.orig_height
    xyxy[:, [0, 2]] = np.clip(xyxy[:, [0, 2]], 0, w)
    xyxy[:, [1, 3]] = np.clip(xyxy[:, [1, 3]], 0, h)

    keep = multiclass_nms(xyxy, scores, class_ids, nms_threshold)[:max_detections]
    detections: list[Detection] = []
    for i in keep:
        x1, y1, x2, y2 = (float(v) for v in xyxy[i])
        if x2 - x1 < 1 or y2 - y1 < 1:
            continue
        cid = int(class_ids[i])
        detections.append(
            Detection(
                class_id=cid,
                class_name=class_names[cid] if cid < len(class_names) else f"class_{cid}",
                score=float(scores[i]),
                x=x1 / w,
                y=y1 / h,
                width=(x2 - x1) / w,
                height=(y2 - y1) / h,
            )
        )
    return detections


def create_session(
    model_path: str, providers: list[str], intra_op_threads: int, inter_op_threads: int
) -> ort.InferenceSession:
    """Builds a session with the first available providers, CPU always last."""
    available = set(ort.get_available_providers())
    chosen = [p for p in providers if p in available and p != "CPUExecutionProvider"]
    skipped = [p for p in providers if p not in available]
    if skipped:
        logger.warning("[vision] execution providers not available, skipped: %s", skipped)
    chosen.append("CPUExecutionProvider")

    options = ort.SessionOptions()
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    if intra_op_threads > 0:
        options.intra_op_num_threads = intra_op_threads
    options.inter_op_num_threads = max(1, inter_op_threads)
    return ort.InferenceSession(model_path, sess_options=options, providers=chosen)


class YoloxDetector:
    """Owns one ONNX Runtime session. Thread-safe: ORT sessions allow
    concurrent run() calls, and everything else here is stateless."""

    def __init__(
        self,
        model_path: str,
        *,
        providers: list[str] | None = None,
        intra_op_threads: int = 0,
        inter_op_threads: int = 1,
        score_threshold: float = 0.35,
        nms_threshold: float = 0.45,
        max_detections: int = 50,
    ) -> None:
        self.session = create_session(
            model_path, providers or ["CPUExecutionProvider"], intra_op_threads, inter_op_threads
        )
        model_input = self.session.get_inputs()[0]
        output = self.session.get_outputs()[0]
        shape = model_input.shape
        if len(shape) != 4 or not all(isinstance(d, int) for d in shape[2:]):
            raise ValueError(f"Unexpected YOLOX input shape {shape}.")
        if output.shape[-1] != 5 + len(COCO_CLASSES):
            raise ValueError(f"Unexpected YOLOX output shape {output.shape}.")
        self.input_name = model_input.name
        self.input_hw: tuple[int, int] = (int(shape[2]), int(shape[3]))
        self.providers = self.session.get_providers()
        self.score_threshold = score_threshold
        self.nms_threshold = nms_threshold
        self.max_detections = max_detections

    def warmup(self, runs: int = 2) -> None:
        dummy = np.full((1, 3, *self.input_hw), PAD_VALUE, dtype=np.float32)
        for _ in range(runs):
            self.session.run(None, {self.input_name: dummy})

    def detect(self, image_rgb: np.ndarray) -> tuple[list[Detection], dict[str, float]]:
        """Returns detections and a timing breakdown in milliseconds."""
        t0 = time.perf_counter()
        prep = letterbox(image_rgb, self.input_hw)
        t1 = time.perf_counter()
        raw = self.session.run(None, {self.input_name: prep.tensor})[0][0]
        t2 = time.perf_counter()
        decoded = decode_candidates(raw, self.input_hw, self.score_threshold)
        detections = postprocess(
            decoded,
            prep,
            score_threshold=self.score_threshold,
            nms_threshold=self.nms_threshold,
            max_detections=self.max_detections,
        )
        t3 = time.perf_counter()
        return detections, {
            "preprocess_ms": (t1 - t0) * 1000,
            "inference_ms": (t2 - t1) * 1000,
            "postprocess_ms": (t3 - t2) * 1000,
        }

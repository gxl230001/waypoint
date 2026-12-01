"""COCO-80 labels (YOLOX output order) and how each matters to a pedestrian.

COCO has no stairs, curbs, poles or walls. Those need a segmentation or a
custom-trained detector (see docs/obstacle_detection.md, "Known limitations").
"""

from __future__ import annotations

COCO_CLASSES: tuple[str, ...] = (
    "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck",
    "boat", "traffic light", "fire hydrant", "stop sign", "parking meter", "bench",
    "bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra",
    "giraffe", "backpack", "umbrella", "handbag", "tie", "suitcase", "frisbee",
    "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove",
    "skateboard", "surfboard", "tennis racket", "bottle", "wine glass", "cup",
    "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
    "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch",
    "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse",
    "remote", "keyboard", "cell phone", "microwave", "oven", "toaster", "sink",
    "refrigerator", "book", "clock", "vase", "scissors", "teddy bear",
    "hair drier", "toothbrush",
)

# Friendlier spoken names.
DISPLAY_NAMES: dict[str, str] = {
    "dining table": "table",
    "potted plant": "plant",
    "motorcycle": "motorcycle",
    "tv": "screen",
    "fire hydrant": "fire hydrant",
    "parking meter": "parking meter",
}

# Category drives how urgent an object is when it is in the walking path.
#   moving     can move into the path: people, animals, bikes
#   vehicle    dangerous; only ever warned about, never routed around
#   obstacle   furniture and street furniture you can walk into
#   small      small things that are only a hazard on the floor right ahead
OBSTACLE_CATEGORY: dict[str, str] = {
    "person": "moving",
    "bicycle": "moving",
    "dog": "moving",
    "cat": "moving",
    "horse": "moving",
    "skateboard": "moving",
    "car": "vehicle",
    "motorcycle": "vehicle",
    "bus": "vehicle",
    "truck": "vehicle",
    "train": "vehicle",
    "chair": "obstacle",
    "bench": "obstacle",
    "dining table": "obstacle",
    "couch": "obstacle",
    "bed": "obstacle",
    "potted plant": "obstacle",
    "fire hydrant": "obstacle",
    "parking meter": "obstacle",
    "stop sign": "obstacle",
    "traffic light": "obstacle",
    "suitcase": "obstacle",
    "toilet": "obstacle",
    "refrigerator": "obstacle",
    "oven": "obstacle",
    "sink": "obstacle",
    "umbrella": "obstacle",
    "backpack": "small",
    "handbag": "small",
    "sports ball": "small",
    "bottle": "small",
    "vase": "small",
    "bowl": "small",
}

# Anything not listed is "other": reported, but never above low priority.
DEFAULT_CATEGORY = "other"


def category_of(class_name: str) -> str:
    return OBSTACLE_CATEGORY.get(class_name, DEFAULT_CATEGORY)


def display_name(class_name: str) -> str:
    return DISPLAY_NAMES.get(class_name, class_name)

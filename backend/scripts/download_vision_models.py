"""Download the obstacle-detection model (and optional test images).

Run from backend/:
    python scripts/download_vision_models.py              # yolox_s (default)
    python scripts/download_vision_models.py yolox_tiny   # or several names
    python scripts/download_vision_models.py --samples    # + test images

Models are official YOLOX ONNX exports, Apache-2.0, from
https://github.com/Megvii-BaseDetection/YOLOX/releases/tag/0.1.1rc0
Every file is checked against a pinned SHA-256 before it is kept.

Model binaries are not committed to Git (see .gitignore); this script is the
single source of truth for where they come from.
"""

from __future__ import annotations

import argparse
import hashlib
import sys
import tempfile
import urllib.request
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
MODELS_DIR = BACKEND / "models" / "vision"
SAMPLES_DIR = MODELS_DIR / "samples"

RELEASE = "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0"

MODELS = {
    "yolox_nano": ("c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d", 3_659_407),
    "yolox_tiny": ("427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb942bc1cc70b0f7", 20_219_662),
    "yolox_s": ("c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063", 35_858_002),
    "yolox_m": ("21ff6cfdeb53b013bac2249599e55f00bff3cfdfdab37ed7a4620818c1d15b3f", 101_259_744),
}

# COCO 2017 validation images (annotations CC BY 4.0; images from Flickr under
# their own licenses). Used only for local testing, never redistributed.
SAMPLES = {
    # living room: people, chairs, dining table, tv, potted plant
    "coco_000000000139.jpg": "http://images.cocodataset.org/val2017/000000000139.jpg",
    # group of people
    "coco_000000001000.jpg": "http://images.cocodataset.org/val2017/000000001000.jpg",
    # person outdoors
    "coco_000000000785.jpg": "http://images.cocodataset.org/val2017/000000000785.jpg",
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(url: str, dest: Path, expected_sha: str | None = None) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and (expected_sha is None or sha256(dest) == expected_sha):
        print(f"ok        {dest.relative_to(BACKEND)}")
        return
    print(f"download  {url}")
    with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
        tmp_path = Path(tmp.name)
        with urllib.request.urlopen(url, timeout=120) as response:  # noqa: S310 (pinned https URLs)
            for chunk in iter(lambda: response.read(1 << 20), b""):
                tmp.write(chunk)
    if expected_sha is not None:
        actual = sha256(tmp_path)
        if actual != expected_sha:
            tmp_path.unlink()
            raise SystemExit(f"SHA-256 mismatch for {dest.name}: {actual}")
    tmp_path.replace(dest)
    print(f"saved     {dest.relative_to(BACKEND)} ({dest.stat().st_size:,} bytes)")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    parser.add_argument("models", nargs="*", metavar="MODEL",
                        help=f"one or more of {', '.join(MODELS)} (default yolox_s)")
    parser.add_argument("--samples", action="store_true", help="also download test images")
    args = parser.parse_args()
    names = args.models or ["yolox_s"]
    unknown = [n for n in names if n not in MODELS]
    if unknown:
        parser.error(f"unknown model(s) {unknown}; choose from {', '.join(MODELS)}")

    for name in names:
        expected, _size = MODELS[name]
        fetch(f"{RELEASE}/{name}.onnx", MODELS_DIR / f"{name}.onnx", expected)
    if args.samples:
        for filename, url in SAMPLES.items():
            fetch(url, SAMPLES_DIR / filename)


if __name__ == "__main__":
    sys.exit(main())

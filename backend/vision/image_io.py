"""Decoding uploaded camera frames into RGB arrays.

Pillow is used because it is small, pure-wheel, and its JPEG "draft" mode
decodes straight to a reduced size, which skips most of the decode work for
large photos.
"""

from __future__ import annotations

import base64
import binascii
import io
import warnings

import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}


class ImageDecodeError(ValueError):
    """The bytes were not a usable image. Safe to show to the client."""


def decode_base64(data: str, max_bytes: int) -> bytes:
    # A data URL prefix ("data:image/jpeg;base64,") is accepted and stripped.
    if data.startswith("data:"):
        _, _, data = data.partition(",")
    # base64 inflates by 4/3; reject before decoding anything huge.
    if len(data) > max_bytes * 4 // 3 + 4:
        raise ImageDecodeError("Image too large.")
    try:
        return base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ImageDecodeError("Image is not valid base64.") from error


def decode_image(data: bytes, *, max_bytes: int, max_pixels: int, max_side: int) -> np.ndarray:
    """Returns an RGB uint8 array (H, W, 3), upright, long side <= max_side."""
    if not data:
        raise ImageDecodeError("Empty image.")
    if len(data) > max_bytes:
        raise ImageDecodeError("Image too large.")

    try:
        with warnings.catch_warnings():
            # Turn Pillow's decompression-bomb warning into an error.
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            image = Image.open(io.BytesIO(data))
            if image.format not in ALLOWED_FORMATS:
                raise ImageDecodeError(f"Unsupported image format {image.format}.")
            width, height = image.size
            if width < 16 or height < 16:
                raise ImageDecodeError("Image too small.")
            if width * height > max_pixels:
                raise ImageDecodeError("Image dimensions too large.")
            if image.format == "JPEG" and max(width, height) > max_side:
                # Decode at 1/2, 1/4 or 1/8 scale when possible. Cheap.
                image.draft("RGB", (max_side, max_side))
            # Phones often store rotation in EXIF instead of rotating pixels.
            image = ImageOps.exif_transpose(image)
            image = image.convert("RGB")
            if max(image.size) > max_side:
                image.thumbnail((max_side, max_side), Image.Resampling.BILINEAR)
            return np.asarray(image)
    except ImageDecodeError:
        raise
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError,
            Image.DecompressionBombWarning, ValueError) as error:
        raise ImageDecodeError("Could not decode image.") from error

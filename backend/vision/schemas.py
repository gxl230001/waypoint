"""Validated shapes of incoming vision messages. Responses are documented in
contracts/vision_stream.md and built in vision/engine.py."""

from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

SESSION_ID_PATTERN = r"^[A-Za-z0-9_-]{8,80}$"
SESSION_ID_PATTERN_RE = re.compile(SESSION_ID_PATTERN)


class FrameMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")
    type: Literal["frame"]
    frame_id: int = Field(ge=0, le=2**53)
    # Client capture time, epoch milliseconds. Used to drop stale results.
    timestamp_ms: float | None = Field(default=None, ge=0)
    image_b64: str | None = None

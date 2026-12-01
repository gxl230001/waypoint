"""Voice transcription: POST /api/v1/voice/transcribe

The phone records a short clip while the speak button is held and uploads it
here as multipart form data (field name "audio"). We transcribe it locally with
faster-whisper and return the text. Nothing is stored: the clip is written to a
temp file only for the duration of the request.

Model size can be changed with WAYPOINT_WHISPER_MODEL (default "base.en").
The model is downloaded on first use and then cached by Hugging Face.
"""

from __future__ import annotations

import logging
import os
import tempfile
import time
from functools import lru_cache
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool

router = APIRouter(prefix="/api/v1/voice", tags=["voice"])
logger = logging.getLogger("uvicorn.error")

MAX_AUDIO_BYTES = 10 * 1024 * 1024  # a held button clip is well under this


@lru_cache(maxsize=1)
def get_model():
    from faster_whisper import WhisperModel

    name = os.environ.get("WAYPOINT_WHISPER_MODEL", "base.en")
    logger.info("Loading Whisper model %s (first request may be slow)...", name)
    return WhisperModel(name, device="cpu", compute_type="int8")


def transcribe_file(path: str) -> str:
    segments, _info = get_model().transcribe(
        path,
        language="en",
        beam_size=1,
        vad_filter=True,
        condition_on_previous_text=False,
    )
    text = " ".join(segment.text.strip() for segment in segments)
    # Whisper sometimes emits filler like "// //" on trailing silence.
    words = [word for word in text.split() if any(ch.isalnum() for ch in word)]
    return " ".join(words)


@router.post("/transcribe")
async def transcribe(audio: UploadFile = File(...)):
    data = await audio.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty audio upload.")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio clip too large.")

    suffix = Path(audio.filename or "clip.m4a").suffix or ".m4a"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(data)
        tmp_path = tmp.name

    started = time.perf_counter()
    try:
        text = await run_in_threadpool(transcribe_file, tmp_path)
    except Exception as error:  # decoding or model failure
        logger.exception("Transcription failed")
        raise HTTPException(status_code=500, detail="Transcription failed.") from error
    finally:
        os.unlink(tmp_path)

    elapsed_ms = round((time.perf_counter() - started) * 1000)
    logger.info("[voice] transcript (%d ms, %d bytes): %r", elapsed_ms, len(data), text)
    return {"text": text, "elapsed_ms": elapsed_ms}

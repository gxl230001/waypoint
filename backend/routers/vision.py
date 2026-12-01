"""Obstacle detection API.

    GET  /api/v1/vision/status   model, providers, load and latency stats
    POST /api/v1/vision/detect   one frame as multipart form data ("image")
    WS   /api/v1/vision/stream   continuous frames, latest-frame-wins

The WebSocket is what the phone uses while walking: one connection, no
per-frame HTTP overhead, and the server always works on the newest frame.
The HTTP endpoint is for one-off checks, scripts and tests.

The full protocol is documented in contracts/vision_stream.md.
"""

from __future__ import annotations

import asyncio
import json
import logging
import struct
import time

from fastapi import (APIRouter, File, Form, HTTPException, Request, UploadFile,
                     WebSocket, WebSocketDisconnect)
from pydantic import ValidationError

from vision.engine import VisionBusy, VisionEngine, VisionTimeout
from vision.image_io import ImageDecodeError, decode_base64
from vision.schemas import FrameMessage, SESSION_ID_PATTERN_RE

router = APIRouter(prefix="/api/v1/vision", tags=["vision"])
logger = logging.getLogger("uvicorn.error")

PROTOCOL_VERSION = 1
MAX_TEXT_MESSAGE = 4 * 1024 * 1024


def get_engine(app) -> VisionEngine | None:
    return getattr(app.state, "vision", None)


def _unavailable_reason(app) -> str:
    return getattr(app.state, "vision_error", None) or "Vision model is not loaded."


@router.get("/status")
def status(request: Request):
    engine = get_engine(request.app)
    if engine is None:
        return {"enabled": False, "reason": _unavailable_reason(request.app)}
    return engine.status()


@router.post("/detect")
async def detect(
    request: Request,
    image: UploadFile = File(...),
    frame_id: int | None = Form(None),
    timestamp_ms: float | None = Form(None),
    session_id: str | None = Form(None),
):
    received_ms = time.time() * 1000
    engine = get_engine(request.app)
    if engine is None:
        raise HTTPException(status_code=503, detail=_unavailable_reason(request.app))
    if session_id is not None and not SESSION_ID_PATTERN_RE.fullmatch(session_id):
        raise HTTPException(status_code=422, detail="Invalid session_id.")

    data = await image.read(engine.config.max_image_bytes + 1)
    if len(data) > engine.config.max_image_bytes:
        raise HTTPException(status_code=413, detail="Image too large.")

    session = engine.sessions.get(session_id) if session_id else None
    try:
        return await engine.process_frame(
            data, frame_id=frame_id, client_timestamp_ms=timestamp_ms,
            session=session, received_ms=received_ms,
        )
    except ImageDecodeError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except VisionBusy as error:
        raise HTTPException(status_code=503, detail=str(error),
                            headers={"Retry-After": "1"}) from error
    except VisionTimeout as error:
        raise HTTPException(status_code=504, detail=str(error)) from error
    except Exception as error:
        logger.exception("[vision] inference failed")
        raise HTTPException(status_code=500, detail="Inference failed.") from error


# ---- WebSocket --------------------------------------------------------------


def parse_binary_frame(payload: bytes) -> tuple[dict, bytes]:
    """Binary frame: 4-byte big-endian header length, JSON header, image bytes."""
    if len(payload) < 4:
        raise ValueError("Binary frame too short.")
    (header_len,) = struct.unpack(">I", payload[:4])
    if header_len > 4096 or 4 + header_len > len(payload):
        raise ValueError("Bad binary frame header length.")
    header = json.loads(payload[4:4 + header_len].decode("utf-8"))
    if not isinstance(header, dict):
        raise ValueError("Binary frame header must be a JSON object.")
    return header, payload[4 + header_len:]


class _Pending:
    __slots__ = ("frame_id", "timestamp_ms", "image", "received_ms")

    def __init__(self, frame_id, timestamp_ms, image, received_ms):
        self.frame_id = frame_id
        self.timestamp_ms = timestamp_ms
        self.image = image
        self.received_ms = received_ms


@router.websocket("/stream")
async def stream(websocket: WebSocket):
    await websocket.accept()
    engine = get_engine(websocket.app)
    if engine is None:
        await websocket.send_json({"type": "error", "code": "unavailable",
                                   "message": _unavailable_reason(websocket.app)})
        await websocket.close(code=1013)
        return

    session_id = engine.sessions.new_id()
    session = engine.sessions.get(session_id)
    send_lock = asyncio.Lock()
    latest: list[_Pending | None] = [None]
    ready = asyncio.Event()
    closed = asyncio.Event()
    dropped = 0

    async def send(message: dict) -> None:
        if closed.is_set():
            return
        async with send_lock:
            try:
                await websocket.send_json(message)
            except (WebSocketDisconnect, RuntimeError):
                closed.set()

    async def send_error(frame_id, code: str, message: str) -> None:
        await send({"type": "error", "frame_id": frame_id, "code": code, "message": message})

    async def worker() -> None:
        while not closed.is_set():
            await ready.wait()
            ready.clear()
            item, latest[0] = latest[0], None
            if item is None:
                continue
            try:
                result = await engine.process_frame(
                    item.image, frame_id=item.frame_id, client_timestamp_ms=item.timestamp_ms,
                    session=session, received_ms=item.received_ms,
                )
                result["dropped_frames"] = dropped
                await send(result)
            except ImageDecodeError as error:
                await send_error(item.frame_id, "bad_image", str(error))
            except VisionBusy as error:
                await send_error(item.frame_id, "busy", str(error))
            except VisionTimeout as error:
                await send_error(item.frame_id, "timeout", str(error))
            except Exception:
                logger.exception("[vision] stream inference failed")
                await send_error(item.frame_id, "inference_failed", "Inference failed.")

    worker_task = asyncio.create_task(worker())
    await send({
        "type": "ready",
        "protocol": PROTOCOL_VERSION,
        "session_id": session_id,
        "model": engine.config.model_name,
        "input_size": {"width": engine.detector.input_hw[1], "height": engine.detector.input_hw[0]},
        "max_image_bytes": engine.config.max_image_bytes,
    })

    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break
            received_ms = time.time() * 1000
            text, binary = message.get("text"), message.get("bytes")
            try:
                if binary is not None:
                    header, image = parse_binary_frame(binary)
                    msg = FrameMessage.model_validate({**header, "type": "frame"})
                elif text is not None:
                    if len(text) > MAX_TEXT_MESSAGE:
                        raise ValueError("Message too large.")
                    raw = json.loads(text)
                    kind = raw.get("type") if isinstance(raw, dict) else None
                    if kind == "ping":
                        await send({"type": "pong", "t": raw.get("t"),
                                    "server_ms": round(time.time() * 1000, 1)})
                        continue
                    if kind == "reset":
                        session.reset()
                        await send({"type": "reset_ok"})
                        continue
                    if kind != "frame":
                        raise ValueError(f"Unknown message type {kind!r}.")
                    msg = FrameMessage.model_validate(raw)
                    if not msg.image_b64:
                        raise ValueError("Frame has no image_b64.")
                    image = decode_base64(msg.image_b64, engine.config.max_image_bytes)
                else:
                    continue
            except (ValueError, ValidationError, ImageDecodeError) as error:
                detail = error.errors()[0]["msg"] if isinstance(error, ValidationError) else str(error)
                await send_error(None, "bad_message", detail)
                continue

            if len(image) > engine.config.max_image_bytes:
                await send_error(msg.frame_id, "bad_image", "Image too large.")
                continue

            # Latest frame wins: a frame still waiting is replaced, and the
            # client is told so it does not wait for a result that won't come.
            previous = latest[0]
            latest[0] = _Pending(msg.frame_id, msg.timestamp_ms, image, received_ms)
            ready.set()
            if previous is not None:
                dropped += 1
                await send({"type": "dropped", "frame_id": previous.frame_id,
                            "reason": "superseded"})
    except WebSocketDisconnect:
        pass
    finally:
        closed.set()
        ready.set()
        worker_task.cancel()
        try:
            await worker_task
        except (asyncio.CancelledError, Exception):
            pass
        engine.sessions.drop(session_id)

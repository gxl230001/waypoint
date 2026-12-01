"""Per-client vision state: one tracker and one obstruction timer per session.

A WebSocket connection gets its own session for its lifetime. HTTP clients
may pass a session_id to get tracking across requests; without one, each
request is analysed on its own.
"""

from __future__ import annotations

import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass, field

from .tracking import Tracker


@dataclass
class VisionSession:
    session_id: str
    tracker: Tracker = field(default_factory=Tracker)
    created_at: float = field(default_factory=time.monotonic)
    last_used: float = field(default_factory=time.monotonic)
    # Client capture time (ms) of the newest frame already applied to the
    # tracker. Older frames that finish late are marked stale, not tracked.
    last_frame_ts: float | None = None
    last_frame_id: int | None = None
    blocked_since: float | None = None
    frames: int = 0

    def reset(self) -> None:
        self.tracker.reset()
        self.last_frame_ts = None
        self.last_frame_id = None
        self.blocked_since = None


class SessionStore:
    """Bounded LRU of sessions with idle expiry, so state cannot grow forever."""

    def __init__(self, max_sessions: int, ttl_s: float) -> None:
        self.max_sessions = max_sessions
        self.ttl_s = ttl_s
        self._sessions: OrderedDict[str, VisionSession] = OrderedDict()

    def __len__(self) -> int:
        return len(self._sessions)

    def new_id(self) -> str:
        return uuid.uuid4().hex

    def get(self, session_id: str) -> VisionSession:
        self._expire()
        session = self._sessions.get(session_id)
        if session is None:
            session = VisionSession(session_id=session_id)
            self._sessions[session_id] = session
            while len(self._sessions) > self.max_sessions:
                self._sessions.popitem(last=False)
        else:
            self._sessions.move_to_end(session_id)
        session.last_used = time.monotonic()
        return session

    def drop(self, session_id: str) -> None:
        self._sessions.pop(session_id, None)

    def _expire(self) -> None:
        cutoff = time.monotonic() - self.ttl_s
        for sid in [s for s, v in self._sessions.items() if v.last_used < cutoff]:
            del self._sessions[sid]

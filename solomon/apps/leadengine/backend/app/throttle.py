"""Minimal in-process sliding-window rate limiter (scoped to a single uvicorn process).

Enough to blunt brute-force on signin/admin-unlock. For multi-process/HA, front with a real limiter.
"""
from __future__ import annotations

import os
import time
from collections import OrderedDict, deque

# LRU-bounded so the map cannot grow for the process lifetime. The standalone service is directly exposed,
# so every distinct client IP that reaches sign-in / admin-unlock created a bucket that was never removed
# (expired timestamps were pruned only if that same key returned) — normal IPv6 rotation or distributed
# probing then grew memory with every historical address. OrderedDict + move_to_end tracks recency; once the
# map exceeds the cap we drop the LEAST-recently-used bucket. That evicted key is long-inactive (an active
# caller's bucket was just touched), so eviction only resets a stale key's window, never a live attacker's.
_HITS: "OrderedDict[str, deque]" = OrderedDict()
_MAX_KEYS = int(os.getenv("LEADENGINE_THROTTLE_MAX_KEYS", "10000"))


def allow(key: str, limit: int, window_s: float) -> bool:
    now = time.monotonic()
    dq = _HITS.get(key)
    if dq is None:
        dq = deque()
        _HITS[key] = dq
    else:
        _HITS.move_to_end(key)  # LRU: mark most-recently-used
    while dq and dq[0] <= now - window_s:
        dq.popleft()
    if len(dq) >= limit:
        return False
    dq.append(now)
    # Hard cap backstop for never-returning keys: drop the least-recently-used bucket once over the cap.
    if len(_HITS) > _MAX_KEYS:
        _HITS.popitem(last=False)
    return True

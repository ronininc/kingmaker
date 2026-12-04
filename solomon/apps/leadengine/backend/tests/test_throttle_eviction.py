"""The in-process rate limiter must be memory-bounded (Codex Wave 12 finding 3827060036).

Every distinct client IP created a bucket in _HITS that was never removed, so IPv6 rotation / distributed
probing grew process memory with every historical address. The fix bounds the map with LRU eviction: over
the cap, the least-recently-used bucket is dropped (never the active caller's, which was just touched).
"""
from __future__ import annotations

from app import throttle


def test_throttle_map_is_lru_bounded(monkeypatch):
    monkeypatch.setattr(throttle, "_MAX_KEYS", 50)
    throttle._HITS.clear()
    for i in range(200):  # 200 distinct IPs, far past the cap
        assert throttle.allow(f"ip-{i}", 5, 60) is True
    assert len(throttle._HITS) <= 50, f"the limiter map must be bounded — got {len(throttle._HITS)} (pre-fix: 200, unbounded)"
    throttle._HITS.clear()


def test_throttle_lru_keeps_hot_evicts_cold(monkeypatch):
    monkeypatch.setattr(throttle, "_MAX_KEYS", 3)
    throttle._HITS.clear()
    for k in ("a", "b", "c"):
        throttle.allow(k, 5, 60)
    throttle.allow("a", 5, 60)  # touch 'a' → most-recently-used; LRU order is now b, c, a
    throttle.allow("d", 5, 60)  # over cap → the least-recently-used ('b') is evicted
    assert "b" not in throttle._HITS, "the least-recently-used bucket must be evicted"
    assert "a" in throttle._HITS and "d" in throttle._HITS, "recently-used buckets survive"
    throttle._HITS.clear()

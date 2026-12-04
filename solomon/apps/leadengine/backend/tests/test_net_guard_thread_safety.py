"""The DNS-egress guard must be thread-safe (no network).

The runner has two worker threads, so two lead runs can be inside guard_dns_egress() at once. The
previous per-call save/restore meant one run exiting could restore the UNGUARDED resolver while the
other run was still active (or leave a stale wrapper installed forever). This reproduces that exact
interleaving — A exits while B is still inside — and asserts the guard stays installed until the last
exit and the global resolver is cleanly restored afterward.

Run:  cd apps/leadengine/backend && pytest -q tests/test_net_guard_thread_safety.py
"""
from __future__ import annotations

import socket
import threading

from app.net_guard import UnsafeHostError, _guarded_getaddrinfo, guard_dns_egress


def test_concurrent_guards_do_not_corrupt_global_resolver():
    original = socket.getaddrinfo
    b_entered = threading.Event()
    a_exited = threading.Event()
    seen: dict[str, object] = {}

    def run_a():
        with guard_dns_egress():
            b_entered.wait(2)  # hold the guard open until B is also inside (the overlap window)
        seen["resolver_when_a_exits"] = socket.getaddrinfo  # sampled right after A's __exit__
        a_exited.set()

    def run_b():
        with guard_dns_egress():
            b_entered.set()
            a_exited.wait(2)  # stay active while A exits
            seen["resolver_while_b_active"] = socket.getaddrinfo

    ta, tb = threading.Thread(target=run_a), threading.Thread(target=run_b)
    ta.start(); tb.start(); ta.join(3); tb.join(3)

    # While B is still active, the resolver must remain the guard — A exiting must not unguard it.
    assert seen["resolver_while_b_active"] is _guarded_getaddrinfo, "A exiting mid-overlap unguarded the resolver while B was still active"
    # After both guards exit, the ORIGINAL resolver is cleanly restored — no stale wrapper leaked.
    assert socket.getaddrinfo is original, "the guard leaked a stale wrapper after all guards exited"


def test_guard_still_blocks_non_public_resolution(monkeypatch):
    # Functional guard intact: a resolution of the GUARDED host to a private address fails closed.
    # (The guard is now scoped to the media host(s) it is given, so the host is passed explicitly.)
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("127.0.0.1", 80))])
    with guard_dns_egress("rebind.example.com"):
        try:
            socket.getaddrinfo("rebind.example.com", 80)
        except UnsafeHostError:
            pass
        else:
            raise AssertionError("a resolution to 127.0.0.1 inside the guard must raise UnsafeHostError")

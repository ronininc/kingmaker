"""Hermetic test — no network, no DB.

Guards the runner's pending-run backlog cap: because only 2 worker threads drain the executor,
runs submitted faster than that must NOT queue unbounded. Once a subscriber (or the whole engine)
has hit the pending cap, further submissions are rejected instead of piling up in-memory Futures.

Run:  cd apps/leadengine/backend && pytest -q tests/test_runner_pending_limit.py
"""
from __future__ import annotations

import pytest

from app.jobs import runner


class _NeverRunExecutor:
    """Stand-in executor that accepts a submission but never runs it, so every reserved slot
    stays held for the duration of the test (mirrors a saturated 2-worker pool with a backlog)."""

    def __init__(self) -> None:
        self.submitted: list[tuple] = []

    def submit(self, fn, *args, **kwargs):  # noqa: ANN001 - matches ThreadPoolExecutor.submit
        self.submitted.append((fn, args, kwargs))
        return None


@pytest.fixture
def clean_runner(monkeypatch):
    fake = _NeverRunExecutor()
    monkeypatch.setattr(runner, "_EXECUTOR", fake)
    # Reset the module-level backlog counters for a deterministic starting point.
    with runner._pending_lock:
        runner._pending_total = 0
        runner._pending_by_subscriber.clear()
    return fake


def test_per_subscriber_backlog_is_capped(clean_runner, monkeypatch):
    monkeypatch.setattr(runner, "_MAX_PENDING_PER_SUBSCRIBER", 2)
    monkeypatch.setattr(runner, "_MAX_PENDING_GLOBAL", 100)

    runner.submit_run("r1", "sub-A")
    runner.submit_run("r2", "sub-A")

    # The 3rd in-flight run for the same subscriber must be rejected, not queued.
    with pytest.raises(runner.PendingRunLimitError) as excinfo:
        runner.submit_run("r3", "sub-A")
    assert excinfo.value.scope == "subscriber"

    # Only the 2 accepted runs made it onto the executor — no unbounded backlog.
    assert len(clean_runner.submitted) == 2

    # A different subscriber is unaffected by another's saturation.
    runner.submit_run("r4", "sub-B")
    assert len(clean_runner.submitted) == 3


def test_global_backlog_is_capped(clean_runner, monkeypatch):
    monkeypatch.setattr(runner, "_MAX_PENDING_PER_SUBSCRIBER", 100)
    monkeypatch.setattr(runner, "_MAX_PENDING_GLOBAL", 2)

    runner.submit_run("r1", "sub-A")
    runner.submit_run("r2", "sub-B")

    with pytest.raises(runner.PendingRunLimitError) as excinfo:
        runner.submit_run("r3", "sub-C")
    assert excinfo.value.scope == "global"
    assert len(clean_runner.submitted) == 2


def test_releasing_a_slot_frees_capacity(clean_runner, monkeypatch):
    monkeypatch.setattr(runner, "_MAX_PENDING_PER_SUBSCRIBER", 1)
    monkeypatch.setattr(runner, "_MAX_PENDING_GLOBAL", 100)

    runner.submit_run("r1", "sub-A")
    with pytest.raises(runner.PendingRunLimitError):
        runner.submit_run("r2", "sub-A")

    # When the in-flight run finishes it releases its slot, so the next submission is accepted.
    runner._release_slot("sub-A")
    runner.submit_run("r2", "sub-A")
    assert len(clean_runner.submitted) == 2

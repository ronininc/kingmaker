"""Regression: finished build artifacts must be evicted beyond a storage cap so the persistent
appforge-data volume cannot grow without bound.

Each accepted build writes a per-build UUID dir + ZIP into the persistent appforge-data volume. The
pending counters bound concurrency, not disk, so an active subscriber can serially produce builds
until the volume is exhausted. The runner must, after each build finishes, retain only the newest N
finished builds per subscriber and evict the rest OLDEST-FIRST by finished_at — deleting the on-disk
artifact dir and marking the DB row artifact-evicted so a poll/download reports a clear "gone" rather
than a dangling path.

Hermetic: tmp_path artifact dir (runner.DATA_DIR monkeypatched), in-memory SQLite (StaticPool, shared
connection), and a stubbed run_build that just writes a fake app dir + zip — no model, no network, no
real worker thread. The cap is monkeypatched low so a handful of builds crosses it.

Run:  cd apps/appforge/backend && pytest -q tests/test_build_eviction.py
"""
from __future__ import annotations

import datetime as dt
import os

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base
from app.forge.orchestrator import BuildResult
from app.jobs import runner
from app.models import Build, Subscriber


def _make_engine():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    return engine


def _build_dir(build_id: str) -> str:
    return os.path.join(runner.DATA_DIR, build_id)


def _run_one(SessionMaker, subscriber_id: str, build_id: str) -> None:
    """Seed a queued build and drive runner._execute with a stubbed generator that writes a real
    on-disk artifact dir + zip into runner.DATA_DIR — exactly what a completed build leaves behind."""
    s = SessionMaker()
    s.add(Build(id=build_id, subscriber_id=subscriber_id, prompt="a booking app", status="queued"))
    s.commit()
    s.close()
    runner._execute(build_id, subscriber_id)


def test_finished_build_artifacts_evicted_beyond_cap(monkeypatch, tmp_path):
    engine = _make_engine()
    SessionMaker = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)

    sub_id = "sub-flood"
    s = SessionMaker()
    s.add(Subscriber(id=sub_id, email="flood@example.com", status="active"))
    s.commit()
    s.close()

    # Isolate the runner: tmp artifact dir, this test's DB, and a stubbed generator that writes a fake
    # app dir + zip so each build leaves real bytes on disk. Keep the cap high during the runs so the
    # deterministic sweep below (after we assign explicit finished_at) is the one that decides.
    monkeypatch.setattr(runner, "DATA_DIR", str(tmp_path / "builds"))
    monkeypatch.setattr(runner, "SessionLocal", SessionMaker)
    monkeypatch.setattr(runner, "_MAX_COMPLETED_BUILDS_PER_SUBSCRIBER", 1000)
    monkeypatch.setattr(runner, "_MAX_COMPLETED_BUILDS_TOTAL", 1000)

    def _fake_run_build(*, prompt, out_dir, build_id, progress=None):
        os.makedirs(out_dir, exist_ok=True)
        with open(os.path.join(out_dir, "index.html"), "w", encoding="utf-8") as fh:
            fh.write("<html>app</html>")
        zip_path = os.path.join(runner.DATA_DIR, build_id, "app.zip")
        with open(zip_path, "wb") as fh:
            fh.write(b"PK\x03\x04 fake zip bytes")
        return BuildResult(app_name="Booking", plan_source="heuristic", zip_path=zip_path,
                           preview_path=os.path.join(out_dir, "index.html"))

    monkeypatch.setattr(runner, "run_build", _fake_run_build)

    # Produce three builds for one subscriber (cap is 2), oldest → newest.
    ids = ["build-old", "build-mid", "build-new"]
    base = dt.datetime(2026, 8, 20, 12, 0, 0, tzinfo=dt.timezone.utc)
    for i, bid in enumerate(ids):
        _run_one(SessionMaker, sub_id, bid)
        # Force a strictly-increasing finished_at so oldest-first eviction is deterministic
        # (wall-clock ties within the same test run would make ordering ambiguous).
        fix = SessionMaker()
        row = fix.get(Build, bid)
        row.finished_at = base + dt.timedelta(minutes=i)
        fix.commit()
        fix.close()

    # Now drop the cap to 2 and run the same sweep the runner fires after every build finishes.
    monkeypatch.setattr(runner, "_MAX_COMPLETED_BUILDS_PER_SUBSCRIBER", 2)
    runner._evict_finished_builds()

    check = SessionMaker()
    try:
        old = check.get(Build, "build-old")
        mid = check.get(Build, "build-mid")
        new = check.get(Build, "build-new")

        # Oldest build: artifact dir gone, row marked evicted, paths nulled.
        assert not os.path.exists(_build_dir("build-old")), "oldest artifact dir should be evicted"
        assert old.stage == "evicted", f"oldest row should be marked evicted, got {old.stage!r}"
        assert old.zip_path is None and old.preview_path is None
        assert old.status == "done"  # history preserved; only the artifact is gone

        # Two newest builds retained: dirs present, paths intact.
        for bid, row in (("build-mid", mid), ("build-new", new)):
            assert os.path.exists(_build_dir(bid)), f"{bid} artifact dir should be retained"
            assert row.stage != "evicted", f"{bid} should NOT be evicted"
            assert row.zip_path is not None
    finally:
        check.close()

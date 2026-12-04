"""Hermetic artifact-eviction test — no network, in-memory SQLite, stubbed pipeline.

Every successful paid run writes leads-{run_id}.xlsx + .csv into the PERSISTENT leadengine-data
volume. The pending counters bound concurrency, not disk, so repeated legitimate runs accumulate
artifacts until the volume fills and the DB + later exports fail. After each run finishes the runner
must retain only the newest N completed runs per subscriber (and globally) and evict the rest
oldest-first by finished_at: delete the on-disk dir AND clear xlsx_path/csv_path (stage "evicted")
so a later download returns a clear 409 "gone" instead of a dangling path.

Run:  cd apps/leadengine/backend && pytest -q tests/test_leadengine_artifact_eviction.py
"""
from __future__ import annotations

import datetime as dt
import os

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base
from app.jobs import runner
from app.models import Run, Subscriber


def _memory_sessionmaker():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(
        bind=engine, autoflush=False, autocommit=False, future=True, expire_on_commit=False
    )


class _StubRecord:
    money_score = 42.0
    tier = "A"
    business_name = "Stub Co"

    def to_dict(self) -> dict:
        return {"business_name": self.business_name}


class _StubResult:
    blocked = False
    failed = False
    coverage_notes: list = []
    industry = "generic"

    def __init__(self, xlsx_path: str, csv_path: str) -> None:
        self.xlsx_path = xlsx_path
        self.csv_path = csv_path
        self.leads = [_StubRecord()]


def _write_artifacts(base: str, run_id: str) -> tuple[str, str]:
    run_dir = os.path.join(base, run_id)
    os.makedirs(run_dir, exist_ok=True)
    xlsx_path = os.path.join(run_dir, f"leads-{run_id}.xlsx")
    csv_path = os.path.join(run_dir, f"leads-{run_id}.csv")
    with open(xlsx_path, "wb") as fh:
        fh.write(b"xlsx")
    with open(csv_path, "w", encoding="utf-8") as fh:
        fh.write("csv")
    return xlsx_path, csv_path


def _seed_done_run(db, base: str, sub_id: str, run_id: str, finished_at: dt.datetime) -> None:
    xlsx_path, csv_path = _write_artifacts(base, run_id)
    db.add(Run(
        id=run_id, subscriber_id=sub_id,
        your_business="lead-gen", target="homeowners", area="Phoenix, AZ",
        status="done", stage="done", progress=100, message="done",
        coverage_notes=[], lead_count=1,
        xlsx_path=xlsx_path, csv_path=csv_path,
        finished_at=finished_at,
    ))


def test_completed_run_artifacts_evicted_beyond_cap(monkeypatch, tmp_path):
    Session = _memory_sessionmaker()
    monkeypatch.setattr(runner, "SessionLocal", Session)
    monkeypatch.setattr(runner, "DATA_DIR", str(tmp_path))
    # Keep only the newest 2 completed runs per subscriber; globally generous so the per-subscriber
    # cap is what bites here.
    monkeypatch.setattr(runner, "_MAX_COMPLETED_RUNS_PER_SUBSCRIBER", 2)
    monkeypatch.setattr(runner, "_MAX_COMPLETED_RUNS_TOTAL", 100)

    base = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)
    db = Session()
    sub = Subscriber(email="op@example.com", run_credits=0, status="active")
    db.add(sub)
    db.flush()
    sub_id = sub.id
    # Two older completed runs already on disk (oldest first). "old0" is the oldest.
    _seed_done_run(db, str(tmp_path), sub_id, "old0", base)
    _seed_done_run(db, str(tmp_path), sub_id, "old1", base + dt.timedelta(minutes=1))
    db.commit()
    db.close()

    # A NEW run completes through _execute; its finally-clause retention sweep must fire. Stub the
    # pipeline so no network/CPU is touched — it just writes the artifact pair for the new run.
    def _stub_pipeline(*, out_dir, run_id, **_kwargs):
        os.makedirs(out_dir, exist_ok=True)
        xlsx_path = os.path.join(out_dir, f"leads-{run_id}.xlsx")
        csv_path = os.path.join(out_dir, f"leads-{run_id}.csv")
        with open(xlsx_path, "wb") as fh:
            fh.write(b"xlsx")
        with open(csv_path, "w", encoding="utf-8") as fh:
            fh.write("csv")
        return _StubResult(xlsx_path, csv_path)

    monkeypatch.setattr(runner, "run_pipeline", _stub_pipeline)

    prep = Session()
    prep.add(Run(
        id="new2", subscriber_id=sub_id,
        your_business="lead-gen", target="homeowners", area="Phoenix, AZ",
        status="queued", stage="queued", coverage_notes=[],
    ))
    prep.commit()
    prep.close()

    runner._execute("new2", sub_id)

    check = Session()
    try:
        # Newest two runs are retained: files on disk, paths intact, not evicted.
        for keep in ("old1", "new2"):
            row = check.get(Run, keep)
            assert row.stage != "evicted", keep
            assert row.xlsx_path and os.path.exists(row.xlsx_path), keep
            assert row.csv_path and os.path.exists(row.csv_path), keep

        # The oldest completed run is evicted: on-disk dir gone, paths cleared, stage flags it so a
        # later download returns a clean 409 rather than dangling on a deleted file.
        evicted = check.get(Run, "old0")
        assert evicted.stage == "evicted"
        assert evicted.xlsx_path is None
        assert evicted.csv_path is None
        assert not os.path.exists(os.path.join(str(tmp_path), "old0"))
    finally:
        check.close()

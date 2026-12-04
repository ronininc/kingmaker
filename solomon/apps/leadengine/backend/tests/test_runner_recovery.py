"""Hermetic recovery test — no network, in-memory SQLite.

A restart empties the in-process ThreadPoolExecutor, so runs left non-terminal in the DB are
orphaned. reconcile_pending_runs (wired into app startup) must resubmit 'queued' rows and mark
'running' rows (interrupted mid-flight) as 'error' while refunding their debited credit.

Run:  cd apps/leadengine/backend && pytest -q tests/test_runner_recovery.py
"""
from __future__ import annotations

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


def _mk_run(status: str, sub_id: str) -> Run:
    return Run(
        subscriber_id=sub_id,
        your_business="lead-gen",
        target="homeowners",
        area="Phoenix, AZ",
        status=status,
        stage=status,
        message="",
        coverage_notes=[],
    )


def test_reconcile_resubmits_queued_and_refunds_interrupted_running(monkeypatch):
    Session = _memory_sessionmaker()
    monkeypatch.setattr(runner, "SessionLocal", Session)

    # Spy with submit_run's REAL two-arg signature (run_id, subscriber_id). A one-arg stub would
    # mask the startup-crash bug where reconcile_pending_runs resubmits with a single positional
    # arg and raises TypeError against the real signature.
    submitted: list[tuple[str, str]] = []
    monkeypatch.setattr(
        runner, "submit_run",
        lambda run_id, subscriber_id: submitted.append((run_id, subscriber_id)),
    )

    db = Session()
    sub = Subscriber(email="op@example.com", run_credits=0, status="active")
    db.add(sub)
    db.flush()
    sub_id = sub.id
    queued = _mk_run("queued", sub_id)
    running = _mk_run("running", sub_id)
    db.add_all([queued, running])
    db.commit()
    queued_id, running_id = queued.id, running.id
    db.close()

    # Must not raise TypeError: reconcile resubmits queued rows through submit_run's real signature.
    runner.reconcile_pending_runs()

    check = Session()
    try:
        # queued run was handed back to the executor with BOTH its run_id and its subscriber_id
        assert submitted == [(queued_id, sub_id)]
        assert check.get(Run, queued_id).status == "queued"

        # running run was interrupted mid-flight: marked error, terminal
        stuck = check.get(Run, running_id)
        assert stuck.status == "error"
        assert stuck.progress == 100
        assert stuck.finished_at is not None

        # and its debited credit was refunded so the customer isn't charged for a dead run
        assert check.get(Subscriber, sub.id).run_credits == 1
    finally:
        check.close()

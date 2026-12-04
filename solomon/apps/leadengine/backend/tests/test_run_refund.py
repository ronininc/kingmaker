"""Hermetic proof (runner:refund-failed-run) — no network, in-memory SQLite.

A paid run debits one credit at create_run(). If the run then FAILS terminally — an empty acquisition
(RunResult.failed, orchestrator:refund-empty-seed) or any pipeline/export/DB exception after the debit
(Codex P1) — the runner must mark the run 'error' AND refund the one credit, exactly once. The refund is
gated by Run.credit_refunded so recovery, the failure branch, and retries can never double-refund.

Run:  cd apps/leadengine/backend && pytest -q tests/test_run_refund.py
"""
from __future__ import annotations

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base
from app.jobs import runner
from app.models import Run, Subscriber
from app.pipeline.orchestrator import RunResult


def _sessionmaker():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True, expire_on_commit=False)


def _seed(Session, credits: int = 0):
    db = Session()
    sub = Subscriber(email="buyer@example.com", run_credits=credits, status="active")
    db.add(sub)
    db.flush()
    run = Run(subscriber_id=sub.id, your_business="lead-gen", target="homeowners",
              area="Phoenix, AZ", status="queued", stage="queued", message="", coverage_notes=[])
    db.add(run)
    db.commit()
    ids = (run.id, sub.id)
    db.close()
    return ids


def test_empty_seed_marks_error_and_refunds_once(monkeypatch):
    Session = _sessionmaker()
    monkeypatch.setattr(runner, "SessionLocal", Session)
    run_id, sub_id = _seed(Session, credits=0)  # the one purchased credit was already spent on this run

    # The pipeline returns a terminal empty-acquisition failure (no candidates), not a done workbook.
    monkeypatch.setattr(runner, "run_pipeline",
                        lambda **kw: RunResult(coverage_notes=["Overpass down"], industry="generic",
                                               failed=True, failure_reason="No candidates found"))
    runner._execute(run_id, sub_id)

    db = Session()
    run = db.get(Run, run_id)
    sub = db.get(Subscriber, sub_id)
    assert run.status == "error", f"an empty acquisition must be 'error', got {run.status!r}"
    assert run.lead_count == 0 and not run.xlsx_path, "no empty workbook should be exported"
    assert sub.run_credits == 1, f"the debited credit must be refunded, got {sub.run_credits}"
    assert run.credit_refunded is True
    db.close()

    # Idempotency: a second terminalize (e.g. restart recovery over the same row) must NOT refund again.
    runner.reconcile_pending_runs()  # run is already terminal → not 'running'/'queued'; refund marker holds
    db = Session()
    assert db.get(Subscriber, sub_id).run_credits == 1, "a run must never be refunded twice"
    db.close()


def test_pipeline_exception_marks_error_and_refunds(monkeypatch):
    Session = _sessionmaker()
    monkeypatch.setattr(runner, "SessionLocal", Session)
    run_id, sub_id = _seed(Session, credits=0)

    def _boom(**kw):
        raise RuntimeError("transient storage failure")

    monkeypatch.setattr(runner, "run_pipeline", _boom)
    runner._execute(run_id, sub_id)

    db = Session()
    run = db.get(Run, run_id)
    sub = db.get(Subscriber, sub_id)
    assert run.status == "error", "an exception after the debit must terminalize the run as 'error'"
    assert "failed" in (run.message or "").lower()
    assert sub.run_credits == 1, "an exception-failed run must refund the debited credit"
    assert run.credit_refunded is True
    db.close()

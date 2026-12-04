"""Threaded background runner. Each run executes in a worker thread and updates its DB row's progress,
so GET /runs/{id} reflects live status. A run never hangs: failures mark the row 'error'.
"""
from __future__ import annotations

import datetime as dt
import os
import shutil
import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from sqlalchemy import update
from sqlalchemy.orm import Session

from ..db import SessionLocal
from ..models import Lead, Run, Subscriber
from ..pipeline.orchestrator import run_pipeline

_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="leadrun")
DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "data", "runs"))

# Storage cap / eviction for completed run artifacts (mirrors the App Forge build-eviction pattern).
# Every successful paid run writes a per-run dir (leads-{run_id}.xlsx + .csv) into the PERSISTENT
# leadengine-data volume; the pending counters bound concurrency, not disk, so an active subscriber
# can serially produce runs until the volume is exhausted (then the DB + later exports fail). After
# each run finishes we retain only the newest N completed runs per subscriber (and globally) and evict
# the rest OLDEST-FIRST by finished_at: delete the on-disk artifact dir and clear the DB row's
# xlsx_path/csv_path (stage "evicted") so a later download returns a clear 409 "gone" instead of a
# dangling path. Env-tunable; a negative cap disables that dimension.
_MAX_COMPLETED_RUNS_PER_SUBSCRIBER = int(os.getenv("LEADENGINE_MAX_COMPLETED_RUNS_PER_SUBSCRIBER", "20"))
_MAX_COMPLETED_RUNS_TOTAL = int(os.getenv("LEADENGINE_MAX_COMPLETED_RUNS", "200"))

# Only 2 workers drain the queue, so runs submitted faster than that pile up as unbounded in-memory
# Futures — each later consuming model/BaaS/storage capacity. Cap the in-flight (queued + running)
# backlog globally and per subscriber, and reject submissions past the cap instead of queueing them.
_MAX_PENDING_GLOBAL = int(os.environ.get("LEADENGINE_MAX_PENDING_RUNS", "64"))
_MAX_PENDING_PER_SUBSCRIBER = int(os.environ.get("LEADENGINE_MAX_PENDING_RUNS_PER_SUBSCRIBER", "4"))

_pending_lock = threading.Lock()
_pending_total = 0
_pending_by_subscriber: dict[str, int] = {}


class PendingRunLimitError(Exception):
    """Raised when submitting a run would exceed the global or per-subscriber pending backlog."""

    def __init__(self, scope: str) -> None:
        self.scope = scope
        super().__init__(f"pending run limit reached ({scope})")


def _release_slot(subscriber_id: str) -> None:
    global _pending_total
    with _pending_lock:
        if _pending_total > 0:
            _pending_total -= 1
        remaining = _pending_by_subscriber.get(subscriber_id, 0) - 1
        if remaining > 0:
            _pending_by_subscriber[subscriber_id] = remaining
        else:
            _pending_by_subscriber.pop(subscriber_id, None)


def _refund_one_credit(db: Session, run_id: str, subscriber_id: str) -> None:
    """Idempotently refund the one credit debited when the run was created, if it terminally failed.

    The marker flip (credit_refunded false->true) is an atomic conditional UPDATE that GATES the
    increment, so a run is refunded at most once even across the failure path, restart recovery, and
    retries. The caller commits (together with the run's terminal-status update). Admins are unlimited,
    so no credit is restored for them (the marker is still set so the accounting stays consistent)."""
    marked = db.execute(
        update(Run).where(Run.id == run_id, Run.credit_refunded.is_(False)).values(credit_refunded=True)
    ).rowcount
    if marked != 1:
        return  # already refunded (or the run row is gone) — never double-refund
    sub = db.get(Subscriber, subscriber_id)
    if sub is not None and not sub.is_admin:
        db.execute(
            update(Subscriber).where(Subscriber.id == subscriber_id).values(run_credits=Subscriber.run_credits + 1)
        )


def submit_run(run_id: str, subscriber_id: str) -> None:
    global _pending_total
    with _pending_lock:
        if _pending_total >= _MAX_PENDING_GLOBAL:
            raise PendingRunLimitError("global")
        if _pending_by_subscriber.get(subscriber_id, 0) >= _MAX_PENDING_PER_SUBSCRIBER:
            raise PendingRunLimitError("subscriber")
        _pending_total += 1
        _pending_by_subscriber[subscriber_id] = _pending_by_subscriber.get(subscriber_id, 0) + 1
    try:
        _EXECUTOR.submit(_execute, run_id, subscriber_id)
    except BaseException:
        _release_slot(subscriber_id)
        raise


def reconcile_pending_runs() -> None:
    """Recover runs orphaned by a restart. The in-process executor holds no futures across a
    restart, so rows left non-terminal are stranded: nothing reloads them. Resubmit rows still
    'queued' (never started); mark rows stuck 'running' (interrupted mid-flight) as 'error' and
    refund the credit debited when the run was created, so the customer isn't charged for a run
    that can never finish.
    """
    db = SessionLocal()
    try:
        for run in db.query(Run).filter(Run.status == "running").all():
            run.status, run.stage, run.progress = "error", "error", 100
            run.message = "Run interrupted by a server restart; credit refunded."
            run.finished_at = _now()
            # Idempotent (marker-gated) refund — the same helper the live failure paths use, so a run
            # can never be refunded twice across recovery, the failure branch, and retries.
            _refund_one_credit(db, run.id, run.subscriber_id)
        queued = [
            (r.id, r.subscriber_id)
            for r in db.query(Run).filter(Run.status == "queued").all()
        ]
        db.commit()
    finally:
        db.close()
    for run_id, subscriber_id in queued:
        submit_run(run_id, subscriber_id)


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _evict_run_artifacts(run: Run) -> None:
    """Delete a completed run's on-disk artifact dir and mark the row artifact-evicted.

    The DB row is KEPT (run history stays honest) but its export paths are nulled and the stage is
    set to "evicted", so download_xlsx/download_csv return a clear 409 "not_ready" instead of a 500
    on a dangling path. Idempotent: rmtree is best-effort and re-nulling already-null paths is a
    no-op.
    """
    shutil.rmtree(os.path.join(DATA_DIR, run.id), ignore_errors=True)
    run.xlsx_path = None
    run.csv_path = None
    run.stage = "evicted"
    run.message = "Export evicted (storage cap reached); re-run to regenerate."


def _evict_completed_runs() -> None:
    """Retention sweep run after each run finishes; bounds the persistent leadengine-data volume.

    Candidates are completed ('done') runs not already evicted. Keep the newest
    _MAX_COMPLETED_RUNS_PER_SUBSCRIBER per subscriber AND the newest _MAX_COMPLETED_RUNS_TOTAL
    globally; evict everything else oldest-first by finished_at. Best-effort and fully isolated on
    its own session so a failure here never affects the run it followed.
    """
    db = SessionLocal()
    try:
        rows = (
            db.query(Run)
            .filter(Run.status == "done", Run.finished_at.isnot(None), Run.stage != "evicted")
            .order_by(Run.finished_at.desc())  # newest first; slice tail = oldest
            .all()
        )
        to_evict: set[str] = set()
        # Global cap: everything past the newest N overall.
        if _MAX_COMPLETED_RUNS_TOTAL >= 0:
            for row in rows[_MAX_COMPLETED_RUNS_TOTAL:]:
                to_evict.add(row.id)
        # Per-subscriber cap: within each subscriber, everything past the newest N.
        if _MAX_COMPLETED_RUNS_PER_SUBSCRIBER >= 0:
            seen: dict[str, int] = defaultdict(int)
            for row in rows:  # already newest-first
                seen[row.subscriber_id] += 1
                if seen[row.subscriber_id] > _MAX_COMPLETED_RUNS_PER_SUBSCRIBER:
                    to_evict.add(row.id)
        if not to_evict:
            return
        for row in rows:
            if row.id in to_evict:
                _evict_run_artifacts(row)
        db.commit()
    except Exception:  # noqa: BLE001 — retention is best-effort; never break the run path
        try:
            db.rollback()
        except Exception:
            pass
    finally:
        db.close()


def _execute(run_id: str, subscriber_id: str) -> None:
    db = SessionLocal()
    try:
        run = db.get(Run, run_id)
        if run is None:
            return
        run.status, run.stage, run.progress, run.message = "running", "starting", 1, "Starting…"
        db.commit()

        def progress(stage: str, pct: int, msg: str) -> None:
            row = db.get(Run, run_id)
            if row is not None:
                row.stage, row.progress, row.message = stage, pct, msg
                db.commit()

        override = run.industry if run.industry and run.industry != "generic" else None
        result = run_pipeline(
            your_business=run.your_business,
            target=run.target,
            area=run.area,
            out_dir=os.path.join(DATA_DIR, run_id),
            run_id=run_id,
            industry_override=override,
            deal_value_driver=run.deal_value_driver,
            progress=progress,
        )

        run = db.get(Run, run_id)
        run.coverage_notes = result.coverage_notes
        run.industry = result.industry

        if result.blocked:
            run.status, run.stage, run.progress = "error", "blocked", 100
            run.message = result.block_reason
            run.finished_at = _now()
            db.commit()
            return

        if result.failed:
            # Terminal acquisition failure (e.g. an empty seed — Nominatim/Overpass down/rate-limited).
            # The customer paid for a lead set and got nothing, so mark the run 'error' AND refund the
            # debited credit — never export a done-but-empty workbook that silently spends the credit.
            run.status, run.stage, run.progress = "error", "error", 100
            run.message = result.failure_reason or "Run failed: no leads acquired"
            run.finished_at = _now()
            _refund_one_credit(db, run_id, subscriber_id)
            db.commit()
            return

        for rank, rec in enumerate(result.leads, start=1):
            db.add(Lead(
                run_id=run_id, rank=rank, money_score=rec.money_score, tier=rec.tier,
                business_name=rec.business_name, payload=rec.to_dict(),
            ))
        run.lead_count = len(result.leads)
        run.xlsx_path = result.xlsx_path
        run.csv_path = result.csv_path
        run.status, run.stage, run.progress = "done", "done", 100
        run.message = f"Produced {len(result.leads)} ranked leads"
        run.finished_at = _now()
        db.commit()

    except Exception as exc:  # noqa: BLE001 — never leave a run hung
        try:
            # A failing commit above leaves the session in a needs-rollback state; without this
            # rollback the recovery db.get()/commit() would raise PendingRollbackError (swallowed
            # below), stranding the paid run at its old status instead of marking it 'error'.
            db.rollback()
            row = db.get(Run, run_id)
            if row is not None:
                row.status, row.stage, row.progress = "error", "error", 100
                row.message = f"Run failed: {exc}"
                row.finished_at = _now()
                # A pipeline/export/DB failure after create_run() already debited the credit must not
                # leave the customer paying for zero leads — refund the one credit (idempotently), in the
                # SAME transaction that terminalizes the run.
                _refund_one_credit(db, run_id, subscriber_id)
                db.commit()
        except Exception:
            pass
    finally:
        db.close()
        _release_slot(subscriber_id)
        # Retention sweep AFTER the row/session is closed: bound the persistent leadengine-data
        # volume by evicting old completed-run artifacts beyond the per-subscriber/global cap.
        # Best-effort.
        _evict_completed_runs()

"""Run endpoints: start a run, poll status, download the spreadsheet. All gated on an active subscription."""
from __future__ import annotations

import os

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import FileResponse
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..auth import require_signed_in
from ..compliance.gate import screen_intended_use
from ..db import get_db
from ..jobs.runner import PendingRunLimitError, submit_run
from ..models import Run, Subscriber
from ..packs import resolve_pack
from ..schemas import RunCreate, RunOut

router = APIRouter(prefix="/runs", tags=["runs"])

_XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _owned_run(run_id: str, sub: Subscriber, db: Session) -> Run:
    run = db.get(Run, run_id)
    if run is None or run.subscriber_id != sub.id:
        raise HTTPException(status_code=404, detail="run_not_found")
    return run


def _debit_one_credit(db: Session, sub: Subscriber) -> bool:
    """Consume one run credit atomically (admin = unlimited).

    A single conditional UPDATE (``run_credits = run_credits - 1 WHERE run_credits > 0``) is the
    debit and the guard in one indivisible statement, so two concurrent runs can never both read the
    same lone credit and both proceed. Returns False when no credit remained (rowcount 0); the balance
    never goes negative. The caller commits (together with the Run insert)."""
    if sub.is_admin:
        return True
    result = db.execute(
        update(Subscriber)
        .where(Subscriber.id == sub.id, Subscriber.run_credits > 0)
        .values(run_credits=Subscriber.run_credits - 1)
    )
    return result.rowcount == 1


@router.post("", response_model=RunOut, status_code=201)
def create_run(
    body: RunCreate,
    sub: Subscriber = Depends(require_signed_in),
    db: Session = Depends(get_db),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> RunOut:
    # IDEMPOTENCY (Codex 3827862736). A paid POST /runs whose response is lost/timed out can be retried by
    # ordinary transport; without a key each retry would debit ANOTHER $500 credit and launch a duplicate
    # run. When the caller supplies an Idempotency-Key, a run already recorded under (subscriber, key) is
    # returned as-is — no second debit, no duplicate run. Bounded so the header cannot be abused as storage.
    key = (idempotency_key or "").strip()[:80] or None
    if key is not None:
        existing = (
            db.query(Run)
            .filter(Run.subscriber_id == sub.id, Run.idempotency_key == key)
            .first()
        )
        if existing is not None:
            return RunOut.from_run(existing)

    # FCRA hard block BEFORE charging: a compliance-refused use must never consume a purchased
    # credit (the pipeline screens again as defence-in-depth, but by then the credit is already spent).
    blocked, reason = screen_intended_use(body.your_business, body.target)
    if blocked:
        raise HTTPException(status_code=422, detail=reason)

    # Pay-per-run: a run consumes one purchased lead-set credit (admin = unlimited). Debit ATOMICALLY (a
    # single conditional UPDATE) so two concurrent requests can never both fund a run from one credit; the
    # credit is refunded below if the submission is rejected, so a rejected run still burns nothing.
    if not _debit_one_credit(db, sub):
        raise HTTPException(status_code=402, detail="purchase_required")
    pack = resolve_pack(body.your_business, body.target, body.industry)
    run = Run(
        subscriber_id=sub.id,
        idempotency_key=key,
        your_business=body.your_business,
        target=body.target,
        area=body.area,
        industry=pack["industry"],
        deal_value_driver=body.deal_value_driver,
        status="queued",
        stage="queued",
        message="Queued",
        coverage_notes=[],
    )
    db.add(run)
    try:
        db.commit()  # the atomic debit and the run row commit together
    except IntegrityError:
        # A concurrent identical retry won the unique (subscriber, idempotency_key) race. The debit and the
        # insert roll back together (no credit spent), so return the run the other request created rather
        # than charging twice.
        db.rollback()
        if key is not None:
            existing = (
                db.query(Run)
                .filter(Run.subscriber_id == sub.id, Run.idempotency_key == key)
                .first()
            )
            if existing is not None:
                return RunOut.from_run(existing)
        raise
    db.refresh(run)
    # Enforce the pending-run backlog cap: a rejected submission must neither keep the charged credit nor
    # leave an orphan queued row — refund the credit (atomically) and drop the row.
    try:
        submit_run(run.id, sub.id)
    except PendingRunLimitError:
        if not sub.is_admin:
            db.execute(
                update(Subscriber)
                .where(Subscriber.id == sub.id)
                .values(run_credits=Subscriber.run_credits + 1)
            )
        db.delete(run)
        db.commit()
        raise HTTPException(status_code=429, detail="too_many_pending_runs")
    return RunOut.from_run(run)


@router.get("/{run_id}", response_model=RunOut)
def get_run(
    run_id: str,
    sub: Subscriber = Depends(require_signed_in),
    db: Session = Depends(get_db),
) -> RunOut:
    return RunOut.from_run(_owned_run(run_id, sub, db))


@router.get("/{run_id}/leads.xlsx")
def download_xlsx(
    run_id: str,
    sub: Subscriber = Depends(require_signed_in),
    db: Session = Depends(get_db),
):
    run = _owned_run(run_id, sub, db)
    if not run.xlsx_path or not os.path.exists(run.xlsx_path):
        raise HTTPException(status_code=409, detail="not_ready")
    return FileResponse(run.xlsx_path, media_type=_XLSX_MIME, filename=f"ronin-leads-{run_id}.xlsx")


@router.get("/{run_id}/leads.csv")
def download_csv(
    run_id: str,
    sub: Subscriber = Depends(require_signed_in),
    db: Session = Depends(get_db),
):
    run = _owned_run(run_id, sub, db)
    if not run.csv_path or not os.path.exists(run.csv_path):
        raise HTTPException(status_code=409, detail="not_ready")
    return FileResponse(run.csv_path, media_type="text/csv", filename=f"ronin-leads-{run_id}.csv")

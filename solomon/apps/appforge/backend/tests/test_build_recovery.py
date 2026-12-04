"""Hermetic recovery test — no network, no model, in-memory SQLite.

A restart empties the in-process ThreadPoolExecutor, so builds left non-terminal in the DB are
orphaned: nothing reloads them and a subscriber polling GET /builds/{id} waits forever on a
'queued'/'running' row that will never run. reconcile_pending_builds (wired into app startup) must
resubmit 'queued' rows and mark 'running' rows (interrupted mid-flight) as 'error'.

Run:  cd apps/appforge/backend && pytest -q tests/test_build_recovery.py
"""
from __future__ import annotations

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import main
from app.db import Base
from app.models import Build, Subscriber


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


def _mk_build(status: str, sub_id: str) -> Build:
    return Build(
        subscriber_id=sub_id,
        prompt="A booking app for my barbershop",
        status=status,
        stage=status,
        message="",
        steps=[],
        spec={},
    )


def test_reconcile_resubmits_queued_and_errors_interrupted_running(monkeypatch):
    Session = _memory_sessionmaker()
    monkeypatch.setattr(main, "SessionLocal", Session)

    submitted: list[tuple[str, str]] = []
    monkeypatch.setattr(
        main, "submit_build", lambda build_id, subscriber_id: submitted.append((build_id, subscriber_id))
    )

    db = Session()
    sub = Subscriber(email="op@example.com", status="active")
    db.add(sub)
    db.flush()
    queued = _mk_build("queued", sub.id)
    running = _mk_build("running", sub.id)
    db.add_all([queued, running])
    db.commit()
    queued_id, running_id, sub_id = queued.id, running.id, sub.id
    db.close()

    main.reconcile_pending_builds()

    check = Session()
    try:
        # queued build was handed back to the executor with the correct (build_id, subscriber_id)
        assert submitted == [(queued_id, sub_id)]
        assert check.get(Build, queued_id).status == "queued"

        # running build was interrupted mid-flight: marked error, terminal, no longer hanging
        stuck = check.get(Build, running_id)
        assert stuck.status == "error"
        assert stuck.progress == 100
        assert stuck.finished_at is not None
        assert "restart" in stuck.message.lower()
    finally:
        check.close()


def test_reconcile_over_capacity_marks_terminal_and_continues_startup(monkeypatch):
    # Codex 3827862721: when the DB holds MORE queued rows than the (possibly just-lowered) pending cap,
    # submit_build raises PendingBuildLimitError past the cap. reconcile runs inside the FastAPI lifespan,
    # so that exception must NOT escape and abort startup. The excess rows are marked terminal (error) and
    # reconcile returns normally.
    from app.jobs.runner import PendingBuildLimitError

    Session = _memory_sessionmaker()
    monkeypatch.setattr(main, "SessionLocal", Session)

    CAP = 3
    accepted: list[str] = []

    def fake_submit(build_id, subscriber_id):
        if len(accepted) >= CAP:
            raise PendingBuildLimitError("pending cap reached")
        accepted.append(build_id)

    monkeypatch.setattr(main, "submit_build", fake_submit)

    db = Session()
    sub = Subscriber(email="op@example.com", status="active")
    db.add(sub)
    db.flush()
    ids = []
    for _ in range(5):  # 5 queued, cap 3 → 2 excess
        b = _mk_build("queued", sub.id)
        db.add(b)
        db.flush()
        ids.append(b.id)
    db.commit()
    db.close()

    # Pre-fix: PendingBuildLimitError escapes here and the whole service fails to start.
    main.reconcile_pending_builds()

    check = Session()
    try:
        statuses = [check.get(Build, i).status for i in ids]
        assert statuses.count("queued") == CAP, f"the {CAP} that fit stay queued: {statuses}"
        assert statuses.count("error") == 2, f"the 2 excess are marked terminal: {statuses}"
        for i in ids:
            b = check.get(Build, i)
            if b.status == "error":
                assert b.progress == 100 and b.finished_at is not None
                assert "capacity" in b.message.lower() or "resubmit" in b.message.lower()
    finally:
        check.close()

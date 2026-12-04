"""Regression: a build whose final db.commit() raises must still reach 'error' status.

If a commit inside the runner's try-body fails, the SQLAlchemy session is left in a
needs-rollback state. The except handler then calls db.get()/db.commit() on that same
session — which raises PendingRollbackError, gets swallowed by the nested catch, and
leaves the build stranded at its previous status forever. The runner must db.rollback()
before the failure-status update so the build is reliably marked 'error'.

Hermetic: in-memory SQLite (StaticPool, shared connection), no network. The failure is a
GENUINE SQLAlchemy failed transaction (duplicate-PK flush), so the session really enters
the needs-rollback state a live DB error would produce — not a hand-faked exception.

Run:  cd apps/appforge/backend && pytest -q tests/test_runner_rollback.py
"""
from __future__ import annotations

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


class _FailingCommitSession:
    """Delegates to a real session, but triggers a GENUINE failed transaction on the Nth commit.

    On the target commit it inserts a row with a duplicate primary key and flushes, so the real
    SQLAlchemy session enters its needs-rollback state exactly as a live commit error would. Every
    subsequent get()/commit() on it raises PendingRollbackError until rollback() is called.
    """

    def __init__(self, real, fail_on_commit_number: int, build_id: str):
        self._real = real
        self._fail_on = fail_on_commit_number
        self._build_id = build_id
        self._commits = 0

    def commit(self):
        self._commits += 1
        if self._commits == self._fail_on:
            self._real.add(Build(id=self._build_id, subscriber_id="s1", prompt="dup"))
            self._real.flush()  # raises IntegrityError; session now needs rollback
        return self._real.commit()

    def __getattr__(self, name):
        return getattr(self._real, name)


def _seed_build(SessionMaker, build_id: str) -> None:
    s = SessionMaker()
    s.add(Subscriber(id="s1", email="op@example.com", status="active"))
    s.add(Build(id=build_id, subscriber_id="s1", prompt="build me a todo app", status="queued"))
    s.commit()
    s.close()


def test_failed_final_commit_still_marks_build_error(monkeypatch):
    engine = _make_engine()
    SessionMaker = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    build_id = "build_fail"
    _seed_build(SessionMaker, build_id)

    monkeypatch.setattr(
        runner, "run_build",
        lambda **kw: BuildResult(app_name="Todo", plan_source="heuristic"),
    )

    def _session_factory():
        return _FailingCommitSession(SessionMaker(), fail_on_commit_number=2, build_id=build_id)

    monkeypatch.setattr(runner, "SessionLocal", _session_factory)

    runner._execute(build_id, "sub-x")

    check = SessionMaker()
    row = check.get(Build, build_id)
    assert row is not None
    # Without the db.rollback() fix this stays "running" (PendingRollbackError swallowed).
    assert row.status == "error", f"expected build marked 'error', got {row.status!r}"
    assert "failed" in (row.message or "").lower()
    check.close()


def test_sanity_normal_build_reaches_done(monkeypatch):
    """Guardrail: the failure-injection harness doesn't break the happy path."""
    engine = _make_engine()
    SessionMaker = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    build_id = "build_ok"
    _seed_build(SessionMaker, build_id)

    monkeypatch.setattr(
        runner, "run_build",
        lambda **kw: BuildResult(app_name="Todo", plan_source="heuristic"),
    )
    monkeypatch.setattr(runner, "SessionLocal", SessionMaker)

    runner._execute(build_id, "sub-x")

    check = SessionMaker()
    row = check.get(Build, build_id)
    assert row.status == "done"
    check.close()

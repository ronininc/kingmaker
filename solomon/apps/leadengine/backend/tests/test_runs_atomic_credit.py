"""Concurrency proof for the pay-per-run credit debit (P1).

Two overlapping /runs for a one-credit subscriber must not both proceed: one credit can fund exactly
one run, and the balance must never go negative. The debit is a single conditional UPDATE, so a stale
read from a second concurrent request cannot double-spend.

Run:  cd apps/leadengine/backend && pytest -q tests/test_runs_atomic_credit.py
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.db import Base
from app.models import Subscriber
from app.routers.runs import _debit_one_credit


@pytest.fixture()
def sessions(tmp_path):
    # A file-backed SQLite DB gives two independent connections real transaction isolation,
    # so we can reproduce two requests each reading the credit balance before either writes.
    engine = create_engine(f"sqlite:///{tmp_path / 'race.db'}", future=True)
    Base.metadata.create_all(bind=engine)
    Local = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    seed = Local()
    seed.add(Subscriber(id="s1", email="one@credit.test", run_credits=1, status="active"))
    seed.commit()
    seed.close()
    yield Local
    engine.dispose()


def test_two_concurrent_debits_only_one_wins(sessions):
    Local = sessions
    db_a, db_b = Local(), Local()
    # Both requests load the subscriber first — each observes the single credit (the race window).
    sub_a = db_a.get(Subscriber, "s1")
    sub_b = db_b.get(Subscriber, "s1")
    assert sub_a.run_credits == 1 and sub_b.run_credits == 1

    ok_a = _debit_one_credit(db_a, sub_a)
    db_a.commit()
    ok_b = _debit_one_credit(db_b, sub_b)
    db_b.commit()
    db_a.close()
    db_b.close()

    # Exactly one debit may succeed; the other is refused (insufficient credit).
    assert [ok_a, ok_b].count(True) == 1, "one credit funded two runs"
    assert [ok_a, ok_b].count(False) == 1

    check = Local()
    balance = check.get(Subscriber, "s1").run_credits
    check.close()
    assert balance == 0, f"credit balance must be 0, never negative; got {balance}"


def test_debit_refused_at_zero_never_negative(sessions):
    Local = sessions
    db = Local()
    sub = db.get(Subscriber, "s1")
    assert _debit_one_credit(db, sub) is True   # 1 -> 0
    db.commit()
    assert _debit_one_credit(db, sub) is False  # 0 -> refused, stays 0
    db.commit()
    db.refresh(sub)
    assert sub.run_credits == 0
    db.close()


def test_admin_is_unlimited(sessions):
    Local = sessions
    db = Local()
    db.add(Subscriber(id="admin1", email="admin@credit.test", run_credits=0, is_admin=True, status="active"))
    db.commit()
    admin = db.get(Subscriber, "admin1")
    assert _debit_one_credit(db, admin) is True
    assert _debit_one_credit(db, admin) is True  # unlimited, no credit consumed
    db.refresh(admin)
    assert admin.run_credits == 0
    db.close()

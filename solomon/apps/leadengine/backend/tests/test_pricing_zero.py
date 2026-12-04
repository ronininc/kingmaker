"""Hermetic pricing test — no network, in-memory SQLite.

Proves the free-offer bug is fixed: when the admin sets amount_cents to 0 (a free lead set), the next
read must honor 0 and MUST NOT silently restore the $500 default. Before the fix, get_pricing treated
0 as falsy ("unset") and fell back to DEFAULT, so checkout charged $500 right after the admin was told
it was free.

Run:  cd apps/leadengine/backend && pytest -q tests/test_pricing_zero.py
"""
from __future__ import annotations

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import pricing
from app.db import Base
from app.models import Setting  # noqa: F401  (register table on Base.metadata)


def _session():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, future=True)()


def test_configured_zero_price_is_honored_not_reverted_to_default():
    db = _session()
    try:
        assert pricing.DEFAULT["amount_cents"] != 0  # guard: default is a real charge

        pricing.set_pricing(db, amount_cents=0)
        got = pricing.get_pricing(db)

        # A configured free offer must round-trip as 0, not snap back to the $500 default.
        assert got["amount_cents"] == 0
    finally:
        db.close()

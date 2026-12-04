"""Pay-per-run pricing must display one-time, never monthly (Codex Wave 12 finding 3827060051).

Lead Engine checkout is a one-time Stripe charge (mode=payment) that grants one run credit — NOT a
subscription. The admin price editor used to POST interval="month" and prompt for a "monthly price", so
/billing/config advertised "$X / month" while Stripe actually made a one-time charge — misrepresenting the
product. The fix persists interval="one_time". This pins the display CONTRACT (one_time -> "per lead set")
and guards the frontend editor against regressing to "month".

Run:  cd apps/leadengine/backend && pytest -q tests/test_pricing_one_time_display.py
"""
from __future__ import annotations

import pathlib

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import pricing
from app.db import Base
from app.models import Setting  # noqa: F401  (register table on Base.metadata)


def _session():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool, future=True)
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, future=True)()


def test_pay_per_run_displays_one_time_not_monthly():
    db = _session()
    try:
        # The product default is pay-per-run (one purchase = one lead set).
        assert pricing.DEFAULT["interval"] == "one_time"
        # The FIXED frontend persists interval="one_time" — it must render "per lead set", never a month.
        saved = pricing.set_pricing(db, amount_cents=50000, currency="usd", interval="one_time")
        assert pricing.get_pricing(db)["interval"] == "one_time"
        shown = pricing.display(saved)
        assert "per lead set" in shown, f"a one-time price must read 'per lead set', got {shown!r}"
        assert "month" not in shown, f"a pay-per-run price must NEVER advertise a month, got {shown!r}"
        # CONTRAST — the pre-fix payload (interval='month') is exactly the misrepresentation the finding
        # describes: Stripe still one-time-charges, but the config would advertise "$500 / month".
        assert pricing.display(pricing.set_pricing(db, amount_cents=50000, currency="usd", interval="month")) == "$500 / month"
    finally:
        db.close()


def test_frontend_price_editor_persists_one_time():
    # No JS test harness exists for the static frontend, so guard the exact fixed line: the admin price editor
    # must POST interval "one_time" for this pay-per-run product (never "month").
    html = (pathlib.Path(__file__).resolve().parents[2] / "frontend" / "index.html").read_text(encoding="utf-8")
    assert 'interval: "one_time"' in html, "the price editor must persist interval 'one_time'"
    assert 'interval: "month"' not in html, "the price editor must not persist a monthly interval for a one-time product"

"""Hermetic billing tests — FastAPI TestClient + in-memory SQLite (StaticPool), no network, no Stripe.

Proves the multi-subscription guard: a subscriber who already holds a live (active/past_due) Stripe
subscription is refused a second checkout (which would double-charge), and a legitimate replacement
reuses the stored Stripe customer id instead of the raw email.

Run:  cd apps/appforge/backend && pytest -q tests/test_billing.py
"""
from __future__ import annotations

import datetime as dt
import sys
import types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import current_subscriber
from app.db import Base, get_db
from app.models import Subscriber
from app.routers import billing


@pytest.fixture
def session_factory():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)


def _client(session_factory, subscriber: Subscriber) -> TestClient:
    app = FastAPI()
    app.include_router(billing.router)

    def _db():
        db = session_factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[current_subscriber] = lambda: subscriber
    return TestClient(app)


def _seed(session_factory, **kwargs) -> Subscriber:
    db = session_factory()
    sub = Subscriber(email="buyer@example.com", **kwargs)
    db.add(sub)
    db.commit()
    db.refresh(sub)
    db.close()
    return sub


def _install_fake_stripe(monkeypatch, capture: dict):
    mod = types.ModuleType("stripe")
    mod.api_key = None
    mod._sessions = {}     # session id -> object, so retrieve() can return a real, reusable session
    mod._create_calls = 0  # how many Checkout Sessions were minted — a duplicate would be 2

    class _Session:
        @staticmethod
        def create(**kwargs):
            capture.update(kwargs)
            mod._create_calls += 1
            sid = f"cs_test_{mod._create_calls}"
            obj = types.SimpleNamespace(id=sid, url=f"https://checkout.test/{sid}", status="open")
            mod._sessions[sid] = obj
            return obj

        @staticmethod
        def retrieve(session_id):
            return mod._sessions[session_id]

    mod.checkout = types.SimpleNamespace(Session=_Session)
    monkeypatch.setitem(sys.modules, "stripe", mod)
    return mod


def test_second_checkout_refused_for_active_subscriber(session_factory, monkeypatch):
    monkeypatch.setattr(billing.settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(billing.settings, "stripe_webhook_secret", "whsec_test")  # billing gate requires both
    capture: dict = {}
    _install_fake_stripe(monkeypatch, capture)

    sub = _seed(
        session_factory,
        status="active",
        stripe_customer_id="cus_live",
        stripe_subscription_id="sub_live",
    )
    client = _client(session_factory, sub)

    resp = client.post("/billing/checkout")

    assert resp.status_code == 409, resp.text
    assert resp.json()["detail"] == "already_subscribed"
    assert capture == {}  # no Stripe checkout session was ever created


def test_replacement_checkout_reuses_stored_customer(session_factory, monkeypatch):
    monkeypatch.setattr(billing.settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(billing.settings, "stripe_webhook_secret", "whsec_test")  # billing gate requires both
    monkeypatch.setattr(billing.settings, "stripe_price_id", "price_x")
    capture: dict = {}
    _install_fake_stripe(monkeypatch, capture)

    # Previously subscribed, now canceled — allowed to re-subscribe, and must attach to the same
    # Stripe customer rather than spawning a duplicate.
    sub = _seed(
        session_factory,
        status="canceled",
        stripe_customer_id="cus_prev",
        stripe_subscription_id=None,
    )
    client = _client(session_factory, sub)

    resp = client.post("/billing/checkout")

    assert resp.status_code == 200, resp.text
    assert capture["customer"] == "cus_prev"
    assert "customer_email" not in capture


def test_second_checkout_while_pending_reuses_session(session_factory, monkeypatch):
    """A subscriber who just started a checkout (link issued, webhook not yet delivered — so
    stripe_subscription_id is still null) must NOT get a second recurring subscription on a quick
    repeat call. The second /billing/checkout reuses the SAME outstanding session URL, and only one
    Stripe Checkout Session is ever created.
    """
    monkeypatch.setattr(billing.settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(billing.settings, "stripe_webhook_secret", "whsec_test")
    monkeypatch.setattr(billing.settings, "stripe_price_id", "price_x")
    capture: dict = {}
    fake = _install_fake_stripe(monkeypatch, capture)

    # No live subscription yet (webhook pending) — the old guard would let this through twice.
    sub = _seed(
        session_factory,
        status="inactive",
        stripe_customer_id=None,
        stripe_subscription_id=None,
    )
    client = _client(session_factory, sub)

    first = client.post("/billing/checkout")
    assert first.status_code == 200, first.text

    second = client.post("/billing/checkout")
    assert second.status_code == 200, second.text

    # Same session handed back, and Stripe was asked to mint exactly one — no duplicate charge.
    assert second.json()["url"] == first.json()["url"]
    assert fake._create_calls == 1


def test_orphaned_checkout_claim_is_recovered(session_factory, monkeypatch):
    """A crash (or DB write failure) BETWEEN Stripe creating the session and the commit that records its id
    leaves pending_checkout_at set but pending_checkout_session_id null. Before the fix, every retry for the
    full 24h TTL took the `not claimed` branch, had no URL to reuse, and returned 409 — locking a paying
    customer out. The orphaned claim (no session id, older than the grace) is now recoverable.
    """
    monkeypatch.setattr(billing.settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(billing.settings, "stripe_webhook_secret", "whsec_test")
    monkeypatch.setattr(billing.settings, "stripe_price_id", "price_x")
    capture: dict = {}
    fake = _install_fake_stripe(monkeypatch, capture)

    # Orphaned claim: within the 24h TTL (so the TTL-expiry branch does NOT apply) but older than the grace,
    # with no session id ever recorded — exactly the crash-between-create-and-commit state.
    stale = billing._now() - billing._ORPHAN_CHECKOUT_GRACE - dt.timedelta(minutes=1)
    sub = _seed(
        session_factory,
        status="inactive",
        stripe_customer_id=None,
        stripe_subscription_id=None,
        pending_checkout_at=stale,
        pending_checkout_session_id=None,
    )
    client = _client(session_factory, sub)

    resp = client.post("/billing/checkout")

    assert resp.status_code == 200, resp.text  # pre-fix: 409 checkout_in_progress
    assert resp.json()["url"].startswith("https://checkout.test/")
    assert fake._create_calls == 1  # a fresh session was minted to unblock the buyer


def test_fresh_in_flight_claim_without_session_still_blocks(session_factory, monkeypatch):
    """The grace must NOT let a GENUINELY concurrent in-flight request (just claimed, session id not yet
    written) be re-claimed: a second request within the grace still gets 409, so two concurrent checkouts
    cannot both proceed and double-subscribe.
    """
    monkeypatch.setattr(billing.settings, "stripe_secret_key", "sk_test_x")
    monkeypatch.setattr(billing.settings, "stripe_webhook_secret", "whsec_test")
    monkeypatch.setattr(billing.settings, "stripe_price_id", "price_x")
    capture: dict = {}
    fake = _install_fake_stripe(monkeypatch, capture)

    # Fresh claim (now), no session id yet — a request is mid-flight creating its Stripe session.
    sub = _seed(
        session_factory,
        status="inactive",
        stripe_customer_id=None,
        stripe_subscription_id=None,
        pending_checkout_at=billing._now(),
        pending_checkout_session_id=None,
    )
    client = _client(session_factory, sub)

    resp = client.post("/billing/checkout")

    assert resp.status_code == 409, resp.text
    assert resp.json()["detail"] == "checkout_in_progress"
    assert fake._create_calls == 0  # no second session minted while the first is genuinely in flight

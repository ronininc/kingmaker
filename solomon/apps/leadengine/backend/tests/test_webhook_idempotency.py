"""Hermetic test — Stripe webhook fulfillment must be idempotent (no network, no real Stripe).

Proves: delivering the SAME checkout.session.completed event twice grants run credits exactly
once. A Stripe retry / re-delivery must NOT hand out extra paid runs without payment.

Run:  cd apps/leadengine/backend && pytest -q tests/test_webhook_idempotency.py
"""
from __future__ import annotations

import stripe
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base
from app.main import app
from app.models import Subscriber
from app.routers import webhooks


def _make_session():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)


class _FakeSettings:
    stripe_enabled = True
    stripe_webhook_secret = "whsec_test"


def test_duplicate_event_grants_credit_once(monkeypatch):
    Session = _make_session()

    # Seed a paying subscriber with zero credits.
    with Session() as s:
        s.add(Subscriber(id="sub_1", email="buyer@example.com", run_credits=0))
        s.commit()

    monkeypatch.setattr(webhooks, "SessionLocal", Session)
    monkeypatch.setattr(webhooks, "settings", _FakeSettings())

    event = {
        "id": "evt_dup_1",
        "type": "checkout.session.completed",
        "data": {
            "object": {
                "payment_status": "paid",
                "mode": "payment", "metadata": {"subscriber_id": "sub_1", "runs": "1"},
                "customer": "cus_123",
            }
        },
    }
    # Skip real signature verification; return our event regardless of payload.
    monkeypatch.setattr(stripe.Webhook, "construct_event", lambda payload, sig, secret: event)

    client = TestClient(app)

    r1 = client.post("/stripe/webhook", content=b"{}", headers={"stripe-signature": "sig"})
    assert r1.status_code == 200

    # Same event re-delivered (Stripe retry).
    r2 = client.post("/stripe/webhook", content=b"{}", headers={"stripe-signature": "sig"})
    assert r2.status_code == 200

    with Session() as s:
        sub = s.get(Subscriber, "sub_1")
        assert sub.run_credits == 1  # granted once, NOT twice


def test_cross_product_appforge_checkout_does_not_grant_leadengine(monkeypatch):
    # SHARED Stripe account (Codex 3827862733, reciprocal): a paid APP FORGE checkout (mode=subscription)
    # is delivered to the Lead Engine webhook for a customer who ALSO has a Lead Engine account under the
    # same email. Its App Forge subscriber_id does not resolve here, so the OLD email fallback would grant
    # a Lead Engine run credit for an App Forge subscription. It must NOT.
    Session = _make_session()
    with Session() as s:
        s.add(Subscriber(id="le_1", email="shared@example.com", run_credits=0))
        s.commit()

    monkeypatch.setattr(webhooks, "SessionLocal", Session)
    monkeypatch.setattr(webhooks, "settings", _FakeSettings())

    event = {
        "id": "evt_cross_1",
        "type": "checkout.session.completed",
        "data": {
            "object": {
                "payment_status": "paid",
                "mode": "subscription",  # App Forge subscription — NOT a Lead Engine one-time purchase
                "metadata": {"subscriber_id": "af-999", "app": "appforge"},
                "customer_email": "shared@example.com",
                "customer": "cus_shared",
            }
        },
    }
    monkeypatch.setattr(stripe.Webhook, "construct_event", lambda payload, sig, secret: event)

    client = TestClient(app)
    r = client.post("/stripe/webhook", content=b"{}", headers={"stripe-signature": "sig"})
    assert r.status_code == 200

    with Session() as s:
        sub = s.get(Subscriber, "le_1")
        assert sub.run_credits == 0, "an App Forge checkout must NOT grant a Lead Engine run credit"

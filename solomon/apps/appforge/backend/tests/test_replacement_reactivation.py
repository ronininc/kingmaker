"""Hermetic Stripe-webhook test — a canceled subscriber who buys a REPLACEMENT subscription
must end ACTIVE, even when Stripe delivers the replacement's created event out of order.

Scenario (Codex webhooks:reactivate-replacement): subscription A is tracked and canceled. The
subscriber replaces A with B. Stripe delivers B's customer.subscription.created BEFORE
checkout.session.completed. The created(B) is ignored (A still tracked), so at checkout time the
account still carries A's stale 'canceled' status. The paid checkout for B is the authoritative
activation and must leave the account ACTIVE tracking B — the charged customer must not be locked
out. A later, delayed deleted(A) for the superseded subscription must NOT cancel it.
"""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import Base
from app.main import app
from app.models import Subscriber
from app.routers import webhooks


@pytest.fixture()
def testing_sessionmaker():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)


@pytest.fixture()
def client(testing_sessionmaker, monkeypatch):
    monkeypatch.setattr(webhooks, "SessionLocal", testing_sessionmaker)
    monkeypatch.setattr(webhooks.settings, "stripe_secret_key", "sk_test_x", raising=False)
    monkeypatch.setattr(webhooks.settings, "stripe_webhook_secret", "whsec_x", raising=False)

    import stripe

    def _fake_construct_event(payload, sig, secret):
        return json.loads(payload)

    monkeypatch.setattr(stripe.Webhook, "construct_event", staticmethod(_fake_construct_event))
    return TestClient(app)


def _post(client, event: dict):
    return client.post(
        "/stripe/webhook",
        content=json.dumps(event),
        headers={"stripe-signature": "t=1,v1=stub"},
    )


def _seed_canceled_tracking_A(testing_sessionmaker):
    """A subscriber whose old subscription A is canceled (in _RECONCILED_NEGATIVE)."""
    db = testing_sessionmaker()
    db.add(Subscriber(
        id="s1", email="u@x.com", status="canceled",
        stripe_customer_id="cus_1", stripe_subscription_id="sub_A",
    ))
    db.commit()
    db.close()


def test_paid_replacement_reactivates_after_out_of_order_created(client, testing_sessionmaker):
    _seed_canceled_tracking_A(testing_sessionmaker)

    # 1. Replacement subscription B's created event arrives BEFORE checkout. While A is tracked and
    #    B != A, the stale-subscription guard ignores it — the account still carries A's 'canceled'.
    r = _post(client, {
        "type": "customer.subscription.created",
        "data": {"object": {
            "id": "sub_B",
            "customer": "cus_1",
            "status": "active",
            "metadata": {"subscriber_id": "s1"},
        }},
    })
    assert r.status_code == 200

    # 2. checkout.session.completed (paid) for the NEW subscription B is the authoritative activation.
    r = _post(client, {
        "type": "checkout.session.completed",
        "data": {"object": {
            "mode": "subscription",
            "customer": "cus_1",
            "subscription": "sub_B",
            "payment_status": "paid",
            "metadata": {"subscriber_id": "s1"},
        }},
    })
    assert r.status_code == 200

    db = testing_sessionmaker()
    reloaded = db.get(Subscriber, "s1")
    # THE BUG: the paid replacement checkout refused to activate because A's stale 'canceled' status
    # was still in _RECONCILED_NEGATIVE — the charged customer was locked out.
    assert reloaded.status == "active", "paid replacement checkout left account stuck canceled"
    assert reloaded.stripe_subscription_id == "sub_B"
    db.close()

    # 3. A delayed deleted for the OLD, superseded subscription A must NOT cancel the active account.
    r = _post(client, {
        "type": "customer.subscription.deleted",
        "data": {"object": {
            "id": "sub_A",
            "customer": "cus_1",
            "status": "canceled",
            "metadata": {"subscriber_id": "s1"},
        }},
    })
    assert r.status_code == 200

    db = testing_sessionmaker()
    reloaded = db.get(Subscriber, "s1")
    assert reloaded.status == "active", "delayed delete for superseded subscription cancelled account"
    assert reloaded.stripe_subscription_id == "sub_B"
    db.close()

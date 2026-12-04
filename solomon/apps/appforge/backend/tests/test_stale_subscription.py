"""Hermetic Stripe-webhook tests — stale/superseded subscription events must not clobber the
tracked subscription (no network, signature verification stubbed, in-memory SQLite).

Scenario: subscription B is the currently-tracked active subscription. A delayed
customer.subscription.deleted (or updated) for the OLD subscription A must be a no-op —
it must not cancel the account nor overwrite B's id/status with A's stale state.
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


def _seed_tracking_B(testing_sessionmaker):
    """A subscriber whose current, active subscription is B (sub_B)."""
    db = testing_sessionmaker()
    db.add(Subscriber(
        id="s1", email="u@x.com", status="active",
        stripe_customer_id="cus_1", stripe_subscription_id="sub_B",
    ))
    db.commit()
    db.close()


def test_delayed_delete_for_old_subscription_does_not_cancel(client, testing_sessionmaker):
    _seed_tracking_B(testing_sessionmaker)

    # A delayed delete for the OLD, superseded subscription A (sub_A) arrives. Both A and B
    # carry the same subscriber_id in metadata, so _find_subscriber resolves the account.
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
    # THE BUG: a stale delete for A used to unconditionally cancel the account even though the
    # tracked subscription B is still active.
    assert reloaded.status == "active", "stale delete for superseded subscription cancelled account"
    assert reloaded.stripe_subscription_id == "sub_B"
    db.close()


def test_delete_for_tracked_subscription_cancels(client, testing_sessionmaker):
    _seed_tracking_B(testing_sessionmaker)

    # A delete for the CURRENTLY-tracked subscription B must cancel the account.
    r = _post(client, {
        "type": "customer.subscription.deleted",
        "data": {"object": {
            "id": "sub_B",
            "customer": "cus_1",
            "status": "canceled",
            "metadata": {"subscriber_id": "s1"},
        }},
    })
    assert r.status_code == 200

    db = testing_sessionmaker()
    reloaded = db.get(Subscriber, "s1")
    assert reloaded.status == "canceled"
    db.close()


def test_delayed_update_for_old_subscription_does_not_overwrite(client, testing_sessionmaker):
    _seed_tracking_B(testing_sessionmaker)

    # A delayed updated for the OLD subscription A reports it canceled. It must NOT overwrite the
    # tracked id (sub_B) nor flip B's status to A's stale state.
    r = _post(client, {
        "type": "customer.subscription.updated",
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
    assert reloaded.stripe_subscription_id == "sub_B", "stale update overwrote tracked subscription id"
    assert reloaded.status == "active", "stale update flipped current subscription to old state"
    db.close()

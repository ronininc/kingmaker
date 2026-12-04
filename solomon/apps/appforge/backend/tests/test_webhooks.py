"""Hermetic Stripe-webhook tests — no network, signature verification stubbed, in-memory SQLite.

Proves subscription-status reconciliation is independent of Stripe's delivery order: a
customer.subscription.updated with status 'past_due' arriving BEFORE checkout.session.completed
must leave the subscriber past_due, not active.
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
    # Point the webhook router at the in-memory DB.
    monkeypatch.setattr(webhooks, "SessionLocal", testing_sessionmaker)
    # Enable billing without real Stripe keys.
    monkeypatch.setattr(webhooks.settings, "stripe_secret_key", "sk_test_x", raising=False)
    monkeypatch.setattr(webhooks.settings, "stripe_webhook_secret", "whsec_x", raising=False)

    # Stub signature verification: the event is just the JSON body we POST.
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


def test_out_of_order_past_due_does_not_grant_access(client, testing_sessionmaker):
    # A signed-up subscriber who has not yet completed checkout: no stripe_customer_id yet.
    db = testing_sessionmaker()
    sub = Subscriber(id="s1", email="u@x.com", status="inactive")
    db.add(sub)
    db.commit()
    db.close()

    # Event 1 (delivered FIRST, out of order): the subscription is past_due. It carries the
    # subscriber id in subscription metadata but NO stripe_customer_id is stored yet.
    r1 = _post(client, {
        "type": "customer.subscription.updated",
        "data": {"object": {
            "id": "sub_1",
            "customer": "cus_1",
            "status": "past_due",
            "metadata": {"subscriber_id": "s1"},
        }},
    })
    assert r1.status_code == 200

    db = testing_sessionmaker()
    reloaded = db.get(Subscriber, "s1")
    # The past_due event must be applied via subscription metadata, not dropped for lack of
    # a stripe_customer_id link.
    assert reloaded.status == "past_due", "past_due subscription event was dropped"
    db.close()

    # Event 2: checkout completes, but payment did not settle (unpaid) for the past_due sub.
    r2 = _post(client, {
        "type": "checkout.session.completed",
        "data": {"object": {
            "mode": "subscription",
            "metadata": {"subscriber_id": "s1"},
            "client_reference_id": "s1",
            "customer": "cus_1",
            "subscription": "sub_1",
            "customer_email": "u@x.com",
            "payment_status": "unpaid",
        }},
    })
    assert r2.status_code == 200

    db = testing_sessionmaker()
    final = db.get(Subscriber, "s1")
    # THE BUG: checkout unconditionally marked the subscriber active, granting access to an
    # incomplete/past_due subscription. Reconciliation must be delivery-order independent.
    assert final.status == "past_due"
    assert final.is_active is False
    db.close()


def test_paid_checkout_grants_access(client, testing_sessionmaker):
    # Happy path stays intact: a settled checkout activates the subscriber.
    db = testing_sessionmaker()
    db.add(Subscriber(id="s2", email="ok@x.com", status="inactive"))
    db.commit()
    db.close()

    r = _post(client, {
        "type": "checkout.session.completed",
        "data": {"object": {
            "mode": "subscription",
            "metadata": {"subscriber_id": "s2"},
            "client_reference_id": "s2",
            "customer": "cus_2",
            "subscription": "sub_2",
            "customer_email": "ok@x.com",
            "payment_status": "paid",
        }},
    })
    assert r.status_code == 200

    db = testing_sessionmaker()
    final = db.get(Subscriber, "s2")
    assert final.status == "active"
    assert final.stripe_customer_id == "cus_2"
    db.close()


def test_completed_checkout_clears_pending_claim(client, testing_sessionmaker):
    # A subscriber mid-checkout: create_checkout has claimed a pending slot. When the checkout
    # completes (here leaving the sub non-live — unpaid), the pending claim MUST be cleared, so a
    # later legitimate replacement checkout is not blocked with checkout_in_progress for the TTL.
    import datetime as dt

    db = testing_sessionmaker()
    db.add(Subscriber(
        id="s2", email="p@x.com", status="inactive",
        pending_checkout_session_id="cs_prev",
        pending_checkout_at=dt.datetime.now(dt.timezone.utc),
    ))
    db.commit()
    db.close()

    r = _post(client, {
        "type": "checkout.session.completed",
        "data": {"object": {
            "mode": "subscription",
            "metadata": {"subscriber_id": "s2"},
            "client_reference_id": "s2",
            "customer": "cus_2",
            "subscription": "sub_2",
            "payment_status": "unpaid",  # non-live outcome — the exact case that used to strand the TTL
        }},
    })
    assert r.status_code == 200

    db = testing_sessionmaker()
    sub = db.get(Subscriber, "s2")
    assert sub.pending_checkout_session_id is None, "pending session id must be cleared on completion"
    assert sub.pending_checkout_at is None, "pending timestamp must be cleared on completion"
    db.close()


def test_cross_product_leadengine_checkout_does_not_grant_appforge(client, testing_sessionmaker):
    # SHARED Stripe account (Codex 3827862733): a paid LEAD ENGINE checkout (mode=payment) is delivered to
    # the App Forge webhook for a customer who ALSO has an App Forge account under the same email. Its
    # Lead Engine subscriber_id does not resolve in this DB, so the OLD email fallback would activate the
    # App Forge subscriber even though this event has no App Forge subscription. It must NOT.
    db = testing_sessionmaker()
    db.add(Subscriber(id="af1", email="shared@x.com", status="inactive"))
    db.commit()
    db.close()

    r = _post(client, {
        "type": "checkout.session.completed",
        "data": {"object": {
            "mode": "payment",  # Lead Engine one-time purchase, NOT an App Forge subscription
            "metadata": {"subscriber_id": "le-999", "app": "leadengine", "runs": "1"},
            "client_reference_id": "le-999",
            "customer": "cus_shared",
            "subscription": None,
            "customer_email": "shared@x.com",
            "payment_status": "paid",
        }},
    })
    assert r.status_code == 200

    db = testing_sessionmaker()
    af = db.get(Subscriber, "af1")
    assert af.status == "inactive", "a Lead Engine checkout must NOT activate the App Forge subscriber"
    assert af.stripe_customer_id is None, "no Stripe customer link should be written from another product's event"
    db.close()


def test_appforge_subscription_checkout_without_app_marker_still_grants(client, testing_sessionmaker):
    # Backward compatibility: a genuine App Forge subscription session created BEFORE the app marker existed
    # (no metadata.app) is still fulfilled — the mode==subscription check alone accepts it.
    db = testing_sessionmaker()
    db.add(Subscriber(id="af2", email="legacy@x.com", status="inactive"))
    db.commit()
    db.close()

    r = _post(client, {
        "type": "checkout.session.completed",
        "data": {"object": {
            "mode": "subscription",
            "metadata": {"subscriber_id": "af2"},  # no "app" marker (legacy session)
            "client_reference_id": "af2",
            "customer": "cus_legacy",
            "subscription": "sub_legacy",
            "customer_email": "legacy@x.com",
            "payment_status": "paid",
        }},
    })
    assert r.status_code == 200

    db = testing_sessionmaker()
    af = db.get(Subscriber, "af2")
    assert af.status == "active", "a legacy App Forge subscription session (no app marker) must still activate"
    db.close()

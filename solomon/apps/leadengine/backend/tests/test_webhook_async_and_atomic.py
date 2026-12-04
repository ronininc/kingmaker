"""Hermetic proofs for the two Stripe-webhook gaps (no network, no real Stripe).

Covers the angles the plain idempotency test does not:

(a) DELAYED / ASYNC payments. A checkout.session.completed that arrives ``unpaid`` (ACH debit and
    other Dashboard-enabled delayed methods) must NOT grant credit, and the follow-up
    checkout.session.async_payment_succeeded — which the router previously ignored, so the customer
    was charged with no credit — must grant exactly once even across a Stripe re-delivery.

(b) TWO DISTINCT paid purchases fulfilled concurrently must BOTH apply (credits sum). The grant is an
    additive ``UPDATE run_credits = run_credits + :runs``; a read-modify-write on the ORM attribute
    would let two concurrent sessions read the same balance and flush the same absolute value, losing
    one purchased credit. This asserts the additive behaviour directly.

Run:  cd apps/leadengine/backend && pytest -q tests/test_webhook_async_and_atomic.py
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


def _mem_session():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)


def _file_session(tmp_path):
    # A file-backed DB gives two independent connections real transaction isolation, so two requests
    # can each read the balance before either writes — the concurrency window the finding describes.
    engine = create_engine(f"sqlite:///{tmp_path / 'grant.db'}", future=True)
    Base.metadata.create_all(bind=engine)
    Local = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    return Local, engine


class _FakeSettings:
    stripe_enabled = True
    stripe_webhook_secret = "whsec_test"


def _post(client):
    return client.post("/stripe/webhook", content=b"{}", headers={"stripe-signature": "sig"})


def test_async_payment_succeeded_grants_once_and_unpaid_completed_does_not(monkeypatch):
    Session = _mem_session()
    with Session() as s:
        s.add(Subscriber(id="sub_1", email="buyer@example.com", run_credits=0))
        s.commit()

    monkeypatch.setattr(webhooks, "SessionLocal", Session)
    monkeypatch.setattr(webhooks, "settings", _FakeSettings())
    client = TestClient(app)

    # (a1) Delayed method: completed arrives UNPAID first — it must grant nothing.
    unpaid_completed = {
        "id": "evt_completed_unpaid",
        "type": "checkout.session.completed",
        "data": {"object": {"payment_status": "unpaid",
                            "mode": "payment", "metadata": {"subscriber_id": "sub_1", "runs": "1"}}},
    }
    monkeypatch.setattr(stripe.Webhook, "construct_event",
                        lambda payload, sig, secret: unpaid_completed)
    assert _post(client).status_code == 200
    with Session() as s:
        assert s.get(Subscriber, "sub_1").run_credits == 0  # unpaid completed granted nothing

    # (a2) The charge settles → async_payment_succeeded grants exactly once, even re-delivered.
    async_ok = {
        "id": "evt_async_1",
        "type": "checkout.session.async_payment_succeeded",
        "data": {"object": {"payment_status": "paid",
                            "mode": "payment", "metadata": {"subscriber_id": "sub_1", "runs": "1"},
                            "customer": "cus_async"}},
    }
    monkeypatch.setattr(stripe.Webhook, "construct_event",
                        lambda payload, sig, secret: async_ok)
    assert _post(client).status_code == 200
    assert _post(client).status_code == 200  # Stripe re-delivery of the same event
    with Session() as s:
        sub = s.get(Subscriber, "sub_1")
        assert sub.run_credits == 1  # granted once despite two deliveries
        assert sub.stripe_customer_id == "cus_async"


def test_two_distinct_paid_events_sum_credits(tmp_path):
    # Two DISTINCT paid checkouts (different event ids) fulfilled CONCURRENTLY must BOTH apply — the
    # credits sum. This is a genuine race: two threads, each on its own connection, both read the
    # balance (0) BEFORE either writes (a barrier forces the overlap), then both grant. The additive
    # ``UPDATE run_credits = run_credits + :runs`` is atomic on the row, so the second waits for the
    # first's lock and increments the committed value → 2. A read-modify-write on the ORM attribute
    # would have each thread flush its stale-read value (0 + 1) and clobber the other → 1 (a lost
    # purchase). Reverting the grant to ``sub.run_credits + runs`` makes this assert 2 == 1 and FAIL.
    import threading

    from sqlalchemy import text

    Local, engine = _file_session(tmp_path)
    seed = Local()
    seed.add(Subscriber(id="s1", email="buyer@example.com", run_credits=0, status="active"))
    seed.commit()
    seed.close()

    ready = threading.Barrier(2)
    errors: list[Exception] = []

    def grant(event_id: str) -> None:
        db = Local()
        try:
            db.execute(text("PRAGMA busy_timeout=5000"))  # wait for the row-write lock, don't error
            assert db.get(Subscriber, "s1").run_credits == 0  # read the balance BEFORE the write
            ready.wait(timeout=5)                             # both threads have now read the stale 0
            webhooks._grant_run_credits(
                db, {"mode": "payment", "metadata": {"subscriber_id": "s1", "runs": "1"}, "payment_status": "paid"}, event_id
            )
        except Exception as exc:  # noqa: BLE001 — surface to the main thread
            errors.append(exc)
        finally:
            db.close()

    t_a = threading.Thread(target=grant, args=("evt_A",))
    t_b = threading.Thread(target=grant, args=("evt_B",))
    t_a.start(); t_b.start(); t_a.join(); t_b.join()
    assert not errors, f"grant raised under concurrency: {errors}"

    check = Local()
    balance = check.get(Subscriber, "s1").run_credits
    check.close()
    engine.dispose()
    assert balance == 2, f"two concurrent purchases must sum to 2 credits (atomic additive UPDATE); got {balance}"

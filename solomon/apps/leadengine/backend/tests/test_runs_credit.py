"""Hermetic route test — no network, no background thread.

Reproduces the pay-per-run credit leak: a compliance-BLOCKED request (an FCRA-prohibited use) must
NOT consume the customer's purchased lead-set credit. We build a throwaway app around the runs router,
override auth + db with dependency overrides, and stub the background runner so nothing threads out.

Run:  cd apps/leadengine/backend && pytest -q tests/test_runs_credit.py
"""
from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import require_signed_in
from app.db import Base, get_db
from app.models import Subscriber
from app.routers import runs


def _make_client(monkeypatch):
    # In-memory SQLite shared across the single test connection.
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    TestingSession = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    Base.metadata.create_all(bind=engine)

    db = TestingSession()
    sub = Subscriber(email="buyer@example.com", is_admin=False, run_credits=1)
    db.add(sub)
    db.commit()
    db.refresh(sub)

    # Never spawn the worker thread — a blocked request should be refused before it ever queues,
    # and for the control case we only care about the credit at create time.
    monkeypatch.setattr(runs, "submit_run", lambda *args, **kwargs: None)

    def _override_db():
        yield db

    app = FastAPI()
    app.include_router(runs.router)
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[require_signed_in] = lambda: sub

    return TestClient(app), db, sub


def test_compliance_blocked_request_does_not_consume_credit(monkeypatch):
    client, db, sub = _make_client(monkeypatch)

    # An FCRA-prohibited (tenant / credit screening) use — the compliance gate hard-blocks this.
    resp = client.post(
        "/runs",
        json={
            "your_business": "I run tenant screening and background checks",
            "target": "landlords who need applicant credit reports before signing a lease",
            "area": "Phoenix, AZ",
        },
    )

    # The request must be refused, not silently queued-then-errored.
    assert resp.status_code >= 400, resp.text

    # The purchased credit must be intact (not consumed, or refunded).
    db.refresh(sub)
    assert sub.run_credits == 1, "compliance-blocked run consumed the customer's purchased credit"


def test_clean_request_still_consumes_one_credit(monkeypatch):
    client, db, sub = _make_client(monkeypatch)

    resp = client.post(
        "/runs",
        json={
            "your_business": "I'm a landscaping lead-gen specialist",
            "target": "homeowners and property managers who need lawn care",
            "area": "Phoenix, AZ",
        },
    )

    assert resp.status_code == 201, resp.text
    db.refresh(sub)
    assert sub.run_credits == 0  # a legitimate run still charges exactly one credit


def test_idempotent_run_creation_returns_original_without_double_charging(monkeypatch):
    # Codex 3827862736: a paid POST /runs whose response is lost can be retried by ordinary transport.
    # With an Idempotency-Key, the retry must return the ORIGINAL run and NOT debit a second credit or
    # launch a duplicate run.
    from app.models import Run

    client, db, sub = _make_client(monkeypatch)
    sub.run_credits = 2  # two credits, so a (buggy) double-charge would be observable
    db.commit()

    body = {
        "your_business": "I'm a landscaping lead-gen specialist",
        "target": "homeowners and property managers who need lawn care",
        "area": "Phoenix, AZ",
    }
    key = "idem-key-abc-123"

    r1 = client.post("/runs", json=body, headers={"Idempotency-Key": key})
    assert r1.status_code == 201, r1.text
    run_id = r1.json()["id"]
    db.refresh(sub)
    assert sub.run_credits == 1, "the first run charges exactly one credit"

    # Transport retry: SAME request, SAME key (the client never got the response).
    r2 = client.post("/runs", json=body, headers={"Idempotency-Key": key})
    assert r2.status_code in (200, 201), r2.text
    assert r2.json()["id"] == run_id, "the retry must return the ORIGINAL run, not a new one"
    db.refresh(sub)
    assert sub.run_credits == 1, "a retry with the same key must NOT debit a second credit (pre-fix: 0)"
    assert db.query(Run).count() == 1, "no duplicate run row (pre-fix: 2)"

    # A DIFFERENT key is a distinct action and does charge again.
    r3 = client.post("/runs", json=body, headers={"Idempotency-Key": "idem-key-different"})
    assert r3.status_code == 201, r3.text
    assert r3.json()["id"] != run_id
    db.refresh(sub)
    assert sub.run_credits == 0
    assert db.query(Run).count() == 2

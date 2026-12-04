"""Bounded build-queue tests — hermetic (no network, no model, no real worker thread).

Proves the pending-build cap: a subscriber that floods POST /builds past the per-subscriber pending
limit is rejected with HTTP 429 instead of accumulating unbounded futures/rows, and the rejected
build leaves no orphaned 'queued' row. The worker executor is stubbed so submitted builds never run
(and never release their reserved slot), which is exactly the flood condition the cap must bound.

Run:  cd apps/appforge/backend && pytest -q tests/test_build_queue.py
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import require_active_subscription
from app.db import Base, get_db
from app.jobs import runner
from app.main import app
from app.models import Build, Subscriber


@pytest.fixture()
def client(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    TestSession = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    Base.metadata.create_all(bind=engine)

    db = TestSession()
    sub = Subscriber(email="flood@example.com", status="active")
    db.add(sub)
    db.commit()
    db.refresh(sub)
    sub_id = sub.id
    db.close()

    def override_get_db():
        s = TestSession()
        try:
            yield s
        finally:
            s.close()

    def override_active_sub():
        s = TestSession()
        try:
            return s.get(Subscriber, sub_id)
        finally:
            s.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[require_active_subscription] = override_active_sub

    # Stub the worker: submitted builds never run, so every accepted build keeps its reserved slot —
    # the exact flood the cap must bound. Reset the process-global pending counters for isolation.
    monkeypatch.setattr(runner._EXECUTOR, "submit", lambda *a, **k: None)
    monkeypatch.setattr(runner, "_MAX_PENDING_PER_SUBSCRIBER", 3)
    monkeypatch.setattr(runner, "_MAX_PENDING_TOTAL", 1000)
    with runner._pending_lock:
        runner._pending_total = 0
        runner._pending_by_subscriber.clear()

    c = TestClient(app)
    c._sub_id = sub_id
    c._TestSession = TestSession
    try:
        yield c
    finally:
        app.dependency_overrides.clear()


def test_pending_cap_rejects_flood_with_429(client):
    # Up to the per-subscriber cap succeeds.
    for _ in range(runner._MAX_PENDING_PER_SUBSCRIBER):
        r = client.post("/builds", json={"prompt": "A booking app for my barbershop"})
        assert r.status_code == 201, r.text

    # The next submit exceeds the cap and is rejected.
    r = client.post("/builds", json={"prompt": "A booking app for my barbershop"})
    assert r.status_code == 429, r.text
    assert r.json()["detail"] == "too_many_pending_builds"

    # No orphaned queued row for the rejected build: exactly the accepted builds persist.
    db = client._TestSession()
    try:
        count = db.query(Build).filter_by(subscriber_id=client._sub_id).count()
    finally:
        db.close()
    assert count == runner._MAX_PENDING_PER_SUBSCRIBER

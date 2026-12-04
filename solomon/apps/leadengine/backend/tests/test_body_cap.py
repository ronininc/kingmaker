"""Hermetic test — the ASGI request-body cap rejects oversized POSTs BEFORE routing/Pydantic.

Regression (apps:asgi-body-cap): the standalone Lead Engine app installed no request-body limit, so
Starlette would materialize an arbitrarily large body before any IP throttle or Pydantic field
limit ran — a few oversized unauthenticated POSTs (e.g. /auth/signin) could exhaust process memory.
The fix installs BodySizeLimitMiddleware as the OUTERMOST middleware. It must reject BOTH a declared
oversize Content-Length AND a streamed/chunked oversize body (missing/dishonest Content-Length),
while a normal body passes through to the route.

Run:  cd apps/leadengine/backend && pytest -q tests/test_body_cap.py
"""
from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

from app.main import BodySizeLimitMiddleware, app

_CAP = 100  # tiny cap for the harness so tests stay in-memory


# Module scope, NOT local to _harness(): this file has `from __future__ import annotations`, so the route's
# `body: Body` annotation is the STRING "Body". FastAPI resolves that forward-ref against the enclosing
# MODULE's globals — a class defined inside _harness() is invisible there, so FastAPI would misread `body`
# as a query param and every POST would 422 ("field required") before the middleware could be exercised.
class Body(BaseModel):
    payload: str


def _harness():
    """A minimal app wrapped by the real middleware, with a route that records if it was reached."""
    seen = {"route_ran": False}
    inner = FastAPI()

    @inner.post("/echo")
    def echo(body: Body) -> dict:  # validator runs only if the body was materialized
        seen["route_ran"] = True
        return {"len": len(body.payload)}

    inner.add_middleware(BodySizeLimitMiddleware, max_body_bytes=_CAP)
    return TestClient(inner), seen


def _chunks(total: int):
    """Yield a body of `total` bytes in small pieces — httpx sends it chunked (no Content-Length)."""
    sent = 0
    while sent < total:
        n = min(16, total - sent)
        sent += n
        yield b"x" * n


def test_declared_oversize_content_length_rejected_before_route():
    client, seen = _harness()
    resp = client.post("/echo", content=b"z" * (_CAP + 50))  # httpx sets Content-Length
    assert resp.status_code == 413
    assert resp.json()["detail"] == "request_body_too_large"
    assert seen["route_ran"] is False  # rejected before routing/validation


def test_streamed_oversize_body_rejected_before_route():
    client, seen = _harness()
    resp = client.post("/echo", content=_chunks(_CAP + 200))  # chunked, no Content-Length
    assert resp.status_code == 413
    assert seen["route_ran"] is False  # counted as it streamed, aborted past the cap


def test_normal_body_passes_through():
    client, seen = _harness()
    resp = client.post("/echo", json={"payload": "ok"})
    assert resp.status_code == 200
    assert resp.json()["len"] == 2
    assert seen["route_ran"] is True


def test_real_app_has_body_cap_installed():
    assert any(m.cls is BodySizeLimitMiddleware for m in app.user_middleware)

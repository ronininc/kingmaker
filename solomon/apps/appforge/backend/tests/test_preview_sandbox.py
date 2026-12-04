"""Preview origin-isolation test — hermetic (no network, no model, no worker).

The App Forge preview serves model-generated (CODEGEN_ENGINE=aider) HTML/JS. If it were served on
the authenticated API origin, injected scripts could make cookie-authenticated same-origin requests
(e.g. admin pricing changes). This proves the mitigation: the preview response carries
`Content-Security-Policy: sandbox allow-scripts` WITHOUT `allow-same-origin` (so the browser treats
the document as a unique opaque origin, isolated from the App Forge session), plus `nosniff`, and
sets no cookies.

Run:  cd apps/appforge/backend && pytest -q tests/test_preview_sandbox.py

Failing-first: revert the `preview` route in app/routers/builds.py to
`return HTMLResponse(fh.read())` (no headers) and the CSP-sandbox assertions below fail — the
response then carries no Content-Security-Policy header, so its scripts run with the App Forge
cookies on the API origin.
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import current_subscriber, issue_preview_token
from app.db import Base, get_db
from app.main import app
from app.models import Build, Subscriber


@pytest.fixture()
def client(tmp_path):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
        future=True,
    )
    TestSession = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)
    Base.metadata.create_all(bind=engine)

    preview_file = tmp_path / "preview.html"
    preview_file.write_text(
        "<!doctype html><html><body><script>fetch('/admin/pricing')</script></body></html>",
        encoding="utf-8",
    )

    db = TestSession()
    sub = Subscriber(email="preview@example.com", status="active")
    db.add(sub)
    db.commit()
    db.refresh(sub)
    sub_id = sub.id
    build = Build(
        subscriber_id=sub_id, prompt="a menu app", status="done", stage="done",
        message="done", steps=[], spec={}, app_name="Menu App",
        preview_path=str(preview_file),
    )
    db.add(build)
    db.commit()
    db.refresh(build)
    build_id = build.id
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
    # The preview endpoint now authorizes via current_subscriber (token OR cookie); override THAT so the
    # cookie path resolves the active subscriber. require_active_subscription depends on it, so the
    # preview-token endpoint is covered too.
    app.dependency_overrides[current_subscriber] = override_active_sub

    c = TestClient(app)
    c._build_id = build_id
    c._sub_id = sub_id
    try:
        yield c
    finally:
        app.dependency_overrides.clear()


def test_preview_is_origin_isolated_from_session(client):
    r = client.get(f"/builds/{client._build_id}/preview")
    assert r.status_code == 200, r.text

    csp = r.headers.get("Content-Security-Policy", "")
    # The preview must be sandboxed into a unique opaque origin so its scripts cannot use the
    # App Forge session cookies for same-origin credentialed requests.
    assert "sandbox" in csp, f"missing sandbox CSP: {csp!r}"
    assert "allow-same-origin" not in csp, f"sandbox must NOT re-grant same origin: {csp!r}"
    # Scripts stay allowed so the preview remains viewable.
    assert "allow-scripts" in csp, f"preview should remain viewable: {csp!r}"

    assert r.headers.get("X-Content-Type-Options") == "nosniff"
    # No session cookie is (re)issued on the preview response.
    assert "set-cookie" not in {k.lower() for k in r.headers}


def test_preview_on_dedicated_origin_drops_opaque_sandbox_for_usable_storage(client, monkeypatch):
    # Codex 3827862726: the opaque-origin sandbox breaks the generated app's localStorage. On a SEPARATE
    # preview origin (PREVIEW_BASE_URL) the host-only session cookie is NOT sent, so the request carries a
    # build-scoped TOKEN instead; it is served WITHOUT the opaque sandbox and gets usable storage.
    from app.auth import current_subscriber as _cs
    from app.routers import builds

    monkeypatch.setattr(builds._settings, "preview_base_url", "https://preview.example.com")
    # Simulate the separate origin: no session cookie reaches it → current_subscriber resolves to None.
    client.app.dependency_overrides[_cs] = lambda: None

    token = issue_preview_token(client._build_id, client._sub_id)
    r = client.get(
        f"/builds/{client._build_id}/preview?t={token}",
        headers={"host": "preview.example.com"},
    )
    assert r.status_code == 200, r.text

    csp = r.headers.get("Content-Security-Policy", "")
    # No opaque-origin sandbox on the dedicated preview origin — so localStorage works.
    assert "sandbox" not in csp, f"preview on its own origin must NOT be opaque-sandboxed: {csp!r}"
    # Still not embeddable elsewhere (anti-clickjack) + nosniff.
    assert "frame-ancestors 'none'" in csp, f"expected frame-ancestors 'none': {csp!r}"
    assert r.headers.get("X-Content-Type-Options") == "nosniff"


def test_preview_without_cookie_or_token_is_refused(client):
    # No session cookie (separate origin) and no token → 401, never an unauthenticated preview.
    from app.auth import current_subscriber as _cs

    client.app.dependency_overrides[_cs] = lambda: None
    r = client.get(f"/builds/{client._build_id}/preview", headers={"host": "preview.example.com"})
    assert r.status_code == 401, r.text


def test_preview_token_is_build_scoped(client):
    # A token minted for one build must not authorize another build's preview.
    from app.auth import current_subscriber as _cs

    client.app.dependency_overrides[_cs] = lambda: None
    other_token = issue_preview_token("some-other-build-id", client._sub_id)
    r = client.get(
        f"/builds/{client._build_id}/preview?t={other_token}",
        headers={"host": "preview.example.com"},
    )
    assert r.status_code == 401, r.text  # wrong-build token is rejected, falls through to no-cookie 401


def test_preview_on_api_origin_keeps_opaque_sandbox_even_when_preview_origin_configured(client, monkeypatch):
    # Defence-in-depth: even with a preview origin configured, a request that hits the API origin (wrong
    # host) must STILL be opaque-sandboxed — the untrusted app must never run same-origin to the API.
    from app.routers import builds

    monkeypatch.setattr(builds._settings, "preview_base_url", "https://preview.example.com")

    r = client.get(f"/builds/{client._build_id}/preview", headers={"host": "api.example.com"})
    assert r.status_code == 200, r.text
    csp = r.headers.get("Content-Security-Policy", "")
    assert "sandbox" in csp and "allow-same-origin" not in csp, f"API-origin preview must stay opaque: {csp!r}"

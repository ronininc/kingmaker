"""Build endpoints: start a build, poll status, view the app-spec, preview the app, download the zip.
All gated on an active subscription.
"""
from __future__ import annotations

import os
import re

from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse
from sqlalchemy.orm import Session

from ..auth import current_subscriber, issue_preview_token, require_active_subscription, verify_preview_token
from ..config import get_settings
from ..db import get_db
from ..jobs.runner import PendingBuildLimitError, submit_build
from ..models import Build, Subscriber

_settings = get_settings()


def _served_on_dedicated_preview_origin(request: Request) -> bool:
    """True when this request arrived on the configured, SEPARATE preview origin (PREVIEW_BASE_URL). On
    that host the untrusted preview is already cross-origin from the App Forge API — its session cookies are
    unreachable — so the generated app can run with its own usable localStorage without an opaque-origin
    sandbox. On the API origin (or when no preview origin is configured) it must stay opaque-sandboxed."""
    preview_host = urlparse(_settings.preview_base_url).netloc if _settings.preview_base_url else ""
    if not preview_host:
        return False
    request_host = (request.headers.get("host") or "").strip().lower()
    return request_host == preview_host.strip().lower()
from ..schemas import BuildCreate, BuildOut

router = APIRouter(prefix="/builds", tags=["builds"])


def _owned(build_id: str, sub: Subscriber, db: Session) -> Build:
    build = db.get(Build, build_id)
    if build is None or build.subscriber_id != sub.id:
        raise HTTPException(status_code=404, detail="build_not_found")
    return build


def _safe_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (name or "app").lower()).strip("-") or "app"


@router.post("", response_model=BuildOut, status_code=201)
def create_build(
    body: BuildCreate,
    sub: Subscriber = Depends(require_active_subscription),
    db: Session = Depends(get_db),
) -> BuildOut:
    build = Build(
        subscriber_id=sub.id, prompt=body.prompt, status="queued", stage="queued",
        message="Queued", steps=[], spec={},
    )
    db.add(build)
    db.commit()
    db.refresh(build)
    try:
        submit_build(build.id, sub.id)
    except PendingBuildLimitError:
        db.delete(build)  # don't leave an orphaned queued row that will never run
        db.commit()
        raise HTTPException(status_code=429, detail="too_many_pending_builds")
    return BuildOut.from_build(build)


@router.get("/{build_id}", response_model=BuildOut)
def get_build(
    build_id: str,
    sub: Subscriber = Depends(require_active_subscription),
    db: Session = Depends(get_db),
) -> BuildOut:
    return BuildOut.from_build(_owned(build_id, sub, db))


@router.get("/{build_id}/app-spec.json")
def get_spec(
    build_id: str,
    sub: Subscriber = Depends(require_active_subscription),
    db: Session = Depends(get_db),
) -> dict:
    return _owned(build_id, sub, db).spec or {}


@router.get("/{build_id}/download")
def download(
    build_id: str,
    sub: Subscriber = Depends(require_active_subscription),
    db: Session = Depends(get_db),
):
    build = _owned(build_id, sub, db)
    if not build.zip_path or not os.path.exists(build.zip_path):
        raise HTTPException(status_code=409, detail="not_ready")
    return FileResponse(build.zip_path, media_type="application/zip",
                        filename=f"{_safe_name(build.app_name)}.zip")


@router.get("/{build_id}/preview-token")
def preview_token(
    build_id: str,
    sub: Subscriber = Depends(require_active_subscription),
    db: Session = Depends(get_db),
) -> dict:
    """Issue a short-lived, build-scoped token so the owner can open THIS preview on the separate preview
    origin (PREVIEW_BASE_URL) — which never receives the host-only session cookie."""
    _owned(build_id, sub, db)  # 404 unless the caller owns the build
    return {"token": issue_preview_token(build_id, sub.id), "preview_base_url": _settings.preview_base_url}


@router.get("/{build_id}/preview", response_class=HTMLResponse)
def preview(
    build_id: str,
    request: Request,
    t: str | None = None,
    sub: Subscriber | None = Depends(current_subscriber),
    db: Session = Depends(get_db),
) -> HTMLResponse:
    # Authorize by a valid build-scoped preview TOKEN (used on the separate preview origin, which never gets
    # the host-only session cookie) OR by an active cookie session. Without the token path the dedicated
    # preview origin would always 401 and the feature would be dead code.
    token_owner = verify_preview_token(t, build_id) if t else None
    if token_owner is not None:
        build = db.get(Build, build_id)
        if build is None or build.subscriber_id != token_owner:
            raise HTTPException(status_code=404, detail="build_not_found")
    else:
        if sub is None:
            raise HTTPException(status_code=401, detail="sign_in_required")
        if not sub.is_active:
            raise HTTPException(status_code=402, detail="subscription_required")
        build = _owned(build_id, sub, db)
    if not build.preview_path or not os.path.exists(build.preview_path):
        raise HTTPException(status_code=409, detail="not_ready")
    with open(build.preview_path, encoding="utf-8") as fh:
        html = fh.read()
    # The preview is model-generated (CODEGEN_ENGINE=aider) HTML/JS, and the generated CRUD app persists
    # through localStorage. An opaque-origin sandbox (CSP `sandbox allow-scripts`, no allow-same-origin)
    # protects the API — scripts can't read the session cookie or make same-origin credentialed requests —
    # but it ALSO gives the document an opaque origin where localStorage reads return empty and setItem()
    # throws, so records can't be created/edited: the advertised preview is non-functional.
    if _served_on_dedicated_preview_origin(request):
        # Served on the SEPARATE preview origin (PREVIEW_BASE_URL): already cross-origin from the API, so
        # its cookies are unreachable and the untrusted app can run with its OWN usable localStorage — no
        # opaque sandbox. frame-ancestors 'none' still stops the preview being embedded to clickjack the app.
        headers = {
            "Content-Security-Policy": "frame-ancestors 'none'",
            "X-Content-Type-Options": "nosniff",
        }
    else:
        # API origin (or no preview origin configured): keep the opaque-origin sandbox — isolation over
        # storage. Configure PREVIEW_BASE_URL (a separate host) to give the generated app working storage.
        headers = {
            "Content-Security-Policy": "sandbox allow-scripts",
            "X-Content-Type-Options": "nosniff",
        }
    return HTMLResponse(html, headers=headers)

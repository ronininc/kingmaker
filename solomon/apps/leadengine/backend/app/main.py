"""Ronin Lead Engine — FastAPI entrypoint.

Serves the gated /leadengine chat page, password-based auth, admin actions, and the runs/billing/webhook
routers. Fails closed at startup if the session secret is still the insecure placeholder.
"""
from __future__ import annotations

import hmac
import os
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import HTMLResponse, RedirectResponse
from sqlalchemy.orm import Session

from . import throttle
from .auth import (
    COOKIE_NAME,
    INSECURE_SECRETS,
    current_subscriber,
    hash_password,
    issue_session,
    verify_password,
)
from .config import get_settings
from .db import get_db, init_db
from .jobs.runner import reconcile_pending_runs
from .models import Subscriber
from .routers import admin, billing, runs, webhooks
from .schemas import AdminUnlock, SignInRequest

settings = get_settings()
FRONTEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "frontend"))
_MIN_ADMIN_CODE_LEN = 12
# Pre-parse request-body cap (bytes). Rejects oversized POSTs with 413 BEFORE Starlette
# materializes the body or any route/Pydantic validator runs — a few oversized unauthenticated
# POSTs could otherwise exhaust process memory. Env-tunable; default 1 MiB.
MAX_BODY_BYTES = int(os.environ.get("MAX_BODY_BYTES", str(1 * 1024 * 1024)))


class BodySizeLimitMiddleware:
    """Outermost ASGI middleware: reject a request whose body exceeds ``max_body_bytes`` with 413.

    Guards BOTH a declared oversize Content-Length (rejected before the body is read) AND the
    streaming/chunked case (a missing or dishonest Content-Length). For the streaming case the
    middleware reads the body ITSELF, bounded to the cap: it stops the instant the running total
    passes the cap and returns a clean 413 WITHOUT ever invoking the app — so no downstream body
    parser can turn the abort into a 400/500 — and otherwise replays the (cap-bounded) buffered
    body to the app. Either way peak memory is bounded to the cap, which is the whole point.

    (Reading the exception-free, buffer-then-replay way rather than raising from a wrapped receive
    is deliberate: FastAPI/Starlette catch exceptions raised while parsing the body and rewrite
    them into a generic 400 "error parsing the body", which would mask the real 413.)
    """

    def __init__(self, app, max_body_bytes: int) -> None:
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def _reject(self, send) -> None:
        await send({
            "type": "http.response.start",
            "status": 413,
            "headers": [(b"content-type", b"application/json")],
        })
        await send({"type": "http.response.body", "body": b'{"detail":"request_body_too_large"}'})

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        # Fast path: a declared Content-Length over the cap is rejected before a byte is read.
        for name, value in scope.get("headers") or []:
            if name == b"content-length":
                try:
                    if int(value) > self.max_body_bytes:
                        await self._reject(send)
                        return
                except ValueError:
                    pass
                break
        # Streaming path: read the body ourselves, counting as we go, so a missing/dishonest
        # Content-Length can't bypass the cap. uvicorn delivers the body in bounded chunks, so the
        # buffer grows a chunk at a time and we reject the moment it crosses the cap.
        body = bytearray()
        pending = None  # a non-http.request message consumed while reading (e.g. http.disconnect)
        while True:
            message = await receive()
            if message["type"] != "http.request":
                pending = message
                break
            body += message.get("body", b"")
            if len(body) > self.max_body_bytes:
                await self._reject(send)
                return
            if not message.get("more_body", False):
                break
        # Replay the cap-bounded body to the app as one http.request, then any control message we
        # consumed, then delegate to the original receive.
        replay_body_done = False
        replay_pending_done = pending is None

        async def receive_replay():
            nonlocal replay_body_done, replay_pending_done
            if not replay_body_done:
                replay_body_done = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}
            if not replay_pending_done:
                replay_pending_done = True
                return pending
            return await receive()

        await self.app(scope, receive_replay, send)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if not settings.allow_insecure_secret and settings.session_secret in INSECURE_SECRETS:
        raise RuntimeError(
            "Refusing to start with an insecure SESSION_SECRET. Set a strong SESSION_SECRET "
            "(or ALLOW_INSECURE_SECRET=true for local dev only)."
        )
    init_db()
    reconcile_pending_runs()
    yield


app = FastAPI(title="Ronin Lead Engine", version="0.1.0", lifespan=lifespan)
# Install as the OUTERMOST middleware so the body cap runs before routing/Pydantic.
app.add_middleware(BodySizeLimitMiddleware, max_body_bytes=MAX_BODY_BYTES)
app.include_router(runs.router)
app.include_router(billing.router)
app.include_router(webhooks.router)
app.include_router(admin.router)


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _set_session(response: Response, sub: Subscriber) -> None:
    response.set_cookie(
        COOKIE_NAME,
        issue_session(sub.id, sub.email, sub.token_version),
        httponly=True,
        samesite="lax",
        max_age=60 * 60 * 24 * 30,
        secure=settings.public_base_url.startswith("https"),
    )


@app.get("/healthz")
def healthz() -> dict:
    return {"ok": True, "service": "ronin-lead-engine", "stripe_enabled": settings.stripe_enabled}


@app.post("/auth/signin")
def signin(body: SignInRequest, request: Request, response: Response, db: Session = Depends(get_db)) -> dict:
    if not throttle.allow(f"signin:{_client_ip(request)}", 10, 60):
        raise HTTPException(status_code=429, detail="too_many_attempts")
    email = str(body.email).lower()
    sub = db.query(Subscriber).filter_by(email=email).first()
    if sub is None:
        sub = Subscriber(email=email, password_hash=hash_password(body.password), status="inactive")
        db.add(sub)
        db.commit()
        db.refresh(sub)
    elif sub.password_hash is None:
        # Row created by a Stripe webhook before signup — first sign-in sets the password.
        sub.password_hash = hash_password(body.password)
        db.commit()
    elif not verify_password(body.password, sub.password_hash):
        raise HTTPException(status_code=401, detail="invalid_credentials")
    _set_session(response, sub)
    return {"email": sub.email, "active": sub.is_active, "is_admin": sub.is_admin,
            "stripe_enabled": settings.stripe_enabled}


@app.post("/auth/admin-unlock")
def admin_unlock(
    body: AdminUnlock,
    request: Request,
    response: Response,
    sub: Subscriber | None = Depends(current_subscriber),
    db: Session = Depends(get_db),
) -> dict:
    """Owner bypass: a correct secret code grants admin + active. Disabled if unset/too short."""
    code = settings.admin_unlock_code
    if not code or len(code) < _MIN_ADMIN_CODE_LEN:
        raise HTTPException(status_code=404, detail="not_found")
    if not throttle.allow(f"admin-unlock:{_client_ip(request)}", 5, 60):
        raise HTTPException(status_code=429, detail="too_many_attempts")
    if sub is None:
        raise HTTPException(status_code=401, detail="sign_in_required")
    if not hmac.compare_digest(body.code, code):
        raise HTTPException(status_code=403, detail="invalid_code")
    sub.is_admin = True
    sub.status = "active"
    db.commit()
    _set_session(response, sub)
    return {"status": "active", "is_admin": True}


@app.get("/auth/me")
def me(sub: Subscriber | None = Depends(current_subscriber)) -> dict:
    if sub is None:
        return {"signed_in": False}
    return {"signed_in": True, "email": sub.email, "is_admin": sub.is_admin,
            "credits": int(sub.run_credits), "can_run": sub.is_admin or sub.run_credits > 0}


@app.post("/auth/signout")
def signout(
    response: Response,
    sub: Subscriber | None = Depends(current_subscriber),
    db: Session = Depends(get_db),
) -> dict:
    if sub is not None:
        sub.token_version += 1  # revoke every previously issued session
        db.commit()
    response.delete_cookie(COOKIE_NAME)
    return {"signed_out": True}


@app.get("/leadengine", response_class=HTMLResponse)
def leadengine_page() -> HTMLResponse:
    with open(os.path.join(FRONTEND_DIR, "index.html"), encoding="utf-8") as fh:
        return HTMLResponse(fh.read())


@app.get("/")
def root() -> RedirectResponse:
    return RedirectResponse("/leadengine")

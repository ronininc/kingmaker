"""Session auth.

A signed JWT cookie identifies the subscriber. Sessions carry an issuer (so tokens can't be replayed
across apps) and a token_version (bumped on sign-out to revoke old sessions). Passwords are stored as
salted PBKDF2 hashes. The paid gate requires an ACTIVE subscription; admin actions require is_admin.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import secrets

import jwt
from fastapi import Cookie, Depends, HTTPException, status
from sqlalchemy.orm import Session

from .config import get_settings
from .db import get_db
from .models import Subscriber

settings = get_settings()
COOKIE_NAME = "appforge_session"
ISSUER = "ronin-app-forge"
_ALG = "HS256"
_PBKDF2_ITERS = 240_000

INSECURE_SECRETS = {"", "dev-insecure-change-me", "change-me-to-a-long-random-string"}


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _PBKDF2_ITERS)
    return f"pbkdf2_sha256${_PBKDF2_ITERS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str | None) -> bool:
    if not stored:
        return False
    try:
        algo, iters, salt_hex, hash_hex = stored.split("$")
        assert algo == "pbkdf2_sha256"
        expected = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt_hex), int(iters))
    except (ValueError, AssertionError):
        return False
    return hmac.compare_digest(expected.hex(), hash_hex)


def issue_session(subscriber_id: str, email: str, token_version: int) -> str:
    now = dt.datetime.now(dt.timezone.utc)
    payload = {
        "sub": subscriber_id,
        "email": email,
        "tv": token_version,
        "iss": ISSUER,
        "iat": int(now.timestamp()),
        "exp": int((now + dt.timedelta(days=30)).timestamp()),
    }
    return jwt.encode(payload, settings.session_secret, algorithm=_ALG)


def _decode(token: str) -> dict | None:
    try:
        return jwt.decode(token, settings.session_secret, algorithms=[_ALG], issuer=ISSUER,
                          options={"require": ["exp", "iss", "sub"]})
    except jwt.PyJWTError:
        return None


# A short-lived, build-scoped VIEW token so a preview can be opened on a SEPARATE origin (PREVIEW_BASE_URL)
# that never receives the host-only session cookie. It authorizes viewing exactly one build's preview; it is
# NOT a session (distinct issuer, minutes-long TTL, no token_version, grants no API access).
_PREVIEW_ISSUER = "appforge-preview"


def issue_preview_token(build_id: str, subscriber_id: str, ttl_seconds: int = 120) -> str:
    # Fetched on click and used immediately, so the TTL is deliberately SHORT: the token is carried in the
    # preview URL's query string (the only channel a top-level cross-origin navigation can pass it), which
    # lands in the preview origin's access logs / browser history (CWE-598). A ~2-minute TTL bounds any
    # replay to a brief window, and the token grants only the OWNER viewing their OWN build preview — no API
    # access, no other build, no other subscriber.
    now = dt.datetime.now(dt.timezone.utc)
    payload = {
        "sub": subscriber_id,
        "bid": build_id,
        "iss": _PREVIEW_ISSUER,
        "iat": int(now.timestamp()),
        "exp": int((now + dt.timedelta(seconds=ttl_seconds)).timestamp()),
    }
    return jwt.encode(payload, settings.session_secret, algorithm=_ALG)


def verify_preview_token(token: str, build_id: str) -> str | None:
    """Return the subscriber_id a valid preview token authorizes for THIS build, else None."""
    try:
        claims = jwt.decode(token, settings.session_secret, algorithms=[_ALG], issuer=_PREVIEW_ISSUER,
                            options={"require": ["exp", "iss", "sub"]})
    except jwt.PyJWTError:
        return None
    if claims.get("bid") != build_id:
        return None
    return claims.get("sub")


def current_subscriber(
    appforge_session: str | None = Cookie(default=None),
    db: Session = Depends(get_db),
) -> Subscriber | None:
    if not appforge_session:
        return None
    claims = _decode(appforge_session)
    if not claims:
        return None
    sub = db.get(Subscriber, claims.get("sub"))
    if sub is None or claims.get("tv") != sub.token_version:
        return None
    return sub


def require_active_subscription(sub: Subscriber | None = Depends(current_subscriber)) -> Subscriber:
    if sub is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="sign_in_required")
    if not sub.is_active:
        raise HTTPException(status_code=status.HTTP_402_PAYMENT_REQUIRED, detail="subscription_required")
    return sub


def require_admin(sub: Subscriber | None = Depends(current_subscriber)) -> Subscriber:
    if sub is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="sign_in_required")
    if not sub.is_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="admin_required")
    return sub

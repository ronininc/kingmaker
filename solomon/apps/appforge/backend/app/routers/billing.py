"""Stripe billing for Ronin App Forge. Pricing is admin-editable (see pricing.py) and applied to
Checkout via price_data, so the price can be changed at will from the admin login. A fixed
STRIPE_PRICE_ID, if set, wins. Same Stripe account as the Lead Engine, separate Price.

Keys from env; nothing hardcoded. Fail soft 503 when unconfigured. Dev-activate is gated behind
ENABLE_DEV_ACTIVATE and must stay off in production.
"""
from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import and_, or_, update
from sqlalchemy.orm import Session

from ..auth import current_subscriber
from ..config import get_settings
from ..db import get_db
from ..models import Subscriber
from ..pricing import PRODUCT_NAME, display, get_pricing

router = APIRouter(prefix="/billing", tags=["billing"])
settings = get_settings()

# A subscription that is still recurring — starting a second checkout would double-charge.
_LIVE_STATUSES = {"active", "past_due"}

# How long an issued-but-unresolved Checkout Session is treated as still outstanding. A second
# /billing/checkout inside this window reuses the same session instead of creating a duplicate
# subscription. Stripe Checkout Sessions expire after ~24h, so a stale marker beyond this simply
# lets a fresh checkout proceed.
_PENDING_CHECKOUT_TTL = dt.timedelta(hours=24)

# A claim that set pending_checkout_at but never recorded a pending_checkout_session_id is ORPHANED — the
# previous attempt crashed (or its DB write failed) between Stripe creating the Checkout Session and the
# commit that stores its id. Without recovery, every retry for the full 24h TTL takes the `not claimed`
# branch, has no URL to reuse, and returns 409 checkout_in_progress — locking a paying customer out. Such a
# claim is recoverable after a SHORT grace (long enough for a genuinely concurrent in-flight request to
# finish recording its session id first).
_ORPHAN_CHECKOUT_GRACE = dt.timedelta(minutes=5)


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _require_signed_in(sub: Subscriber | None) -> Subscriber:
    if sub is None:
        raise HTTPException(status_code=401, detail="sign_in_required")
    return sub


def _reuse_pending_url(stripe_mod, session_id: str | None) -> str | None:
    """Return the hosted URL of an outstanding Checkout Session so a duplicate request reuses it.

    Returns None when there is nothing to reuse — no session id, the session can no longer be
    fetched, or it has already completed (in which case the webhook is what grants entitlement).
    """
    if not session_id:
        return None
    try:
        existing = stripe_mod.checkout.Session.retrieve(session_id)
    except Exception:  # noqa: BLE001 — expired/deleted session id; fall back to a fresh checkout
        return None
    if getattr(existing, "status", "open") == "complete":
        return None
    return getattr(existing, "url", None)


@router.get("/config")
def billing_config(
    sub: Subscriber | None = Depends(current_subscriber),
    db: Session = Depends(get_db),
) -> dict:
    pricing = get_pricing(db)
    return {
        "product": PRODUCT_NAME,
        "price_display": display(pricing),
        "amount_cents": pricing["amount_cents"],
        "currency": pricing["currency"],
        "interval": pricing["interval"],
        "stripe_enabled": settings.stripe_enabled,
        "dev_activate": settings.enable_dev_activate,
        "active": bool(sub and sub.is_active),
        "is_admin": bool(sub and sub.is_admin),
        # The separate origin (if configured) the live preview should open on, so the untrusted app gets
        # usable localStorage instead of an opaque-origin sandbox. Blank => open on the API origin.
        "preview_base_url": settings.preview_base_url,
    }


@router.post("/checkout")
def create_checkout(
    sub: Subscriber | None = Depends(current_subscriber),
    db: Session = Depends(get_db),
) -> dict:
    subscriber = _require_signed_in(sub)
    if not settings.stripe_enabled:
        raise HTTPException(status_code=503, detail="billing_not_configured")
    # A subscriber with a live (active/past_due) subscription must manage it through the billing
    # portal, not start a fresh checkout — a second subscription would recur alongside the first,
    # and the webhook only records the latest customer/subscription ids, orphaning the other charge.
    if subscriber.stripe_subscription_id and subscriber.status in _LIVE_STATUSES:
        raise HTTPException(status_code=409, detail="already_subscribed")
    import stripe

    stripe.api_key = settings.stripe_secret_key
    if settings.stripe_price_id:
        line_items = [{"price": settings.stripe_price_id, "quantity": 1}]
    else:
        pricing = get_pricing(db)
        line_items = [{
            "quantity": 1,
            "price_data": {
                "currency": pricing["currency"],
                "unit_amount": pricing["amount_cents"],
                "recurring": {"interval": pricing["interval"]},
                "product_data": {"name": PRODUCT_NAME},
            },
        }]
    session_params = {
        "mode": "subscription",
        "line_items": line_items,
        "success_url": f"{settings.public_base_url}/appforge?checkout=success",
        "cancel_url": f"{settings.public_base_url}/appforge?checkout=cancel",
        "client_reference_id": subscriber.id,
        # "app" marks this session as App Forge's so the webhook, in a SHARED Stripe account, never treats
        # another product's (e.g. Lead Engine) same-email paid session as App Forge fulfillment.
        "metadata": {"subscriber_id": subscriber.id, "app": "appforge"},
        # Also stamp the subscriber id onto the subscription itself so customer.subscription.*
        # webhooks can reconcile status regardless of Stripe's event delivery order.
        "subscription_data": {"metadata": {"subscriber_id": subscriber.id, "app": "appforge"}},
    }
    # Attach a legitimate replacement (e.g. after cancellation) to the existing Stripe customer so
    # it does not spawn a duplicate customer; otherwise identify the buyer by email.
    if subscriber.stripe_customer_id:
        session_params["customer"] = subscriber.stripe_customer_id
    else:
        session_params["customer_email"] = subscriber.email

    # Guard against a duplicate *pending* subscription. The live-subscription check above only
    # fires once the webhook has stored stripe_subscription_id; between issuing a Checkout link and
    # its webhook that field is still null, so a second /billing/checkout (or an unused link plus a
    # new request) would otherwise create a SECOND recurring subscription and double-charge. Claim
    # the pending slot atomically so two concurrent requests cannot both proceed, then reuse the
    # outstanding session's URL rather than minting a new one while the first is still valid.
    now = _now()
    cutoff = now - _PENDING_CHECKOUT_TTL
    claimed = db.execute(
        update(Subscriber)
        .where(Subscriber.id == subscriber.id)
        .where(or_(Subscriber.pending_checkout_at.is_(None),
                   Subscriber.pending_checkout_at < cutoff,
                   # Recover an ORPHANED claim: pending_checkout_at set but no session id ever recorded, and
                   # older than the grace window — so a crash between Stripe create and the commit no longer
                   # holds the buyer for the full TTL. A genuinely in-flight request (fresh claim, session id
                   # not yet written) is still protected by the grace and falls through to the reuse/409 path.
                   and_(Subscriber.pending_checkout_session_id.is_(None),
                        Subscriber.pending_checkout_at < now - _ORPHAN_CHECKOUT_GRACE)))
        .values(pending_checkout_at=now)
    ).rowcount
    db.commit()
    if not claimed:
        fresh = db.get(Subscriber, subscriber.id)
        pending_id = fresh.pending_checkout_session_id if fresh else None
        reuse = _reuse_pending_url(stripe, pending_id)
        if reuse is not None:
            return {"url": reuse}
        # A claim is held but its session id is not yet recorded (a request still in flight) or the
        # session cannot be reused — refuse rather than risk a duplicate subscription.
        raise HTTPException(status_code=409, detail="checkout_in_progress")

    try:
        session = stripe.checkout.Session.create(**session_params)
    except Exception:
        # Release the claim so a failed attempt does not block the buyer for the whole TTL.
        db.execute(
            update(Subscriber)
            .where(Subscriber.id == subscriber.id)
            .values(pending_checkout_at=None)
        )
        db.commit()
        raise
    db.execute(
        update(Subscriber)
        .where(Subscriber.id == subscriber.id)
        .values(pending_checkout_session_id=session.id, pending_checkout_at=now)
    )
    db.commit()
    return {"url": session.url}


@router.post("/portal")
def create_portal(sub: Subscriber | None = Depends(current_subscriber)) -> dict:
    subscriber = _require_signed_in(sub)
    if not settings.stripe_enabled or not subscriber.stripe_customer_id:
        raise HTTPException(status_code=503, detail="portal_unavailable")
    import stripe

    stripe.api_key = settings.stripe_secret_key
    params = {"customer": subscriber.stripe_customer_id,
              "return_url": f"{settings.public_base_url}/appforge"}
    if settings.stripe_portal_config_id:
        params["configuration"] = settings.stripe_portal_config_id
    session = stripe.billing_portal.Session.create(**params)
    return {"url": session.url}


@router.post("/dev-activate")
def dev_activate(
    sub: Subscriber | None = Depends(current_subscriber),
    db: Session = Depends(get_db),
) -> dict:
    """DEV ONLY — mark the signed-in subscriber active. Gated behind ENABLE_DEV_ACTIVATE."""
    if not settings.enable_dev_activate:
        raise HTTPException(status_code=404, detail="not_found")
    subscriber = _require_signed_in(sub)
    subscriber.status = "active"
    db.commit()
    return {"status": "active", "note": "DEV activation (ENABLE_DEV_ACTIVATE)"}

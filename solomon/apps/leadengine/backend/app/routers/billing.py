"""Stripe billing — PAY-PER-RUN. One purchase = one lead set (a run credit). Not a subscription.

Pricing is admin-editable (see pricing.py) and applied to a one-time Stripe Checkout (mode=payment) via
price_data, so the price can be changed at will from the admin login. A fixed STRIPE_PRICE_ID, if set,
wins. Wholesale/volume buyers are directed to contact the operator. Keys from env; nothing hardcoded.
When Stripe is unconfigured the endpoints fail soft with 503. Dev-activate is gated behind
ENABLE_DEV_ACTIVATE and grants test credits.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..auth import current_subscriber
from ..config import get_settings
from ..db import get_db
from ..models import Subscriber
from ..pricing import LEADS_PER_SET, PRODUCT_NAME, display, get_pricing

router = APIRouter(prefix="/billing", tags=["billing"])
settings = get_settings()

WHOLESALE_CONTACT = "https://www.ronininc.org/contact/"


def _require_signed_in(sub: Subscriber | None) -> Subscriber:
    if sub is None:
        raise HTTPException(status_code=401, detail="sign_in_required")
    return sub


@router.get("/config")
def billing_config(
    sub: Subscriber | None = Depends(current_subscriber),
    db: Session = Depends(get_db),
) -> dict:
    pricing = get_pricing(db)
    return {
        "product": PRODUCT_NAME,
        "model": "per_run",
        "leads_per_set": LEADS_PER_SET,
        "price_display": display(pricing),
        "amount_cents": pricing["amount_cents"],
        "currency": pricing["currency"],
        "wholesale_contact": WHOLESALE_CONTACT,
        "stripe_enabled": settings.stripe_enabled,
        "dev_activate": settings.enable_dev_activate,
        "credits": int(sub.run_credits) if sub else 0,
        "is_admin": bool(sub and sub.is_admin),
    }


@router.post("/checkout")
def create_checkout(
    sub: Subscriber | None = Depends(current_subscriber),
    db: Session = Depends(get_db),
) -> dict:
    """One-time payment for a single lead set. The webhook grants a run credit on completion."""
    subscriber = _require_signed_in(sub)
    if not settings.stripe_enabled:
        raise HTTPException(status_code=503, detail="billing_not_configured")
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
                "product_data": {"name": f"{PRODUCT_NAME} — one lead set ({LEADS_PER_SET} leads)"},
            },
        }]
    session = stripe.checkout.Session.create(
        mode="payment",
        line_items=line_items,
        success_url=f"{settings.public_base_url}/leadengine?checkout=success",
        cancel_url=f"{settings.public_base_url}/leadengine?checkout=cancel",
        customer_email=subscriber.email,
        client_reference_id=subscriber.id,
        # "app" marks this session as Lead Engine's so the webhook, in a SHARED Stripe account, never treats
        # another product's (e.g. App Forge) same-email paid session as a Lead Engine run-credit purchase.
        metadata={"subscriber_id": subscriber.id, "runs": "1", "app": "leadengine"},
    )
    return {"url": session.url}


@router.post("/dev-activate")
def dev_activate(
    sub: Subscriber | None = Depends(current_subscriber),
    db: Session = Depends(get_db),
) -> dict:
    """DEV ONLY — grant test run credits. Gated behind ENABLE_DEV_ACTIVATE."""
    if not settings.enable_dev_activate:
        raise HTTPException(status_code=404, detail="not_found")
    subscriber = _require_signed_in(sub)
    subscriber.run_credits += 5
    db.commit()
    return {"credits": subscriber.run_credits, "note": "DEV credits granted (ENABLE_DEV_ACTIVATE)"}

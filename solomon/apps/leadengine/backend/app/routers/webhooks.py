"""Stripe webhook — flips subscriber entitlement on checkout/subscription events.

Signature is verified with STRIPE_WEBHOOK_SECRET. Events handled:
  checkout.session.completed               -> grant run credit(s) once the payment captured
  checkout.session.async_payment_succeeded -> grant run credit(s) for delayed/async methods
  customer.subscription.created/updated    -> mirror Stripe status
  customer.subscription.deleted            -> canceled
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError

from ..config import get_settings
from ..db import SessionLocal
from ..models import ProcessedStripeEvent, Subscriber

router = APIRouter(prefix="/stripe", tags=["stripe"])
settings = get_settings()

_ACTIVE = {"active", "trialing"}
# Checkout is fulfillable only once the money is actually captured. Delayed/async methods
# (ACH debit, some wallets) first deliver checkout.session.completed with payment_status
# "unpaid", then later checkout.session.async_payment_succeeded when the charge settles — so an
# unpaid "completed" must NOT grant, and the async success must run the same grant path.
_PAID_STATUSES = {"paid", "no_payment_required"}

# App-identity marker set on THIS product's Checkout Sessions (billing.py metadata["app"]).
_APP_ID = "leadengine"


def _is_leadengine_checkout(obj) -> bool:
    """A checkout.session belongs to Lead Engine ONLY when it is a one-time payment session whose
    app-metadata marker is ours (or absent, for sessions created before the marker existed). In a SHARED
    Stripe account the SAME email may have both a Lead Engine and an App Forge account; a paid App Forge
    session (mode=subscription) delivered here would otherwise fall through the subscriber_id lookup to the
    email fallback and wrongly grant a Lead Engine run credit. Require the expected mode AND our app marker
    so another product's paid session in the shared account is never treated as Lead Engine fulfillment."""
    if obj.get("mode") != "payment":
        return False
    app = (obj.get("metadata") or {}).get("app")
    return app in (None, _APP_ID)


def _grant_run_credits(db, obj, event_id) -> dict:
    """Idempotently grant purchased run credit(s) for a paid one-time checkout.

    Shared by checkout.session.completed (payment_status paid/no_payment_required) and
    checkout.session.async_payment_succeeded (delayed methods that settle after completion)."""
    # Idempotency: Stripe re-delivers events on retry. Fulfil each event id exactly once, so a
    # re-delivered checkout never grants extra paid runs without payment.
    if event_id and db.get(ProcessedStripeEvent, event_id) is not None:
        return {"received": True, "duplicate": True}
    # App-identity guard: in a SHARED Stripe account, an App Forge (mode=subscription) paid session for the
    # same email must NOT grant a Lead Engine run credit. Require the expected one-time payment mode AND our
    # app marker before fulfilling.
    if not _is_leadengine_checkout(obj):
        return {"received": True, "ignored": "not_leadengine_checkout"}
    sub_id = (obj.get("metadata") or {}).get("subscriber_id") or obj.get("client_reference_id")
    sub = db.get(Subscriber, sub_id) if sub_id else None
    if sub is None and obj.get("customer_email"):
        sub = db.query(Subscriber).filter_by(email=obj["customer_email"].lower()).first()
    if sub is not None:
        try:
            runs = int((obj.get("metadata") or {}).get("runs", "1"))
        except (TypeError, ValueError):
            runs = 1
        # Additive UPDATE (run_credits = run_credits + :runs), NOT a read-modify-write on the ORM
        # attribute: two DISTINCT paid events fulfilled concurrently on Postgres would otherwise both
        # read the same balance and flush the same absolute value, silently losing one purchase.
        values = {"run_credits": Subscriber.run_credits + max(1, runs)}
        if obj.get("customer"):
            values["stripe_customer_id"] = obj.get("customer")
        db.execute(update(Subscriber).where(Subscriber.id == sub.id).values(**values))
        # Record the event in the SAME transaction; the UNIQUE primary key closes the
        # race where two concurrent deliveries of the SAME event both pass the get() check above.
        if event_id:
            db.add(ProcessedStripeEvent(event_id=event_id))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            return {"received": True, "duplicate": True}
    return {"received": True}


@router.post("/webhook")
async def stripe_webhook(request: Request) -> dict:
    if not settings.stripe_enabled or not settings.stripe_webhook_secret:
        raise HTTPException(status_code=503, detail="billing_not_configured")
    import stripe

    payload = await request.body()
    sig = request.headers.get("stripe-signature", "")
    try:
        event = stripe.Webhook.construct_event(payload, sig, settings.stripe_webhook_secret)
    except Exception:  # noqa: BLE001 — invalid signature or malformed body
        raise HTTPException(status_code=400, detail="invalid_signature")

    etype = event["type"]
    event_id = event.get("id")
    obj = event["data"]["object"]
    db = SessionLocal()
    try:
        # Pay-per-run: a paid one-time checkout grants run credit(s) (one lead set each). Grant on a
        # completed session only when the payment actually captured (so an "unpaid" completed from a
        # delayed method is not mis-granted), and on async_payment_succeeded once that delayed charge
        # settles — the customer is otherwise charged with no credit.
        if etype == "checkout.session.completed" and obj.get("payment_status") in _PAID_STATUSES:
            return _grant_run_credits(db, obj, event_id)
        if etype == "checkout.session.async_payment_succeeded":
            return _grant_run_credits(db, obj, event_id)
    finally:
        db.close()

    return {"received": True}

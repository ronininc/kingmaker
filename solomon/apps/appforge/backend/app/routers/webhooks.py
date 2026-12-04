"""Stripe webhook — flips subscriber entitlement on checkout/subscription events (signature-verified)."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request

from ..config import get_settings
from ..db import SessionLocal
from ..models import Subscriber

router = APIRouter(prefix="/stripe", tags=["stripe"])
settings = get_settings()

_ACTIVE = {"active", "trialing"}
# Statuses a customer.subscription.* event has authoritatively reconciled; a checkout.session
# event arriving out of order must not silently upgrade these back to active.
_RECONCILED_NEGATIVE = {"past_due", "canceled"}

# App-identity marker set on THIS product's Checkout Sessions (billing.py metadata["app"]).
_APP_ID = "appforge"


def _is_appforge_checkout(obj) -> bool:
    """A checkout.session belongs to App Forge ONLY when it is a subscription session whose app-metadata
    marker is ours (or absent, for sessions created before the marker existed). In a SHARED Stripe account
    the SAME email may have both an App Forge and a Lead Engine account; a paid Lead Engine session
    (mode=payment) delivered here would otherwise fall through the subscriber_id lookup to the email
    fallback and wrongly mark the App Forge subscriber active. Require the expected mode AND our app marker
    so another product's paid session in the shared account is never treated as App Forge fulfillment."""
    if obj.get("mode") != "subscription":
        return False
    app = (obj.get("metadata") or {}).get("app")
    return app in (None, _APP_ID)


def _status_from_subscription(stripe_status: str | None) -> str:
    """Map a Stripe subscription status to our entitlement status."""
    if stripe_status in _ACTIVE:
        return "active"
    if stripe_status == "past_due":
        return "past_due"
    return "inactive"  # incomplete, incomplete_expired, unpaid, etc. => no access


def _find_subscriber(db, obj):
    """Locate the subscriber for a subscription.* event independent of delivery order.

    Prefer the subscriber id carried in the subscription's own metadata (attached at checkout),
    so status can be reconciled even before checkout has stored a stripe_customer_id link.
    """
    sub_id = (obj.get("metadata") or {}).get("subscriber_id")
    sub = db.get(Subscriber, sub_id) if sub_id else None
    if sub is None:
        sub = db.query(Subscriber).filter_by(stripe_customer_id=obj.get("customer")).first()
    return sub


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
    obj = event["data"]["object"]
    db = SessionLocal()
    try:
        if etype == "checkout.session.completed" and _is_appforge_checkout(obj):
            sub_id = (obj.get("metadata") or {}).get("subscriber_id") or obj.get("client_reference_id")
            sub = db.get(Subscriber, sub_id) if sub_id else None
            if sub is None and obj.get("customer_email"):
                sub = db.query(Subscriber).filter_by(email=obj["customer_email"].lower()).first()
            if sub is not None:
                session_sub_id = obj.get("subscription")
                # A paid checkout is the AUTHORITATIVE activation for the subscription named on the
                # session. When that subscription differs from the one currently tracked, this is a
                # genuine REPLACEMENT: the old subscription was superseded, so its stale reconciled-
                # negative status ('canceled'/'past_due' left behind by the old subscription — possibly
                # via a created(B) that was ignored while A was tracked) must not block activating the
                # new, paid subscription. When the session names the SAME subscription already tracked,
                # a negative status was reconciled for THIS subscription and still wins (Wave 6/8).
                supersedes_tracked = bool(session_sub_id) and session_sub_id != sub.stripe_subscription_id
                sub.stripe_customer_id = obj.get("customer")
                sub.stripe_subscription_id = session_sub_id
                # This checkout is resolved: clear the pending-slot claim so a legitimate replacement is
                # not blocked with checkout_in_progress for the rest of the 24h TTL — e.g. if this checkout
                # left the subscription non-live (incomplete payment) or it is canceled within the window.
                sub.pending_checkout_session_id = None
                sub.pending_checkout_at = None
                # Only a settled checkout grants entitlement; an incomplete/past_due checkout
                # (payment not paid) must NOT be marked active. For the tracked subscription, never
                # override a status already reconciled by a customer.subscription.* event that arrived
                # first; but a paid checkout for a REPLACEMENT subscription overrides the superseded
                # subscription's stale negative status so the charged customer is not locked out.
                if obj.get("payment_status") == "paid" and (
                    supersedes_tracked or sub.status not in _RECONCILED_NEGATIVE
                ):
                    sub.status = "active"
                db.commit()

        elif etype in ("customer.subscription.created", "customer.subscription.updated"):
            sub = _find_subscriber(db, obj)
            if sub is not None:
                event_sub_id = obj.get("id")
                # Once a replacement subscription is the tracked one, a delayed event for a
                # DIFFERENT (superseded) subscription must not overwrite the current subscription's
                # id/status. Apply only when nothing is tracked yet (a genuine first/replacement
                # subscription lands) or the event is for the currently-tracked subscription (so the
                # out-of-order past_due reconciliation for the CURRENT subscription is preserved).
                if not sub.stripe_subscription_id or event_sub_id == sub.stripe_subscription_id:
                    sub.status = _status_from_subscription(obj.get("status"))
                    sub.stripe_customer_id = sub.stripe_customer_id or obj.get("customer")
                    sub.stripe_subscription_id = event_sub_id
                    db.commit()

        elif etype == "customer.subscription.deleted":
            sub = _find_subscriber(db, obj)
            # Only cancel when the deleted subscription IS the currently-tracked one. A delayed
            # delete for a superseded/old subscription must be a no-op, or it would cancel an
            # account whose replacement subscription is still active.
            if sub is not None and obj.get("id") == sub.stripe_subscription_id:
                sub.status = "canceled"
                db.commit()
    finally:
        db.close()

    return {"received": True}

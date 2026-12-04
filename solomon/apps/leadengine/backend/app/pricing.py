"""Admin-editable pricing, persisted in the settings table.

The paywall reads the current price from here; Stripe Checkout builds a subscription from it via
price_data (so pricing can be changed at will from the admin login without touching Stripe).
"""
from __future__ import annotations

from sqlalchemy.orm import Session

from .models import Setting

KEY = "pricing"
PRODUCT_NAME = "Ronin Lead Engine"
# Pay-per-run: one purchase = one lead set. Not a subscription.
LEADS_PER_SET = 100
DEFAULT = {"amount_cents": 50000, "currency": "usd", "interval": "one_time"}
_INTERVALS = {"day", "week", "month", "year", "one_time"}


def get_pricing(db: Session) -> dict:
    row = db.get(Setting, KEY)
    # Honor a configured amount by PRESENCE, not truthiness — a deliberate free offer stores
    # amount_cents == 0, which is falsy but valid and must not snap back to the default.
    if row and isinstance(row.value, dict) and isinstance(row.value.get("amount_cents"), int):
        return {**DEFAULT, **row.value}
    return dict(DEFAULT)


def set_pricing(db: Session, amount_cents: int, currency: str = "usd", interval: str = "month") -> dict:
    value = {
        "amount_cents": max(0, int(amount_cents)),
        "currency": (currency or "usd").lower()[:3],
        "interval": interval if interval in _INTERVALS else "month",
    }
    row = db.get(Setting, KEY)
    if row is None:
        db.add(Setting(key=KEY, value=value))
    else:
        row.value = value
    db.commit()
    return value


def display(pricing: dict) -> str:
    amount = pricing["amount_cents"] / 100
    money = f"${amount:,.0f}" if amount == int(amount) else f"${amount:,.2f}"
    if pricing.get("interval") == "one_time":
        return f"{money} per lead set"
    return f"{money} / {pricing['interval']}"

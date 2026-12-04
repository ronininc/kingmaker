"""Hermetic test — billing gate composes Checkout with fulfillment.

Regression: when STRIPE_SECRET_KEY is set but STRIPE_WEBHOOK_SECRET is missing, the app must NOT
report Stripe enabled. Otherwise Checkout collects payment while /webhook returns
billing_not_configured and never grants the run credit — the customer pays and gets nothing.

Run:  cd apps/leadengine/backend && pytest -q tests/test_billing_gate.py
"""
from __future__ import annotations

from app.config import Settings


def test_secret_key_without_webhook_secret_is_not_enabled():
    s = Settings(stripe_secret_key="sk_test_x", stripe_webhook_secret="")
    assert s.stripe_enabled is False


def test_both_keys_enable_billing():
    s = Settings(stripe_secret_key="sk_test_x", stripe_webhook_secret="whsec_x")
    assert s.stripe_enabled is True


def test_no_keys_is_not_enabled():
    s = Settings(stripe_secret_key="", stripe_webhook_secret="")
    assert s.stripe_enabled is False

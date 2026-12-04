"""ORM models: Subscriber, Run, Lead."""
from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import JSON, Boolean, Float, ForeignKey, Integer, String, Text, DateTime
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


def _uuid() -> str:
    return uuid.uuid4().hex


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


class Subscriber(Base):
    __tablename__ = "subscribers"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    password_hash: Mapped[str | None] = mapped_column(String(255), default=None)
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    # bumped on sign-out so previously issued session tokens stop validating (revocation)
    token_version: Mapped[int] = mapped_column(Integer, default=0)
    # pay-per-run: each purchased lead set grants one run credit; a run consumes one (admin = unlimited)
    run_credits: Mapped[int] = mapped_column(Integer, default=0)
    stripe_customer_id: Mapped[str | None] = mapped_column(String(64), index=True, default=None)
    stripe_subscription_id: Mapped[str | None] = mapped_column(String(64), index=True, default=None)
    # active | past_due | canceled | inactive
    status: Mapped[str] = mapped_column(String(24), default="inactive")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    runs: Mapped[list["Run"]] = relationship(back_populates="subscriber")

    @property
    def is_active(self) -> bool:
        return self.status == "active"


class ProcessedStripeEvent(Base):
    """Idempotency ledger — one row per Stripe event id we have already fulfilled.

    Stripe re-delivers events on retry; the UNIQUE primary key lets fulfillment
    grant run credits exactly once even if the same event arrives twice.
    """

    __tablename__ = "processed_stripe_events"

    event_id: Mapped[str] = mapped_column(String(255), primary_key=True)
    processed_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Setting(Base):
    """Small key/value store for admin-editable settings (e.g. pricing)."""

    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON, default=dict)


class Run(Base):
    __tablename__ = "runs"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    subscriber_id: Mapped[str] = mapped_column(ForeignKey("subscribers.id"), index=True)

    # Caller idempotency key (Idempotency-Key header). A paid POST /runs whose response is lost can be
    # retried by ordinary transport; without a key each retry would debit another $500 credit and launch a
    # duplicate run. Unique per subscriber (see the additive migration in db.py), so a retry returns the
    # original run instead of charging again.
    idempotency_key: Mapped[str | None] = mapped_column(String(80), default=None, index=True)

    # Natural-language intake (the two fields the operator fills conversationally)
    your_business: Mapped[str] = mapped_column(Text)          # who the operator is
    target: Mapped[str] = mapped_column(Text)                 # who they are targeting (clientele / buy box)
    area: Mapped[str] = mapped_column(String(240))            # geographic scope to seed
    industry: Mapped[str] = mapped_column(String(64), default="generic")  # resolved pack key
    deal_value_driver: Mapped[str | None] = mapped_column(Text, default=None)

    # queued | running | done | error
    status: Mapped[str] = mapped_column(String(16), default="queued", index=True)
    progress: Mapped[int] = mapped_column(Integer, default=0)   # 0..100
    stage: Mapped[str] = mapped_column(String(48), default="queued")
    message: Mapped[str] = mapped_column(Text, default="")
    coverage_notes: Mapped[list] = mapped_column(JSON, default=list)

    lead_count: Mapped[int] = mapped_column(Integer, default=0)
    # The one purchased credit debited when this run was created is refunded exactly once if the run
    # terminally FAILS (empty acquisition, or any exception after the debit). This marker gates that
    # refund so retries / restart-recovery can never refund the same run twice.
    credit_refunded: Mapped[bool] = mapped_column(Boolean, default=False)
    xlsx_path: Mapped[str | None] = mapped_column(String(512), default=None)
    csv_path: Mapped[str | None] = mapped_column(String(512), default=None)

    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    finished_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), default=None)

    subscriber: Mapped["Subscriber"] = relationship(back_populates="runs")
    leads: Mapped[list["Lead"]] = relationship(back_populates="run", cascade="all, delete-orphan")


class Lead(Base):
    __tablename__ = "leads"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    run_id: Mapped[str] = mapped_column(ForeignKey("runs.id"), index=True)
    rank: Mapped[int] = mapped_column(Integer, default=0)
    money_score: Mapped[float] = mapped_column(Float, default=0.0)
    tier: Mapped[str] = mapped_column(String(1), default="C")
    business_name: Mapped[str] = mapped_column(String(320), default="Unknown")
    # Full LeadRecord (contacts, signals, sub-scores, provenance, compliance) as JSON.
    payload: Mapped[dict] = mapped_column(JSON, default=dict)

    run: Mapped["Run"] = relationship(back_populates="leads")

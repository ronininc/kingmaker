"""ORM models: Subscriber, Build."""
from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String, Text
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
    token_version: Mapped[int] = mapped_column(Integer, default=0)
    stripe_customer_id: Mapped[str | None] = mapped_column(String(64), index=True, default=None)
    stripe_subscription_id: Mapped[str | None] = mapped_column(String(64), index=True, default=None)
    # A Checkout session is created but not yet resolved by its webhook. Between the two,
    # stripe_subscription_id is still null, so the live-subscription guard cannot see the pending
    # subscription; these two fields let create_checkout claim a pending slot (atomically) and reuse
    # the outstanding session instead of minting a second recurring subscription. Cleared when the
    # webhook resolves the checkout, or reclaimed after _PENDING_CHECKOUT_TTL.
    pending_checkout_session_id: Mapped[str | None] = mapped_column(String(64), default=None)
    pending_checkout_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    status: Mapped[str] = mapped_column(String(24), default="inactive")  # active|past_due|canceled|inactive
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    builds: Mapped[list["Build"]] = relationship(back_populates="subscriber")

    @property
    def is_active(self) -> bool:
        return self.status == "active"


class Setting(Base):
    """Small key/value store for admin-editable settings (e.g. pricing)."""

    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[dict] = mapped_column(JSON, default=dict)


class Build(Base):
    __tablename__ = "builds"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    subscriber_id: Mapped[str] = mapped_column(ForeignKey("subscribers.id"), index=True)

    prompt: Mapped[str] = mapped_column(Text)                 # the natural-language app brief
    app_name: Mapped[str] = mapped_column(String(160), default="Untitled App")

    status: Mapped[str] = mapped_column(String(16), default="queued", index=True)  # queued|running|done|error
    progress: Mapped[int] = mapped_column(Integer, default=0)
    stage: Mapped[str] = mapped_column(String(48), default="queued")
    message: Mapped[str] = mapped_column(Text, default="")

    spec: Mapped[dict] = mapped_column(JSON, default=dict)    # the app-spec.json contract
    plan_source: Mapped[str] = mapped_column(String(16), default="")  # model | heuristic
    steps: Mapped[list] = mapped_column(JSON, default=list)   # per-stage log lines
    baas: Mapped[str] = mapped_column(String(16), default="")
    codegen_engine: Mapped[str] = mapped_column(String(16), default="")

    zip_path: Mapped[str | None] = mapped_column(String(512), default=None)
    preview_path: Mapped[str | None] = mapped_column(String(512), default=None)
    public_url: Mapped[str | None] = mapped_column(String(512), default=None)

    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    finished_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), default=None)

    subscriber: Mapped["Subscriber"] = relationship(back_populates="builds")

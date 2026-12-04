"""Pydantic request/response models."""
from __future__ import annotations

import datetime as dt

from pydantic import BaseModel, EmailStr, Field


class SignInRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=256)


class AdminUnlock(BaseModel):
    code: str = Field(..., min_length=1)


class PricingUpdate(BaseModel):
    amount_cents: int = Field(..., ge=0, le=100_000_000)
    currency: str = Field(default="usd", min_length=3, max_length=3)
    interval: str = Field(default="month")


class RunCreate(BaseModel):
    # The two natural-language fields the chat UI collects.
    your_business: str = Field(
        ...,
        min_length=4,
        description='Who you are. e.g. "I\'m a wholesale real estate company" / '
        '"I\'m a landscaping lead-gen specialist" / "I\'m a handyman coordinator".',
    )
    target: str = Field(
        ...,
        min_length=4,
        description='Who you want as leads (clientele / buy box / ICP). '
        'e.g. "restaurants with no online ordering" / "motivated single-family sellers in this zip".',
    )
    area: str = Field(..., min_length=2, description='Where to search, e.g. "Phoenix, AZ" or "Brooklyn".')
    industry: str | None = Field(
        default=None, description="Optional explicit vertical pack override; inferred from text otherwise."
    )
    deal_value_driver: str | None = Field(
        default=None, description='What makes a lead high-value, e.g. "multi-location", "high ticket".'
    )


class RunOut(BaseModel):
    id: str
    status: str
    stage: str
    progress: int
    message: str
    industry: str
    lead_count: int
    coverage_notes: list[str] = []
    created_at: dt.datetime | None = None
    finished_at: dt.datetime | None = None
    xlsx_ready: bool = False
    csv_ready: bool = False

    @classmethod
    def from_run(cls, run) -> "RunOut":
        return cls(
            id=run.id,
            status=run.status,
            stage=run.stage,
            progress=run.progress,
            message=run.message,
            industry=run.industry,
            lead_count=run.lead_count,
            coverage_notes=list(run.coverage_notes or []),
            created_at=run.created_at,
            finished_at=run.finished_at,
            xlsx_ready=bool(run.xlsx_path),
            csv_ready=bool(run.csv_path),
        )

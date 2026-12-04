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


class BuildCreate(BaseModel):
    prompt: str = Field(
        ...,
        min_length=8,
        description='Describe the app in plain language. e.g. "A booking app for my barbershop with '
        'services, staff, and appointments, and a customer login."',
    )


class BuildOut(BaseModel):
    id: str
    status: str
    stage: str
    progress: int
    message: str
    app_name: str
    plan_source: str
    baas: str
    codegen_engine: str
    steps: list[str] = []
    spec: dict = {}
    public_url: str | None = None
    preview_ready: bool = False
    download_ready: bool = False
    created_at: dt.datetime | None = None
    finished_at: dt.datetime | None = None

    @classmethod
    def from_build(cls, build) -> "BuildOut":
        return cls(
            id=build.id,
            status=build.status,
            stage=build.stage,
            progress=build.progress,
            message=build.message,
            app_name=build.app_name,
            plan_source=build.plan_source,
            baas=build.baas,
            codegen_engine=build.codegen_engine,
            steps=list(build.steps or []),
            spec=dict(build.spec or {}),
            public_url=build.public_url,
            preview_ready=bool(build.preview_path),
            download_ready=bool(build.zip_path),
            created_at=build.created_at,
            finished_at=build.finished_at,
        )

"""Admin-only endpoints (require is_admin, granted via the operator admin-unlock code)."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..auth import require_admin
from ..db import get_db
from ..models import Subscriber
from ..pricing import display, get_pricing, set_pricing
from ..schemas import PricingUpdate

router = APIRouter(prefix="/admin", tags=["admin"])


@router.get("/pricing")
def read_pricing(
    _admin: Subscriber = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    pricing = get_pricing(db)
    return {**pricing, "display": display(pricing)}


@router.post("/pricing")
def update_pricing(
    body: PricingUpdate,
    _admin: Subscriber = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    pricing = set_pricing(db, body.amount_cents, body.currency, body.interval)
    return {**pricing, "display": display(pricing)}

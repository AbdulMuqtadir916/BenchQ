"""/api/admin/usage: AI spend and search activity for a period (docs/02 §3.2 UsageSummary). Super Admin only, read
only; the numbers come from backend/usage/summary.py, the same functions the admin assistant's tools read."""
import uuid
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session as DbSession

from backend.models.db import get_db
from backend.models.tenancy import Firm
from backend.usage.summary import MOST_DAYS, Period, usage_summary

router = APIRouter(prefix="/admin/usage", tags=["admin"])


@router.get("", summary="AI spend and search activity for IST days `from` to `to`: every firm, one firm or the platform")
def get_usage(start: date = Query(alias="from"), end: date = Query(alias="to"), firm: uuid.UUID | None = None,
              scope: Literal["firms", "platform"] = "firms", db: DbSession = Depends(get_db)):
    if end < start:
        raise HTTPException(status_code=422, detail="The period ends before it starts.")
    if (end - start).days >= MOST_DAYS:
        raise HTTPException(status_code=422, detail=f"Pick a period of at most {MOST_DAYS} days.")
    period = Period(start, end)
    if firm is not None and scope == "platform":
        raise HTTPException(status_code=422, detail="Choose a firm or the platform, not both.")
    if firm is not None and db.get(Firm, firm) is None:
        raise HTTPException(status_code=404, detail="Firm not found")
    return usage_summary(db, period, firm, platform=scope == "platform")

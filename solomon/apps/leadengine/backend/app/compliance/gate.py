"""Compliance gate.

Two jobs:
  1. screen_intended_use() — a HARD BLOCK at run start. This data is MARKETING-USE-ONLY. If the operator's
     description implies an FCRA-regulated use (credit, employment, insurance, tenant screening), the run
     is refused. We never produce a consumer report.
  2. stamp_compliance() — every lead is stamped before export: provenance presence, DNC scrub status,
     phone line-type, TCPA quiet-hours + consent rules, CAN-SPAM requirements, and the marketing-use flag.
"""
from __future__ import annotations

import datetime as dt

from ..pipeline.provenance import LeadRecord

FCRA_PROHIBITED_USES = [
    "credit decisions",
    "employment / hiring screening",
    "insurance underwriting",
    "tenant / rental screening",
    "any consumer-report use",
]

_FCRA_KEYWORDS = {
    "credit report", "credit check", "credit score", "credit decision", "creditworth", "fico",
    "underwrit", "insurance underwrit",
    "employment screen", "employment background", "pre-employment", "pre employment", "hiring screen",
    "background check", "background-check", "background screen",
    "tenant screen", "rental screen", "renter screen", "applicant screen", "landlord screen",
    "evict", "eviction",
    "skip trace", "skip-trace", "skiptrace",
    "consumer report", "collections",
}

MARKETING_DISCLAIMER = (
    "MARKETING USE ONLY. This is not a consumer report and may not be used for credit, employment, "
    "insurance, tenant screening, or any other FCRA-regulated purpose."
)


def screen_intended_use(*texts: str | None) -> tuple[bool, str]:
    """Return (blocked, reason). Blocked => the orchestrator refuses the run."""
    blob = " ".join(t.lower() for t in texts if t)
    if any(kw in blob for kw in _FCRA_KEYWORDS):
        return True, (
            "FCRA hard block: Ronin Lead Engine produces marketing leads only and cannot be used for "
            "credit, employment, insurance, or tenant-screening decisions. Adjust your request to a "
            "marketing/sales outreach use case."
        )
    return False, ""


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def stamp_compliance(rec: LeadRecord) -> dict:
    flags: list[str] = []
    notes: list[str] = []

    # DNC: no DNC feed is wired in the skeleton — be honest and require a scrub before dialing.
    dnc_status = "unscrubbed"
    flags.append("dnc_unscrubbed")
    notes.append("DNC not scrubbed (no DNC feed configured) — run a DNC scrub before any call/SMS.")

    # TCPA
    notes.append("TCPA quiet hours: no calls/SMS 8:00pm–8:00am in the recipient's local time (enforce at send).")
    if rec.phone_line_type == "mobile":
        flags.append("mobile_line")
        notes.append("Mobile line: no autodialer or SMS without prior express written consent (TCPA).")
    elif rec.phone_line_type == "Unknown" and rec.phone:
        notes.append("Phone line-type unknown — verify before autodialing.")

    # CAN-SPAM
    notes.append("CAN-SPAM: marketing email must carry a valid physical postal address and a working opt-out.")

    # Provenance / honesty
    if not rec.provenance:
        flags.append("no_provenance")
    if rec.reachability_status in ("none", "unverified_email", "unverified_phone"):
        flags.append("contact_unverified")

    comp = {
        "marketing_use_only": True,
        "disclaimer": MARKETING_DISCLAIMER,
        "fcra_prohibited_uses": FCRA_PROHIBITED_USES,
        "dnc_status": dnc_status,
        "phone_line_type": rec.phone_line_type,
        "quiet_hours": "8pm-8am local (do-not-contact)",
        "provenance_count": len(rec.provenance),
        "flags": flags,
        "notes": notes,
        "stamped_at": _now_iso(),
    }
    rec.compliance = comp
    return comp

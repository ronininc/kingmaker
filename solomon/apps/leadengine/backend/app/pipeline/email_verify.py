"""Stage 3 — email verification.

Default verifier = python email-validator (syntax + MX / domain deliverability). Portable, no port 25.
Passing MX keeps an address in `emails` (the DOMAIN accepts mail) — it does NOT prove the mailbox.
Only the optional SMTP stage (Reacher / check-if-email-exists) promotes an address to
`verified_emails` (mailbox-confirmed). SMTP is OFF by default (needs outbound port 25, and is AGPL-3.0).
"""
from __future__ import annotations

import requests
from email_validator import EmailNotValidError, validate_email

from ..config import get_settings
from .provenance import LeadRecord

settings = get_settings()


def _smtp_confirm(addr: str) -> bool | None:
    if not (settings.enable_smtp_verify and settings.reacher_url):
        return None
    try:
        resp = requests.post(
            settings.reacher_url.rstrip("/") + "/v0/check_email",
            json={"to_email": addr},
            timeout=30,
        )
        resp.raise_for_status()
        return resp.json().get("is_reachable") == "safe"
    except (requests.RequestException, ValueError):
        return None


def verify_emails(rec: LeadRecord) -> None:
    kept: list[str] = []
    verified: list[str] = []
    kept_pattern: list[str] = []
    for addr in list(rec.emails):
        is_pattern = addr in rec.pattern_emails
        try:
            info = validate_email(addr, check_deliverability=True)   # syntax + MX
        except EmailNotValidError:
            rec.add_flag("email_undeliverable_dropped")
            continue
        norm = info.normalized
        kept.append(norm)
        if is_pattern:
            # MX on the domain does NOT prove a synthesized mailbox — keep it flagged unverified.
            kept_pattern.append(norm)
        if _smtp_confirm(norm) is True:
            verified.append(norm)

    rec.emails = kept
    rec.pattern_emails = kept_pattern
    if kept:
        rec.stamp("emails", "email-validator (syntax+MX)")
    if verified:
        rec.verified_emails = verified
        rec.stamp("verified_emails", "SMTP mailbox check (Reacher)")
    if not kept:
        rec.add_flag("email_unreachable")

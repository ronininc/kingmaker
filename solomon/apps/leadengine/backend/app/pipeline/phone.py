"""Stage 5 — phone validation + line-type via Google libphonenumber (the `phonenumbers` lib).

Validates the number, canonicalizes to E.164, and classifies the line (mobile/fixed/voip) — the
line-type feeds both reachability and the TCPA compliance stamp. No external network needed.
"""
from __future__ import annotations

import phonenumbers
from phonenumbers import PhoneNumberType, number_type

from .provenance import LeadRecord

_TYPE = {
    PhoneNumberType.MOBILE: "mobile",
    PhoneNumberType.FIXED_LINE: "fixed_line",
    PhoneNumberType.FIXED_LINE_OR_MOBILE: "fixed_or_mobile",
    PhoneNumberType.VOIP: "voip",
    PhoneNumberType.TOLL_FREE: "toll_free",
}


def enrich_phone(rec: LeadRecord, default_region: str | None = None) -> None:
    if not rec.phone:
        return
    raw = rec.phone.strip()
    is_e164 = raw.startswith("+")
    # The region for a NATIONAL-format number (no leading +) comes from the seeded area's geocoded country
    # (rec.country), falling back to an explicit default_region. NEVER assume "US": a run targeting another
    # country would otherwise mis-parse foreign numbers — flagging valid contacts invalid or, when the
    # digits happen to satisfy NANP rules, rewriting them to the WRONG +1 number and scoring them reachable.
    region = default_region or rec.country
    if not is_e164 and not region:
        # No leading + and no known region — we cannot safely interpret the number. Flag rather than guess.
        rec.add_flag("phone_region_unknown")
        rec.phone_valid = False
        return
    try:
        # E.164 numbers carry their own country code, so parse them with no region hint.
        num = phonenumbers.parse(raw, None if is_e164 else region)
    except phonenumbers.NumberParseException:
        rec.add_flag("phone_unparseable")
        return
    if not phonenumbers.is_valid_number(num):
        rec.add_flag("phone_invalid")
        rec.phone_valid = False
        return
    rec.phone_valid = True
    rec.phone = phonenumbers.format_number(num, phonenumbers.PhoneNumberFormat.E164)
    rec.phone_line_type = _TYPE.get(number_type(num), "Unknown")
    rec.stamp("phone_line_type", "libphonenumber (phonenumbers)")

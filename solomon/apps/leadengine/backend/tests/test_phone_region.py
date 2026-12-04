"""Hermetic — no network. Phone region must come from the geocoded area, never a silent US default.

Codex 3827862728: for a run targeting a country outside the US, a normal national-format number without a
`+` was always parsed as US — so valid foreign contacts were flagged invalid or (when the digits satisfied
NANP) rewritten to the WRONG +1 number and scored reachable. enrich_phone now takes the region from
rec.country (the seeded area's geocoded country) and requires E.164 when the region is unknown.

Run:  cd apps/leadengine/backend && pytest -q tests/test_phone_region.py
"""
from __future__ import annotations

import phonenumbers

from app.pipeline import phone
from app.pipeline.provenance import LeadRecord

# Guaranteed-valid example numbers straight from libphonenumber (no hand-guessing validity).
_GB = phonenumbers.example_number("GB")
_GB_NATIONAL = phonenumbers.format_number(_GB, phonenumbers.PhoneNumberFormat.NATIONAL)
_GB_E164 = phonenumbers.format_number(_GB, phonenumbers.PhoneNumberFormat.E164)
_US = phonenumbers.example_number("US")
_US_NATIONAL = phonenumbers.format_number(_US, phonenumbers.PhoneNumberFormat.NATIONAL)
_US_E164 = phonenumbers.format_number(_US, phonenumbers.PhoneNumberFormat.E164)


def _rec(raw: str, country: str | None) -> LeadRecord:
    return LeadRecord(business_name="Biz", osm_tags={"shop": "trade"}, phone=raw, country=country)


def test_national_number_parsed_in_the_geocoded_country():
    # A UK national-format number for a GB-geocoded area parses as UK and canonicalises to a +44 E.164.
    rec = _rec(_GB_NATIONAL, "GB")
    phone.enrich_phone(rec)
    assert rec.phone_valid is True, f"a valid GB number in a GB area must validate (got flags {rec.flags})"
    assert rec.phone == _GB_E164
    assert rec.phone.startswith("+44")


def test_national_number_without_a_region_is_flagged_not_assumed_us():
    # The SAME national-format number with no known region must NOT be silently parsed as US.
    rec = _rec(_GB_NATIONAL, None)
    phone.enrich_phone(rec)
    assert rec.phone_valid is False
    assert "phone_region_unknown" in rec.flags
    # Critically, it must NOT have been rewritten to a +1 number.
    assert not rec.phone.startswith("+1")


def test_e164_number_parses_without_a_region():
    # An E.164 number carries its own country code, so it validates even with no region context.
    rec = _rec(_GB_E164, None)
    phone.enrich_phone(rec)
    assert rec.phone_valid is True
    assert rec.phone == _GB_E164


def test_us_national_number_with_us_region_still_valid():
    # The US path is unchanged when the area is genuinely US.
    rec = _rec(_US_NATIONAL, "US")
    phone.enrich_phone(rec)
    assert rec.phone_valid is True
    assert rec.phone == _US_E164
    assert rec.phone.startswith("+1")


def test_region_unknown_phone_is_not_scored_reachable():
    # An un-interpretable number (national format, no known region) is flagged phone_region_unknown and must
    # score ZERO reachability — never the 0.4 "unverified_phone" positive that an unvalidated-but-usable
    # number gets. Otherwise a lead with only an undialable foreign number is exported as reachable.
    from app.scoring import money_model

    rec = _rec(_GB_NATIONAL, None)  # national-format, no region
    phone.enrich_phone(rec)
    assert "phone_region_unknown" in rec.flags and rec.phone  # flagged but the raw number is retained

    val = money_model.compute_reachability(rec, pack={})
    assert val == 0.0, f"a region-unknown phone must not score reachable (got {val}, status={rec.reachability_status})"
    assert rec.reachability_status != "unverified_phone"

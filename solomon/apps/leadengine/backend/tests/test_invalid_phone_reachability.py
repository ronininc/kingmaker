"""Hermetic — no network.

Regression: a phone number that enrich_phone() PARSED but is_valid_number() REJECTED
(rec.phone stays nonempty, rec.phone_valid=False, flag "phone_invalid") must NOT survive
the reachability HARD GATE as a positive "unverified_phone" channel. A known-invalid number
is not a channel — it must score ZERO reachability, never 0.4.

Run:  cd apps/leadengine/backend && pytest -q tests/test_invalid_phone_reachability.py
"""
from __future__ import annotations

from app.pipeline import phone
from app.pipeline.provenance import LeadRecord
from app.scoring import money_model


def _rec_with_phone(raw: str) -> LeadRecord:
    return LeadRecord(business_name="Test Biz", osm_tags={"shop": "trade"}, phone=raw)


def test_enrich_marks_bad_phone_invalid_but_keeps_it():
    # A syntactically-plausible-but-invalid US number: enrich parses it, is_valid_number rejects.
    rec = _rec_with_phone("+1 555 555 5555")
    phone.enrich_phone(rec)
    assert rec.phone_valid is False
    assert "phone_invalid" in rec.flags
    assert rec.phone  # the bug precondition: the record still carries the bad number


def test_invalid_phone_gets_zero_reachability():
    rec = _rec_with_phone("+1 555 555 5555")
    phone.enrich_phone(rec)
    assert rec.phone_valid is False and rec.phone  # parsed-but-invalid, still on the record

    val = money_model.compute_reachability(rec, pack={})

    # A known-invalid number must NOT pass the hard reachability gate as a positive channel.
    assert val == 0.0, f"invalid phone scored reachable={val} (status={rec.reachability_status})"
    assert rec.reachability_status != "unverified_phone"


def test_invalid_phone_only_does_not_score_as_reachable():
    rec = _rec_with_phone("+1 555 555 5555")
    phone.enrich_phone(rec)
    score = money_model.score(rec, pack={})
    # No usable channel -> reachability 0 -> the multiplicative model collapses money_score to 0.
    assert rec.reachability == 0.0
    assert score == 0.0


def test_valid_phone_still_reachable():
    # Guard: a genuinely valid US number must keep its 0.8 osm_phone reachability.
    rec = _rec_with_phone("+1 202 555 0173")
    phone.enrich_phone(rec)
    assert rec.phone_valid is True
    val = money_model.compute_reachability(rec, pack={})
    assert val == 0.8
    assert rec.reachability_status == "osm_phone"

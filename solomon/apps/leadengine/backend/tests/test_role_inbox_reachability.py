"""Synthesized role inboxes (info@, sales@ …) must NEVER count as a reachable channel.

A candidate whose only emails are pattern-synthesized from the domain — the domain has MX, but no
mailbox was ever observed in a source — must not export a positive email reachability. MX on the
domain proves the domain accepts mail, not that info@/sales@ exists. Hermetic: no DNS/SMTP.
"""
from __future__ import annotations

from app.pipeline import email_discovery as ed
from app.pipeline import email_verify as ev
from app.pipeline.provenance import LeadRecord
from app.scoring import money_model


class _Info:
    def __init__(self, addr: str) -> None:
        self.normalized = addr


def test_synthesized_role_inboxes_never_export_reachable_email(monkeypatch):
    # Offline: no external recon, and simulate a domain that HAS MX (validate_email succeeds)
    # but no mailbox is ever proven.
    monkeypatch.setattr(ed, "safe_bare_domain", lambda d: False)
    monkeypatch.setattr(ev, "validate_email", lambda addr, check_deliverability=True: _Info(addr))
    monkeypatch.setattr(ev, "_smtp_confirm", lambda addr: None)

    rec = LeadRecord(business_name="Test Co", domain="testco.example.com")

    ed.discover_emails(rec)   # synthesizes info@, sales@ … (pattern only, nothing observed)
    ev.verify_emails(rec)     # MX passes → addresses are kept in rec.emails

    # The synthesized inboxes survive MX and ride along as candidates …
    assert rec.emails
    assert not rec.verified_emails
    # … but every one is marked pattern/unverified, so none is an observed channel.
    assert rec.observed_emails() == []
    assert set(rec.pattern_emails) == set(rec.emails)

    money_model.compute_reachability(rec, {})

    # HARD GATE: pattern-only inboxes are NOT a usable email channel.
    assert rec.reachability_status != "unverified_email"
    assert rec.reachability == 0.0  # no phone/website/socials → genuinely unreachable
    assert "email_pattern_unverified" in rec.flags


def test_observed_email_still_gates_positive(monkeypatch):
    # Control: an address actually observed in a source DOES count as a reachable channel.
    rec = LeadRecord(business_name="Test Co", domain="testco.example.com")
    ed._add_email(rec, "owner@testco.example.com", "theHarvester", observed=True)

    money_model.compute_reachability(rec, {})

    assert rec.observed_emails() == ["owner@testco.example.com"]
    assert rec.reachability_status == "unverified_email"
    assert rec.reachability == 0.45

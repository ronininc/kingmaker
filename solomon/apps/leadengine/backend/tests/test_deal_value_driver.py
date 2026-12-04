"""Hermetic test — the customer's deal-value driver must actually influence scoring/ranking.

The chat UI collects "what makes a lead high-value" (deal_value_driver) and the confirmation
copy promises it takes effect. This proves it is threaded into the money model: a lead that
matches the stated driver scores strictly higher (and ranks above an otherwise-identical lead
that does not) when the driver is supplied.

Run:  cd apps/leadengine/backend && pytest -q tests/test_deal_value_driver.py
"""
from __future__ import annotations

from app.pipeline import (
    email_discovery,
    email_verify,
    media,
    orchestrator,
    phone,
    seed,
    socials,
)
from app.pipeline.provenance import LeadRecord


def _stub_enrichment(monkeypatch):
    """Freeze every enrichment stage to a no-op so the only variable is the deal-value driver."""
    monkeypatch.setattr(email_discovery, "discover_emails", lambda rec: None)
    monkeypatch.setattr(email_verify, "verify_emails", lambda rec: None)
    monkeypatch.setattr(phone, "enrich_phone", lambda rec: None)
    monkeypatch.setattr(socials, "enrich_socials", lambda rec: None)
    monkeypatch.setattr(media, "enrich_media", lambda rec: None)


def _fixtures(pack, area, notes):  # signature matches seed.seed_universe
    # Two named businesses. One carries the "jewelry" high-ticket signal, one is generic.
    # Neither your_business nor target mentions jewelry, so ONLY the deal_value_driver can
    # surface it as a fit keyword.
    recs = [
        LeadRecord(
            business_name="Prestige Fine Jewelry",
            address="1 Main St, Testville, AZ",
            city="Testville",
            osm_tags={"shop": "jewelry", "name": "Prestige Fine Jewelry"},
            website="http://prestige.example.com",
            domain="prestige.example.com",
            phone="+16025551001",
        ),
        LeadRecord(
            business_name="Corner Convenience Mart",
            address="2 Main St, Testville, AZ",
            city="Testville",
            osm_tags={"shop": "convenience", "name": "Corner Convenience Mart"},
            website="http://corner.example.com",
            domain="corner.example.com",
            phone="+16025551002",
        ),
    ]
    for rec in recs:
        rec.stamp("business_name", "fixture")
    return recs


def _run(monkeypatch, deal_value_driver):
    _stub_enrichment(monkeypatch)
    monkeypatch.setattr(seed, "seed_universe", _fixtures)
    import tempfile

    with tempfile.TemporaryDirectory() as out:
        return orchestrator.run_pipeline(
            your_business="I'm a payments and web services provider",
            target="local retail shops that need a modern storefront",
            area="Phoenix, AZ",
            out_dir=out,
            run_id="dvd",
            deal_value_driver=deal_value_driver,
        )


def _score_of(result, name):
    return next(r.money_score for r in result.leads if r.business_name == name)


def test_deal_value_driver_changes_scoring(monkeypatch):
    without = _run(monkeypatch, deal_value_driver=None)
    with_driver = _run(monkeypatch, deal_value_driver="high-ticket jewelry buyers")

    jewelry_without = _score_of(without, "Prestige Fine Jewelry")
    jewelry_with = _score_of(with_driver, "Prestige Fine Jewelry")

    # The driver names a signal the jewelry lead carries → it must score strictly higher.
    assert jewelry_with > jewelry_without

    # And the generic lead, which the driver does NOT describe, is unaffected.
    assert _score_of(with_driver, "Corner Convenience Mart") == _score_of(
        without, "Corner Convenience Mart"
    )

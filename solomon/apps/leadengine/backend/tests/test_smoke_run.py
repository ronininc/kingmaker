"""Hermetic smoke test — no network.

Monkeypatches the seed stage to fixtures and the network email-verify to a no-op, runs the full
pipeline, and asserts a valid, ranked leads.xlsx + csv come out. Also asserts the FCRA hard block.

Run:  cd apps/leadengine/backend && pytest -q
"""
from __future__ import annotations

import os

from openpyxl import load_workbook

from app.pipeline import email_verify, orchestrator, seed
from app.pipeline.provenance import LeadRecord


def _fixture_candidates(pack, area, notes):  # signature matches seed.seed_universe
    notes.append("fixture seed (test)")
    recs: list[LeadRecord] = []
    for i in range(12):
        website = f"http://test{i}.example.com" if i % 3 else ""
        rec = LeadRecord(
            business_name=f"Test Landscaping {i}",
            address=f"{i} Main St, Testville, AZ",
            city="Testville",
            osm_tags={"shop": "garden_centre" if i % 2 else "trade", "name": f"Test Landscaping {i}"},
            website=website,
            domain=(f"test{i}.example.com" if website else ""),
            phone=(f"+1602555{1000 + i:04d}" if i % 2 else ""),
        )
        rec.stamp("business_name", "fixture")
        recs.append(rec)
    return recs


def test_pipeline_produces_ranked_xlsx(monkeypatch, tmp_path):
    monkeypatch.setattr(seed, "seed_universe", _fixture_candidates)
    monkeypatch.setattr(email_verify, "verify_emails", lambda rec: None)  # no DNS/MX in tests

    result = orchestrator.run_pipeline(
        your_business="I'm a landscaping lead-gen specialist",
        target="homeowners and property managers who need lawn care and landscaping",
        area="Phoenix, AZ",
        out_dir=str(tmp_path),
        run_id="smoke",
    )

    assert not result.blocked
    assert result.xlsx_path and os.path.exists(result.xlsx_path)
    assert result.csv_path and os.path.exists(result.csv_path)
    assert len(result.leads) > 0

    wb = load_workbook(result.xlsx_path)
    assert "All Leads" in wb.sheetnames
    for tier in ("A", "B", "C"):
        assert f"Tier {tier}" in wb.sheetnames

    ws = wb["All Leads"]
    assert ws.max_row >= 2  # header + at least one lead
    scores = [ws.cell(row=r, column=2).value for r in range(2, ws.max_row + 1)]
    assert scores == sorted(scores, reverse=True)  # ranked by MoneyScore, descending


def test_fcra_use_is_hard_blocked(tmp_path):
    result = orchestrator.run_pipeline(
        your_business="I run tenant screening and background checks",
        target="landlords who need applicant credit reports before signing a lease",
        area="Phoenix, AZ",
        out_dir=str(tmp_path),
        run_id="blocked",
    )
    assert result.blocked
    assert "FCRA" in result.block_reason
    assert not result.leads

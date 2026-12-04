"""Regression (orchestrator:refund-empty-seed): an empty acquisition is a TERMINAL FAILURE, not a
fulfilled run.

When seeding yields no candidates (Nominatim/Overpass down or rate-limited), the pipeline must NOT
mark the run done with an empty workbook — that consumes the customer's one-time paid credit for zero
leads and forces them to buy again. It must instead flag the run failed (RunResult.failed) with the
coverage reason and export NOTHING, so the runner can mark the run 'error' and refund the debited
credit (the runner-side refund is the companion change in app/jobs/runner.py — see this module's
report notes).

Hermetic: stubs seed.seed_universe to return no candidates; no network. resolve_pack and the
compliance gate run for real (both are offline/deterministic).

Run:  cd apps/leadengine/backend && pytest -q tests/test_orchestrator_empty_seed.py
"""
from __future__ import annotations

from app.pipeline import orchestrator


def test_empty_seed_is_terminal_failure_not_empty_workbook(tmp_path, monkeypatch):
    # Seeding returns zero candidates (the free OSM providers were down / rate-limited).
    monkeypatch.setattr(orchestrator.seed, "seed_universe", lambda pack, area, notes: [])

    result = orchestrator.run_pipeline(
        your_business="landscaping company that wants new residential mowing jobs",
        target="homeowners with large yards",
        area="Phoenix, AZ",
        out_dir=str(tmp_path),
        run_id="run_empty",
    )

    # Terminal failure carrying the coverage reason — NOT a fulfilled, done run.
    assert result.failed is True, "an empty seed must be flagged failed, not fulfilled"
    assert result.failure_reason, "a failed run must carry the coverage reason"
    assert result.blocked is False, "this is an empty-acquisition failure, not an FCRA block"
    assert result.leads == []

    # No empty workbook exported: the customer's paid credit must not be spent on an empty deliverable.
    # (Before the fix, run_pipeline called export_leads([]) and returned real xlsx/csv paths + status done.)
    assert result.xlsx_path is None, "an empty acquisition must export no workbook"
    assert result.csv_path is None
    assert not list(tmp_path.iterdir()), "no lead files may be written for an empty seed"

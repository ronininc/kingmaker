"""Regenerate golden.json by running the fixture parcels through the ORIGINAL Python residential pipeline.

This is the parity oracle for tests/leadengine-residential-scoring/run.ts: the TS port must reproduce, row
for row, what apps/leadengine/backend/app/pipeline/seed_residential.py + signals_csv.py +
scoring/residential_model.py produce. No network: `_query` is replaced with the canned fixture (exactly like
the Python's own tests/test_seed_residential.py), and app.config is stubbed so pydantic-settings is not needed.

Run (only needed when the fixture changes):
    python3 tests/leadengine-residential-scoring/make-golden.py
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import sys
import tempfile
import types

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "apps", "leadengine", "backend"))

fixture = json.load(open(os.path.join(HERE, "fixtures", "maricopa-parcels.json"), encoding="utf-8"))
YEAR = int(fixture["currentYear"])

# Stub app.config (pydantic-settings) with just the fields the residential path reads.
cfg = types.ModuleType("app.config")


class _Settings:
    osm_contact = "leads@example.invalid"
    assessor_query_url = "https://gis.mcassessor.maricopa.gov/arcgis/rest/services/MaricopaDynamicQueryService/MapServer/3/query"
    seed_target = 400


cfg.get_settings = lambda: _Settings()
sys.modules["app.config"] = cfg

from app.pipeline import seed_residential, signals_csv  # noqa: E402
from app.scoring import residential_model  # noqa: E402


class _FixedDate(_dt.date):
    @classmethod
    def today(cls):  # pin "now" so tenure is deterministic
        return cls(YEAR, 6, 1)


seed_residential.dt = types.SimpleNamespace(date=_FixedDate)
feats = fixture["features"]
seed_residential._query = lambda where, limit, offset: {"features": feats} if offset == 0 else {"features": []}

notes: list[str] = []
recs = seed_residential.seed_residential_universe("Scottsdale, AZ", notes, limit=50)
with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, encoding="utf-8", newline="") as fh:
    fh.write(fixture["distressCsv"])
    csv_path = fh.name
matched = signals_csv.join_distress_csv(recs, csv_path, notes)
os.unlink(csv_path)
for r in recs:
    residential_model.score_residential(r)


def view(r):
    return {
        "address": r.address, "ownerName": r.owner_name, "city": r.city, "lat": r.lat, "lon": r.lon,
        "phone": r.phone, "phoneLineType": r.phone_line_type, "osmTags": r.osm_tags, "signals": r.signals,
        "flags": r.flags, "provenanceFields": [p["field"] for p in r.provenance],
        "provenanceSources": [p["source"] for p in r.provenance],
        "fit": r.fit, "trigger": r.trigger, "reachability": r.reachability, "reachabilityStatus": r.reachability_status,
        "abilityToPay": r.ability_to_pay, "abilityEstimate": r.ability_estimate, "friction": r.friction,
        "timingDecay": r.timing_decay, "moneyScore": r.money_score, "tier": r.tier,
    }


golden = {
    "currentYear": YEAR,
    "where": {a: seed_residential._where_for_area(a) for a in ["Scottsdale, AZ", "85251", "O'Brien; DROP--", "1234", "", "  phoenix  , az"]},
    "distressMatched": matched,
    "notes": notes,
    "records": [view(r) for r in recs],
}
json.dump(golden, open(os.path.join(HERE, "fixtures", "golden.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
print(f"golden.json written: {len(recs)} records, {matched} distress matches")

"""Hermetic dedup test for the OSM seed stage — no network.

Monkeypatches geocode + the Overpass POST to fixtures. Asserts that two distinct real locations
sharing a display name (a chain, e.g. "The Red Lion") both survive de-duplication because they have
different OSM ids/addresses — collapsing by display name alone would drop a real lead.

Run:  cd apps/leadengine/backend && pytest -q tests/test_seed_dedup.py
"""
from __future__ import annotations

from app.pipeline import seed


class _FakeResp:
    def __init__(self, payload):
        self._payload = payload
        self.status_code = 200

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


def test_same_name_distinct_locations_both_survive(monkeypatch):
    monkeypatch.setattr(
        seed, "geocode_area",
        lambda area: {"bbox": (0.0, 0.0, 1.0, 1.0), "display_name": area},
    )

    elements = [
        {
            "type": "node", "id": 111, "lat": 33.1, "lon": -112.1,
            "tags": {"name": "The Red Lion", "addr:housenumber": "10", "addr:street": "First St"},
        },
        {
            "type": "way", "id": 222, "center": {"lat": 33.9, "lon": -112.9},
            "tags": {"name": "The Red Lion", "addr:housenumber": "99", "addr:street": "Second Ave"},
        },
    ]
    monkeypatch.setattr(
        seed.requests, "post",
        lambda *a, **k: _FakeResp({"elements": elements}),
    )

    notes: list[str] = []
    records = seed.seed_universe({}, "Phoenix, AZ", notes)

    assert len(records) == 2, "distinct same-named locations must not be collapsed by display name"
    assert {r.osm_id for r in records} == {"node/111", "way/222"}
    assert all(r.business_name == "The Red Lion" for r in records)


def test_true_duplicate_osm_id_is_collapsed(monkeypatch):
    monkeypatch.setattr(
        seed, "geocode_area",
        lambda area: {"bbox": (0.0, 0.0, 1.0, 1.0), "display_name": area},
    )
    dup = {"type": "node", "id": 500, "lat": 33.0, "lon": -112.0, "tags": {"name": "Solo Shop"}}
    monkeypatch.setattr(
        seed.requests, "post",
        lambda *a, **k: _FakeResp({"elements": [dup, dict(dup)]}),
    )

    records = seed.seed_universe({}, "Phoenix, AZ", notes=[])
    assert len(records) == 1, "the same OSM feature must be de-duplicated"

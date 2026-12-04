"""Hermetic tests — no network, no model, no external engines.

Proves: distinct entity/field names that normalize to the same slug are deterministically
disambiguated, so the generated app never shares one localStorage key / Supabase table+column
identifier between two different names (which would silently overwrite same-named data).

Run:  cd apps/appforge/backend && pytest -q
"""
from __future__ import annotations

from app.forge import baas_supabase
from app.forge import spec as spec_mod


def test_entity_slug_collisions_are_disambiguated():
    # "Customer Note" and "Customer-Note" both naively slug to "customer_note".
    spec = {
        "name": "Notes App",
        "entities": [
            {"name": "Customer Note", "fields": [{"name": "Body", "type": "text"}]},
            {"name": "Customer-Note", "fields": [{"name": "Body", "type": "text"}]},
        ],
    }
    spec_mod.normalize_spec(spec)
    slugs = [ent["slug"] for ent in spec["entities"]]
    assert len(slugs) == len(set(slugs)), f"entity slugs collided: {slugs}"


def test_field_slug_collisions_within_entity_are_disambiguated():
    spec = {
        "name": "Notes App",
        "entities": [
            {
                "name": "Note",
                "fields": [
                    {"name": "Customer Note", "type": "text"},
                    {"name": "Customer-Note", "type": "text"},
                ],
            }
        ],
    }
    spec_mod.normalize_spec(spec)
    field_slugs = [f["slug"] for f in spec["entities"][0]["fields"]]
    assert len(field_slugs) == len(set(field_slugs)), f"field slugs collided: {field_slugs}"


def test_supabase_migration_emits_no_duplicate_identifiers():
    # The concrete harm: a colliding field slug would emit two columns with the same
    # quoted identifier in one CREATE TABLE, which Postgres rejects.
    spec = {
        "name": "Notes App",
        "entities": [
            {
                "name": "Note",
                "fields": [
                    {"name": "Customer Note", "type": "text"},
                    {"name": "Customer-Note", "type": "text"},
                ],
            }
        ],
    }
    sql = baas_supabase.render_migrations(spec)
    ent_slug = spec["entities"][0]["slug"]
    col_slugs = [f["slug"] for f in spec["entities"][0]["fields"]]
    for cs in col_slugs:
        assert sql.count(f'"{cs}"') == 1, f'column identifier "{cs}" appears more than once in:\n{sql}'
    assert ent_slug  # table identifier present


def test_disambiguation_is_idempotent():
    spec = {
        "name": "Notes App",
        "entities": [
            {"name": "Customer Note", "fields": [{"name": "Body", "type": "text"}]},
            {"name": "Customer-Note", "fields": [{"name": "Body", "type": "text"}]},
        ],
    }
    spec_mod.normalize_spec(spec)
    first = [ent["slug"] for ent in spec["entities"]]
    spec_mod.normalize_spec(spec)  # re-run — must reproduce the same assignment
    second = [ent["slug"] for ent in spec["entities"]]
    assert first == second, f"normalize not idempotent: {first} != {second}"

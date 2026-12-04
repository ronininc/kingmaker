"""Hermetic test — no network, no Supabase project.

Proves: a spec whose fields normalize to the auto-inserted system-column slugs
(id, owner_id, created_at) does NOT emit a duplicate column. Every table starts
with `id`, `owner_id`, and `created_at`, so a spec field named "id" / "owner id"
/ "created at" would otherwise slug to a reserved identifier and emit a second
column with the same name — `supabase db push` then fails on the duplicate.

render_migrations must reserve those slugs: skip the field when the system column
is semantically the same (id / created_at), rename otherwise (owner_id -> owner_id_1),
deterministically, so each reserved identifier appears exactly once.

Run:  cd apps/appforge/backend && pytest -q tests/test_baas_reserved_columns.py
"""
from __future__ import annotations

import re

from app.forge import baas_supabase


def _spec():
    return {
        "name": "Reserved Columns App",
        "entities": [
            {
                "name": "Record",
                "fields": [
                    {"name": "id", "type": "string", "required": True},
                    {"name": "owner id", "type": "string", "required": True},
                    {"name": "created at", "type": "date", "required": True},
                    {"name": "Title", "type": "string", "required": True},
                ],
            }
        ],
    }


def _column_names(sql: str) -> list[str]:
    """Extract the quoted "col" names from the single generated table body."""
    body = sql.split("create table if not exists", 1)[1]
    body = body.split(");", 1)[0]
    return re.findall(r'"([a-z0-9_]+)"\s', body)


def test_reserved_slugs_never_duplicate():
    sql = baas_supabase.render_migrations(_spec())

    # System columns are auto-inserted (unquoted); each must appear exactly once as a definition.
    assert len(re.findall(r"^\s*id uuid primary key", sql, re.M)) == 1
    assert len(re.findall(r"^\s*owner_id uuid not null default auth\.uid\(\)", sql, re.M)) == 1
    assert len(re.findall(r"^\s*created_at timestamptz not null", sql, re.M)) == 1

    # No quoted spec column may re-emit a reserved system-column slug.
    quoted = _column_names(sql)
    for reserved in ("id", "owner_id", "created_at"):
        assert reserved not in quoted, f'field re-emitted reserved column "{reserved}"'

    # The non-colliding field survives; the renamed owner_id field lands as owner_id_1.
    assert "title" in quoted
    assert "owner_id_1" in quoted

    # Whole-migration invariant: no column name (system or spec) is defined twice.
    all_cols = re.findall(r"^\s*(?:\")?([a-z0-9_]+)(?:\")?\s+(?:uuid|text|numeric|boolean|date|timestamptz)", sql, re.M)
    assert len(all_cols) == len(set(all_cols)), f"duplicate column emitted: {all_cols}"

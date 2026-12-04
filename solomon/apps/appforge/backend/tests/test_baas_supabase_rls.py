"""Hermetic tests — no network, no Supabase project.

Proves: the generated Supabase migration is multi-tenant safe. A `using (true) with check (true)`
policy lets every signed-in user read/modify/delete every other user's rows — unsafe for the
documented customer-login / booking apps. The generated RLS must be owner-scoped on auth.uid().

Run:  cd apps/appforge/backend && pytest -q
"""
from __future__ import annotations

from app.forge import baas_supabase


def _spec():
    return {
        "name": "Barbershop Booking",
        "entities": [
            {
                "name": "Appointment",
                "fields": [
                    {"name": "Customer name", "type": "string", "required": True},
                    {"name": "When", "type": "date", "required": True},
                ],
            },
            {
                "name": "Customer",
                "fields": [{"name": "Email", "type": "email", "required": True}],
            },
        ],
    }


def test_rls_is_not_wide_open():
    sql = baas_supabase.render_migrations(_spec()).lower()
    # The dangerous pattern: any authenticated user can touch any row.
    assert "using (true)" not in sql
    assert "with check (true)" not in sql


def test_rls_is_owner_scoped_on_auth_uid():
    sql = baas_supabase.render_migrations(_spec())
    # Every generated table must carry an owner column and scope its policy on it.
    for table in ("appointment", "customer"):
        assert f'create table if not exists "{table}"' in sql
        assert "owner_id uuid not null default auth.uid()" in sql
        # policy for this table restricts to the owner in both read (using) and write (with check)
        assert (
            f'create policy "{table}_owner_all" on "{table}" '
            "for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());"
        ) in sql
    # row-level security stays enabled
    assert sql.count("enable row level security") == 2

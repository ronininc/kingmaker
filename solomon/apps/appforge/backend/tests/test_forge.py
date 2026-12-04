"""Hermetic tests — no network, no model, no external engines.

Proves: the heuristic planner emits a valid app-spec; the built-in generator produces a real runnable
app; and run_build() end-to-end yields a downloadable zip with index.html + app-spec.json.

Run:  cd apps/appforge/backend && pytest -q
"""
from __future__ import annotations

import json
import os
import zipfile

from app.forge import codegen_builtin, orchestrator, planner
from app.forge import spec as spec_mod


def test_heuristic_plan_is_valid_spec():
    spec = planner.heuristic_plan("A booking app for my barbershop with appointments and customers")
    assert spec_mod.validate_spec(spec) == []
    assert spec["entities"] and spec["entities"][0]["fields"]


def test_builtin_generator_produces_runnable_app(tmp_path):
    spec = planner.heuristic_plan("A task tracker with tasks and projects")
    files = codegen_builtin.generate_app(spec, str(tmp_path))
    assert "index.html" in files and "app-spec.json" in files
    html = (tmp_path / "index.html").read_text(encoding="utf-8")
    assert "const SPEC" in html and spec["name"] in html
    loaded = json.loads((tmp_path / "app-spec.json").read_text(encoding="utf-8"))
    assert spec_mod.validate_spec(loaded) == []


def test_builtin_generator_does_not_claim_unbacked_auth(tmp_path):
    # key='appforge-codegen-auth-honesty' — a spec that REQUESTS auth (the "customer login" shape,
    # and the heuristic planner's default) must not yield an app that claims an enabled auth boundary,
    # because the built-in generator emits no login/identity/role gate at all.
    spec = {
        "name": "Customer Portal",
        "description": "customer login with orders",
        "entities": [{"name": "Order", "fields": [{"name": "Total", "type": "number"}]}],
        "auth": {"enabled": True, "roles": ["customer", "admin"]},
    }
    codegen_builtin.generate_app(spec, str(tmp_path))

    loaded = json.loads((tmp_path / "app-spec.json").read_text(encoding="utf-8"))
    # The artifact's spec must not advertise an auth boundary it doesn't implement…
    assert loaded["auth"]["enabled"] is False
    assert loaded["auth"].get("implemented") is False
    # …while still validating as an app-spec.
    assert spec_mod.validate_spec(loaded) == []

    html = (tmp_path / "index.html").read_text(encoding="utf-8")
    # The rendered app must not display role names as if a gate exists…
    assert "Auth roles:" not in html
    # …and must honestly disclose that authentication is not implemented.
    assert "authentication not implemented in this generated app" in html.lower()


def test_run_build_end_to_end_zip(tmp_path):
    result = orchestrator.run_build(
        prompt="A simple CRM for tracking leads and contacts",
        out_dir=str(tmp_path / "app"),
        build_id="smoke",
    )
    assert result.codegen_engine == "builtin"          # no external engine configured
    assert result.zip_path and os.path.exists(result.zip_path)
    assert result.preview_path and os.path.exists(result.preview_path)
    with zipfile.ZipFile(result.zip_path) as zf:
        names = zf.namelist()
    assert any(n.endswith("index.html") for n in names)
    assert any(n.endswith("app-spec.json") for n in names)
    assert any("No BaaS configured" in s for s in result.steps)  # honest about the fallback

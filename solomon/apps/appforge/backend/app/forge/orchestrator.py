"""The forge pipeline orchestrator.

Order (BaaS provisioned BEFORE codegen, so the app can wire to a real backend on first build):
  plan → provision BaaS → codegen (agent if configured, else deterministic built-in) → package → deploy.
Every stage appends a human-readable step; nothing claims a result it didn't produce.
"""
from __future__ import annotations

import os
import shutil
from collections.abc import Callable
from dataclasses import dataclass, field

from ..config import get_settings
from . import (
    baas_pocketbase,
    baas_supabase,
    codegen_aider,
    codegen_builtin,
    codegen_openhands,
    deploy_coolify,
    planner,
    sandbox,
)

settings = get_settings()
ProgressCB = Callable[[str, int, str], None]


@dataclass
class BuildResult:
    app_name: str = "Generated App"
    spec: dict = field(default_factory=dict)
    plan_source: str = "heuristic"
    baas: str = ""
    codegen_engine: str = "builtin"
    steps: list[str] = field(default_factory=list)
    zip_path: str | None = None
    preview_path: str | None = None
    public_url: str | None = None


def _zip_dir(src_dir: str, build_id: str) -> str:
    base = os.path.join(os.path.dirname(src_dir.rstrip("/")), f"app-{build_id}")
    return shutil.make_archive(base, "zip", src_dir)


def run_build(*, prompt: str, out_dir: str, build_id: str, progress: ProgressCB | None = None) -> BuildResult:
    def emit(stage: str, pct: int, msg: str) -> None:
        if progress:
            progress(stage, pct, msg)

    os.makedirs(out_dir, exist_ok=True)
    steps: list[str] = []

    # 1. Plan
    emit("planning", 10, "Planning the app spec…")
    spec, source = planner.plan(prompt)
    app_name = spec.get("name", "Generated App")
    steps.append(f"Planned app-spec ({source}): {len(spec.get('entities', []))} entity/entities.")

    # 2. Provision BaaS first. NOTE: the built-in generator's app uses local storage regardless, so we
    #    report the app's ACTUAL backend truthfully ("" = local) and describe any provisioning in steps.
    emit("provisioning", 30, "Provisioning the backend…")
    configured = settings.baas
    if configured == "supabase":
        baas_supabase.provision(spec, out_dir, steps)
        steps.append("Supabase schema rendered; the built-in app still uses local storage until it is wired to Supabase.")
    elif configured == "pocketbase":
        if baas_pocketbase.provision(spec, steps) is None:
            steps.append("PocketBase not provisioned — generated app uses local storage.")
        else:
            steps.append("PocketBase collections created; the built-in app still uses local storage until it is wired to PocketBase.")
    else:
        steps.append("No BaaS configured — generated app uses local storage; connect Supabase/PocketBase to persist centrally.")
    baas = ""  # the generated (built-in) app's real backend is local storage — reported truthfully

    # 3. Codegen (agent if configured, else deterministic built-in)
    emit("generating", 60, "Generating the application…")
    engine = (settings.codegen_engine or "builtin").lower()
    files: list[str] | None = None
    if engine == "openhands":
        try:
            files = codegen_openhands.generate(spec, prompt, out_dir, steps)
        except codegen_openhands.NotConfigured as exc:
            steps.append(f"OpenHands unavailable ({exc}) — using built-in generator.")
            engine = "builtin"
    elif engine == "aider":
        try:
            files = codegen_aider.generate(spec, prompt, out_dir, steps)
        except codegen_aider.NotConfigured as exc:
            steps.append(f"Aider unavailable ({exc}) — using built-in generator.")
            engine = "builtin"
    if files is None:
        files = codegen_builtin.generate_app(spec, out_dir)
        engine = "builtin"
    steps.append(f"Generated {len(files)} file(s) via {engine}.")

    # 4. Package
    emit("packaging", 82, "Packaging the app…")
    zip_path = _zip_dir(out_dir, build_id)
    preview_path = sandbox.static_preview(out_dir)

    # 5. Deploy (optional)
    emit("deploying", 92, "Finalizing…")
    public_url = deploy_coolify.deploy(out_dir, app_name, steps) if settings.coolify_enabled else None
    if not settings.coolify_enabled:
        steps.append("Deploy not configured — download the app, or connect Coolify for a public URL.")

    emit("done", 100, f"Built “{app_name}” — {len(files)} files ready.")
    return BuildResult(
        app_name=app_name, spec=spec, plan_source=source, baas=baas, codegen_engine=engine,
        steps=steps, zip_path=zip_path, preview_path=preview_path, public_url=public_url,
    )

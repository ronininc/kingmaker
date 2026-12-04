"""Stage 3 codegen via Aider (optional, scriptable). Requires the `aider` CLI + a configured model.

Seeds app-spec.json, then drives Aider headlessly to build index.html against it. Raises NotConfigured
(→ built-in fallback) if the CLI is absent or the run doesn't produce a file.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess

from . import spec as spec_mod


class NotConfigured(Exception):
    """Raised when Aider can't be used — the orchestrator falls back to the built-in generator."""


def generate(spec: dict, prompt: str, out_dir: str, steps: list[str]) -> list[str]:
    if not shutil.which("aider"):
        raise NotConfigured("aider CLI not installed")

    os.makedirs(out_dir, exist_ok=True)
    spec = spec_mod.normalize_spec(spec)
    with open(os.path.join(out_dir, "app-spec.json"), "w", encoding="utf-8") as fh:
        json.dump(spec, fh, indent=2)

    message = (
        "Build a single-page CRUD web app in index.html that implements the schema in app-spec.json "
        f"(list/create/edit/delete for each entity). Original brief: {prompt}"
    )
    try:
        result = subprocess.run(
            ["aider", "--yes", "--no-auto-commits", "--message", message, "index.html"],
            cwd=out_dir, capture_output=True, text=True, timeout=600, check=False,
        )
    except (subprocess.SubprocessError, OSError) as exc:
        raise NotConfigured(f"aider run failed: {exc}") from exc

    # A nonzero exit means the run failed mid-way; any index.html it left behind is partial/broken.
    # Reject it and fall back rather than shipping an incomplete PAID artifact.
    if result.returncode != 0:
        raise NotConfigured(f"aider exited nonzero ({result.returncode})")

    if not os.path.exists(os.path.join(out_dir, "index.html")):
        raise NotConfigured("aider did not produce index.html")

    steps.append("Aider generated the app from app-spec.json.")
    return [p for p in os.listdir(out_dir) if os.path.isfile(os.path.join(out_dir, p))]

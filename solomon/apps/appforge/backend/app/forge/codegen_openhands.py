"""Stage 3 codegen via a headless OpenHands runtime (optional, stronger engine).

Wired but external: requires OPENHANDS_URL. This driver verifies reachability; a full autonomous build
is the operator-configured path. Until that is wired to a confirmed runtime it raises NotConfigured so
the orchestrator falls back to the deterministic built-in generator — we never claim a result we did
not actually produce.
"""
from __future__ import annotations

import requests

from ..config import get_settings

settings = get_settings()


class NotConfigured(Exception):
    """Raised when OpenHands can't be used — the orchestrator falls back to the built-in generator."""


def generate(spec: dict, prompt: str, out_dir: str, steps: list[str]) -> list[str]:
    if not settings.openhands_url:
        raise NotConfigured("OPENHANDS_URL not set")
    try:
        resp = requests.get(settings.openhands_url.rstrip("/") + "/health", timeout=10)
        resp.raise_for_status()
    except requests.RequestException as exc:
        raise NotConfigured(f"OpenHands not reachable: {exc}") from exc
    # Reachable, but the full agent-drive-and-collect-repo integration is an explicit operator setup.
    # Fall back rather than assert a build we didn't complete.
    raise NotConfigured("OpenHands runtime reachable; full agent build integration not yet enabled")

"""Stage 5 — deploy to a self-hosted Coolify PaaS (optional, Apache-2.0).

Requires COOLIFY_URL + token. Best-effort: verifies the API is reachable; a full deploy needs a
connected git source (operator setup). On any issue it logs a step and returns None — the generated app
is always still downloadable.
"""
from __future__ import annotations

import requests

from ..config import get_settings

settings = get_settings()


def deploy(out_dir: str, app_name: str, steps: list[str]) -> str | None:
    if not settings.coolify_enabled:
        return None
    try:
        resp = requests.get(
            settings.coolify_url.rstrip("/") + "/api/v1/version",
            headers={"Authorization": f"Bearer {settings.coolify_token}"},
            timeout=15,
        )
        resp.raise_for_status()
    except requests.RequestException as exc:
        steps.append(f"Coolify not reachable ({exc}) — skipped deploy.")
        return None
    steps.append("Coolify reachable — connect a git source to auto-deploy the generated repo for a public URL.")
    return None

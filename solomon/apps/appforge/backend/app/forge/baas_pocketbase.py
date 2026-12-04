"""Stage 2 (BaaS-first, fallback) — provision PocketBase collections via the Admin REST API.

Runs only when POCKETBASE_URL + admin creds are set. On any failure returns None and the caller falls
back to the generated app's local storage — never fabricates success.
"""
from __future__ import annotations

import requests

from ..config import get_settings
from . import spec as spec_mod

settings = get_settings()

_PB_TYPE = {
    "string": "text", "text": "editor", "number": "number",
    "boolean": "bool", "date": "date", "email": "email", "url": "url",
}


def _admin_token(base: str) -> str | None:
    try:
        resp = requests.post(
            base.rstrip("/") + "/api/admins/auth-with-password",
            json={"identity": settings.pocketbase_admin_email, "password": settings.pocketbase_admin_password},
            timeout=20,
        )
        resp.raise_for_status()
        return resp.json().get("token")
    except (requests.RequestException, ValueError):
        return None


def provision(spec: dict, steps: list[str]) -> dict | None:
    if not (settings.pocketbase_url and settings.pocketbase_admin_email):
        return None
    token = _admin_token(settings.pocketbase_url)
    if not token:
        steps.append("PocketBase: admin auth failed — using local-storage fallback.")
        return None

    spec = spec_mod.normalize_spec(spec)
    base = settings.pocketbase_url.rstrip("/")
    headers = {"Authorization": token}
    made = 0
    for ent in spec.get("entities", []):
        schema = [
            {"name": f["slug"], "type": _PB_TYPE.get(f["type"], "text"), "required": bool(f.get("required"))}
            for f in ent.get("fields", [])
        ]
        try:
            resp = requests.post(
                base + "/api/collections",
                headers=headers,
                json={"name": ent["slug"], "type": "base", "schema": schema},
                timeout=20,
            )
            if resp.status_code < 300:
                made += 1
        except requests.RequestException:
            pass

    steps.append(f"PocketBase: provisioned {made}/{len(spec.get('entities', []))} collection(s).")
    return {"collections": made} if made else None

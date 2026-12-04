"""OpenAI-compatible chat client for the planner.

Points at a self-hosted model server (Ollama at /v1 or vLLM at /v1). Returns None when no server is
configured or the call fails — the planner then falls back to its deterministic heuristic (no fabricated
capability, just a simpler real spec).
"""
from __future__ import annotations

import requests

from ..config import get_settings

settings = get_settings()


def chat(system: str, user: str, temperature: float = 0.2, timeout: int = 120) -> str | None:
    if not settings.model_enabled:
        return None
    url = settings.model_base_url.rstrip("/") + "/chat/completions"
    headers = {"Content-Type": "application/json"}
    if settings.model_api_key:
        headers["Authorization"] = f"Bearer {settings.model_api_key}"
    body = {
        "model": settings.model_name,
        "temperature": temperature,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
    }
    try:
        resp = requests.post(url, json=body, headers=headers, timeout=timeout)
        resp.raise_for_status()
        return resp.json()["choices"][0]["message"]["content"]
    except (requests.RequestException, ValueError, KeyError, IndexError):
        return None

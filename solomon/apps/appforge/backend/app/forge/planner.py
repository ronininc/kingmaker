"""Stage 1 — natural-language prompt -> app-spec.

Tries the configured model server (constrained to emit JSON matching the spec schema). If there is no
model, or its output doesn't validate, falls back to a deterministic heuristic that produces a REAL,
simple spec derived from the prompt — it never fabricates domain fields it can't justify.
"""
from __future__ import annotations

import json
import re

from ..model import provider
from . import spec as spec_mod

SPEC_SYSTEM = (
    "You are an application architect. Given a plain-language app description, output ONLY a single JSON "
    "object (no prose, no markdown fences) matching this shape: "
    '{"name": str, "description": str, "entities": [{"name": str, "fields": [{"name": str, '
    '"type": one of ["string","text","number","boolean","date","email","url"], "required": bool}]}], '
    '"auth": {"enabled": bool, "roles": [str]}, '
    '"pages": [{"name": str, "entity": str, "kind": one of ["list","form","detail","dashboard"]}]}. '
    "Model the real entities and fields the description implies. JSON only."
)

_ENTITY_HINTS = {
    "appointment": "Appointment", "booking": "Appointment", "schedule": "Appointment",
    "task": "Task", "todo": "Task", "project": "Project",
    "customer": "Customer", "client": "Customer", "contact": "Contact", "lead": "Lead",
    "product": "Product", "inventory": "Product", "order": "Order", "invoice": "Invoice",
    "event": "Event", "ticket": "Ticket", "note": "Note", "recipe": "Recipe",
    "listing": "Listing", "property": "Property", "job": "Job", "post": "Post",
}
_STOP = {"a", "an", "the", "app", "for", "with", "and", "that", "this", "build", "make", "create",
         "my", "our", "to", "of", "in", "on", "me", "i", "want", "need", "please", "simple"}


def _extract_json(text: str) -> dict | None:
    if not text:
        return None
    match = re.search(r"\{.*\}", text, re.DOTALL)
    if not match:
        return None
    try:
        return json.loads(match.group(0))
    except json.JSONDecodeError:
        return None


def _guess_entity(prompt: str) -> str:
    low = prompt.lower()
    for key, name in _ENTITY_HINTS.items():
        if key in low:
            return name
    for word in re.findall(r"[a-zA-Z]{4,}", low):
        if word not in _STOP:
            return word.capitalize()
    return "Item"


def _guess_name(prompt: str) -> str:
    words = [w for w in re.findall(r"[A-Za-z]+", prompt) if w.lower() not in _STOP]
    if not words:
        return "Generated App"
    return " ".join(w.capitalize() for w in words[:3]) + " App"


def heuristic_plan(prompt: str) -> dict:
    entity = _guess_entity(prompt)
    spec = {
        "name": _guess_name(prompt),
        "description": prompt.strip()[:280],
        "entities": [
            {
                "name": entity,
                "fields": [
                    {"name": "Title", "type": "string", "required": True},
                    {"name": "Description", "type": "text", "required": False},
                    {"name": "Status", "type": "string", "required": False},
                    {"name": "Date", "type": "date", "required": False},
                ],
            }
        ],
        "auth": {"enabled": True, "roles": ["user", "admin"]},
    }
    return spec_mod.normalize_spec(spec)


def plan(prompt: str) -> tuple[dict, str]:
    """Return (spec, source) where source is 'model' or 'heuristic'."""
    raw = provider.chat(system=SPEC_SYSTEM, user=prompt)
    if raw:
        obj = _extract_json(raw)
        if obj and not spec_mod.validate_spec(obj):
            return spec_mod.normalize_spec(obj), "model"
    return heuristic_plan(prompt), "heuristic"

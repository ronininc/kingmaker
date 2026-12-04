"""The app-spec — the JSON contract every stage shares.

  { name, description, entities:[{name, fields:[{name,type,required}]}], auth:{enabled,roles}, pages:[...] }

Validated with jsonschema. normalize_spec() fills safe defaults + derived slugs and default CRUD pages —
it never invents entities or fields the planner didn't provide.
"""
from __future__ import annotations

import re

FIELD_TYPES = ["string", "text", "number", "boolean", "date", "email", "url"]
PAGE_KINDS = ["list", "form", "detail", "dashboard"]

APP_SPEC_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "required": ["name", "entities"],
    "additionalProperties": True,
    "properties": {
        "name": {"type": "string", "minLength": 1},
        "description": {"type": "string"},
        "entities": {
            "type": "array",
            "minItems": 1,
            "items": {
                "type": "object",
                "required": ["name", "fields"],
                "properties": {
                    "name": {"type": "string", "minLength": 1},
                    "fields": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "required": ["name", "type"],
                            "properties": {
                                "name": {"type": "string", "minLength": 1},
                                "type": {"enum": FIELD_TYPES},
                                "required": {"type": "boolean"},
                            },
                        },
                    },
                },
            },
        },
        "auth": {
            "type": "object",
            "properties": {
                "enabled": {"type": "boolean"},
                "roles": {"type": "array", "items": {"type": "string"}},
            },
        },
        "pages": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["name", "entity", "kind"],
                "properties": {
                    "name": {"type": "string"},
                    "entity": {"type": "string"},
                    "kind": {"enum": PAGE_KINDS},
                },
            },
        },
    },
}

def _fallback_validate(spec: dict) -> list[str]:
    """Dependency-free structural check mirroring APP_SPEC_SCHEMA (used when jsonschema is absent)."""
    errors: list[str] = []
    if not isinstance(spec, dict):
        return ["(root): not an object"]
    if not isinstance(spec.get("name"), str) or not str(spec.get("name", "")).strip():
        errors.append("name: required non-empty string")
    entities = spec.get("entities")
    if not isinstance(entities, list) or not entities:
        errors.append("entities: required non-empty array")
    else:
        for i, ent in enumerate(entities):
            if not isinstance(ent, dict):
                errors.append(f"entities/{i}: not an object")
                continue
            if not isinstance(ent.get("name"), str) or not str(ent.get("name", "")).strip():
                errors.append(f"entities/{i}/name: required non-empty string")
            fields = ent.get("fields")
            if not isinstance(fields, list) or not fields:
                errors.append(f"entities/{i}/fields: required non-empty array")
                continue
            for j, fld in enumerate(fields):
                if not isinstance(fld, dict):
                    errors.append(f"entities/{i}/fields/{j}: not an object")
                    continue
                if not isinstance(fld.get("name"), str) or not str(fld.get("name", "")).strip():
                    errors.append(f"entities/{i}/fields/{j}/name: required non-empty string")
                if fld.get("type") not in FIELD_TYPES:
                    errors.append(f"entities/{i}/fields/{j}/type: must be one of {FIELD_TYPES}")
    pages = spec.get("pages")
    if pages is not None:
        if not isinstance(pages, list):
            errors.append("pages: must be an array")
        else:
            for k, pg in enumerate(pages):
                if not isinstance(pg, dict):
                    errors.append(f"pages/{k}: not an object")
                    continue
                for key in ("name", "entity", "kind"):
                    if key not in pg:
                        errors.append(f"pages/{k}/{key}: required")
                if "kind" in pg and pg.get("kind") not in PAGE_KINDS:
                    errors.append(f"pages/{k}/kind: must be one of {PAGE_KINDS}")
    return errors


try:
    from jsonschema import Draft202012Validator

    _validator = Draft202012Validator(APP_SPEC_SCHEMA)

    def validate_spec(spec: dict) -> list[str]:
        """Return a list of human-readable schema errors ([] means valid)."""
        return [f"{'/'.join(map(str, e.path)) or '(root)'}: {e.message}" for e in _validator.iter_errors(spec)]

except ImportError:  # jsonschema optional — dependency-free fallback keeps validation working
    def validate_spec(spec: dict) -> list[str]:
        return _fallback_validate(spec)


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", (text or "").strip().lower()).strip("_") or "item"


def _unique_slug(text: str, seen: set[str]) -> str:
    """Deterministically disambiguate slug collisions within a scope.

    Distinct names that normalize to the same base slug (e.g. "Customer Note" and
    "Customer-Note" both → "customer_note") would otherwise share one identifier —
    the same localStorage key / Supabase table + column — silently overwriting each
    other. Suffix _2, _3, … so every identifier is unique. Purely name-and-order
    derived, so re-running normalize_spec reproduces the same assignment (idempotent).
    """
    base = slug(text)
    candidate = base
    n = 2
    while candidate in seen:
        candidate = f"{base}_{n}"
        n += 1
    seen.add(candidate)
    return candidate


def normalize_spec(spec: dict) -> dict:
    spec.setdefault("description", "")
    auth = spec.setdefault("auth", {"enabled": True, "roles": ["user"]})
    auth.setdefault("enabled", True)
    auth.setdefault("roles", ["user"])

    entity_slugs: set[str] = set()
    for ent in spec.get("entities", []):
        ent["slug"] = _unique_slug(ent["name"], entity_slugs)
        field_slugs: set[str] = set()
        for fld in ent.get("fields", []):
            fld.setdefault("required", False)
            fld["slug"] = _unique_slug(fld["name"], field_slugs)

    if not spec.get("pages"):
        pages = []
        for ent in spec.get("entities", []):
            pages.append({"name": f"{ent['name']} list", "entity": ent["name"], "kind": "list"})
            pages.append({"name": f"New {ent['name']}", "entity": ent["name"], "kind": "form"})
        spec["pages"] = pages
    return spec

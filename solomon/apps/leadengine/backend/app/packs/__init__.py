"""Vertical-pack loader + industry inference.

A run carries two free-text fields (your_business, target). We infer an industry from that text,
load the matching YAML pack (falling back to `generic`), and merge `extends` chains. Packs without a
dedicated file (e.g. real-estate) use generic behaviour but keep their label + reachability caveats.
"""
from __future__ import annotations

import os
import re
from copy import deepcopy

import yaml

PACKS_DIR = os.path.dirname(__file__)

# Industry -> honest free-data reachability caveats surfaced in the run + UI. Never fake around these.
REACH_LIMITED: dict[str, list[str]] = {
    "real-estate": [
        "Free/open data cannot skip-trace consumer or homeowner CELL numbers — that is proprietary data.",
        "For homeowner/seller targeting, only public-records identity + mailing address are reachable; "
        "phone numbers are marked Unknown, never invented.",
        "This engine targets the reachable BUSINESS side of real estate (agents, brokerages, wholesalers, "
        "cash-buyer LLCs, contractors) through public channels.",
    ],
}

# First matching industry wins; order matters (more specific verticals before broad ones).
INDUSTRY_KEYWORDS: dict[str, list[str]] = {
    "real-estate": ["real estate", "realtor", "wholesal", "buy box", "motivated seller", "cash buyer",
                    "fix and flip", "fsbo", "off market", "landlord", "rei ", "property investor"],
    "home-services": ["landscap", "lawn", "handyman", "roof", "hvac", "plumb", "electrician", "cleaning",
                      "pest", "pool", "painting", "remodel", "contractor", "fencing", "concrete", "junk removal"],
    "food-beverage": ["restaurant", "cafe", "coffee", " bar", "food truck", "catering", "bakery", "diner"],
    "retail": ["retail", "boutique", "storefront", "ecommerce", "e-commerce", "dispensary", "smoke shop"],
    "b2b": ["b2b", "saas", "agency", "wholesale", "distributor", "manufactur", "supplier", "logistics",
            "consulting", "enterprise"],
}


def infer_industry(*texts: str | None) -> str:
    blob = " ".join(t.lower() for t in texts if t)
    for industry, kws in INDUSTRY_KEYWORDS.items():
        if any(k in blob for k in kws):
            return industry
    return "generic"


def _load_yaml(key: str) -> dict | None:
    path = os.path.join(PACKS_DIR, f"{key}.yaml")
    if not os.path.exists(path):
        return None
    with open(path, "r", encoding="utf-8") as fh:
        return yaml.safe_load(fh) or {}


def _deep_merge(base: dict, over: dict | None) -> dict:
    out = deepcopy(base)
    for key, value in (over or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], value)
        else:
            out[key] = deepcopy(value)
    return out


def load_pack(industry: str | None) -> dict:
    """Return the resolved pack dict for an industry label, with `industry` + `limitations` attached."""
    generic = _load_yaml("generic") or {}
    # Sanitize the (possibly user-supplied) industry to a safe slug — no path separators / traversal.
    requested = re.sub(r"[^a-z0-9_-]", "", (industry or "generic").strip().lower()) or "generic"
    data = _load_yaml(requested)

    if data is None:
        pack = deepcopy(generic)                       # no dedicated file -> generic behaviour
    elif data.get("extends"):
        base = _load_yaml(str(data["extends"])) or generic
        pack = _deep_merge(base, data)
    else:
        pack = data

    pack["industry"] = requested
    pack["limitations"] = REACH_LIMITED.get(requested, [])
    return pack


def resolve_pack(your_business: str | None, target: str | None, industry_override: str | None = None) -> dict:
    """Top-level entry: infer (or honour override) then load."""
    industry = (industry_override or "").strip() or infer_industry(your_business, target)
    return load_pack(industry)

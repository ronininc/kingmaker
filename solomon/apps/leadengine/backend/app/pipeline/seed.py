"""Stage 1 — seed the candidate universe from OpenStreetMap.

Nominatim geocodes the area to a bounding box; Overpass lists businesses inside it using the pack's
OSM selectors. Everything here is free public data. On failure we record a coverage note and return
what we have — we never fabricate businesses to hit a target count.
"""
from __future__ import annotations

import time
from urllib.parse import urlparse

import requests

from ..config import get_settings
from .provenance import UNKNOWN, LeadRecord

settings = get_settings()
_HEADERS = {"User-Agent": f"RoninLeadEngine/0.1 (+{settings.osm_contact})"}
_OSM_BASE = "https://www.openstreetmap.org"


def domain_of(url: str) -> str:
    if not url:
        return ""
    if "://" not in url:
        url = "http://" + url
    host = (urlparse(url).netloc or "").lower()
    return host[4:] if host.startswith("www.") else host


def geocode_area(area: str) -> dict | None:
    """Return {'bbox': (south, west, north, east), 'display_name': str, 'country': 'US'|None} or None.
    The country (ISO 3166-1 alpha-2, from Nominatim addressdetails) lets phone enrichment parse
    national-format numbers in the RIGHT region instead of silently assuming US for every area."""
    url = settings.nominatim_url.rstrip("/") + "/search"
    params = {"q": area, "format": "jsonv2", "limit": 1, "email": settings.osm_contact, "addressdetails": 1}
    for attempt in range(3):
        try:
            resp = requests.get(url, params=params, headers=_HEADERS, timeout=30)
            if resp.status_code == 429:
                time.sleep(1.5 * (attempt + 1))
                continue
            resp.raise_for_status()
            data = resp.json()
        except (requests.RequestException, ValueError):
            time.sleep(1.0 * (attempt + 1))
            continue
        if not data:
            return None
        item = data[0]
        box = item.get("boundingbox")
        if not box or len(box) != 4:
            return None
        try:
            south, north, west, east = (float(v) for v in box)
        except (ValueError, TypeError):
            return None
        cc = (item.get("address") or {}).get("country_code")
        country = cc.upper() if isinstance(cc, str) and cc.strip() else None
        return {"bbox": (south, west, north, east), "display_name": item.get("display_name", area), "country": country}
    return None


def _norm_selector(sel: str) -> str:
    sel = sel.strip()
    if "~" in sel:
        key, _, rest = sel.partition("~")
        return f'"{key.strip()}"~{rest.strip()}'
    return f'"{sel}"'


def _overpass_query(bbox, selectors, limit) -> str:
    south, west, north, east = bbox
    box = f"{south},{west},{north},{east}"
    lines = []
    for sel in selectors:
        norm = _norm_selector(sel)
        lines.append(f"  node[{norm}]({box});")
        lines.append(f"  way[{norm}]({box});")
    body = "\n".join(lines)
    return f"[out:json][timeout:60];\n(\n{body}\n);\nout center tags {limit};"


def _addr_from_tags(tags: dict) -> str:
    parts = [
        " ".join(p for p in (tags.get("addr:housenumber"), tags.get("addr:street")) if p),
        tags.get("addr:city") or tags.get("addr:suburb") or "",
        tags.get("addr:state") or "",
        tags.get("addr:postcode") or "",
    ]
    joined = ", ".join(p for p in parts if p).strip(", ")
    return joined or UNKNOWN


def seed_universe(pack: dict, area: str, notes: list[str]) -> list[LeadRecord]:
    geo = geocode_area(area)
    if not geo:
        notes.append(f'Could not geocode "{area}" — no candidates seeded (coverage gap).')
        return []

    universe = pack.get("universe", {}) or {}
    selectors = universe.get("osm_selectors") or ["shop", "office", "craft"]
    limit = int(universe.get("seed_target") or settings.seed_target)
    query = _overpass_query(geo["bbox"], selectors, limit)

    elements = []
    for attempt in range(4):
        try:
            resp = requests.post(settings.overpass_url, data={"data": query}, headers=_HEADERS, timeout=90)
            if resp.status_code in (429, 504):
                time.sleep(2.0 * (attempt + 1))
                continue
            resp.raise_for_status()
            elements = resp.json().get("elements", [])
            break
        except (requests.RequestException, ValueError):
            time.sleep(1.5 * (attempt + 1))
            continue
    else:
        notes.append("Overpass API was rate-limited/unavailable — seed universe is partial or empty.")

    records: list[LeadRecord] = []
    seen: set[str] = set()
    for el in elements:
        tags = el.get("tags") or {}
        name = tags.get("name")
        if not name:
            continue  # an unnamed OSM feature is not a usable lead

        center = el.get("center") or {}
        lat = el.get("lat", center.get("lat"))
        lon = el.get("lon", center.get("lon"))

        # De-duplicate by real-world identity, not display name. Two distinct locations of a chain
        # ("The Red Lion") share a name but are separate businesses — collapsing them by name drops
        # real leads. The OSM type/id uniquely identifies each feature; when absent, fall back to
        # name + coords/address so same-named distinct locations still survive.
        osm_type, osm_ident = el.get("type"), el.get("id")
        if osm_type is not None and osm_ident is not None:
            key = f"{osm_type}/{osm_ident}"
        else:
            key = "|".join((name.strip().lower(), str(lat), str(lon), _addr_from_tags(tags).lower()))
        if key in seen:
            continue
        seen.add(key)

        website = tags.get("website") or tags.get("contact:website") or ""
        phone = tags.get("phone") or tags.get("contact:phone") or tags.get("contact:mobile") or ""
        osm_url = f"{_OSM_BASE}/{osm_type}/{osm_ident}"

        rec = LeadRecord(
            business_name=name.strip(),
            address=_addr_from_tags(tags),
            city=tags.get("addr:city", ""),
            # The geocoded country of the seeded area, so phone enrichment parses national-format numbers
            # in the right region instead of assuming US. A tag-level country (rare) overrides it.
            country=(tags.get("addr:country") or geo.get("country") or None),
            lat=lat,
            lon=lon,
            osm_id=f"{osm_type}/{osm_ident}",
            osm_tags=tags,
            website=website,
            domain=domain_of(website),
            phone=phone,
        )
        rec.stamp("business_name", "OpenStreetMap (Overpass)", osm_url)
        if website:
            rec.stamp("website", "OpenStreetMap (Overpass)", osm_url)
        if phone:
            rec.stamp("phone", "OpenStreetMap (Overpass)", osm_url)
        records.append(rec)

    if len(records) < limit:
        notes.append(
            f"OSM coverage: seeded {len(records)} named businesses for \"{geo['display_name']}\" "
            f"(target {limit}). Some areas have thin OSM tagging."
        )
    return records

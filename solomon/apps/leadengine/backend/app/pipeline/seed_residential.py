"""Stage 1 (residential) — seed the candidate universe from the Maricopa County Assessor.

The business seed (seed.py) lists shops from OpenStreetMap. This lists *residential parcels + owners*
from the Maricopa County Assessor's public ArcGIS parcel service — free public records under Arizona
public-records law. Same LeadRecord, same honesty rules:

  * All Assessor fields arrive as STRINGS (e.g. FCV_CUR = "     553,200"); we parse numbers client-side.
  * Unknown stays "Unknown" — a null sale date does NOT become a fabricated tenure/equity number.
  * The reachable channel is the owner MAILING ADDRESS (direct mail). We NEVER invent a phone; homeowner
    phone is not in this source (door-knock, FSBO, or paid skip-trace only).
  * The headline free signal is ABSENTEE ownership (mailing state != AZ, or mailing != property address)
    and, when the county has it, HIGH EQUITY / long tenure. Acute distress (pre-foreclosure / tax / code)
    is joined in separately from an exported list (signals_csv.py) — it is not in this parcel feed.
"""
from __future__ import annotations

import datetime as dt
import re
import time

import requests

from ..config import get_settings
from .provenance import UNKNOWN, LeadRecord

settings = get_settings()
_HEADERS = {"User-Agent": f"RoninLeadEngine/0.1 (+{settings.osm_contact})"}

# Fields we request from the Assessor parcel layer (all returned as strings).
_OUT_FIELDS = ",".join([
    "APN_DASH", "OWNER_NAME", "INCAREOF",
    "MAIL_ADDRESS", "MAIL_CITY", "MAIL_STATE", "MAIL_ZIP",
    "PHYSICAL_ADDRESS", "PHYSICAL_CITY", "PHYSICAL_ZIP",
    "SALE_DATE", "SALE_PRICE", "FCV_CUR", "LPV_CUR",
    "CONST_YEAR", "LIVING_SPACE", "LAND_SIZE", "LONGITUDE", "LATITUDE", "PUC",
])


def _num(raw) -> float | None:
    """Parse an Assessor numeric string ('     553,200') -> float, or None if blank/non-numeric."""
    if raw is None:
        return None
    s = str(raw).replace(",", "").strip()
    if not s or not re.search(r"\d", s):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _sale_year(raw) -> int | None:
    """Pull a 4-digit year out of a SALE_DATE string in any common format; None if absent."""
    if not raw:
        return None
    m = re.search(r"(19|20)\d{2}", str(raw))
    return int(m.group(0)) if m else None


def _clean_str(raw) -> str:
    s = "" if raw is None else str(raw).strip()
    s = re.sub(r"\s+", " ", s)
    return s


def _norm_addr(s: str) -> str:
    """Collapse an address to comparable alnum-only uppercase (for owner-occupant detection)."""
    return re.sub(r"[^A-Z0-9]", "", (s or "").upper())


def _street_only(physical: str, city: str, zip_: str) -> str:
    """Strip the trailing 'CITY ZIP' off PHYSICAL_ADDRESS, leaving just the street line.

    PHYSICAL_ADDRESS = '3816 N JOKAKE DR SCOTTSDALE 85251' but the mailing block reads
    '3816 N JOKAKE DR SCOTTSDALE AZ USA 85251' — so we compare on the street line only.
    """
    s = physical or ""
    if zip_:
        s = re.sub(rf"\s*{re.escape(zip_)}\s*$", "", s)
    if city:
        s = re.sub(rf"\s*{re.escape(city)}\s*$", "", s, flags=re.IGNORECASE)
    return s.strip()


def _where_for_area(area: str) -> str:
    """Build a safe Assessor WHERE clause from the free-text area (a ZIP or a city)."""
    token = (area or "").split(",")[0].strip()
    if re.fullmatch(r"\d{5}", token):
        return f"PHYSICAL_ZIP = '{token}'"
    # City name: uppercase, keep letters/spaces only (defuse quotes/injection into the ArcGIS where).
    city = re.sub(r"[^A-Z ]", "", token.upper()).strip()
    if not city:
        return "1=0"  # unusable area -> match nothing (honest empty, not a fabricated universe)
    return f"PHYSICAL_CITY = '{city}'"


def _query(where: str, limit: int, offset: int) -> dict | None:
    params = {
        "where": where,
        "outFields": _OUT_FIELDS,
        "returnGeometry": "false",
        "resultRecordCount": str(limit),
        "resultOffset": str(offset),
        "orderByFields": "APN_DASH",
        "f": "json",
    }
    for attempt in range(3):
        try:
            resp = requests.get(settings.assessor_query_url, params=params, headers=_HEADERS, timeout=40)
            if resp.status_code == 429:
                time.sleep(1.5 * (attempt + 1))
                continue
            resp.raise_for_status()
            return resp.json()
        except (requests.RequestException, ValueError):
            time.sleep(1.0 * (attempt + 1))
    return None


def _record_from_attrs(attrs: dict, source_url: str) -> LeadRecord | None:
    """Build one LeadRecord from an Assessor parcel row. Returns None for non-residential rows."""
    living = _num(attrs.get("LIVING_SPACE"))
    if not living or living <= 0:
        return None  # no dwelling on the parcel -> not a residential lead (vacant land / non-SFR)

    physical = _clean_str(attrs.get("PHYSICAL_ADDRESS"))
    if not physical:
        return None  # no usable property address

    rec = LeadRecord()
    rec.country = "US"                               # Maricopa County Assessor is US (Arizona) — always
    rec.business_name = physical                     # the property IS the lead (shown in the "Business" column)
    rec.owner_name = _clean_str(attrs.get("OWNER_NAME")) or UNKNOWN
    rec.address = physical
    rec.city = _clean_str(attrs.get("PHYSICAL_CITY"))
    rec.lat = _num(attrs.get("LATITUDE"))
    rec.lon = _num(attrs.get("LONGITUDE"))
    rec.phone = ""                                   # NEVER faked — homeowner phone is not in this source
    rec.phone_line_type = UNKNOWN

    apn = _clean_str(attrs.get("APN_DASH"))
    mail_addr = _clean_str(attrs.get("MAIL_ADDRESS"))
    mail_city = _clean_str(attrs.get("MAIL_CITY"))
    mail_state = _clean_str(attrs.get("MAIL_STATE")).upper()
    mail_zip = _clean_str(attrs.get("MAIL_ZIP"))
    care_of = _clean_str(attrs.get("INCAREOF"))
    sale_year = _sale_year(attrs.get("SALE_DATE"))
    sale_price = _num(attrs.get("SALE_PRICE"))
    fcv = _num(attrs.get("FCV_CUR"))

    # Complete owner-mailing address (street + city + state + zip) — the actual direct-mail channel.
    # The Assessor returns the mailing city/state/zip in their own fields; we assemble the full,
    # deliverable line and carry it through to the export (append only the components the street
    # block does not already contain, so a full-block MAIL_ADDRESS is not duplicated).
    _mail_state_zip = " ".join(p for p in (mail_state, mail_zip) if p)
    _mail_parts = [mail_addr]
    for _part in (mail_city, _mail_state_zip):
        if _part and _norm_addr(_part) not in _norm_addr(" ".join(_mail_parts)):
            _mail_parts.append(_part)
    mail_full = ", ".join(p for p in _mail_parts if p)

    # Absentee: mailing state not AZ (out-of-state) is the strongest free signal. For local absentee we
    # check whether the property street is CONTAINED in the mailing block — the Assessor's MAIL_ADDRESS is
    # a full block ("7010 E MAIN ST SCOTTSDALE AZ 85251") while PHYSICAL_ADDRESS is just the street, so an
    # exact != would flag every owner-occupant. Containment correctly identifies owner-occupants.
    out_of_state = bool(mail_state and mail_state != "AZ")
    phys_street = _street_only(physical, _clean_str(attrs.get("PHYSICAL_CITY")), _clean_str(attrs.get("PHYSICAL_ZIP")))
    mail_has_property = bool(mail_addr and phys_street and _norm_addr(mail_addr).startswith(_norm_addr(phys_street)))
    absentee = out_of_state or bool(mail_addr and not mail_has_property)

    # Tenure is honest Assessor data (derived from the sale date). EQUITY is NOT: this parcel feed
    # carries assessed value (FCV) and sale price but NO mortgage/lien balance, so (assessed - sale)
    # is price appreciation, not equity net of debt — a long-tenure or low-basis owner can still be
    # highly leveraged. We therefore do NOT infer equity/high_equity here; it stays UNKNOWN unless a
    # real debt/lien source establishes it (res:equity_verified, which this feed never sets).
    tenure_years = (dt.date.today().year - sale_year) if sale_year else None

    # Stash the machine facts the residential scorer reads (kept auditable on the record).
    rec.osm_tags = {
        "res:apn": apn,
        "res:mail_address": mail_addr,           # owner mailing street line
        "res:mail_city": mail_city,
        "res:mail_state": mail_state,
        "res:mail_zip": mail_zip,
        "res:mail_full": mail_full,              # COMPLETE deliverable owner-mailing (direct-mail channel)
        "res:absentee": "yes" if absentee else "no",
        "res:out_of_state": "yes" if out_of_state else "no",
        "res:sale_year": str(sale_year) if sale_year else UNKNOWN,
        "res:tenure_years": str(tenure_years) if tenure_years is not None else UNKNOWN,
        # Honest Assessor facts kept as DATA, never as an equity claim (no debt/lien in this feed):
        "res:sale_price": str(int(sale_price)) if sale_price else UNKNOWN,
        "res:fcv": str(int(fcv)) if fcv else UNKNOWN,
        "res:trust_owned": "yes" if re.search(r"\bTRUST\b", rec.owner_name.upper()) else "no",
        "res:care_of": care_of,
    }

    # Human-readable signals (shown in the export's StackedSignals column).
    if out_of_state:
        rec.add_signal(f"Out-of-state owner (mails to {mail_state}) — absentee / tired-landlord signal")
    elif absentee:
        rec.add_signal("Owner mails elsewhere — absentee owner")
    if tenure_years is not None and tenure_years >= 15:
        # Honest tenure fact — NOT an equity claim (no mortgage/lien data in this feed).
        rec.add_signal(f"Long tenure — owner acquired ~{tenure_years} yrs ago (Assessor sale date)")
    # Surface the COMPLETE owner-mailing address so the advertised direct-mail channel is actually
    # deliverable in the XLSX/CSV export (the export renders signals; osm_tags is not exported).
    if mail_full:
        rec.add_signal(f"Owner mailing (direct-mail channel): {mail_full}")
    if rec.osm_tags["res:trust_owned"] == "yes":
        rec.add_signal("Trust-owned — possible estate / downsize motivation")
    if care_of:
        rec.add_signal("Owner listed 'in care of' — possible heir / manager (estate signal)")

    # Reachability channel = the mailing address (direct mail). Honest, non-phone channel.
    if mail_addr:
        rec.stamp("owner_mailing_address", "Maricopa County Assessor", source_url)
    rec.stamp("owner_name", "Maricopa County Assessor", source_url)
    rec.stamp("address", "Maricopa County Assessor", source_url)
    return rec


def seed_residential_universe(area: str, notes: list[str], *, limit: int | None = None) -> list[LeadRecord]:
    """Seed residential owner leads for an area from the Maricopa Assessor. Honest on failure/coverage."""
    limit = int(limit or settings.seed_target)
    where = _where_for_area(area)
    if where == "1=0":
        notes.append(f"Could not turn '{area}' into a Maricopa city/ZIP — no residential seed produced.")
        return []

    records: list[LeadRecord] = []
    page = min(limit, 1000)                          # ArcGIS caps per page; paginate up to `limit`
    offset = 0
    source_url = f"{settings.assessor_query_url}?where={where}"
    while len(records) < limit:
        requested = min(page, limit - len(records))  # resultRecordCount we ask ArcGIS for this page
        data = _query(where, requested, offset)
        if data is None:
            notes.append("Maricopa Assessor query failed (network/service) — returning partial coverage.")
            break
        if "error" in data:
            notes.append(f"Maricopa Assessor rejected the query for '{area}' — check the city/ZIP spelling.")
            break
        feats = data.get("features") or []
        if not feats:
            break
        for f in feats:
            rec = _record_from_attrs(f.get("attributes") or {}, source_url)
            if rec is not None:
                records.append(rec)
        # Last page = fewer RAW features returned than we requested. Compare against the raw feature
        # count, NOT the post-filter dwelling count: a full page where many parcels are non-residential
        # (filtered by _record_from_attrs) still has more ArcGIS pages behind it.
        if len(feats) < requested:
            break                                    # last page
        offset += len(feats)

    if not records:
        notes.append(f"No residential parcels with a dwelling found for '{area}'.")
    elif len(records) >= limit:
        notes.append(f"Coverage cap: seeded the first {limit} parcels for '{area}' (more exist).")
    return records

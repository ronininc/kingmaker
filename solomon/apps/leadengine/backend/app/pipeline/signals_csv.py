"""Join an exported distress list (tax-delinquent / pre-foreclosure / code-violation) onto seeded parcels.

The Assessor feed gives owner + mailing address + absentee/equity, but NOT acute distress. Those live in
separate county sources whose search UIs bot-block automated pulls, so a human exports them to CSV and we
JOIN here — by APN (best) or normalized address — to stamp the high-weight motivated-seller triggers.

CSV columns (header row, case-insensitive): `signal` (pre_foreclosure|tax_delinquency|code_violation),
and at least one of `apn` / `address`. Optional `source`.

Honesty: a distress row that matches no seeded parcel is COUNTED and reported, never turned into a
fabricated lead (it has no verified owner/mailing address to reach).
"""
from __future__ import annotations

import csv
import re

from .provenance import LeadRecord

_VALID = {"pre_foreclosure", "tax_delinquency", "code_violation"}


def _norm_addr(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def _norm_apn(s: str) -> str:
    return re.sub(r"[^0-9]", "", (s or ""))


def join_distress_csv(records: list[LeadRecord], csv_path: str, notes: list[str]) -> int:
    """Stamp distress triggers onto matching records. Returns the number of records matched."""
    try:
        with open(csv_path, newline="", encoding="utf-8-sig") as fh:
            rows = list(csv.DictReader(fh))
    except (OSError, csv.Error) as exc:
        notes.append(f"Distress list could not be read ({exc.__class__.__name__}) — skipped, no leads faked.")
        return 0

    by_apn = {_norm_apn((r.osm_tags or {}).get("res:apn", "")): r for r in records if (r.osm_tags or {}).get("res:apn")}
    by_addr = {_norm_addr(r.address): r for r in records if r.address}

    matched = 0
    unmatched = 0
    for row in rows:
        low = {(k or "").strip().lower(): (v or "").strip() for k, v in row.items()}
        signal = low.get("signal", "").lower()
        if signal not in _VALID:
            continue
        rec = by_apn.get(_norm_apn(low.get("apn", ""))) or by_addr.get(_norm_addr(low.get("address", "")))
        if rec is None:
            unmatched += 1
            continue
        rec.osm_tags[f"res:distress_{signal}"] = "yes"
        label = signal.replace("_", " ").title()
        rec.add_signal(f"{label} (from exported county distress list)")
        rec.stamp(f"distress_{signal}", low.get("source") or "operator distress list", "")
        matched += 1

    if unmatched:
        notes.append(f"Distress list: {unmatched} row(s) matched no seeded parcel (not fabricated into leads).")
    if matched:
        notes.append(f"Distress list: stamped {matched} parcel(s) with an acute motivated-seller trigger.")
    return matched

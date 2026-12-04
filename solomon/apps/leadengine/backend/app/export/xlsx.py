"""Export ranked leads to an .xlsx (tier tabs + colour coding) and a .csv.

One row per lead, ranked by MoneyScore. The "why" columns (StackedSignals, sub-scores, source links)
make the score auditable. Unknown fields render as "Unknown", never blank-faked.
"""
from __future__ import annotations

import csv
import os

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from ..pipeline.provenance import LeadRecord


# OWASP CSV-injection guidance: a cell whose text begins with any of these is treated as a
# formula by Excel / Sheets / LibreOffice. Untrusted (OSM-scraped) strings are neutralized by
# prefixing an apostrophe so the value renders verbatim as inert text instead of executing.
_FORMULA_TRIGGERS = ("=", "+", "-", "@", "\t", "\r")


def _clean(value):
    """Strip XML-illegal control chars and neutralize formula-injection so one scraped field
    can neither abort the export nor smuggle a live formula into the operator's spreadsheet."""
    if isinstance(value, str):
        cleaned = ILLEGAL_CHARACTERS_RE.sub("", value)
        if cleaned.startswith(_FORMULA_TRIGGERS):
            cleaned = "'" + cleaned
        return cleaned
    return value

COLUMNS = [
    ("Rank", 6),
    ("MoneyScore", 12),
    ("Tier", 6),
    ("Business", 34),
    ("Owner", 20),
    ("Contact Name", 20),
    ("Phone", 18),
    ("Line Type", 12),
    ("Email (verified)", 30),
    ("Email (found)", 30),
    ("Website", 30),
    ("Socials", 30),
    ("Address", 40),
    ("City", 16),
    ("Owner Mailing", 40),
    ("AbilityToPay", 34),
    ("Reachability", 18),
    ("StackedSignals", 60),
    ("ComplianceFlags", 30),
    ("Coverage/Flags", 30),
    ("Source Links", 50),
]

_HEADER_FILL = PatternFill("solid", fgColor="1A1A1A")
_HEADER_FONT = Font(bold=True, color="E8C15A")           # Ronin gold on near-black
_TIER_FILL = {
    "A": PatternFill("solid", fgColor="1E7A46"),          # green
    "B": PatternFill("solid", fgColor="B9902E"),          # amber/gold
    "C": PatternFill("solid", fgColor="5A5A5A"),          # grey
}
_TIER_FONT = Font(bold=True, color="FFFFFF")


def _row_values(rank: int, rec: LeadRecord) -> list:
    values = [
        rank,
        rec.money_score,
        rec.tier,
        rec.business_name,
        rec.owner_name,
        rec.contact_name,
        rec.phone or "Unknown",
        rec.phone_line_type,
        ", ".join(rec.verified_emails) or "Unknown",
        ", ".join(rec.emails) or "Unknown",
        rec.website or "Unknown",
        ", ".join(f"{k}:{v}" for k, v in (rec.socials or {}).items()) or "Unknown",
        rec.address,
        rec.city or "Unknown",
        # The absentee owner's COMPLETE mailing address (the direct-mail channel computeReachabilityRes
        # counts) — a dedicated column, distinct from the physical property Address above.
        (rec.osm_tags or {}).get("res:mail_full") or "Unknown",
        rec.ability_estimate,
        rec.reachability_status,
        " | ".join(rec.signals) or "—",
        ", ".join((rec.compliance or {}).get("flags", [])) or "—",
        ", ".join(rec.flags) or "—",
        " ".join(rec.best_source_links()) or "—",
    ]
    return [_clean(v) for v in values]


def _style_sheet(ws) -> None:
    for idx, (title, width) in enumerate(COLUMNS, start=1):
        cell = ws.cell(row=1, column=idx, value=title)
        cell.fill = _HEADER_FILL
        cell.font = _HEADER_FONT
        cell.alignment = Alignment(vertical="center", wrap_text=True)
        ws.column_dimensions[get_column_letter(idx)].width = width
    ws.freeze_panes = "A2"


def _append(ws, rank: int, rec: LeadRecord) -> None:
    ws.append(_row_values(rank, rec))
    r = ws.max_row
    tier_cell = ws.cell(row=r, column=3)
    tier_cell.fill = _TIER_FILL.get(rec.tier, _TIER_FILL["C"])
    tier_cell.font = _TIER_FONT
    tier_cell.alignment = Alignment(horizontal="center")


def export_leads(records: list[LeadRecord], out_dir: str, run_id: str) -> tuple[str, str]:
    os.makedirs(out_dir, exist_ok=True)
    ranked = sorted(records, key=lambda r: r.money_score, reverse=True)

    wb = Workbook()
    all_ws = wb.active
    all_ws.title = "All Leads"
    _style_sheet(all_ws)
    for i, rec in enumerate(ranked, start=1):
        _append(all_ws, i, rec)

    for tier in ("A", "B", "C"):
        ws = wb.create_sheet(f"Tier {tier}")
        _style_sheet(ws)
        rank = 1
        for rec in ranked:
            if rec.tier == tier:
                _append(ws, rank, rec)
                rank += 1

    xlsx_path = os.path.join(out_dir, f"leads-{run_id}.xlsx")
    wb.save(xlsx_path)

    csv_path = os.path.join(out_dir, f"leads-{run_id}.csv")
    with open(csv_path, "w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow([title for title, _ in COLUMNS])
        for i, rec in enumerate(ranked, start=1):
            writer.writerow(_row_values(i, rec))

    return xlsx_path, csv_path

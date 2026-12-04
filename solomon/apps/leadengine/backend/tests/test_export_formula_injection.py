"""CSV/formula-injection guard for the paid lead export.

An OSM-controlled field (business name / address / website) beginning with =, +, -, @
(or a leading tab / CR) must be written as inert text, never as a live spreadsheet formula,
in BOTH the .xlsx and the .csv the operator opens.
"""
import csv as _csv
import os

from openpyxl import load_workbook

from app.export.xlsx import export_leads
from app.pipeline.provenance import LeadRecord


def _make_lead() -> LeadRecord:
    rec = LeadRecord()
    rec.business_name = "=cmd|'/c calc'!A1"      # classic formula-injection payload
    rec.address = "+1234567890"
    rec.website = "@SUM(1+1)"
    rec.city = "-2+3"
    rec.money_score = 42.0
    rec.tier = "A"
    return rec


def test_formula_prefixed_fields_are_inert_in_both_outputs(tmp_path):
    xlsx_path, csv_path = export_leads([_make_lead()], str(tmp_path), "run1")

    # --- XLSX: the business-name cell must NOT be a live formula ---
    wb = load_workbook(xlsx_path)
    ws = wb["All Leads"]
    # header row 1, first data row 2; Business is column 4 (see COLUMNS)
    business_cell = ws.cell(row=2, column=4)
    assert business_cell.data_type != "f", (
        f"business name became a spreadsheet FORMULA: {business_cell.value!r}"
    )
    assert str(business_cell.value).startswith("'="), (
        f"business name not neutralized: {business_cell.value!r}"
    )

    # website (col 11) and address (col 13) too
    assert not str(ws.cell(row=2, column=11).value).lstrip("'").startswith("@") or str(
        ws.cell(row=2, column=11).value
    ).startswith("'@")
    assert str(ws.cell(row=2, column=13).value).startswith("'+")

    # --- CSV: leading char of the untrusted fields must be the apostrophe guard ---
    with open(csv_path, newline="", encoding="utf-8") as fh:
        rows = list(_csv.reader(fh))
    header, data = rows[0], rows[1]
    bi = header.index("Business")
    wi = header.index("Website")
    ai = header.index("Address")
    assert data[bi].startswith("'="), f"CSV business not neutralized: {data[bi]!r}"
    assert data[wi].startswith("'@"), f"CSV website not neutralized: {data[wi]!r}"
    assert data[ai].startswith("'+"), f"CSV address not neutralized: {data[ai]!r}"

    # numeric columns stay numeric (no spurious apostrophe on ints/floats)
    assert data[header.index("MoneyScore")] == "42.0"

    os.path.exists(xlsx_path)

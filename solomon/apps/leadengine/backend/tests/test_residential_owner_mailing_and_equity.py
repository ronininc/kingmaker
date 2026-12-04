"""Hermetic test — two P1 correctness fixes in the residential (Maricopa Assessor) pipeline.

No network: we call the seed/model functions directly with synthetic, string-typed parcel rows
(exactly the shape the live ArcGIS service returns).

Covers:
  (1) OWNER-MAILING is the run's advertised direct-mail channel, so the COMPLETE mailing address
      (street + city + state + zip) must be captured and reach the XLSX/CSV export — distinct from
      the physical property address. Regression: only the property address was exported; the owner's
      real mailing city/state/zip were dropped, so the top absentee leads were undeliverable.
  (2) EQUITY must NOT be fabricated from sale-vs-assessed / tenure. The parcel feed has no
      mortgage/lien balance, so a low-basis or long-tenure owner can still be highly leveraged.
      Regression: a `high_equity` flag was inferred and used to raise trigger weight AND
      ability_to_pay, promoting potentially highly-leveraged owners.

Run:  cd apps/leadengine/backend && pytest -q tests/test_residential_owner_mailing_and_equity.py
"""
from __future__ import annotations

from app.export import xlsx
from app.pipeline import seed_residential
from app.scoring import residential_model

_SOURCE = "https://assessor.example/query?where=PHYSICAL_CITY='SCOTTSDALE'"

# Out-of-state absentee: owner mails to Iowa, property is in Scottsdale. Sale (180k) well below the
# current full-cash value (553k) and a 2000 sale date — exactly the shape the OLD code fabricated
# "high equity" from.
_ABSENTEE_ATTRS = {
    "APN_DASH": "173-25-840A", "OWNER_NAME": "RICHARD G LANGDON",
    "INCAREOF": "", "MAIL_ADDRESS": "100 FARM RD", "MAIL_CITY": "AMES",
    "MAIL_STATE": "IA", "MAIL_ZIP": "50010",
    "PHYSICAL_ADDRESS": "7000 E MAIN ST SCOTTSDALE 85251",
    "PHYSICAL_CITY": "SCOTTSDALE", "PHYSICAL_ZIP": "85251", "SALE_DATE": "01/15/2000",
    "SALE_PRICE": "   100,000", "FCV_CUR": "     500,000", "LPV_CUR": "   450,000",
    "CONST_YEAR": "1998", "LIVING_SPACE": "   1,640", "LAND_SIZE": "  8,000",
    "LONGITUDE": "-111.9", "LATITUDE": "33.5", "PUC": "0746",
}


def test_absentee_exports_complete_owner_mailing_distinct_from_property():
    rec = seed_residential._record_from_attrs(dict(_ABSENTEE_ATTRS), _SOURCE)
    assert rec is not None

    # The COMPLETE, deliverable owner mailing is captured with every component.
    assert rec.osm_tags["res:mail_city"] == "AMES"
    assert rec.osm_tags["res:mail_state"] == "IA"
    assert rec.osm_tags["res:mail_zip"] == "50010"
    mail_full = rec.osm_tags["res:mail_full"]
    for part in ("100 FARM RD", "AMES", "IA", "50010"):
        assert part in mail_full
    # It is the OWNER MAILING, not the property address.
    assert mail_full != rec.address
    assert "SCOTTSDALE" not in mail_full            # the property city must not leak into the mailing

    # And it actually reaches the export the direct-mail channel is deliverable through. The exporter
    # renders rec.signals (StackedSignals) and rec.address (Address) but never osm_tags, so the
    # complete mailing must live on the record where the export can see it.
    row = xlsx._row_values(1, rec)
    address_col = row[xlsx.COLUMNS.index(("Address", 40))]
    signals_col = row[xlsx.COLUMNS.index(("StackedSignals", 60))]
    assert address_col == rec.address              # Address column = physical property, unchanged
    assert "AMES" in signals_col and "50010" in signals_col   # complete owner mailing is exported


def test_sale_below_assessed_does_not_fabricate_equity_or_inflate_scores():
    rec = seed_residential._record_from_attrs(dict(_ABSENTEE_ATTRS), _SOURCE)
    assert rec is not None

    # No fabricated equity claim, even though sale (100k) << assessed (500k) and tenure is long.
    assert "res:high_equity" not in rec.osm_tags
    assert "res:equity_ratio" not in rec.osm_tags
    # Honest facts are still kept as DATA (just not called equity).
    assert rec.osm_tags["res:fcv"] == "500000"
    assert rec.osm_tags["res:sale_price"] == "100000"

    residential_model.score_residential(rec)

    # ability_to_pay is NOT inflated by inferred equity (0.4 unknown, not the 0.75 equity value).
    assert rec.ability_to_pay == 0.4
    assert "unknown" in rec.ability_estimate.lower()

    # Trigger is NOT inflated by a high_equity weight: only the out-of-state absentee signal counts.
    expected_trigger = round(residential_model._stack([residential_model._W["absentee_out_of_state"]]), 3)
    assert rec.trigger == expected_trigger

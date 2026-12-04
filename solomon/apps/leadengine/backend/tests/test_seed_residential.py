"""Hermetic test — the residential (Maricopa Assessor) seed + motivated-seller scorer.

No network: we monkeypatch the Assessor query to return canned parcel rows (string-typed, exactly like
the real ArcGIS service). Proves: absentee/out-of-state detection, string-number parsing, the residential
dwelling filter, NO fabricated phone, provenance stamping, the money score + mailing-address reachability,
and the distress-CSV join.

Run:  cd apps/leadengine/backend && pytest -q tests/test_seed_residential.py
"""
from __future__ import annotations

from app.pipeline import seed_residential, signals_csv
from app.scoring import residential_model

# Canned ArcGIS rows — note every value is a STRING, padded/comma'd like the live service.
_FEATURES = [
    {"attributes": {  # out-of-state absentee, long tenure, high equity (low sale vs FCV)
        "APN_DASH": "173-25-840A", "OWNER_NAME": "RICHARD G LANGDON NONEXEMPT MARITAL TRUST",
        "INCAREOF": "", "MAIL_ADDRESS": "100 FARM RD AMES IA USA 50010", "MAIL_CITY": "AMES",
        "MAIL_STATE": "IA", "MAIL_ZIP": "50010", "PHYSICAL_ADDRESS": "7000 E MAIN ST SCOTTSDALE 85251",
        "PHYSICAL_CITY": "SCOTTSDALE", "PHYSICAL_ZIP": "85251", "SALE_DATE": "01/15/2004",
        "SALE_PRICE": "   180,000", "FCV_CUR": "     553,200", "LPV_CUR": "   500,000",
        "CONST_YEAR": "1998", "LIVING_SPACE": "   1,640", "LAND_SIZE": "  8,000",
        "LONGITUDE": "-111.9", "LATITUDE": "33.5", "PUC": "0746"}},
    {"attributes": {  # local owner-occupant: mailing block CONTAINS the property street ("... AZ USA ...")
        "APN_DASH": "173-25-841B", "OWNER_NAME": "JANE DOE", "INCAREOF": "",
        "MAIL_ADDRESS": "7010 E MAIN ST SCOTTSDALE AZ USA 85251", "MAIL_CITY": "SCOTTSDALE",
        "MAIL_STATE": "AZ", "MAIL_ZIP": "85251", "PHYSICAL_ADDRESS": "7010 E MAIN ST SCOTTSDALE 85251",
        "PHYSICAL_CITY": "SCOTTSDALE", "PHYSICAL_ZIP": "85251", "SALE_DATE": None, "SALE_PRICE": None,
        "FCV_CUR": "   400,000", "LPV_CUR": "", "CONST_YEAR": "2001", "LIVING_SPACE": "   2,000",
        "LAND_SIZE": "  7,500", "LONGITUDE": "-111.9", "LATITUDE": "33.5", "PUC": "0746"}},
    {"attributes": {  # vacant land — no dwelling -> must be filtered out
        "APN_DASH": "173-25-999Z", "OWNER_NAME": "SOME LLC", "MAIL_STATE": "CA",
        "PHYSICAL_ADDRESS": "0 E EMPTY LOT", "PHYSICAL_CITY": "SCOTTSDALE", "PHYSICAL_ZIP": "85251",
        "SALE_DATE": None, "SALE_PRICE": None, "FCV_CUR": "   90,000", "LIVING_SPACE": "", "PUC": "9999"}},
]


def _seed(monkeypatch, feats=_FEATURES):
    monkeypatch.setattr(seed_residential, "_query",
                        lambda where, limit, offset: {"features": feats} if offset == 0 else {"features": []})
    return seed_residential.seed_residential_universe("Scottsdale, AZ", [], limit=50)


def test_residential_filter_drops_vacant_land(monkeypatch):
    recs = _seed(monkeypatch)
    assert len(recs) == 2                       # the vacant lot (no LIVING_SPACE) is dropped
    assert all(r.address for r in recs)


def test_absentee_and_equity_detected(monkeypatch):
    recs = _seed(monkeypatch)
    absentee = next(r for r in recs if r.owner_name.startswith("RICHARD"))
    assert absentee.osm_tags["res:out_of_state"] == "yes"
    assert absentee.osm_tags["res:absentee"] == "yes"
    assert absentee.osm_tags["res:trust_owned"] == "yes"
    # Honest Assessor facts are kept as DATA — but NOT reinterpreted as an equity claim: this feed
    # has no mortgage/lien balance, so high_equity is never fabricated from sale-vs-assessed/tenure.
    assert absentee.osm_tags["res:fcv"] == "553200"
    assert absentee.osm_tags["res:sale_price"] == "180000"
    assert "res:high_equity" not in absentee.osm_tags
    assert "res:equity_ratio" not in absentee.osm_tags
    assert any("Out-of-state owner" in s for s in absentee.signals)


def test_number_parsing_and_unknown_equity(monkeypatch):
    recs = _seed(monkeypatch)
    local = next(r for r in recs if r.owner_name == "JANE DOE")
    assert local.osm_tags["res:absentee"] == "no"           # mailing == property, AZ
    assert local.osm_tags["res:tenure_years"] == "Unknown"  # null SALE_DATE -> never fabricated
    # Equity is UNKNOWN without debt data — no fabricated ratio or high_equity flag is emitted.
    assert "res:high_equity" not in local.osm_tags
    assert "res:equity_ratio" not in local.osm_tags


def test_never_fabricates_phone(monkeypatch):
    for r in _seed(monkeypatch):
        assert r.phone == ""                                # homeowner phone is not in this source
        assert r.phone_line_type == "Unknown"


def test_provenance_stamped(monkeypatch):
    recs = _seed(monkeypatch)
    fields = {p["field"] for p in recs[0].provenance}
    assert {"owner_name", "address"} <= fields
    assert all(p["source"] == "Maricopa County Assessor" for p in recs[0].provenance)


def test_scoring_and_reachability(monkeypatch):
    recs = _seed(monkeypatch)
    for r in recs:
        residential_model.score_residential(r)
    absentee = next(r for r in recs if r.owner_name.startswith("RICHARD"))
    local = next(r for r in recs if r.owner_name == "JANE DOE")
    assert absentee.reachability_status == "mailing_address"
    assert absentee.reachability == 0.5
    # The out-of-state, high-equity, trust-owned parcel must outscore the plain owner-occupant.
    assert absentee.money_score > local.money_score
    assert absentee.money_score > 0


def test_distress_join_boosts_score(monkeypatch, tmp_path):
    recs = _seed(monkeypatch)
    csv_path = tmp_path / "distress.csv"
    csv_path.write_text("signal,apn,source\npre_foreclosure,173-25-841B,recorder\n", encoding="utf-8")
    matched = signals_csv.join_distress_csv(recs, str(csv_path), [])
    assert matched == 1
    local = next(r for r in recs if r.owner_name == "JANE DOE")
    assert local.osm_tags.get("res:distress_pre_foreclosure") == "yes"
    residential_model.score_residential(local)
    assert local.trigger >= 0.9                             # pre-foreclosure dominates the trigger
    assert any("Pre Foreclosure" in s for s in local.signals)

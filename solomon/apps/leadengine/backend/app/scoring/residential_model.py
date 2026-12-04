"""Residential money-model — the motivated-seller projection of the universal score.

Same shape as money_model.score (MoneyScore = Fit x Trigger x Reachability x AbilityToPay - Friction,
x timing-decay, scaled 0..100, same tiers) but the sub-scores come from ASSESSOR + distress signals
instead of OSM business tags. Weights come from the sales-kb motivated-seller ladder.

Honesty: reachability here is the MAILING ADDRESS (direct-mail channel) — a real but non-phone channel,
so it caps below a verified phone. A homeowner phone we did not actually obtain never sets reachability.
"""
from __future__ import annotations

from .money_model import _stack, tier_of
from ..pipeline.provenance import LeadRecord

# Motivated-seller trigger weights (see sales-kb/verticals/real-estate/lead-pack.yaml).
_W = {
    "pre_foreclosure": 0.95,
    "tax_delinquency": 0.90,
    "probate_estate": 0.45,
    "code_violation": 0.80,
    "absentee_out_of_state": 0.55,
    "absentee_local": 0.45,
    "high_equity": 0.40,
}


def _yes(rec: LeadRecord, key: str) -> bool:
    return (rec.osm_tags or {}).get(key) == "yes"


def _equity_verified(rec: LeadRecord) -> bool:
    """Equity may raise trigger/ability ONLY when a real debt/lien source establishes it.

    The Assessor feed carries assessed value and sale price but NO mortgage/lien balance, so
    sale-vs-assessed (or long tenure) is NOT equity — treating it as such promotes potentially
    highly-leveraged owners. Until a real debt source populates res:equity_verified (which the
    parcel seed never sets), this gate is False and equity contributes nothing.
    """
    return (rec.osm_tags or {}).get("res:equity_verified") == "yes"


def compute_trigger_res(rec: LeadRecord) -> float:
    tags = rec.osm_tags or {}
    weights: list[float] = []
    # Acute distress (joined from an exported list via signals_csv) — highest weight.
    if tags.get("res:distress_pre_foreclosure") == "yes":
        weights.append(_W["pre_foreclosure"])
    if tags.get("res:distress_tax_delinquency") == "yes":
        weights.append(_W["tax_delinquency"])
    if tags.get("res:distress_code_violation") == "yes":
        weights.append(_W["code_violation"])
    # Signals computable from the Assessor feed alone.
    if _yes(rec, "res:out_of_state"):
        weights.append(_W["absentee_out_of_state"])
    elif _yes(rec, "res:absentee"):
        weights.append(_W["absentee_local"])
    if _yes(rec, "res:trust_owned") or (tags.get("res:care_of") or "").strip():
        weights.append(_W["probate_estate"])
    if _equity_verified(rec):
        weights.append(_W["high_equity"])
    rec.trigger = round(_stack(weights), 3)
    return rec.trigger


def compute_reachability_res(rec: LeadRecord) -> float:
    """Mailing address = direct-mail channel. A real, verified phone (FSBO/skip) beats it."""
    if rec.phone and rec.phone_valid:
        rec.reachability_status = "owner_phone"
        val = 0.8
    elif (rec.osm_tags or {}).get("res:mail_address"):
        rec.reachability_status = "mailing_address"
        rec.add_flag("phone_unknown_direct_mail_only")
        val = 0.5
    else:
        rec.reachability_status = "none"
        rec.add_flag("no_reachable_channel")
        val = 0.0
    rec.reachability = val
    return val


def compute_ability_res(rec: LeadRecord) -> float:
    if _equity_verified(rec):
        rec.ability_to_pay = 0.75
        rec.ability_estimate = "High equity (debt/lien-verified) — can transact clean"
    else:
        rec.ability_to_pay = 0.4
        rec.ability_estimate = "Equity unknown — no mortgage/lien data; capacity not established"
    return rec.ability_to_pay


def compute_friction_res(rec: LeadRecord) -> float:
    tags = rec.osm_tags or {}
    weights: list[float] = []
    tenure = tags.get("res:tenure_years")
    if tenure not in (None, "", "Unknown") and tenure.isdigit() and int(tenure) < 2:
        weights.append(0.5)  # just bought — very unlikely to sell now
        rec.add_flag("recent_purchase")
    rec.friction = round(_stack(weights), 3)
    return rec.friction


def score_residential(rec: LeadRecord) -> float:
    # Fit: it's already a real residential owner in the requested area; motivation lives in trigger.
    rec.fit = 0.6
    compute_trigger_res(rec)
    compute_reachability_res(rec)
    compute_ability_res(rec)
    compute_friction_res(rec)
    rec.timing_decay = 1.0  # distress dates decay in signals_csv when an age is supplied

    base = rec.fit * rec.trigger * rec.reachability * rec.ability_to_pay
    val = max(0.0, base - rec.friction) * rec.timing_decay
    rec.money_score = round(val * 100, 1)
    rec.tier = tier_of(rec)
    return rec.money_score

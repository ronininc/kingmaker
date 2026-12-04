"""The universal money-lead model.

    MoneyScore = (Fit x Trigger x Reachability x AbilityToPay - Friction) x Timing-decay

It MULTIPLIES: a perfect-fit lead with no live trigger, or no reachable channel, collapses toward zero.
Reachability is a HARD GATE. Sub-scores live on the LeadRecord so the exporter can show *why* it scored.

Two entry points:
  * cheap_score()  — Fit x Trigger from FREE seed data only, to rank the universe before we spend
                     enrichment on anyone. Never enrich a lead that isn't already worth reaching.
  * score()        — the full model, after enrichment has filled in reach / ability / friction / timing.
"""
from __future__ import annotations

from math import prod

from ..pipeline.provenance import LeadRecord

_STOPWORDS = {
    "the", "and", "for", "with", "who", "are", "our", "your", "you", "that", "this", "looking",
    "leads", "lead", "them", "into", "from", "want", "need", "targeting", "target", "company",
    "business", "clients", "clientele", "customers", "specialist", "coordinator", "generation",
    "any", "field", "kind", "buy", "box", "etc", "i'm", "im", "a", "an", "in", "of", "to",
}
_HIGH_TICKET = {"car", "car_repair", "furniture", "jewelry", "doityourself", "hardware", "trade", "boat"}


def tokenize(text: str | None) -> set[str]:
    if not text:
        return set()
    words = "".join(c.lower() if (c.isalnum() or c.isspace()) else " " for c in text).split()
    return {w for w in words if len(w) >= 3 and w not in _STOPWORDS}


def _stack(weights: list[float]) -> float:
    """Combine independent signals so they stack but stay in [0,1]: 1 - prod(1 - w)."""
    weights = [max(0.0, min(1.0, w)) for w in weights]
    return 0.0 if not weights else 1.0 - prod(1.0 - w for w in weights)


def _haystack(rec: LeadRecord) -> str:
    tag_blob = " ".join(f"{k} {v}" for k, v in (rec.osm_tags or {}).items())
    return f"{rec.business_name} {tag_blob}".lower()


def compute_fit(rec: LeadRecord, pack: dict, target_tokens: set[str]) -> float:
    hay = _haystack(rec)
    kw = [k.lower() for k in (pack.get("fit", {}).get("keywords") or [])]
    kw_hits = sum(1 for k in kw if k in hay)
    tgt_hits = sum(1 for t in target_tokens if t in hay)
    score = 0.2  # baseline: it is a real, named business inside the requested area
    score += min(0.5, 0.14 * tgt_hits)
    score += min(0.3, 0.10 * kw_hits)
    if tgt_hits or kw_hits:
        rec.add_signal(f"Matches target profile ({tgt_hits + kw_hits} keyword hit(s))")
    rec.fit = round(min(1.0, score), 3)
    return rec.fit


def compute_trigger(rec: LeadRecord, pack: dict) -> float:
    tags = rec.osm_tags or {}
    weights: list[float] = []
    if not rec.website:
        weights.append(0.9)
        rec.add_signal("No website on file — likely needs web presence / ordering / booking")
    if tags.get("amenity") in {"restaurant", "cafe", "fast_food", "bar", "pub"} and not (
        rec.website or tags.get("delivery") or tags.get("takeaway")
    ):
        weights.append(0.7)
        rec.add_signal("Food/hospitality with no online ordering or delivery link")
    if len([k for k in tags if not k.startswith("addr:")]) <= 3:
        weights.append(0.4)
        rec.add_signal("Sparse public footprint — underserved")
    if rec.media_recent_days is not None and rec.media_recent_days <= 30:
        weights.append(0.8)
        rec.add_signal("Recently active on social/video — marketing-aware")
    rec.trigger = round(_stack(weights), 3)
    return rec.trigger


def cheap_score(rec: LeadRecord, pack: dict, target_tokens: set[str]) -> float:
    """Rank-only proxy from free data: Fit x Trigger, nudged by whether any channel already exists."""
    compute_fit(rec, pack, target_tokens)
    compute_trigger(rec, pack)
    has_channel = 0.5 + (0.5 if (rec.website or rec.phone) else 0.0)
    return rec.fit * rec.trigger * has_channel


def compute_reachability(rec: LeadRecord, pack: dict) -> float:
    """HARD GATE — best available channel via the pack's waterfall."""
    observed_emails = rec.observed_emails()
    if rec.verified_emails:
        rec.reachability_status = "verified_email"
        val = 1.0
    elif rec.phone and rec.phone_valid:
        rec.reachability_status = "osm_phone"
        val = 0.8
    elif observed_emails:
        # An address actually seen in a source — a real (if unproven) inbox.
        rec.reachability_status = "unverified_email"
        rec.add_flag("email_unverified")
        val = 0.45
    elif (
        rec.phone
        and "phone_invalid" not in rec.flags
        and "phone_unparseable" not in rec.flags
        # A number we could not even interpret (no region for a national-format number) is NOT a dialable
        # channel — treat it like invalid/unparseable, never a 0.4 "unverified" positive.
        and "phone_region_unknown" not in rec.flags
    ):
        # A phone we simply haven't validated yet — a real, if unverified, channel.
        rec.reachability_status = "unverified_phone"
        rec.add_flag("phone_unverified")
        val = 0.4
    elif rec.website:
        rec.reachability_status = "website_contact"
        val = 0.35
    elif rec.socials:
        rec.reachability_status = "social_dm"
        val = 0.3
    else:
        rec.reachability_status = "none"
        rec.add_flag("no_verified_channel")
        val = 0.0
    if rec.emails and not observed_emails:
        # Only synthesized role inboxes exist — flag them so they never read as a proven contact.
        rec.add_flag("email_pattern_unverified")
    rec.reachability = val
    return val


def _ability_label(val: float) -> str:
    if val >= 0.65:
        return "High (multi-location / high-ticket signals)"
    if val >= 0.45:
        return "Medium (established web presence)"
    return "Low/Unknown (single-site, thin signals)"


def compute_ability(rec: LeadRecord, pack: dict) -> float:
    tags = rec.osm_tags or {}
    base = float(pack.get("ability_to_pay", {}).get("default", 0.35))
    candidates = [base]
    if rec.website:
        candidates.append(0.5)
    if tags.get("brand") or tags.get("operator"):
        candidates.append(0.7)
        rec.add_signal("Brand/operator tagged — multi-location ability-to-pay")
    if tags.get("shop") in _HIGH_TICKET or tags.get("office"):
        candidates.append(0.6)
    val = max(candidates)
    rec.ability_to_pay = round(val, 3)
    rec.ability_estimate = _ability_label(val)
    return val


def compute_friction(rec: LeadRecord, pack: dict) -> float:
    tags = rec.osm_tags or {}
    weights: list[float] = []
    if any(k in tags for k in ("disused", "abandoned")) or tags.get("opening_hours") == "closed":
        weights.append(0.9)
        rec.add_flag("closed_or_disused")
    if tags.get("brand") and (tags.get("brand:wikidata") or tags.get("operator:type") == "national"):
        weights.append(0.5)
        rec.add_flag("likely_national_chain")
    # NOTE: DNC is a compliance-stamp concern, not a score input — there is no real DNC feed wired,
    # so we do not apply a phantom uniform DNC penalty here (that would deflate every lead equally).
    rec.friction = round(_stack(weights), 3)
    return rec.friction


def compute_timing_decay(rec: LeadRecord, pack: dict) -> float:
    decay_days = int(pack.get("trigger", {}).get("decay_days", 120))
    if rec.media_recent_days is None:
        rec.timing_decay = 1.0            # no time-sensitive trigger to decay
        return 1.0
    if rec.media_recent_days <= 30:
        val = 1.0
    elif rec.media_recent_days >= decay_days:
        val = 0.6
    else:
        frac = (rec.media_recent_days - 30) / max(1, decay_days - 30)
        val = 1.0 - 0.4 * frac
    rec.timing_decay = round(val, 3)
    return val


def tier_of(rec: LeadRecord) -> str:
    if rec.reachability >= 0.8 and rec.trigger >= 0.5 and rec.ability_to_pay >= 0.5 and rec.money_score >= 25:
        return "A"
    if rec.reachability >= 0.4 and rec.money_score >= 12:
        return "B"
    return "C"


def score(rec: LeadRecord, pack: dict) -> float:
    """Full money model. Assumes cheap_score already set fit+trigger; enrichment set the rest."""
    if rec.fit == 0.0 and rec.trigger == 0.0:
        compute_fit(rec, pack, set())
        compute_trigger(rec, pack)
    compute_reachability(rec, pack)
    compute_ability(rec, pack)
    compute_friction(rec, pack)
    compute_timing_decay(rec, pack)

    base = rec.fit * rec.trigger * rec.reachability * rec.ability_to_pay
    val = max(0.0, base - rec.friction) * rec.timing_decay
    rec.money_score = round(val * 100, 1)
    rec.tier = tier_of(rec)
    return rec.money_score

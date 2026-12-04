"""Pipeline orchestrator.

Order (never enrich a lead that isn't already worth reaching):
  0. Compliance HARD BLOCK on intended use (FCRA).
  1. Seed ~SEED_TARGET candidates from OSM (free).
  2. Cheap Fit x Trigger on ALL from free data.
  3. Keep the top ENRICH_TOP_N.
  4. Run enrichment + verification on ONLY those.
  5. Full money-score + compliance stamp.
  6. Return the FINAL_LEAD_COUNT highest MoneyScores, exported to xlsx + csv.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field

from ..compliance.gate import screen_intended_use, stamp_compliance
from ..config import get_settings
from ..export.xlsx import export_leads
from ..packs import resolve_pack
from ..scoring import money_model, residential_model
from . import email_discovery, email_verify, media, phone, seed, seed_residential, signals_csv, socials
from .provenance import LeadRecord

settings = get_settings()

# progress(stage, percent, message)
ProgressCB = Callable[[str, int, str], None]


@dataclass
class RunResult:
    leads: list[LeadRecord] = field(default_factory=list)
    coverage_notes: list[str] = field(default_factory=list)
    industry: str = "generic"
    xlsx_path: str | None = None
    csv_path: str | None = None
    blocked: bool = False
    block_reason: str = ""
    # An empty acquisition is a TERMINAL FAILURE, not a fulfilled run: when seeding yields no
    # candidates the customer paid for a lead set and got nothing, so the run must be marked failed
    # (and its debited credit refunded by the runner) rather than exported as a done-but-empty workbook.
    failed: bool = False
    failure_reason: str = ""


def run_pipeline(
    *,
    your_business: str,
    target: str,
    area: str,
    out_dir: str,
    run_id: str,
    industry_override: str | None = None,
    deal_value_driver: str | None = None,
    distress_csv: str | None = None,
    progress: ProgressCB | None = None,
) -> RunResult:
    def emit(stage: str, pct: int, msg: str) -> None:
        if progress:
            progress(stage, pct, msg)

    notes: list[str] = []

    # 0. FCRA hard block
    blocked, reason = screen_intended_use(your_business, target)
    if blocked:
        emit("blocked", 100, reason)
        return RunResult(coverage_notes=[reason], industry=(industry_override or "generic"),
                         blocked=True, block_reason=reason)

    pack = resolve_pack(your_business, target, industry_override)
    industry = pack["industry"]
    notes.extend(pack.get("limitations", []))

    # Residential (real-estate) motion: seed the county Assessor, score with the motivated-seller model.
    # Deliberately NO homeowner OSINT (email/social/media scraping) — public records + direct mail only.
    if (pack.get("universe") or {}).get("source") == "assessor-maricopa":
        return _run_residential(pack=pack, industry=industry, area=area, out_dir=out_dir,
                                run_id=run_id, notes=notes, distress_csv=distress_csv, emit=emit)

    emit("seeding", 5, f"Seeding the {industry} universe for {area}…")

    # 1. Seed
    candidates = seed.seed_universe(pack, area, notes)
    emit("seeded", 20, f"Seeded {len(candidates)} named businesses")
    if not candidates:
        # Seeding produced zero candidates (e.g. Nominatim/Overpass down or rate-limited). Do NOT export
        # an empty workbook and mark the run done — that consumes the customer's one-time paid credit for
        # zero leads. Signal a terminal failure with the coverage reason so the runner marks the run
        # 'error' AND refunds the debited credit (an empty acquisition is unfulfilled, never fulfilled).
        reason = "No candidates found — see coverage notes"
        emit("error", 100, reason)
        return RunResult(coverage_notes=notes, industry=industry, failed=True, failure_reason=reason)

    # 2. Cheap Fit x Trigger on ALL (free data only). The customer's deal-value driver
    # ("what makes a lead high-value", e.g. "multi-location", "high ticket") is part of the
    # fit signal so it actually influences the enrichment shortlist and the final ranking.
    target_tokens = money_model.tokenize(f"{your_business} {target} {deal_value_driver or ''}")
    ranked = sorted(
        ((money_model.cheap_score(rec, pack, target_tokens), rec) for rec in candidates),
        key=lambda pair: pair[0],
        reverse=True,
    )
    top = [rec for _, rec in ranked[: settings.enrich_top_n]]
    emit("scored", 35, f"Ranked {len(candidates)} candidates → enriching top {len(top)}")

    # 3. Enrich ONLY the top-N (each stage stamps provenance; unknowns stay Unknown)
    total = len(top)
    for i, rec in enumerate(top, start=1):
        email_discovery.discover_emails(rec)
        email_verify.verify_emails(rec)
        phone.enrich_phone(rec)
        socials.enrich_socials(rec)
        media.enrich_media(rec)
        if i % 10 == 0 or i == total:
            emit("enriching", 35 + int(45 * i / max(1, total)), f"Enriched {i}/{total}")

    # 4. Full money-score + compliance stamp
    for rec in top:
        money_model.score(rec, pack)
        stamp_compliance(rec)
    emit("compliance", 85, "Money-scored + compliance-stamped every lead")

    # 5. Keep the highest MoneyScores
    top.sort(key=lambda r: r.money_score, reverse=True)
    final = top[: settings.final_lead_count]

    # 6. Export
    xlsx_path, csv_path = export_leads(final, out_dir, run_id)
    a = sum(1 for r in final if r.tier == "A")
    b = sum(1 for r in final if r.tier == "B")
    emit("done", 100, f"Produced {len(final)} ranked leads (Tier A:{a} B:{b})")
    return RunResult(leads=final, coverage_notes=notes, industry=industry,
                     xlsx_path=xlsx_path, csv_path=csv_path)


def _run_residential(*, pack: dict, industry: str, area: str, out_dir: str, run_id: str,
                     notes: list[str], distress_csv: str | None, emit: ProgressCB) -> RunResult:
    """Residential wholesale flow: Assessor seed -> optional distress join -> motivated-seller score -> export."""
    emit("seeding", 5, f"Seeding residential owners from the Maricopa Assessor for {area}…")
    candidates = seed_residential.seed_residential_universe(area, notes, limit=settings.seed_target)
    emit("seeded", 30, f"Seeded {len(candidates)} residential owner parcels")
    if not candidates:
        # Same terminal-failure rule as the business flow: an empty Assessor seed must not be exported
        # as a done-but-empty workbook (that would burn the customer's paid credit for zero parcels).
        reason = "No residential parcels found — see coverage notes"
        emit("error", 100, reason)
        return RunResult(coverage_notes=notes, industry=industry, failed=True, failure_reason=reason)

    # Optional: join an operator-exported distress list (tax / pre-foreclosure / code) for high-weight triggers.
    if distress_csv:
        emit("distress", 45, "Joining exported county distress list…")
        signals_csv.join_distress_csv(candidates, distress_csv, notes)

    # Score every parcel with the motivated-seller model + compliance stamp (no homeowner enrichment).
    for rec in candidates:
        residential_model.score_residential(rec)
        stamp_compliance(rec)
    emit("compliance", 85, "Money-scored + compliance-stamped every parcel")

    candidates.sort(key=lambda r: r.money_score, reverse=True)
    final = candidates[: settings.final_lead_count]
    xlsx_path, csv_path = export_leads(final, out_dir, run_id)
    a = sum(1 for r in final if r.tier == "A")
    b = sum(1 for r in final if r.tier == "B")
    emit("done", 100, f"Produced {len(final)} ranked residential leads (Tier A:{a} B:{b})")
    return RunResult(leads=final, coverage_notes=notes, industry=industry,
                     xlsx_path=xlsx_path, csv_path=csv_path)

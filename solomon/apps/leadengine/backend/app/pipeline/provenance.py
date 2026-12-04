"""The LeadRecord that flows through every stage, plus provenance stamping.

Invariants:
  * Unknown fields stay the string "Unknown" (or empty lists) — a stage NEVER invents a value.
  * Every value a stage does set gets a provenance entry: which stage, which source URL, when.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field, asdict


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


UNKNOWN = "Unknown"


@dataclass
class LeadRecord:
    # Identity / location
    business_name: str = UNKNOWN
    owner_name: str = UNKNOWN
    contact_name: str = UNKNOWN
    address: str = UNKNOWN
    city: str = ""
    # ISO 3166-1 alpha-2 region of the seeded AREA (from the geocoder), used to parse national-format
    # phone numbers. None when unknown — phone enrichment then requires E.164 rather than assuming US.
    country: str | None = None
    lat: float | None = None
    lon: float | None = None
    osm_id: str = ""
    osm_tags: dict = field(default_factory=dict)

    # Reach
    website: str = ""
    domain: str = ""
    phone: str = ""
    phone_line_type: str = UNKNOWN        # mobile | fixed_line | voip | Unknown
    phone_valid: bool = False
    emails: list[str] = field(default_factory=list)
    verified_emails: list[str] = field(default_factory=list)
    # Addresses SYNTHESIZED from the domain (info@, sales@ …), never observed in a source.
    # They ride along as candidate inboxes but are UNVERIFIED — MX on the domain does not prove
    # the mailbox exists, so they must NOT count as a usable reachability channel (see money_model).
    pattern_emails: list[str] = field(default_factory=list)
    socials: dict = field(default_factory=dict)   # platform -> url

    # Media / activity
    media_urls: list[str] = field(default_factory=list)
    media_count: int = 0
    media_recent_days: int | None = None

    # Signals (human-readable "why it scored")
    signals: list[str] = field(default_factory=list)

    # Money-model sub-scores (each 0..1)
    fit: float = 0.0
    trigger: float = 0.0
    reachability: float = 0.0
    ability_to_pay: float = 0.0
    friction: float = 0.0
    timing_decay: float = 1.0

    money_score: float = 0.0
    tier: str = "C"
    ability_estimate: str = UNKNOWN
    reachability_status: str = "none"      # verified_email | osm_phone | website_contact | social_dm | none

    # Compliance stamp (filled by the compliance gate)
    compliance: dict = field(default_factory=dict)

    # Provenance + honesty
    provenance: list[dict] = field(default_factory=list)
    coverage_notes: list[str] = field(default_factory=list)
    flags: list[str] = field(default_factory=list)         # e.g. "email_unreachable", "phone_unverified"

    # --- helpers ---
    def stamp(self, fieldname: str, source: str, url: str = "") -> None:
        """Record where a value came from. Call whenever a stage sets a real value."""
        self.provenance.append({"field": fieldname, "source": source, "url": url, "ts": _now_iso()})

    def add_signal(self, text: str) -> None:
        if text and text not in self.signals:
            self.signals.append(text)

    def add_flag(self, text: str) -> None:
        if text and text not in self.flags:
            self.flags.append(text)

    def note(self, text: str) -> None:
        if text and text not in self.coverage_notes:
            self.coverage_notes.append(text)

    def observed_emails(self) -> list[str]:
        """Addresses actually seen in a source — the only ones that count as a real email channel."""
        return [e for e in self.emails if e not in self.pattern_emails]

    def best_source_links(self) -> list[str]:
        seen: list[str] = []
        for entry in self.provenance:
            url = entry.get("url")
            if url and url not in seen:
                seen.append(url)
        return seen

    def to_dict(self) -> dict:
        return asdict(self)

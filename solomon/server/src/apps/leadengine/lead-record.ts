// NATIVE EXTRACTION — leadengine's LeadRecord, reimplemented in Solomon's TS spine. Ports
// apps/leadengine/backend/app/pipeline/provenance.py. The record flows through every pipeline stage.
//
// Honesty invariants (identical to the Python, and squarely Solomon doctrine — see prove-before-speak):
//   • Unknown fields stay the string "Unknown" (or empty lists) — a stage NEVER invents a value.
//   • Every value a stage DOES set gets a provenance entry: which stage/source, which URL, when.
//   • pattern_emails (info@, sales@ …) are SYNTHESIZED from the domain, never observed — they ride along
//     as candidate inboxes but must NOT count as a real reachability channel until a source observes them.
export const UNKNOWN = 'Unknown';

export interface ProvenanceEntry { field: string; source: string; url: string; ts: string }

export class LeadRecord {
  // Identity / location
  businessName = UNKNOWN;
  ownerName = UNKNOWN;
  contactName = UNKNOWN;
  address = UNKNOWN;
  city = '';
  lat: number | null = null;
  lon: number | null = null;
  osmId = '';
  osmTags: Record<string, string> = {};

  // Reach
  website = '';
  domain = '';
  phone = '';
  phoneLineType: string = UNKNOWN; // mobile | fixed_line | voip | Unknown
  phoneValid = false;
  emails: string[] = [];
  verifiedEmails: string[] = [];
  /** Synthesized from the domain — UNVERIFIED (MX on the domain does not prove the mailbox exists). */
  patternEmails: string[] = [];
  socials: Record<string, string> = {};

  // Media / activity
  mediaUrls: string[] = [];
  mediaCount = 0;
  mediaRecentDays: number | null = null;

  // Signals (human-readable "why it scored")
  signals: string[] = [];

  // A pitch angle from an AUTHORIZED security scan of this lead's site — or null. Set ONLY by
  // attachSecurityScan below, which requires a completed ScanResult (which in turn requires
  // owned infra or a written attestation). Discovery and scoring NEVER set this: finding a
  // prospect authorizes nothing, so there is no path from discovery to a security angle.
  securityAngle: string | null = null;

  // Money-model sub-scores (each 0..1)
  fit = 0;
  trigger = 0;
  reachability = 0;
  abilityToPay = 0;
  friction = 0;
  timingDecay = 1;

  moneyScore = 0;
  tier = 'C';
  abilityEstimate: string = UNKNOWN;
  reachabilityStatus = 'none'; // verified_email | osm_phone | website_contact | social_dm | none

  compliance: Record<string, unknown> = {};

  // Provenance + honesty
  provenance: ProvenanceEntry[] = [];
  coverageNotes: string[] = [];
  flags: string[] = []; // e.g. "email_unreachable", "phone_unverified"

  constructor(init?: Partial<LeadRecord>) {
    if (init) Object.assign(this, init);
  }

  /** Record where a value came from. Call whenever a stage sets a real value. */
  stamp(field: string, source: string, url = ''): void {
    this.provenance.push({ field, source, url, ts: new Date().toISOString() });
  }

  addSignal(text: string): void {
    if (text && !this.signals.includes(text)) this.signals.push(text);
  }

  addFlag(text: string): void {
    if (text && !this.flags.includes(text)) this.flags.push(text);
  }

  note(text: string): void {
    if (text && !this.coverageNotes.includes(text)) this.coverageNotes.push(text);
  }

  /** Addresses actually SEEN in a source — the only ones that count as a real email channel. */
  observedEmails(): string[] {
    return this.emails.filter((e) => !this.patternEmails.includes(e));
  }

  bestSourceLinks(): string[] {
    const seen: string[] = [];
    for (const entry of this.provenance) {
      if (entry.url && !seen.includes(entry.url)) seen.push(entry.url);
    }
    return seen;
  }

  toDict(): Record<string, unknown> {
    // Enumerable own fields + resolved lists; mirrors asdict() for export/JSON.
    return JSON.parse(JSON.stringify(this));
  }
}

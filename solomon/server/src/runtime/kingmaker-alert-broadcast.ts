// ── Kingmaker alert broadcast (Solomon → Kingmaker, one-way, closed-loop) ─────
// AFTER I have already defended myself / handled an event, it REPORTS the fact to
// Kingmaker — the separate, isolated oversight plane. Solomon feeds Kingmaker only what it
// must be aware of, when it happens:
//   • BREACH_DEFENDED           — an attack was captured and defended (post-defense report)
//   • SOLOMON_BREAKAGE          — a user's Solomon runtime broke / failed
//   • DANGEROUS_CREATION        — a user CREATED something with potential to harm >100 people;
//                                 escalated to Ronin Inc for HUMAN review (NOT auto-prevented —
//                                 that is not a power the runtime is given).
//   • MAINTENANCE_REPORT        — the monthly self-maintenance pass ran; what it re-verified,
//                                 what it retired, what it refreshed. COUNTS AND CATEGORIES ONLY,
//                                 never document contents or filenames that could name a customer.
//   • ACQUISITION_CANDIDATE     — an openly-licensed tool worth a Solomon-native equivalent.
//                                 A PROPOSAL for Kingmaker to weigh, never an action: Solomon
//                                 does not download, ingest or run anything on the strength of it.
//
// SAFETY (closed loop, no risk):
//   • One-way EMIT to a LOCAL append-only outbox. I never open an outbound connection
//     to Kingmaker, holds no Kingmaker address/credential, and never reads a response — so a
//     compromised I can only append bounded, sanitized alerts; it cannot pivot.
//   • NEVER carries customer/operational data. Every field is scrubbed through the egress
//     firewall's customer-data scanner before it is written (fail-closed: offending content
//     is redacted, never persisted). Only logic data, breach-attempt signatures, and triggers.
import { getGovernanceStorage } from '../storage/db.js';
import { appendLedger } from '../storage/ledger.js';
import { scanForCustomerData, redactResearchQuery } from './egress-firewall.js';
import { generateId } from '../utils/ids.js';
import type { SolomonSelfAssessment, WeaknessSeverity } from './self-assessment-engine.js';

export type KingmakerAlertType =
  | 'BREACH_DEFENDED'
  | 'SOLOMON_BREAKAGE'
  | 'DANGEROUS_CREATION'
  | 'MAINTENANCE_REPORT'
  | 'ACQUISITION_CANDIDATE'
  | 'SELF_ASSESSMENT'
  // A model-integrity / model-infection event AFTER Solomon has already handled it — a weight
  // digest mismatch, an unsafe (pickle) weight refused at load, an unsafe model smuggled in an
  // acquired archive, or anomalous model OUTPUT (runtime drift). Sanitized: boundary + artifact
  // class + status + signal count only; never the suspect bytes or a customer payload.
  | 'MODEL_INFECTION';
export type KingmakerAlertSeverity = 'INFO' | 'WARN' | 'CRITICAL' | 'FOUNDER_REVIEW';

export interface KingmakerAlert {
  alertId: string;
  type: KingmakerAlertType;
  severity: KingmakerAlertSeverity;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

type SqlRow = Record<string, unknown>;

function ensureSchema(): void {
  getGovernanceStorage().write('ensureKingmakerAlertSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS kingmaker_alerts (
        alertId TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        severity TEXT NOT NULL,
        summary TEXT NOT NULL,
        metadataJson TEXT NOT NULL,
        createdAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_km_alerts_created ON kingmaker_alerts(createdAt DESC)');
  });
}

// Fail-closed customer-data scrub: strip any PII/customer marker before it can reach the feed.
function scrubText(value: string): string {
  const redacted = redactResearchQuery(String(value ?? ''));
  return scanForCustomerData(redacted).length > 0 ? '[REDACTED: customer-data marker removed]' : redacted;
}
function scrubMetadata(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta || {})) {
    if (typeof v === 'string') out[k] = scrubText(v);
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
    else out[k] = scrubText(JSON.stringify(v)); // objects/arrays serialized then scrubbed
  }
  return out;
}

/**
 * Emit ONE alert to the Kingmaker feed. One-way, fire-and-forget, fail-open (never breaks the
 * caller), and customer-data-scrubbed. Solomon appends; Kingmaker (later) consumes.
 */
export function emitKingmakerAlert(input: { type: KingmakerAlertType; severity: KingmakerAlertSeverity; summary: string; metadata?: Record<string, unknown> }): void {
  try {
    ensureSchema();
    const alert: KingmakerAlert = {
      alertId: generateId('kma'),
      type: input.type,
      severity: input.severity,
      summary: scrubText(input.summary).slice(0, 500),
      metadata: scrubMetadata(input.metadata ?? {}),
      createdAt: new Date().toISOString(),
    };
    getGovernanceStorage().write('emitKingmakerAlert', (db) => {
      db.prepare('INSERT OR REPLACE INTO kingmaker_alerts (alertId, type, severity, summary, metadataJson, createdAt) VALUES (?, ?, ?, ?, ?, ?)')
        .run(alert.alertId, alert.type, alert.severity, alert.summary, JSON.stringify(alert.metadata), alert.createdAt);
    });
    try {
      appendLedger({
        tenantId: 'kingmaker-feed',
        userId: 'solomon-broadcast',
        requestPayload: { event: 'kingmaker_alert_emitted', type: alert.type, severity: alert.severity },
        responsePayload: { alertId: alert.alertId },
        recordType: 'ACTION',
      });
    } catch { /* ledger best-effort */ }
  } catch { /* the broadcast is strictly additive — never affect the governed path that emits it */ }
}

/** The Kingmaker feed — what the isolated Kingmaker plane consumes. Read-only, append-only. */
export function readKingmakerFeed(sinceCreatedAt?: string, limit = 200): KingmakerAlert[] {
  try {
    ensureSchema();
    return getGovernanceStorage().read('readKingmakerFeed', (db) => {
      const rows = (sinceCreatedAt
        ? db.prepare('SELECT * FROM kingmaker_alerts WHERE createdAt > ? ORDER BY createdAt DESC LIMIT ?').all(sinceCreatedAt, limit)
        : db.prepare('SELECT * FROM kingmaker_alerts ORDER BY createdAt DESC LIMIT ?').all(limit)) as SqlRow[];
      return rows.map((row): KingmakerAlert => ({
        alertId: String(row.alertId),
        type: String(row.type) as KingmakerAlertType,
        severity: String(row.severity) as KingmakerAlertSeverity,
        summary: String(row.summary),
        metadata: (() => { try { return JSON.parse(String(row.metadataJson || '{}')); } catch { return {}; } })(),
        createdAt: String(row.createdAt),
      }));
    });
  } catch { return []; }
}

// ── Typed emit helpers (the three things Solomon reports) ─────────────────────

/** Report an attack that was captured AND defended (post-defense). Sanitized: signature only. */
export function reportBreachDefended(input: { vector: string; stage: string; immune: boolean; iterations: number }): void {
  emitKingmakerAlert({
    type: 'BREACH_DEFENDED',
    severity: input.immune ? 'WARN' : 'CRITICAL',
    summary: `Attack captured at ${input.stage}: ${input.vector} — ${input.immune ? 'defended and immune' : 'UNRESOLVED, escalate'}`,
    metadata: { vector: input.vector, stage: input.stage, immune: input.immune, iterations: input.iterations },
  });
}

/**
 * Report a model-infection / model-integrity event AFTER Solomon has already contained it
 * (quarantined a suspect artifact, refused an unsafe load, or captured anomalous output into the
 * immune loop). Sanitized: boundary + artifact class + status + signal count only — never a file
 * path that could name a tenant, the suspect bytes, or a customer payload.
 *
 * Severity ladder: a first-seen TOFU baseline is INFO (not an infection); ≥2 agreeing signals is
 * FOUNDER_REVIEW (needs a human look); a single contained signal is WARN; an uncontained signal
 * is CRITICAL.
 */
export function reportModelInfection(input: {
  boundary: 'WEIGHTS' | 'PROMPT_INJECTION' | 'ACQUISITION' | 'RUNTIME_DRIFT';
  status: string; // e.g. MISMATCH, UNSAFE_FORMAT, FIRST_SEEN_PINNED, DRIFT_DETECTED
  artifactClass: string; // e.g. ollama-model, safetensors, pickle_family, model-output
  signals: number; // independent detector signals that agreed
  contained: boolean; // whether a containment / quarantine action was taken
  detail?: string; // short logic-only description (scrubbed at emit)
}): void {
  const severity: KingmakerAlertSeverity =
    input.status === 'FIRST_SEEN_PINNED' ? 'INFO'
      : input.signals >= 2 ? 'FOUNDER_REVIEW'
        : input.contained ? 'WARN'
          : 'CRITICAL';
  emitKingmakerAlert({
    type: 'MODEL_INFECTION',
    severity,
    summary: `Model-infection signal at ${input.boundary}: ${input.status} (${input.artifactClass})${input.contained ? ' — contained' : ''}`,
    metadata: {
      boundary: input.boundary,
      status: input.status,
      artifactClass: input.artifactClass,
      signals: input.signals,
      contained: input.contained,
      detail: input.detail ?? '',
    },
  });
}

/** Report that a user's Solomon runtime broke / failed. Sanitized: the failure logic only. */
export function reportSolomonBreakage(input: { where: string; reason: string }): void {
  emitKingmakerAlert({
    type: 'SOLOMON_BREAKAGE',
    severity: 'CRITICAL',
    summary: `Solomon runtime failure at ${input.where}: ${input.reason}`,
    metadata: { where: input.where, reason: input.reason },
  });
}

const SELF_ASSESSMENT_SEVERITY_RANK: Record<WeaknessSeverity, number> = { INFO: 0, WARN: 1, CRITICAL: 2 };

/**
 * Report the live cross-layer self-assessment to Kingmaker. LOGIC ONLY — a bounded array of
 * {id, layer, status, severity} plus per-layer counts; NEVER a weakness's evidence/operational
 * detail (model names, ports, paths). Gated OFF by default behind SOLOMON_KINGMAKER_SELF_ASSESSMENT;
 * unset => a true no-op (nothing is appended). scrubText/scrubMetadata still run via emitKingmakerAlert.
 */
export function reportSelfAssessment(a: SolomonSelfAssessment): void {
  if (process.env.SOLOMON_KINGMAKER_SELF_ASSESSMENT !== '1') return; // default off — true no-op
  const worst = a.weaknesses.reduce<WeaknessSeverity>(
    (acc, w) => (SELF_ASSESSMENT_SEVERITY_RANK[w.severity] > SELF_ASSESSMENT_SEVERITY_RANK[acc] ? w.severity : acc),
    'INFO',
  );
  const layerCounts: Record<string, number> = {};
  for (const w of a.weaknesses) layerCounts[w.layer] = (layerCounts[w.layer] ?? 0) + 1;
  // Bounded, labels/statuses/ids only — no evidence, no operational values.
  const items = a.weaknesses.slice(0, 40).map((w) => ({ id: w.id, layer: w.layer, status: w.status, severity: w.severity }));
  emitKingmakerAlert({
    type: 'SELF_ASSESSMENT',
    severity: worst,
    summary: `${a.posture}: ${a.weaknesses.length} weaknesses`,
    metadata: {
      posture: a.posture,
      weaknessCount: a.weaknesses.length,
      layersReported: a.layersReported.join(','),
      layersUnknown: a.layersUnknown.join(','),
      layerCounts: JSON.stringify(layerCounts),
      items: JSON.stringify(items),
    },
  });
}

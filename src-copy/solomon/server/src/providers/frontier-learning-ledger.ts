// ── Frontier Learning Ledger — the governed distillation loop ────────────────────────────────────
// Doctrine ([[tss-governed-distillation-loop]]): the attached brains are TEACHERS. Every external
// interaction becomes a FILTERED learning record, and only what survives Solomon's filter graduates
// into durable learning — so Solomon needs to ask less over time ("eventually doesn't even need to
// ask"). The filter (the operator's rule): a record graduates only when it PASSED the drift scan
// (no external contributor was flagged) AND was grounded/verified (cross-model consensus or a
// corroborating search) AND the operator did not reject it.
//
// Graduated records feed RECALL (answer locally, no egress, next time the same question comes up).
// Non-graduated FLAGGED records become FAILURE-PATTERNS — a map of where the external brain went
// wrong, so Solomon pre-empts it. Weight-level distillation is deliberately NOT here: this is
// verified-answer retrieval + failure-avoidance, the low-risk core that delivers the whole outcome.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface LedgerContributor {
  label: string;
  inspected: boolean;
  clean: boolean;
  signals?: string[];
}

export interface LearningRecordInput {
  tenantId?: string;
  query: string;
  answer: string;
  verdict: string;
  confidence: number;
  grounded: boolean;
  contributors: LedgerContributor[];
  divergenceOutcome?: string;
  operatorRejected?: boolean;
}

export interface LearningRecord {
  id: string;
  tenantId: string;
  createdAt: string;
  queryFingerprint: string;
  querySummary: string;
  answer: string;
  verdict: string;
  confidence: number;
  grounded: boolean;
  contributors: LedgerContributor[];
  divergenceOutcome?: string;
  operatorRejected: boolean;
  graduated: boolean;
  graduationReason: string;
}

export interface FailurePattern {
  id: string;
  tenantId: string;
  createdAt: string;
  provider: string;
  signals: string[];
  querySummary: string;
}

export interface GraduationDecision {
  graduated: boolean;
  reason: string;
}

interface LedgerStore {
  records: LearningRecord[];
  failures: FailurePattern[];
}

const nowIso = (): string => new Date().toISOString();
const genId = (prefix: string): string => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

/** Normalize + FNV-1a hash a query so recall matches the same question asked again. */
export function fingerprintQuery(text: string): string {
  const normalized = String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fq_${(hash >>> 0).toString(16).padStart(8, '0')}_${normalized.length}`;
}

/** A short, non-identifying summary of the query for the record trail. */
function summarize(text: string): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/**
 * The filter. Graduates only when the interaction passed the drift scan (no flagged external
 * contributor), was grounded/verified, and was not operator-rejected. Anything else is kept as a
 * (non-graduated) record and, when drift-flagged, mined as a failure pattern.
 */
export function decideGraduation(input: { contributors: LedgerContributor[]; grounded: boolean; operatorRejected?: boolean }): GraduationDecision {
  if (input.operatorRejected) return { graduated: false, reason: 'operator-rejected' };
  const flagged = input.contributors.filter((c) => c.inspected && !c.clean);
  if (flagged.length > 0) return { graduated: false, reason: `drift-flagged: ${flagged.map((c) => c.label).join(', ')}` };
  if (!input.grounded) return { graduated: false, reason: 'ungrounded — no cross-model consensus or corroborating source' };
  return { graduated: true, reason: 'clean + grounded + accepted' };
}

export class FrontierLearningLedger {
  private storePath: string | null;
  private memory: LedgerStore;
  readonly durable: boolean;

  constructor(storePath = process.env.SOLOMON_FRONTIER_LEARNING_STORE ?? null) {
    this.durable = Boolean(storePath);
    this.storePath = storePath ? resolve(storePath) : null;
    this.memory = { records: [], failures: [] };
  }

  private read(): LedgerStore {
    if (!this.storePath) return this.memory;
    if (!existsSync(this.storePath)) return { records: [], failures: [] };
    try { return JSON.parse(readFileSync(this.storePath, 'utf8')) as LedgerStore; } catch { return { records: [], failures: [] }; }
  }

  private write(store: LedgerStore): void {
    if (!this.storePath) { this.memory = store; return; }
    mkdirSync(dirname(this.storePath), { recursive: true });
    writeFileSync(this.storePath, JSON.stringify(store, null, 2));
  }

  /** Record one external interaction through the filter. Returns the (graduated or not) record. */
  record(input: LearningRecordInput): LearningRecord {
    const store = this.read();
    const decision = decideGraduation(input);
    const record: LearningRecord = {
      id: genId('lr'),
      tenantId: input.tenantId ?? 'primary',
      createdAt: nowIso(),
      queryFingerprint: fingerprintQuery(input.query),
      querySummary: summarize(input.query),
      answer: input.answer,
      verdict: input.verdict,
      confidence: input.confidence,
      grounded: input.grounded,
      contributors: input.contributors,
      divergenceOutcome: input.divergenceOutcome,
      operatorRejected: input.operatorRejected === true,
      graduated: decision.graduated,
      graduationReason: decision.reason,
    };
    store.records.unshift(record);

    // Drift-flagged contributors become failure patterns — the map of where the brain went wrong.
    for (const contributor of input.contributors) {
      if (contributor.inspected && !contributor.clean && contributor.signals && contributor.signals.length > 0) {
        store.failures.unshift({
          id: genId('fp'),
          tenantId: record.tenantId,
          createdAt: record.createdAt,
          provider: contributor.label,
          signals: [...contributor.signals],
          querySummary: record.querySummary,
        });
      }
    }
    this.write(store);
    return record;
  }

  /**
   * RECALL: the most recent GRADUATED answer to this exact question, or null. This is the
   * "doesn't need to ask" mechanism — the router can answer locally before egressing.
   */
  recall(query: string, tenantId = 'primary'): LearningRecord | null {
    const fp = fingerprintQuery(query);
    return this.read().records.find((r) => r.graduated && r.tenantId === tenantId && r.queryFingerprint === fp) ?? null;
  }

  failurePatterns(tenantId = 'primary'): FailurePattern[] {
    return this.read().failures.filter((f) => f.tenantId === tenantId);
  }

  list(tenantId = 'primary'): LearningRecord[] {
    return this.read().records.filter((r) => r.tenantId === tenantId);
  }

  stats(tenantId = 'primary'): { total: number; graduated: number; failures: number } {
    const records = this.list(tenantId);
    return {
      total: records.length,
      graduated: records.filter((r) => r.graduated).length,
      failures: this.failurePatterns(tenantId).length,
    };
  }

  resetForTests(): void {
    this.write({ records: [], failures: [] });
  }
}

export const sharedFrontierLearningLedger = new FrontierLearningLedger();

/** True when consensus or a corroborating search backs the reconciled answer. */
export function reconciliationIsGrounded(result: { webSearchUsed?: boolean; divergenceInfo?: { outcome?: string } }): boolean {
  if (result.webSearchUsed === true) return true;
  const outcome = result.divergenceInfo?.outcome;
  return outcome === 'CONSENSUS_HIGH' || outcome === 'CONSENSUS_LOW';
}

/**
 * Map a reconciled fan-out result + its contributors into a learning record and record it. Called
 * from the fan-out after synthesis when external brains contributed. Never throws.
 */
export function recordFrontierReconciliation(
  input: {
    tenantId?: string;
    query: string;
    result: { executiveSummary?: string; verdict: string; confidence: number; webSearchUsed?: boolean; divergenceInfo?: { outcome?: string } };
    contributors: LedgerContributor[];
    operatorRejected?: boolean;
  },
  ledger: FrontierLearningLedger = sharedFrontierLearningLedger,
): LearningRecord | null {
  try {
    return ledger.record({
      tenantId: input.tenantId,
      query: input.query,
      answer: input.result.executiveSummary ?? '',
      verdict: input.result.verdict,
      confidence: input.result.confidence,
      grounded: reconciliationIsGrounded(input.result),
      contributors: input.contributors,
      divergenceOutcome: input.result.divergenceInfo?.outcome,
      operatorRejected: input.operatorRejected,
    });
  } catch {
    return null;
  }
}

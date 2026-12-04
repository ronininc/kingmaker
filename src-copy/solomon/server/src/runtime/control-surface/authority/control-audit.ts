// CONTROL AUDIT (WP1, contract cs-v2 §C7): one hash-chained ledger row per control-surface transition.
//
// Row shape (recordType 'ACTION'):
//   requestPayload  {kind:'control_surface.<event>', proposalId, approvalId, toolId, argsHash, tier, origin,
//                    principalKind, principalReason, decisionId, transcriptSha256, preview}
//   responsePayload {status, reason, verified}
//
// Never raw transcripts, audio or embeddings: every string is clamped to 80 chars, and the preview is a
// MASKED summary (emails, long digit runs and secrets reduced) of at most 80 chars. record() never throws
// into callers — it returns false on failure (logged loudly). The broker's confirm path is the one caller
// that treats `false` as AUDIT_UNAVAILABLE and refuses to run anything.

import { appendLedger } from '../../../storage/ledger.js';
import { logger } from '../../../utils/logging.js';
import type { Principal, RiskTier } from '../contracts.js';
import type { MoneyAuditDetail, MoneyConfirmStep } from './money-policy.js';

export const AUDIT_TEXT_MAX = 80;

export interface ControlAuditRow {
  tenantId: string;
  userId: string;
  event: string;                   // becomes kind 'control_surface.<event>'
  proposalId?: string | null;
  approvalId?: string | null;
  toolId?: string | null;
  argsHash?: string | null;
  tier?: RiskTier | null;
  origin?: string | null;
  principal?: Principal | null;
  preview?: string | null;
  status: string;
  reason?: string | null;
  verified?: boolean | null;
  /** Money-tier rows only (SOLOMON_MONEY_POLICY=spoken-second-confirm): the amount, the payee, and each
   *  confirmation step (principal, time, decision, transcript hash and the MASKED utterance, ≤80 chars). The
   *  operator asked for both utterances on the record; they are short confirmation phrases, masked like a preview. */
  money?: MoneyAuditDetail | null;
}

function auditMoneyStep(step: MoneyConfirmStep | null | undefined): Record<string, unknown> | null {
  if (!step) return null;
  return {
    at: clampAuditText(step.at), via: clampAuditText(step.via), principalKind: clampAuditText(step.principalKind), principalReason: clampAuditText(step.principalReason),
    decisionId: clampAuditText(step.decisionId), transcriptSha256: clampAuditText(step.transcriptSha256), utterance: maskPreview(step.utterance),
  };
}

function auditMoney(m: MoneyAuditDetail): Record<string, unknown> {
  return {
    stage: clampAuditText(m.stage), amountMinor: Number.isSafeInteger(m.amountMinor) ? m.amountMinor : null, currency: clampAuditText(m.currency),
    amountSpoken: clampAuditText(m.amountSpoken), payee: maskPreview(m.payee),
    first: auditMoneyStep(m.first), second: auditMoneyStep(m.second), outcome: clampAuditText(m.outcome ?? null),
  };
}

export type LedgerAppend = (params: Parameters<typeof appendLedger>[0]) => unknown;

/** Clamp any free text to the audit bound. */
export function clampAuditText(value: unknown, max = AUDIT_TEXT_MAX): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A masked preview: emails → a***@domain, 7+ digit runs → ••••1234, secrets after key words → ••••. */
export function maskPreview(value: unknown, max = AUDIT_TEXT_MAX): string | null {
  if (value === null || value === undefined) return null;
  const masked = String(value)
    .replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, '$1***@$2')
    .replace(/(?:\d[\s-]?){6,}\d/g, (run) => { const d = run.replace(/\D/g, ''); return `••••${d.slice(-4)}`; })
    .replace(/\b(password|passcode|token|secret|api[_ -]?key)(\s*[:=]\s*|\s+)\S+/gi, '$1$2••••');
  return clampAuditText(masked, max);
}

export interface ControlAudit {
  record(row: ControlAuditRow): boolean;
}

export function createControlAudit(opts: { append?: LedgerAppend } = {}): ControlAudit {
  const append: LedgerAppend = opts.append ?? ((params) => appendLedger(params));
  return {
    record(row: ControlAuditRow): boolean {
      try {
        const p = row.principal ?? null;
        append({
          tenantId: row.tenantId,
          userId: clampAuditText(row.userId || 'unknown') ?? 'unknown',
          recordType: 'ACTION',
          requestPayload: {
            kind: `control_surface.${clampAuditText(row.event, 60)}`,
            proposalId: clampAuditText(row.proposalId),
            approvalId: clampAuditText(row.approvalId),
            toolId: clampAuditText(row.toolId),
            argsHash: clampAuditText(row.argsHash),
            tier: row.tier ?? null,
            origin: clampAuditText(row.origin),
            principalKind: p?.kind ?? null,
            principalReason: p?.reason ?? null,
            decisionId: clampAuditText(p?.decisionId ?? null),
            transcriptSha256: clampAuditText(p?.transcriptSha256 ?? null),
            preview: maskPreview(row.preview ?? null),
            ...(row.money ? { money: auditMoney(row.money) } : {}),
          },
          responsePayload: {
            status: clampAuditText(row.status) ?? 'UNKNOWN',
            reason: clampAuditText(row.reason ?? null),
            verified: typeof row.verified === 'boolean' ? row.verified : null,
          },
        });
        return true;
      } catch (error) {
        logger.error('control-surface', 'control audit append FAILED — this transition is NOT on the ledger', {
          event: row.event, tenantId: row.tenantId, proposalId: row.proposalId ?? null,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
  };
}

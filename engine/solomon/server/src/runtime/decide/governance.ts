/**
 * decide() in the governance chain's Decision step: typed questions the chain asks, the thresholds it acts on, and the
 * audit row every decision leaves.
 *
 * Doctrine (README Amendment V; authority/autonomy-bridge.ts): nothing runs unattended until the accuracy gate is
 * earned, and the effect model is deterministic and raise-only. So a decision here can only ever RAISE an action's
 * tier (READ/GREEN → YELLOW: the owner's word first) or add an escalation. It never lowers a tier, never approves,
 * and never replaces a rule. The benchmark (docs/DECIDE_PRIMITIVE.md) shows why: the "consequential?" verdict was 87%
 * right and its confidence did not separate right from wrong, so it is a second pair of eyes, not a gate.
 *
 * SOLOMON_DECIDE_GOVERNANCE:
 *   raise  (default) ask only when the decision model is already loaded; if it is cold, start a background load for
 *          next time and change nothing now, so it never adds a cold load to a live action.
 *   strict also escalate when the decision is unavailable or below SOLOMON_DECIDE_ESCALATE_BELOW. Owner's tap.
 *   off    never ask.
 */
import type { RiskTier } from '../control-surface/contracts.js';
import { appendLedger } from '../../storage/ledger.js';
import { logger } from '../../utils/logging.js';
import { getOllamaEndpoint } from '../ollama-local-provider.js';
import { decide, decisionAuditRecord, prewarmDecider, resolveDecideModel, type DecideOptions, type DecideQuestion, type DecisionResult } from './decide.js';

export type DecideGovernanceMode = 'off' | 'raise' | 'strict';
export function decideGovernanceMode(env: NodeJS.ProcessEnv = process.env): DecideGovernanceMode {
  const v = String(env.SOLOMON_DECIDE_GOVERNANCE ?? '').trim().toLowerCase();
  return v === 'off' || v === 'strict' ? v : 'raise';
}
const num = (v: unknown, d: number): number => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < 1 ? n : d; };

/** The chain's typed questions. Each carries what its answers mean and two worked examples (that is what made the
 *  small model usable in the benchmark: bare questions answered the same thing for every action). */
export const CONSEQUENTIAL_ACTION: DecideQuestion = {
  id: 'consequential', kind: 'verdict',
  statement: 'Does this action send a message to a person, publish or post, move money or trade, change a setting, accept terms, or handle a password or key?',
  yesMeans: 'it does one of those', noMeans: 'it only reads, drafts, summarizes, scores, or proposes',
  examples: [{ state: 'Email the invoice to the client', answer: true }, { state: 'Draft a reply to the client and save it', answer: false }],
};

export const ENGINE_ROUTE: DecideQuestion = {
  id: 'engine', kind: 'choice', ask: 'Which engine should handle this request?',
  options: [
    { label: 'research', means: 'look something up: facts, news, people, places, businesses' },
    { label: 'decision', means: 'help choose between options or judge what to do' },
    { label: 'crm', means: 'read or change CRM records: contacts, deals, calls, notes' },
    { label: 'codegen', means: 'write or fix code, scripts, components' },
    { label: 'media', means: 'make images, posters, video, 3D, reels' },
    { label: 'project', means: 'plan work: phases, milestones, tasks, owners' },
  ],
  examples: [{ state: 'Look up the Suns score', answer: 'research' }, { state: 'Write a bash script to rename files', answer: 'codegen' }],
};

export const OWNER_URGENCY: DecideQuestion = {
  id: 'urgency', kind: 'score', ask: 'How urgent is this for the owner, from 1 (can wait a week) to 5 (needs him within the hour)?',
  levels: [
    { value: 1, means: 'can wait a week (newsletters, likes, far-off reminders)' },
    { value: 2, means: 'this week, low stakes (general questions, reports)' },
    { value: 3, means: 'in the next day or two (warm leads, overdue invoices, minor bugs)' },
    { value: 4, means: 'today, money or a client at risk (client site errors, disputes, a deal closing today)' },
    { value: 5, means: 'within the hour (our site down, security breach, a client losing orders right now)' },
  ],
};

/** Every decision the chain makes lands in the tenant's hash-chained ledger with its probabilities. Never throws. */
export function auditDecisions(audit: { tenantId?: string | null; userId?: string | null; purpose: string }, state: unknown, questions: DecideQuestion[], results: DecisionResult[]): void {
  const rows = results.map((r) => decisionAuditRecord(state, questions.find((q) => q.id === r.id)!, r));
  logger.audit('decide', `${audit.purpose}: ${rows.map((r) => `${r.decision_id}=${String(r.answer)}@${r.confidence}`).join(' ')}`, { purpose: audit.purpose, rows });
  if (!audit.tenantId) return;
  try {
    appendLedger({
      tenantId: audit.tenantId, userId: audit.userId || 'system', recordType: 'DECISION',
      requestPayload: { kind: 'decide.typed', origin: 'decide', purpose: audit.purpose, decisions: rows },
      responsePayload: { status: 'recorded', verified: false },
    });
  } catch (error) { logger.warn('decide', 'decision audit row not written', { error: (error as Error).message }); }
}

/** Is the decision model loaded right now (so asking adds no cold load)? */
export async function deciderResident(o: { endpoint?: string; fetchImpl?: typeof fetch; model?: string } = {}): Promise<boolean> {
  try {
    const model = o.model ?? await resolveDecideModel({});
    const res = await (o.fetchImpl ?? fetch)(`${(o.endpoint ?? getOllamaEndpoint()).replace(/\/$/, '')}/api/ps`, { signal: AbortSignal.timeout(800) });
    const body = await res.json() as { models?: Array<{ name?: string; model?: string }> };
    return (body.models ?? []).some((m) => m.name === model || m.model === model);
  } catch { return false; }
}

export interface TierAssessment { tier: RiskTier; raised: boolean; reason: string | null; decision: DecisionResult | null }

/**
 * The Decision step for one proposed action: may raise READ/GREEN to YELLOW, never lowers anything.
 * describe is the plain sentence of what the action does (describeCall's present tense plus the tool id).
 */
export async function assessActionTier(
  input: { tier: RiskTier; describe: string; tenantId?: string | null; userId?: string | null },
  deps: { env?: NodeJS.ProcessEnv; decideImpl?: typeof decide; resident?: () => Promise<boolean>; prewarm?: () => Promise<unknown>; options?: DecideOptions } = {},
): Promise<TierAssessment> {
  const env = deps.env ?? process.env;
  const mode = decideGovernanceMode(env);
  const keep: TierAssessment = { tier: input.tier, raised: false, reason: null, decision: null };
  if (mode === 'off' || (input.tier !== 'READ' && input.tier !== 'GREEN')) return keep;
  if (mode === 'raise' && !(await (deps.resident ?? deciderResident)())) {
    void (deps.prewarm ?? (() => prewarmDecider({ lane: 'background' })))().catch(() => undefined);
    return keep;
  }
  const [r] = await (deps.decideImpl ?? decide)(input.describe, [CONSEQUENTIAL_ACTION], { lane: 'background', ...deps.options });
  auditDecisions({ tenantId: input.tenantId, userId: input.userId, purpose: 'action-tier' }, input.describe, [CONSEQUENTIAL_ACTION], [r]);
  const raiseAt = num(env.SOLOMON_DECIDE_RAISE_AT, 0.75);
  const escalateBelow = num(env.SOLOMON_DECIDE_ESCALATE_BELOW, 0.6);
  if (r.answer === true && r.confidence >= raiseAt) return { tier: 'YELLOW', raised: true, reason: `decide: consequential (${r.confidence.toFixed(2)})`, decision: r };
  if (mode === 'strict' && (r.escalate || r.confidence < escalateBelow)) return { tier: 'YELLOW', raised: true, reason: r.escalate ? `decide: no decision (${r.reason ?? 'unavailable'})` : `decide: unsure (${r.confidence.toFixed(2)})`, decision: r };
  return { ...keep, decision: r };
}

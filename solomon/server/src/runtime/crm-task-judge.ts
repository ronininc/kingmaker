/**
 * The CRM task judge (Kingmaker only). The CRM leases a handful of open tasks and asks one typed question about each:
 * "is this task still current?" This runtime answers it with decide() on the local model, in the background, for free,
 * under the same rules as the DM bridge: Kingmaker-launched cores only (SOLOMON_KINGMAKER_SEATS=1), the voice-window
 * gate holds the model load while the owner is talking, every decision is audited, the model is unloaded after the
 * burst, and nothing here ever throws.
 *
 * The CRM tools used are task_checks (lease) and task_check_answer (P(yes) + confidence). A confident doubt goes to the
 * owner's 10am queue on the CRM side. This module never changes a task, sends anything, or spends anything.
 */
import { decide, releaseDecider, type DecisionResult, type VerdictQuestion } from './decide/decide.js';
import { auditDecisions } from './decide/governance.js';
import { logger } from '../utils/logging.js';
import { normalizeTenantId } from './tenant-context.js';
import { resolveRoninCrm, roninCrmOwnerTenant, type RoninCrm } from './ronin-crm-mcp.js';

/** Two worked examples in the CONSEQUENTIAL_ACTION style: what made the 1.7B model usable was concrete examples. */
export const TASK_CURRENT_EXAMPLES: VerdictQuestion['examples'] = [
  { state: 'Task: Order business cards for the 2025 expo. On the wall 40 days, nobody has taken it.', answer: false },
  { state: 'Task: Draft the June newsletter. Due in 2 days, taken by muse 1 day ago.', answer: true },
];

interface LeasedCheck { id: string; state: unknown }
interface TaskChecksReply { checks?: unknown; question?: unknown }

/** The CRM's question plus our examples, or null when the reply carries no usable question. */
export function taskCurrentQuestion(raw: unknown): VerdictQuestion | null {
  const q = (raw ?? {}) as Record<string, unknown>;
  const statement = typeof q.statement === 'string' ? q.statement.trim() : '';
  if (!statement) return null;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  return { id: typeof q.id === 'string' && q.id ? q.id : 'task_current', kind: 'verdict', statement, yesMeans: text(q.yesMeans), noMeans: text(q.noMeans), examples: TASK_CURRENT_EXAMPLES };
}

/** P(yes) and how sure the model is of its own answer, or null when decide() made no decision. */
export function verdictToAnswer(r: DecisionResult | undefined): { p_current: number; confidence: number } | null {
  if (!r || r.escalate || typeof r.answer !== 'boolean') return null;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const pYes = r.probabilities?.true;
  const p = typeof pYes === 'number' && Number.isFinite(pYes) ? pYes : r.answer ? r.confidence : 1 - r.confidence;
  const conf = Number.isFinite(r.confidence) ? r.confidence : Math.max(p, 1 - p);
  return { p_current: clamp(p), confidence: clamp(conf) };
}

export interface TaskJudgeResult { ran: boolean; leased: number; answered: string[]; skipped: string[]; error?: string }
export interface TaskJudgeDeps {
  tenantId?: string;
  crm?: Pick<RoninCrm, 'callTool'> | null;
  decideImpl?: typeof decide;
  release?: () => Promise<void>;
  audit?: typeof auditDecisions;
}

let passing = false;
let lastPass: { at: string; result: TaskJudgeResult } | null = null;

/** One pass: lease, judge each check, answer. Never throws. Passes never overlap. */
export async function runTaskJudgePass(deps: TaskJudgeDeps = {}): Promise<TaskJudgeResult> {
  const result: TaskJudgeResult = { ran: false, leased: 0, answered: [], skipped: [] };
  if (passing) return result;
  passing = true;
  let touchedModel = false;
  try {
    const tenantId = normalizeTenantId(deps.tenantId ?? roninCrmOwnerTenant());
    const crm = deps.crm === undefined ? resolveRoninCrm(tenantId) : deps.crm;
    if (!crm) return result;
    result.ran = true;
    const reply = await crm.callTool<TaskChecksReply>('task_checks', {});
    const checks = (Array.isArray(reply?.checks) ? reply.checks : []).filter((c): c is LeasedCheck => !!c && typeof (c as LeasedCheck).id === 'string' && !!(c as LeasedCheck).id);
    result.leased = checks.length;
    if (!checks.length) return result;
    const question = taskCurrentQuestion(reply.question);
    if (!question) { result.error = 'task_checks returned no question'; return result; }
    const ask = deps.decideImpl ?? decide;
    const audit = deps.audit ?? auditDecisions;
    for (const check of checks) {
      try {
        touchedModel = true;
        const [r] = await ask(check.state, [question], { lane: 'background' });
        audit({ tenantId, purpose: 'task-current' }, check.state, [question], [r]);
        const answer = verdictToAnswer(r);
        if (!answer) { result.skipped.push(check.id); if (r?.escalate) break; continue; } // model can't load now (voice window, pressure): stop this pass, the lease lapses
        await crm.callTool('task_check_answer', { id: check.id, p_current: answer.p_current, confidence: answer.confidence, ...(r.model ? { model: r.model } : {}) });
        result.answered.push(check.id);
      } catch (error) {
        result.skipped.push(check.id);
        result.error = (error instanceof Error ? error.message : String(error)).replace(/ronin_[a-z]+_[0-9a-f]{8,}/gi, '[token]').slice(0, 200);
      }
    }
  } catch (error) {
    result.error = (error instanceof Error ? error.message : String(error)).replace(/ronin_[a-z]+_[0-9a-f]{8,}/gi, '[token]').slice(0, 200);
  } finally {
    if (touchedModel) await (deps.release ?? (() => releaseDecider()))().catch(() => undefined);
    lastPass = { at: new Date().toISOString(), result };
    passing = false;
  }
  if (result.answered.length) logger.info('crm-task-judge', `judged ${result.answered.length} task(s) for the CRM`, {});
  return result;
}

// ── Lifecycle ────────────────────────────────────────────────────────────────────────────────────────────────────────

let timer: ReturnType<typeof setInterval> | null = null;
const DEFAULT_MS = 15 * 60_000;
const MIN_MS = 60_000;
const MAX_MS = 6 * 3_600_000;
export function taskJudgeIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.SOLOMON_TASK_JUDGE_INTERVAL_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_MS, Math.max(MIN_MS, n)) : DEFAULT_MS;
}

/** Kingmaker only (SOLOMON_KINGMAKER_SEATS=1); a pass every 15 minutes by default (SOLOMON_TASK_JUDGE_INTERVAL_MS, 60 s to 6 h). */
export function startTaskJudge(env: NodeJS.ProcessEnv = process.env): boolean {
  if (timer || env.SOLOMON_KINGMAKER_SEATS !== '1') return false;
  timer = setInterval(() => { void runTaskJudgePass().catch(() => null); }, taskJudgeIntervalMs(env));
  timer.unref?.();
  return true;
}
export function stopTaskJudge(): void { if (timer) clearInterval(timer); timer = null; }

export function taskJudgeStatus() {
  return { running: timer !== null, passing, intervalMs: taskJudgeIntervalMs(), lastPassAt: lastPass?.at ?? null, last: lastPass?.result ?? null };
}
export function __resetTaskJudgeForTests(): void { stopTaskJudge(); passing = false; lastPass = null; }

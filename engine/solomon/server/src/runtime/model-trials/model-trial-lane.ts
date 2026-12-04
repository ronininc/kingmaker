// MODEL TRIALS — the conversation (turn interceptor step (i-a)).
//
//   "find and test small coding models from Hugging Face"   → a background campaign starts (one at a time, this Mac)
//   "how's the model test going"                             → its phase, from the task registry
//   "what models have you tested"                            → the per-device results table
//   "use Yi-Coder as my coder"                               → a read-back PROPOSAL with the measurements; the
//                                                              operator's "yes, go ahead" adopts it (receipt kept)
//   "reject Yi-Coder"                                        → a read-back PROPOSAL; yes stages it to To Delete
//
// Who may do what: starting a campaign, adopting and rejecting change this machine (downloads, the model a role
// uses), so they need a principal that can authorize (owner voice, operator typed). Anyone may ask for status or
// results. Adoption and rejection go through the action broker like every other gated act: propose → the owner's
// word → execute once, with the approval consumed and a receipt recorded.
//
// The names: the source the operator pointed this at is Hugging Bay (huggingbay.xyz); "Hugging Face" in the
// request is understood as the same ask — Hugging Bay mirrors Hugging Face revisions and every pulled file is
// checked against the hash Hugging Face publishes for it.

import {
  CS_KEYS, canAuthorize, getControlService,
  type ActionBroker, type ActionProposal, type ContinuationResult, type EffectVerdict, type Principal, type ToolDescriptor,
} from '../control-surface/contracts.js';
import type { ControlTurnResultWithMeta } from '../control-surface/integration/control-turn-data.js';
import { ownerRequiredLine } from '../control-surface/integration/unverified-policy.js';
import {
  completeBackgroundTask, createBackgroundTask, failBackgroundTask, listBackgroundTasks, markBackgroundTaskRunning, setBackgroundTaskPhase,
  type BackgroundTask,
} from '../background-task-registry.js';
import { publishTurnEvent } from '../turn-feed.js';
import { getOllamaEndpoint } from '../ollama-local-provider.js';
import { logger } from '../../utils/logging.js';
import { generateId } from '../../utils/ids.js';
import { currentDeviceProfile } from './device-profile.js';
import type { ModelTrialRole } from './model-licence-policy.js';
import { isTrialModelName, removeTrialModel, showOllamaModel } from './ollama-trial-model.js';
import { metricLine, runModelTrialCampaign, type CampaignSummary } from './trial-campaign.js';
import { activeAdoption, adoptRoleModel, dudKeyFor, listAdoptions, listDuds, listTrialRuns, rememberDud, revokeRoleAdoption, type TrialRunRecord } from './trial-store.js';
import { retireModelIntegrityPin } from '../model-integrity.js';
import { statSync } from 'node:fs';

export const MODEL_TRIAL_ROUTE = 'model-trials';
export const MODEL_TRIAL_ORIGIN = 'model-trials';
export const MODEL_TRIAL_TOOL = { adopt: 'model_trials.adopt', reject: 'model_trials.reject' } as const;

// ── parsing (pure) ─────────────────────────────────────────────────────────────────────────────────────

export type ModelTrialIntent =
  | { kind: 'start'; role: ModelTrialRole; maxCandidates: number; retryReason: string | null }
  | { kind: 'status' }
  | { kind: 'results'; role: ModelTrialRole | null }
  | { kind: 'adopt'; role: ModelTrialRole; ref: string }
  | { kind: 'reject'; ref: string };

const MODELS = /\b(?:models?|weights|llms?|coders?)\b/i;
const TEST_VERB = /\b(?:test(?:s|ing)?|try(?:ing)?|tri(?:al|als|al them)|benchmark(?:s|ing)?|evaluate|eval|compare|measure)\b/i;
const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, 'a couple': 2, couple: 2, 'a few': 3, few: 3 };

function roleFrom(text: string): ModelTrialRole | null {
  if (/\bcod(?:e|er|ers|ing)\b|\bprogramming\b/i.test(text)) return 'coder';
  if (/\bplann(?:er|ing)\b|\bagent\b|\bjson\b/i.test(text)) return 'planner';
  if (/\bclassif(?:y|ier|ication)\b|\brout(?:er|ing)\b|\bintent\b/i.test(text)) return 'classifier';
  if (/\bchat\b|\bgeneral\b|\bconversation(?:al)?\b|\bmain model\b|\breply\b/i.test(text)) return 'general';
  return null;
}

function roleFromNoun(noun: string): ModelTrialRole {
  const n = noun.toLowerCase();
  if (/cod/.test(n)) return 'coder';
  if (/plann/.test(n)) return 'planner';
  if (/classif|rout/.test(n)) return 'classifier';
  return 'general';
}

export function parseModelTrialIntent(raw: string): ModelTrialIntent | null {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 400) return null;
  const t = text.toLowerCase();

  const adopt = /\b(?:use|adopt|make|set|switch to|go with|pick)\s+(.{2,80}?)\s+(?:as\s+|for\s+)?(?:my|the|your)\s+(coder|coding model|code model|planner|planning model|classifier|router|chat model|general model|main model)\b/i.exec(text);
  if (adopt && !/\b(?:them|it|that)\b$/i.test(adopt[1]!.trim())) return { kind: 'adopt', role: roleFromNoun(adopt[2]!), ref: adopt[1]!.trim().replace(/^(?:the|model)\s+/i, '') };

  const reject = /^(?:please\s+)?(?:reject|drop|don'?t use|do not use|get rid of|remove|uninstall)\s+(?:the\s+)?(.{2,80}?)(?:\s+model)?(?:\s+(?:from|on)\s+this\s+(?:mac|device|machine|computer))?[.!]?$/i.exec(text);
  if (reject && !/^(?:them|it|that|those|the losers|losers|everything|all)$/i.test(reject[1]!.trim())) return { kind: 'reject', ref: reject[1]!.trim() };

  const aboutTrial = /\bmodel (?:test|trial)s?\b|\btesting (?:the )?models\b|\b(?:the )?(?:model )?trials?\b|\bmodel benchmark/i;
  if (/\b(?:how'?s|how is|how are|status|progress|where are (?:you|we)|is (?:it|the model test|the trial) (?:done|finished|ready)|still (?:testing|running))\b/i.test(t) && aboutTrial.test(t)) return { kind: 'status' };
  if (/\b(?:what|which) (?:models?|weights) (?:have|did) you (?:test|tri|trial|benchmark|measure)|\b(?:model|trial) (?:test )?results\b|\bwhat (?:models? )?(?:works?|worked|runs?) (?:best )?on this (?:mac|device|machine|computer)\b|\bshow (?:me )?(?:the )?(?:model )?(?:trial|test) results\b|\bwhich models? (?:are|were) duds\b/i.test(t)) {
    return { kind: 'results', role: roleFrom(t) };
  }

  if (TEST_VERB.test(t) && MODELS.test(t) && !/\b(?:unit|e2e|end to end) tests?\b|\btest (?:file|suite)s?\b/.test(t)) {
    const fromHub = /\bhugging ?(?:face|bay)\b|\bhf\b|\bhuggingbay\b/i.test(t);
    const shaped = /\b(?:small|new|different|other|open|local|cheaper|faster|smaller|tiny|some)\b/i.test(t);
    if (fromHub || (shaped && /\bmodels?\b/.test(t))) {
      const role = roleFrom(t) ?? 'coder';
      const n = /\b(\d)\s+(?:\w+\s+){0,3}models?\b/.exec(t)?.[1];
      const w = Object.entries(NUM_WORDS).find(([k]) => new RegExp(`\\b${k}\\b(?:\\s+\\w+){0,3}\\s+models?\\b`).test(t))?.[1];
      const retry = /\b(?:even|including|retry|re-?test|try again)\b[^.]*?\b(?:because|since|now that|after)\b\s+(.{4,160})$/i.exec(text)?.[1] ?? null;
      return { kind: 'start', role, maxCandidates: Math.max(1, Math.min(6, Number(n ?? w ?? 3))), retryReason: retry };
    }
  }
  return null;
}

// ── campaign registry (one at a time) ──────────────────────────────────────────────────────────────────

interface Running { campaignId: string; taskId: string; role: ModelTrialRole; phase: string; startedAt: number }
let running: Running | null = null;
let lastSummary: CampaignSummary | null = null;

export function __resetModelTrialLane(): void { running = null; lastSummary = null; }
export function currentModelTrial(): Running | null { return running ? { ...running } : null; }

type CampaignRunner = typeof runModelTrialCampaign;
let campaignRunner: CampaignRunner = runModelTrialCampaign;
/** Tests: run a fake campaign. */
export function __setCampaignRunnerForTests(fn: CampaignRunner | null): void { campaignRunner = fn ?? runModelTrialCampaign; }

function compactSummary(s: CampaignSummary): Record<string, unknown> {
  return {
    campaignId: s.campaignId, deviceId: s.device.deviceId, device: s.device.label, role: s.role,
    incumbent: s.incumbent ? { model: s.incumbent.model, metrics: metricLine(s.incumbent.measurements) } : null,
    results: s.outcomes.map((o) => ({ repo: o.repo, model: o.model, verdict: o.verdict, metrics: metricLine(o.measurements), why: o.reasons.slice(0, 2), removed: o.removed })),
    adoptable: s.adoptable ? { repo: s.adoptable.repo, model: s.adoptable.model } : null,
    staged: s.staged, stopped: s.stopped,
  };
}

function startCampaign(input: { tenantId: string; conversationId: string; utterance: string; role: ModelTrialRole; maxCandidates: number; retryReason: string | null; principal: Principal }): string {
  if (running) {
    return `A model test is already running (${running.phase}). One model at a time on this Mac — I'll tell you when it's done.`;
  }
  const campaignId = generateId('mtc');
  const roleNoun = input.role === 'coder' ? 'coding models' : `${input.role} models`;
  const task: BackgroundTask = createBackgroundTask({ tenantId: input.tenantId, conversationId: input.conversationId, kind: 'model-trial', route: MODEL_TRIAL_ROUTE, transcript: input.utterance, title: `test small ${roleNoun} from Hugging Bay` });
  markBackgroundTaskRunning(task.id, 'Searching Hugging Bay');
  running = { campaignId, taskId: task.id, role: input.role, phase: 'Searching Hugging Bay', startedAt: Date.now() };
  const device = currentDeviceProfile();
  void campaignRunner(
    { role: input.role, maxCandidates: input.maxCandidates, retryReason: input.retryReason, requestedBy: input.principal.kind, campaignId },
    { onPhase: (phase) => { if (running?.campaignId === campaignId) running.phase = phase; setBackgroundTaskPhase(task.id, phase); } },
  ).then((summary) => {
    lastSummary = summary;
    const done = completeBackgroundTask(task.id, { spoken: summary.spoken, spokenKind: 'engine-report', executed: true, artifactId: null, awaitingSlotId: null, awaitingConfirmation: false, output: { modelTrial: compactSummary(summary) } });
    publishTurnEvent(input.conversationId, 'answered', summary.spoken, {
      engine: MODEL_TRIAL_ROUTE, tenantId: input.tenantId,
      meta: { backgroundTask: done, backgroundTaskDelivered: true, answer: summary.spoken, dispatchExecuted: true, artifactId: null, awaitingSlotId: null, awaitingConfirmation: false, modelTrial: compactSummary(summary) },
    });
  }).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('model-trials', 'Model trial campaign failed', { campaignId, error: message });
    const failed = failBackgroundTask(task.id, message);
    publishTurnEvent(input.conversationId, 'failed', failed?.readyLine ?? `The model test did not finish: ${message}`, {
      engine: MODEL_TRIAL_ROUTE, tenantId: input.tenantId, meta: { backgroundTask: failed, backgroundTaskDelivered: true, error: message },
    });
  }).finally(() => { if (running?.campaignId === campaignId) running = null; });
  const roleLine = input.role === 'coder' ? 'small coding models' : `small ${input.role} models`;
  return `Searching Hugging Bay for ${roleLine} that fit this Mac (${device.label}). I'll check each licence and hash before anything downloads, then test up to ${input.maxCandidates} one at a time against the model doing the job now, and tell you what works. Ask "how's the model test going" any time.`;
}

function statusLine(tenantId: string): string {
  if (running) {
    const mins = Math.max(1, Math.round((Date.now() - running.startedAt) / 60_000));
    return `The model test has been running ${mins} minute${mins === 1 ? '' : 's'}: ${running.phase}.`;
  }
  const recent = listBackgroundTasks(tenantId).filter((t) => t.kind === 'model-trial').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (recent?.status === 'done') return `The last model test finished. ${String(recent.result?.spoken ?? '').slice(0, 700)}`;
  if (recent?.status === 'failed') return `The last model test did not finish: ${recent.error ?? 'unknown error'}.`;
  return 'No model test is running, and none has run yet. Say "find and test small coding models from Hugging Face" to start one.';
}

function shortName(repo: string | null, model: string | null): string {
  if (repo) return (repo.split('/').pop() ?? repo).replace(/[-_.](?:i1[-_.])?gguf$/i, '');
  return model ?? 'unknown';
}

/** Latest run per model for this device (and role, when given). */
function latestPerModel(deviceId: string, role: ModelTrialRole | null): TrialRunRecord[] {
  const seen = new Set<string>();
  const out: TrialRunRecord[] = [];
  for (const r of listTrialRuns({ deviceId, ...(role ? { role } : {}), limit: 300 })) {
    const key = `${r.role}:${r.repo ?? r.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

export function resultsAnswer(role: ModelTrialRole | null): { spoken: string; output: Record<string, unknown> } {
  const device = currentDeviceProfile();
  const rows = latestPerModel(device.deviceId, role);
  if (!rows.length) return { spoken: `I haven't tested any models on this Mac yet. Say "find and test small coding models from Hugging Face" to start.`, output: { deviceId: device.deviceId, rows: [] } };
  const adoptions = listAdoptions(device.deviceId).filter((a) => a.status === 'ACTIVE');
  const order: Record<string, number> = { ADOPTABLE: 0, WORKS: 1, DUD: 2, REFUSED: 3, HELD: 4, ERROR: 5 };
  const sorted = rows.slice().sort((a, b) => (order[a.verdict] ?? 9) - (order[b.verdict] ?? 9));
  const parts = sorted.slice(0, 8).map((r) => {
    const name = shortName(r.repo, r.model);
    const tag = r.source === 'incumbent' ? 'in use now' : r.verdict === 'ADOPTABLE' ? 'better than the one in use' : r.verdict === 'WORKS' ? 'works, not better' : r.verdict.toLowerCase();
    const why = r.verdict === 'DUD' || r.verdict === 'REFUSED' || r.verdict === 'HELD' ? ` (${(r.reasons[0] ?? '').split('\n')[0]!.slice(0, 140)})` : '';
    return r.measurements && r.measurements.answered ? `${name} (${r.role}): ${tag} — ${metricLine(r.measurements)}${why}` : `${name} (${r.role}): ${tag}${why || ` — ${r.reasons[0] ?? ''}`}`;
  });
  const adopted = adoptions.length ? ` Adopted on this Mac: ${adoptions.map((a) => `${a.model} as the ${a.role}`).join(', ')}.` : '';
  const duds = new Set(listDuds(device.deviceId, role ?? undefined).map((d) => d.runId)).size; // one model is remembered under its artifact AND its weights
  return {
    spoken: `On this Mac (${device.label}): ${parts.join('; ')}.${adopted}${duds ? ` ${duds} dud${duds === 1 ? ' is' : 's are'} remembered and won't be retried without a new reason.` : ''}`,
    output: {
      deviceId: device.deviceId, device: device.label,
      rows: sorted.map((r) => ({ role: r.role, repo: r.repo, model: r.model, source: r.source, verdict: r.verdict, licence: r.licence, metrics: metricLine(r.measurements), quality: r.measurements?.qualityScore ?? null, tokensPerSec: r.measurements?.tokensPerSec ?? null, ramPeakBytes: r.measurements?.ramPeakBytes ?? null, finishedAt: r.finishedAt })),
      adoptions: adoptions.map((a) => ({ role: a.role, model: a.model, adoptedAt: a.adoptedAt, principal: a.approval.principal })),
    },
  };
}

// ── resolving "Yi-Coder" to a measured model ───────────────────────────────────────────────────────────

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, '');

export function resolveModelRef(ref: string, runs: TrialRunRecord[]): TrialRunRecord | null {
  const want = norm(ref.replace(/\b(?:model|the|from hugging ?(?:face|bay))\b/gi, ''));
  if (want.length < 2) return null;
  const scored = runs.filter((r) => r.measurements && r.model).map((r) => {
    const names = [shortName(r.repo, r.model), r.model ?? '', r.repo ?? ''].map(norm).filter(Boolean);
    const hit = names.some((n) => n === want) ? 3 : names.some((n) => n.startsWith(want) || want.startsWith(n)) ? 2 : names.some((n) => n.includes(want)) ? 1 : 0;
    return { r, hit };
  }).filter((x) => x.hit > 0).sort((a, b) => b.hit - a.hit || b.r.finishedAt.localeCompare(a.r.finishedAt));
  return scored[0]?.r ?? null;
}

// ── broker proposals (adopt / reject) ──────────────────────────────────────────────────────────────────

function descriptor(kind: 'adopt' | 'reject'): ToolDescriptor {
  return {
    toolId: MODEL_TRIAL_TOOL[kind], providerId: 'model-trials', source: 'system',
    title: kind === 'adopt' ? 'Make a measured model the default for a role on this device' : 'Remove a trial model from this device',
    description: kind === 'adopt' ? 'Changes which local model Solomon uses for one role on this device.' : 'Moves the trial model\'s weights to the To Delete folder and removes its Ollama copy.',
    inputSchema: { type: 'object', required: ['deviceId', 'role', 'model', 'words'], properties: { deviceId: { type: 'string' }, role: { type: 'string' }, model: { type: 'string' }, runId: { type: 'string' }, previousModel: { type: 'string' }, filePath: { type: 'string' }, words: { type: 'string' } } },
    riskTier: 'YELLOW', actionClass: MODEL_TRIAL_TOOL[kind], reversible: true, externalWrite: false, movesMoney: false,
    touchesPrivateData: false, untrustedDescription: false, enabled: true, keywords: ['model', 'coder', 'planner', 'classifier'], verbs: kind === 'adopt' ? ['use', 'adopt'] : ['reject', 'remove'], latencyClass: 'fast',
  };
}

const handled = (spoken: string, status: string, extra: Partial<ControlTurnResultWithMeta> = {}): ControlTurnResultWithMeta =>
  ({ handled: true, kind: 'agent', spoken, executed: false, verified: false, status, proposal: null, runId: null, ...extra, meta: { route: MODEL_TRIAL_ROUTE, ...(extra.meta ?? {}) } });

const wired = new WeakSet<object>();
export function ensureModelTrialContinuation(broker: ActionBroker): void {
  if (wired.has(broker as object)) return;
  broker.registerContinuation(MODEL_TRIAL_ORIGIN, runConfirmedModelTrialAction as never);
  wired.add(broker as object);
}

async function proposeAction(kind: 'adopt' | 'reject', input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; principal: Principal }, args: Record<string, unknown>, summary: string, broker: ActionBroker | undefined): Promise<ControlTurnResultWithMeta> {
  if (!broker) return handled("I can't do that right now: the confirmation step isn't available, so nothing changed.", 'REFUSED');
  ensureModelTrialContinuation(broker);
  const d = descriptor(kind);
  const verdict: EffectVerdict = { tier: 'YELLOW', reasons: ['model_trial', `action:${kind}`], reversible: true, externalWrite: false, movesMoney: false, actionClass: d.actionClass };
  try {
    const decision = await broker.propose({
      tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, origin: MODEL_TRIAL_ORIGIN, runId: null,
      toolCall: { toolId: d.toolId, args: { ...args, words: input.utterance.slice(0, 200) } }, descriptor: d, verdict, summary,
      requester: input.principal, plannerSource: 'grammar', untrustedInputsUsed: false,
    });
    if (decision.kind === 'PROPOSED') return handled(decision.spoken, 'AWAITING_CONFIRMATION', { proposal: decision.proposal, runId: decision.proposal.runId ?? null, meta: { tier: 'YELLOW', plannerSource: 'grammar', plannerModel: null } });
    if (decision.kind === 'NEEDS_OWNER') return { ...handled(decision.spoken, 'NEEDS_OWNER'), kind: 'owner_required' };
    if (decision.kind === 'AUTO_APPROVED') {
      try { await broker.markOutcome({ tenantId: input.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: d.actionClass, status: 'FAILED', verified: false, detail: 'model_trial_never_auto_approved' }); } catch { /* refused regardless */ }
      return handled("I didn't change anything: a model change runs only after you hear it read back and say yes.", 'REFUSED');
    }
    return handled(decision.spoken || "I didn't change anything.", 'REFUSED');
  } catch (error) {
    logger.warn('model-trials', 'Model trial proposal failed; nothing changed', { error: error instanceof Error ? error.message : String(error) });
    return handled("I couldn't set that up, so nothing changed.", 'FAILED');
  }
}

const WORD_PRINCIPALS = new Set(['owner_voice', 'operator_typed']);
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');

/** The broker runs this once, after the owner's "yes, go ahead". */
export async function runConfirmedModelTrialAction(proposal: ActionProposal, approvalId: string, principal: Principal): Promise<ContinuationResult> {
  if (!principal || !WORD_PRINCIPALS.has(principal.kind) || !canAuthorize(principal)) {
    return { spoken: 'Only your own word changes the models on this Mac, so nothing changed.', status: 'REFUSED', verified: false };
  }
  const args = (proposal.toolCall?.args ?? {}) as Record<string, unknown>;
  const toolId = proposal.toolCall?.toolId;
  const spent = getControlService<ActionBroker>(CS_KEYS.broker)?.consumeApproval({ tenantId: proposal.tenantId, approvalId, toolId, argsHash: proposal.argsHash });
  if (!spent?.ok) return { spoken: `That approval can't be used (${spent?.reason ?? 'no confirmation authority'}), so nothing changed.`, status: 'REFUSED', verified: false };
  const device = currentDeviceProfile();
  const deviceId = str(args.deviceId, 64);
  const role = str(args.role, 20) as ModelTrialRole;
  const model = str(args.model, 200);
  if (deviceId !== device.deviceId) return { spoken: 'That proposal was for a different device, so nothing changed.', status: 'REFUSED', verified: false };
  const endpoint = getOllamaEndpoint();

  if (toolId === MODEL_TRIAL_TOOL.adopt) {
    const shown = await showOllamaModel(model, { endpoint }).catch(() => null);
    if (!shown?.digest) return { spoken: `${model} is no longer installed, so nothing changed.`, status: 'FAILED', verified: false };
    const adoption = adoptRoleModel({
      deviceId, role, model, runId: str(args.runId, 64) || null, previousModel: str(args.previousModel, 200) || null,
      approval: { principal: principal.kind as 'owner_voice' | 'operator_typed', words: str(args.words) || 'yes', approvedAt: new Date().toISOString(), receiptId: approvalId },
    });
    const now = activeAdoption(deviceId, role);
    const ok = now?.adoptionId === adoption.adoptionId;
    return { spoken: ok ? `Done: ${model} is now the ${role} on this Mac${adoption.previousModel ? `, in place of ${adoption.previousModel}` : ''}. Your own SOLOMON_* pins still win if you set one.` : 'I wrote the adoption but could not read it back, so treat it as not done.', status: ok ? 'EXECUTED' : 'FAILED', verified: ok };
  }

  if (toolId === MODEL_TRIAL_TOOL.reject) {
    if (!isTrialModelName(model)) return { spoken: `${model} isn't a trial model, so I won't remove it.`, status: 'REFUSED', verified: false };
    const active = activeAdoption(deviceId, role);
    if (active?.model === model) revokeRoleAdoption(deviceId, role);
    const removed = await removeTrialModel(model, { endpoint });
    if (removed.ok) retireModelIntegrityPin(`ollama:${model}`, 'trial model rejected by the operator');
    const filePath = str(args.filePath, 1000);
    let stagedLine = '';
    if (filePath) {
      try {
        const { stageItems } = await import('../control-surface/providers/files/staging.js');
        const { realpathSync } = await import('node:fs');
        const { homedir } = await import('node:os');
        const { join } = await import('node:path');
        const home = realpathSync.native(homedir());
        const st = statSync(filePath);
        const r = await stageItems({ roots: { home, applications: ['/Applications', join(home, 'Applications')] }, items: [{ path: filePath, isDir: false, size: st.size, ino: Number(st.ino), dev: Number(st.dev), mtimeMs: st.mtimeMs, label: `${model} (rejected)` }], label: `${model} (rejected by you)`, requestedBy: 'model-trial-lane' });
        stagedLine = ` ${r.spoken}`;
      } catch { stagedLine = ' Its weights file was already gone.'; }
    }
    rememberDud({ deviceId, role, dudKey: dudKeyFor({ model }), verdict: 'REFUSED', reason: `rejected by the operator: "${str(args.words, 120)}"`, runId: str(args.runId, 64) || 'operator', recordedAt: new Date().toISOString() });
    return { spoken: `${removed.ok ? `Removed ${model} from Ollama.` : `Ollama did not remove ${model} (${removed.detail}).`}${stagedLine}`, status: removed.ok ? 'EXECUTED' : 'FAILED', verified: removed.ok };
  }
  return { spoken: 'That was not a model-trial action, so nothing changed.', status: 'REFUSED', verified: false };
}

// ── the interceptor step ───────────────────────────────────────────────────────────────────────────────

export async function interceptModelTrial(input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; mode: 'voice' | 'text'; principal: Principal }, broker: ActionBroker | undefined): Promise<ControlTurnResultWithMeta | null> {
  const intent = parseModelTrialIntent(input.utterance);
  if (!intent) return null;
  const device = currentDeviceProfile();
  const mayChange = canAuthorize(input.principal);

  if (intent.kind === 'status') return handled(statusLine(input.tenantId), 'ANSWERED', { meta: { output: running ? { phase: running.phase, campaignId: running.campaignId } : null } });
  if (intent.kind === 'results') { const r = resultsAnswer(intent.role); return handled(r.spoken, 'ANSWERED', { meta: { output: r.output } }); }

  if (intent.kind === 'start') {
    if (!mayChange) return { ...handled(ownerRequiredLine(input.mode, 'action'), 'NEEDS_OWNER'), kind: 'owner_required' };
    const conversationId = input.conversationId ?? generateId('conv');
    const spoken = startCampaign({ tenantId: input.tenantId, conversationId, utterance: input.utterance, role: intent.role, maxCandidates: intent.maxCandidates, retryReason: intent.retryReason, principal: input.principal });
    return handled(spoken, 'STARTED', { executed: running !== null, meta: { internetUsed: false, output: running ? { campaignId: running.campaignId, taskId: running.taskId, role: intent.role } : null } });
  }

  // adopt / reject need a measured model on THIS device.
  const runs = listTrialRuns({ deviceId: device.deviceId, limit: 300 });
  const run = resolveModelRef(intent.ref, intent.kind === 'adopt' ? runs.filter((r) => r.role === intent.role) : runs.filter((r) => r.model && isTrialModelName(r.model)));
  if (!run || !run.model) {
    if (intent.kind === 'reject') return null; // not one of ours: let the other lanes read it ("remove the old installer")
    return handled(`I haven't measured "${intent.ref}" as the ${intent.role} on this Mac, so I won't switch to it blind. Say "find and test small ${intent.role === 'coder' ? 'coding' : intent.role} models from Hugging Face" first.`, 'NEEDS_INFO');
  }
  if (!mayChange) return { ...handled(ownerRequiredLine(input.mode, 'action'), 'NEEDS_OWNER'), kind: 'owner_required' };

  if (intent.kind === 'adopt') {
    if (run.verdict === 'DUD' || run.verdict === 'REFUSED') return handled(`${shortName(run.repo, run.model)} was a ${run.verdict.toLowerCase()} here (${run.reasons[0] ?? ''}), so I won't make it the ${intent.role}.`, 'REFUSED');
    const incumbent = runs.find((r) => r.role === intent.role && r.source === 'incumbent' && r.measurements) ?? null;
    const current = activeAdoption(device.deviceId, intent.role)?.model ?? incumbent?.model ?? null;
    if (current === run.model) return handled(`${run.model} is already the ${intent.role} on this Mac.`, 'ANSWERED');
    const summary = `Make ${shortName(run.repo, run.model)} (${run.model}) the ${intent.role} on this Mac${current ? `, in place of ${current}` : ''}. Measured here: ${metricLine(run.measurements)}${incumbent?.measurements && incumbent.model !== run.model ? `; ${incumbent.model}: ${metricLine(incumbent.measurements)}` : ''}.`;
    return proposeAction('adopt', input, { deviceId: device.deviceId, role: intent.role, model: run.model, runId: run.runId, previousModel: current ?? '' }, summary, broker);
  }

  // reject
  let filePath = run.filePath ?? '';
  try { if (filePath) statSync(filePath); } catch { filePath = ''; }
  const summary = `Remove ${shortName(run.repo, run.model)} (${run.model}) from this Mac: its Ollama copy goes, and its weights file moves to the To Delete folder on your Desktop. Measured here: ${metricLine(run.measurements)}.`;
  return proposeAction('reject', input, { deviceId: device.deviceId, role: run.role, model: run.model, runId: run.runId, filePath }, summary, broker);
}

export function lastModelTrialSummary(): CampaignSummary | null { return lastSummary; }

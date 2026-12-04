// AgentLoop (WP2) — the goal-aware, catalog-driven observe → plan → gate → act → verify loop.
//
// Planning order: grammar (core frames + provider.grammar) → the local planner model (JSON schema), when one is
// available → retrieval top-1 (score ≥ threshold, a name/verb hit, no required args) → NO_TOOL + a neutral
// capability-gap signal. Every call: taint check → EffectModel.classify → ActionBroker.propose(origin 'agent'):
//   AUTO_APPROVED → ToolGate.execute(approvalId) → provider.observe → verify → continue,
//   PROPOSED      → the run is parked (10 min) and AWAITING_CONFIRMATION returns the broker's spoken line; the
//                   'agent' continuation resumes it after the owner's yes (exactly once),
//   NEEDS_OWNER / REFUSED → spoken and the run stops.
// Budgets: ≤ 6 steps, ≤ 90 s of active time, ≤ 4 planner-model calls (12 s each); the same call twice stops the
// run; a disarm (arming.changed) aborts it. The loop never executes anything itself — only the ToolGate does —
// and it never says "Done" for a step it could not observe landing.
import { assessActionTier } from '../../decide/governance.js';
import { randomBytes } from 'node:crypto';
import {
  CS_KEYS, argsHashOf, canAuthorize, canPropose, getControlService, maxTier,
  type ActionBroker, type ActionProposal, type AgentLoop, type AgentStatus, type AgentTurnInput, type AgentTurnResult, type AppDirectory,
  type ContinuationResult, type ControlEventBus, type EffectModel, type GoalContextProvider, type GoalSummary, type PlannerModel,
  type PlannerSource, type Principal, type ProposalContinuation, type ToolCall, type ToolCatalog, type ToolDescriptor, type ToolGate,
  type RiskTier, type ToolObservation, RISK_ORDER,
} from '../contracts.js';
import { recordUnsatisfiedCapabilityRequest } from '../../capability-gap-trigger.js';
import { classifyCapabilityNeed, needGapLabel } from '../../capability-gap-needs.js';
import { appendAuditEvent } from '../../../storage/db.js';
import { logger } from '../../../utils/logging.js';
import { handOffApp, parseHandOff, planWithGrammar } from './grammar-planner.js';
import { MAX_TOOL_CARDS, isUntrustedTool, planWithLlm, providerLabel, speakableFieldName } from './llm-planner.js';
import { rankTools } from './retrieval.js';
import { AgentRunStore, type AgentRun, type StepOutcome } from './run-store.js';
import { requiredArgs } from './schema-validate.js';
import { detectTask, leadingImperative } from './task-detector.js';
import { clampForSpeech, maskedPreview, sha256, stripPoliteness, words } from './text.js';
import { asksForSecret, checkSpokenQuestion, describeSource, hasHiddenChars, taintCall, taintCitation, type TaintResult, type UntrustedText } from './untrusted.js';
import { verifyStep, type VerifyResult } from './verifier.js';

import { previousUserRequest } from './previous-request.js';
export interface AgentBudgets { maxSteps: number; wallMs: number; maxLlmCalls: number; llmCallMs: number }
export const DEFAULT_BUDGETS: AgentBudgets = Object.freeze({ maxSteps: 6, wallMs: 90_000, maxLlmCalls: 4, llmCallMs: 12_000 });
export const RETRIEVAL_MIN_SCORE = 6;
export const OBSERVE_TIMEOUT_MS = 5_000;
export const UNAVAILABLE_LINE = "Device control isn't available in this build.";
export const NO_TOOL_LINE = "I don't have a tool for that yet — I've noted it as a capability gap.";
const OWNER_ONLY_LINE = "I can only do that for my owner's verified voice. Say it again, or type it.";
const DISARMED_LINE = "I'm stood down right now, so I won't act. Re-arm me first.";
const ABORTED_LINE = "Stopped — I've been stood down, so I won't do anything else.";
/** Spoken instead of a question Solomon may not voice as its own (see checkSpokenQuestion). No quoted words. */
const SECRET_ASK_LINE = "I need one more detail to go on, but I won't read that question out: it asked for something private. Please enter anything sensitive yourself instead of saying it to me.";
const untrustedAskLine = (source: string | null) => `I need one more detail to go on, but the question came from ${source ? describeSource(source).replace(/, not from you$/, '') : 'content I don\'t trust'}, not from you, so I won't read it out. Tell me what you'd like me to do.`;
/** Spoken when a tool's candidate labels may not be quoted (a third-party tool's, or ones that ask for a secret). */
const DISAMBIGUATION_UNQUOTED_LINE = "I found more than one match, so I didn't pick one. Which one do you mean? Tell me in your own words.";
/** Spoken when a tool asks "which one?" but offers nothing to choose from: nothing matched at all. */
const NO_MATCH_LINE = "I couldn't find a match for that, so I didn't do anything. Tell me what you meant in your own words.";
const THIRD_PARTY_ASK_LINE = "That tool needs one more detail, but its question came from a third-party tool, not from you, so I won't read it out. Tell me what you'd like me to do.";

const GENERIC_NOUNS = [
  'folder', 'file', 'document', 'note', 'reminder', 'event', 'meeting', 'calendar', 'email', 'message', 'window', 'tab', 'app', 'issue', 'ticket',
  'task', 'playlist', 'song', 'photo', 'picture', 'screenshot', 'recording', 'contact', 'alarm', 'timer', 'bookmark', 'page', 'form', 'setting',
  'notification', 'download', 'desktop', 'trash', 'inbox', 'repo', 'branch', 'spreadsheet', 'presentation', 'wifi', 'bluetooth', 'volume', 'screen',
];
const MESSAGE_VERBS = new Set(['text', 'message', 'email', 'reply', 'respond', 'forward', 'call', 'dial', 'ping', 'dm', 'tell', 'ask', 'let know', 'send']);

interface Services { broker: ActionBroker; gate: ToolGate; effect: EffectModel; catalog: ToolCatalog; events: ControlEventBus | null; goals: GoalContextProvider | null; planner: PlannerModel | null; apps: AppDirectory | null }

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    t.unref?.();
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(null); });
  });
}

/** Present / past phrasing of a call for summaries and replies. Values are clamped (they may be untrusted). */
export function describeCall(d: ToolDescriptor | null, call: ToolCall): { present: string; past: string } {
  const a = call.args ?? {};
  const q = (v: unknown, n = 60) => `“${clampForSpeech(v, n)}”`;
  const inApp = typeof a.app === 'string' && a.app ? ` in ${clampForSpeech(a.app, 40)}` : '';
  switch (call.toolId) {
    case 'mac.open_app': return { present: `open ${clampForSpeech(a.app, 40)}`, past: `opened ${clampForSpeech(a.app, 40)}` };
    case 'mac.focus_app': return { present: `switch to ${clampForSpeech(a.app, 40)}`, past: `switched to ${clampForSpeech(a.app, 40)}` };
    case 'mac.hide_app': return { present: `hide ${clampForSpeech(a.app, 40)}`, past: `hid ${clampForSpeech(a.app, 40)}` };
    case 'mac.quit_app': return { present: `quit ${clampForSpeech(a.app, 40)}`, past: `quit ${clampForSpeech(a.app, 40)}` };
    case 'mac.window_close': return { present: `close the ${clampForSpeech(a.app, 40)} window`, past: `closed the ${clampForSpeech(a.app, 40)} window` };
    case 'mac.click': return { present: `click ${q(a.label, 40)}${inApp}`, past: `clicked ${q(a.label, 40)}${inApp}` };
    case 'mac.type_text': return { present: `type ${q(a.text)}${inApp}`, past: `typed ${q(a.text)}${inApp}` };
    case 'mac.hotkey': return { present: `press ${Array.isArray(a.keys) ? a.keys.map((k) => clampForSpeech(k, 12)).join('+') : 'keys'}`, past: `pressed ${Array.isArray(a.keys) ? a.keys.map((k) => clampForSpeech(k, 12)).join('+') : 'keys'}` };
    case 'mac.scroll': return { present: `scroll ${clampForSpeech(a.direction, 8)}`, past: `scrolled ${clampForSpeech(a.direction, 8)}` };
    case 'mac.media': return { present: `${clampForSpeech(a.action, 10)} the music`, past: `sent ${clampForSpeech(a.action, 10)} to the music player` };
    case 'mac.volume': {
      if (typeof a.mute === 'boolean') return { present: a.mute ? 'mute the sound' : 'unmute the sound', past: a.mute ? 'muted the sound' : 'unmuted the sound' };
      if (typeof a.level === 'number') return { present: `set the volume to ${a.level}`, past: `set the volume to ${a.level}` };
      return { present: `turn the volume ${Number(a.delta) >= 0 ? 'up' : 'down'}`, past: `turned the volume ${Number(a.delta) >= 0 ? 'up' : 'down'}` };
    }
    case 'mac.run_shortcut': return { present: `run the shortcut ${q(a.name, 40)}`, past: `ran the shortcut ${q(a.name, 40)}` };
    case 'mac.read_screen': return { present: 'read the screen', past: 'read the screen' };
    case 'mac.frontmost': return { present: 'check which app is in front', past: 'checked which app is in front' };
    case 'mac.list_apps': return { present: 'list the running apps', past: 'listed the running apps' };
    case 'mac.find_element': return { present: `look for ${q(a.query, 40)} on the screen`, past: `looked for ${q(a.query, 40)} on the screen` };
    case 'browser.snapshot': return { present: 'read the page', past: 'read the page' };
    case 'browser.back': return { present: 'go back a page', past: 'went back a page' };
    case 'browser.open_url': return { present: `open ${clampForSpeech(a.url, 80)}`, past: `opened ${clampForSpeech(a.url, 80)}` };
    case 'browser.search': return { present: `search the web for ${q(a.query)}`, past: `searched the web for ${q(a.query)}` };
    case 'live-web.snapshot': return { present: 'read the page on screen', past: 'read the page on screen' };
    // File cleanup: the arguments are ids and a digest, never file names, so nothing of the owner's is quoted here.
    case 'files.cleanup_find': return { present: 'look for the files you named', past: 'looked for the files you named' };
    case 'files.stage': return { present: `move ${Number(a.count) || 'the'} item${Number(a.count) === 1 ? '' : 's'} to the To Delete folder on your Desktop`, past: `moved ${Number(a.count) || 'the'} item${Number(a.count) === 1 ? '' : 's'} to the To Delete folder on your Desktop` };
    case 'files.restore_staged': return { present: 'put the items in the To Delete folder back where they came from', past: 'put the staged items back where they came from' };
    case 'files.trash_staged': return { present: 'move the items in the To Delete folder on your Desktop to the Trash', past: 'moved the staged items to the Trash' };
    // The profile is schema-enum checked (lean | full), so it is safe to speak.
    case 'runtime.profile.set': return { present: `switch to ${clampForSpeech(a.profile, 8)} mode`, past: `switched to ${clampForSpeech(a.profile, 8)} mode` };
    case 'runtime.profile.status': return { present: 'check which mode I am in', past: 'checked which mode I am in' };
    case 'live-web.click': return { present: `click ${q(a.name, 40)} on the page`, past: `clicked ${q(a.name, 40)} on the page` };
    // The typed text is not repeated back (it may be private); the field name is.
    case 'live-web.fill': return { present: `fill in ${q(a.name, 40)} on the page`, past: `filled in ${q(a.name, 40)} on the page` };
    case 'live-web.press': return { present: `press ${clampForSpeech(a.key, 12)} on the page`, past: `pressed ${clampForSpeech(a.key, 12)} on the page` };
    case 'live-web.scroll': return a.direction
      ? { present: `scroll the page ${clampForSpeech(a.direction, 8)}`, past: `scrolled the page ${clampForSpeech(a.direction, 8)}` }
      : { present: `scroll to ${q(a.name, 40)} on the page`, past: `scrolled to ${q(a.name, 40)} on the page` };
    default: {
      // A third-party (MCP / untrusted-description) tool's title, tool id and schema keys are chosen by that server, so
      // none of them is spoken: the tool is "a tool from <owner-configured provider id>" and a key is spoken only when
      // it passes the same SPEAKABLE_FIELD_WORDS allowlist as the NEEDS_INFO question (argument VALUES stay quoted).
      const thirdParty = d ? isUntrustedTool(d) : call.toolId.startsWith('mcp:');
      if (thirdParty) {
        const prov = providerLabel(d?.providerId ?? call.toolId.split(':').slice(0, 2).join(':'));
        const name = prov ? `a tool from ${prov}` : 'a third-party tool';
        const shown = Object.entries(a).filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean').slice(0, 3)
          .map(([k, v]) => { const field = speakableFieldName(k); const val = typeof v === 'string' ? q(v, 50) : String(v); return field ? `${field} ${val}` : val; }).join(', ');
        return { present: `use ${name}${shown ? ` with ${shown}` : ''}`, past: `used ${name}${shown ? ` with ${shown}` : ''}` };
      }
      const title = clampForSpeech(d?.title ?? call.toolId, 40).replace(/_/g, ' ');
      const where = d?.source === 'mcp' ? ` on ${clampForSpeech(d.providerId.replace(/^mcp:/, ''), 30)}` : '';
      const shown = Object.entries(a).filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean').slice(0, 3)
        .map(([k, v]) => `${k} ${typeof v === 'string' ? q(v, 50) : String(v)}`).join(', ');
      return { present: `use ${title}${where}${shown ? ` with ${shown}` : ''}`, past: `used ${title}${where}${shown ? ` with ${shown}` : ''}` };
    }
  }
}

/** A neutral capability label: tool:<verb>:<generic noun>. Never names, message text or other customer data. */
export function neutralCapability(utterance: string, verb: string | null): string {
  const w = words(stripPoliteness(utterance).text);
  const v = (verb ?? leadingImperative(stripPoliteness(utterance).text) ?? 'unknown').replace(/\s+/g, '-');
  // The LAST generic noun is the head of the phrase ("my downloads folder" → folder).
  let noun = [...w].reverse().map((x) => x.replace(/s$/, '')).find((x) => GENERIC_NOUNS.includes(x)) ?? null;
  if (!noun && MESSAGE_VERBS.has(verb ?? v)) noun = 'message';
  return `tool:${v}:${noun ?? 'item'}`;
}

export class ControlAgentLoop implements AgentLoop {
  readonly runs: AgentRunStore;
  private budgets: AgentBudgets;

  constructor(private deps: { store: AgentRunStore; now?: () => number; budgets?: Partial<AgentBudgets>; retrievalMinScore?: number; ensureContinuation: () => void }) {
    this.runs = deps.store;
    this.budgets = { ...DEFAULT_BUDGETS, ...(deps.budgets ?? {}) };
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  private services(): Services | null {
    const broker = getControlService<ActionBroker>(CS_KEYS.broker);
    const gate = getControlService<ToolGate>(CS_KEYS.gate);
    const effect = getControlService<EffectModel>(CS_KEYS.effect);
    const catalog = getControlService<ToolCatalog>(CS_KEYS.catalog);
    if (!broker || !gate || !effect || !catalog) return null;
    return {
      broker, gate, effect, catalog,
      events: getControlService<ControlEventBus>(CS_KEYS.events) ?? null,
      goals: getControlService<GoalContextProvider>(CS_KEYS.goals) ?? null,
      planner: getControlService<PlannerModel>(CS_KEYS.plannerModel) ?? null,
      apps: getControlService<AppDirectory>(CS_KEYS.appDirectory) ?? null,
    };
  }

  // ── claims ───────────────────────────────────────────────────────────────────────────────────────
  async claims(input: { tenantId: string; utterance: string; regexRoute?: string | null }): Promise<{ claimed: boolean; reason: string }> {
    this.deps.ensureContinuation();
    const catalog = getControlService<ToolCatalog>(CS_KEYS.catalog);
    if (!catalog) return { claimed: false, reason: 'no tool catalog registered' };
    try {
      const r = await detectTask({ tenantId: input.tenantId, utterance: input.utterance, regexRoute: input.regexRoute ?? null, catalog, appDirectory: getControlService<AppDirectory>(CS_KEYS.appDirectory) ?? null });
      return { claimed: r.claimed, reason: r.reason };
    } catch (error) {
      logger.warn('control-surface.agent', 'claims() failed closed', { error: error instanceof Error ? error.message : String(error) });
      return { claimed: false, reason: 'detector error' };
    }
  }

  // ── events / abort ───────────────────────────────────────────────────────────────────────────────
  private publish(s: Services, run: AgentRun, extra: Record<string, unknown> = {}): void {
    try {
      s.events?.publish({
        type: 'run.updated', tenantId: run.tenantId, at: new Date().toISOString(),
        data: { runId: run.runId, status: run.status, steps: run.outcomes.length, plannerSource: run.plannerSource, plannerModel: run.plannerModel, utteranceSha256: run.utteranceSha256, ...extra },
      });
    } catch { /* a bus fault never breaks a run */ }
  }
  private watchDisarm(s: Services, tenantId: string, controller: AbortController): () => void {
    if (!s.events) return () => undefined;
    try {
      return s.events.subscribe(tenantId, (e) => { if (e.type === 'arming.changed' && e.data?.armed === false) controller.abort(); });
    } catch { return () => undefined; }
  }
  private elapsed(run: AgentRun): number { return run.elapsedMs + (this.now() - run.segmentStartedAt); }
  private remainingWall(run: AgentRun): number { return this.budgets.wallMs - this.elapsed(run); }

  // ── runTurn ──────────────────────────────────────────────────────────────────────────────────────
  async runTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
    const runId = `run_${randomBytes(12).toString('hex')}`;
    const s = this.services();
    if (!s) return { status: 'FAILED', spoken: UNAVAILABLE_LINE, runId, steps: [], plannerSource: 'none', plannerModel: null, verified: false };
    this.deps.ensureContinuation();
    const now = this.now();
    const run: AgentRun = {
      runId, tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, mode: input.mode,
      utterance: String(input.utterance ?? '').slice(0, 1_000), utteranceSha256: sha256(String(input.utterance ?? '')), utterancePreview: maskedPreview(input.utterance),
      requester: input.principal, status: 'RUNNING', plannerSource: 'none', plannerModel: null, planMode: null, queue: [], steps: [], outcomes: [],
      llmCalls: 0, seenCalls: [], observations: [], lastObservation: null, pending: null, resumedProposalIds: [], goals: [],
      elapsedMs: 0, segmentStartedAt: now, createdAt: now, updatedAt: now,
    };
    if (!s.broker.isArmed(input.tenantId)) return this.finish(s, run, 'DISARMED', DISARMED_LINE);
    this.runs.save(run);
    this.publish(s, run);
    const controller = new AbortController();
    const unwatch = this.watchDisarm(s, input.tenantId, controller);
    try {
      if (canAuthorize(input.principal) && s.goals) {
        run.goals = (await withTimeout(s.goals.activeGoals(input.tenantId, input.userId, 5), 2_000)) ?? [];
      }
      // "Give that to Claude": hand the previous request to the app; with none to hand over, ask (never a web search).
      let previousRequest: string | null = null;
      if (parseHandOff(run.utterance)) {
        const app = await handOffApp({ tenantId: input.tenantId, userId: input.userId, utterance: run.utterance, catalog: s.catalog, appDirectory: s.apps });
        previousRequest = previousUserRequest(input.tenantId, input.conversationId, run.utterance);
        if (app && !previousRequest) return this.finish(s, run, 'NEEDS_INFO', `What should I give ${app}? Say "tell ${app} to" and the request.`);
      }
      const grammar = await planWithGrammar({ tenantId: input.tenantId, userId: input.userId, utterance: run.utterance, catalog: s.catalog, appDirectory: s.apps, previousRequest });
      if (grammar) {
        run.planMode = 'grammar'; run.plannerSource = 'grammar';
        run.queue = grammar.calls.map((call) => ({ call, plannerSource: 'grammar' as const }));
        return await this.drive(s, run, input.principal, controller.signal);
      }
      if (!canPropose(input.principal)) return this.finish(s, run, 'NEEDS_OWNER', OWNER_ONLY_LINE);
      const avail = s.planner ? await withTimeout(s.planner.available(), 3_000) : null;
      if (avail?.ok && avail.model) {
        run.planMode = 'llm'; run.plannerSource = 'local_llm'; run.plannerModel = avail.model;
        return await this.drive(s, run, input.principal, controller.signal);
      }
      return await this.retrievalOrGap(s, run, input.principal, controller.signal, 'no planner model');
    } catch (error) {
      logger.error('control-surface.agent', 'agent run failed', { runId, error: error instanceof Error ? error.message : String(error) });
      return this.finish(s, run, 'FAILED', `${this.progressPrefix(run)}Something went wrong, so I stopped.`.trim());
    } finally {
      unwatch();
    }
  }

  /** Retrieval top-1 (no required args, a name/verb hit, score ≥ threshold) → else NO_TOOL + gap signal. */
  private async retrievalOrGap(s: Services, run: AgentRun, principal: Principal, signal: AbortSignal, why: string): Promise<AgentTurnResult> {
    if (run.outcomes.some((o) => o.status === 'EXECUTED')) return this.finish(s, run, 'FAILED', `${this.progressPrefix(run)}I couldn't finish the rest with the tools I have.`);
    const tools = await s.catalog.list(run.tenantId);
    const goalKeywords = run.goals.flatMap((g) => g.keywords ?? []);
    const [top] = rankTools(tools, run.utterance, 1, { goalKeywords });
    const threshold = this.deps.retrievalMinScore ?? RETRIEVAL_MIN_SCORE;
    if (top && top.score >= threshold && requiredArgs(top.descriptor.inputSchema).length === 0 && top.matchedFields.some((f) => f === 'name' || f === 'verbs')) {
      run.planMode = 'retrieval'; run.plannerSource = 'retrieval';
      run.queue = [{ call: { toolId: top.descriptor.toolId, args: {} }, plannerSource: 'retrieval' }];
      return this.drive(s, run, principal, signal);
    }
    if (why === 'planner error') return this.finish(s, run, 'FAILED', "My planner model didn't answer, so I didn't do anything.");
    let spoken = NO_TOOL_LINE;
    if (canAuthorize(principal)) {
      try {
        // A need from the closed table is recorded by its key (its GitHub discovery can then run); else the neutral label.
        const need = classifyCapabilityNeed(run.utterance);
        recordUnsatisfiedCapabilityRequest({ tenantId: run.tenantId, userId: run.userId, capability: need ? needGapLabel(need) : neutralCapability(run.utterance, stripAndVerb(run.utterance)), surface: 'agent', needKey: need?.key ?? null });
      } catch (error) {
        logger.warn('control-surface.agent', 'capability gap signal could not be recorded', { error: error instanceof Error ? error.message : String(error) });
        spoken = "I don't have a tool for that yet.";
      }
    } else {
      spoken = "I don't have a tool for that yet.";
    }
    return this.finish(s, run, 'NO_TOOL', spoken);
  }

  // ── the loop ─────────────────────────────────────────────────────────────────────────────────────
  private async drive(s: Services, run: AgentRun, principal: Principal, signal: AbortSignal): Promise<AgentTurnResult> {
    for (;;) {
      if (signal.aborted || !s.broker.isArmed(run.tenantId)) return this.finish(s, run, 'DISARMED', `${this.progressPrefix(run)}${ABORTED_LINE}`);
      if (this.remainingWall(run) <= 0) return this.finish(s, run, 'FAILED', `${this.progressPrefix(run)}I stopped because this was taking longer than ${Math.round(this.budgets.wallMs / 1000)} seconds.`);

      let next: { call: ToolCall; plannerSource: PlannerSource } | null = run.queue.shift() ?? null;
      if (!next) {
        if (run.planMode !== 'llm') return this.complete(s, run);
        if (run.llmCalls >= this.budgets.maxLlmCalls) return this.finish(s, run, 'FAILED', `${this.progressPrefix(run)}I stopped at my planning limit for one request (${this.budgets.maxLlmCalls} model calls).`);
        const planned = await this.planNext(s, run, signal);
        if (planned.kind === 'terminal') return planned.result;
        if (signal.aborted) return this.finish(s, run, 'DISARMED', `${this.progressPrefix(run)}${ABORTED_LINE}`);
        if (this.remainingWall(run) <= 0) return this.finish(s, run, 'FAILED', `${this.progressPrefix(run)}I stopped because this was taking longer than ${Math.round(this.budgets.wallMs / 1000)} seconds.`);
        next = { call: planned.call, plannerSource: 'local_llm' };
      }

      if (run.outcomes.length >= this.budgets.maxSteps) return this.finish(s, run, 'FAILED', `${this.progressPrefix(run)}I stopped after ${this.budgets.maxSteps} steps — that's my limit for one request.`);
      const hash = argsHashOf(next.call);
      if (run.seenCalls.includes(hash)) return this.finish(s, run, 'FAILED', `${this.progressPrefix(run)}I stopped because I was about to repeat the same step.`);
      run.seenCalls.push(hash);

      const step = await this.proposeAndMaybeExecute(s, run, next.call, next.plannerSource, principal, signal);
      if (step) return step;
    }
  }

  /** Ask the planner model for the next step; terminal outcomes are resolved here. */
  private async planNext(s: Services, run: AgentRun, signal: AbortSignal): Promise<{ kind: 'call'; call: ToolCall } | { kind: 'terminal'; result: AgentTurnResult }> {
    const planner = s.planner;
    if (!planner) return { kind: 'terminal', result: await this.retrievalOrGap(s, run, run.requester, signal, 'no planner model') };
    const tools = await s.catalog.list(run.tenantId);
    const goalKeywords = run.goals.flatMap((g) => g.keywords ?? []);
    const ranked = rankTools(tools, run.utterance, MAX_TOOL_CARDS, { goalKeywords }).map((r) => r.descriptor);
    const pad = tools.filter((d) => !ranked.includes(d)).sort((a, b) => RISK_ORDER[a.riskTier] - RISK_ORDER[b.riskTier] || a.toolId.localeCompare(b.toolId));
    const cards = [...ranked, ...pad].slice(0, MAX_TOOL_CARDS);
    const result = await planWithLlm({
      model: planner, modelName: run.plannerModel ?? 'unknown', tenantId: run.tenantId, runId: run.runId, utterance: run.utterance,
      goals: run.goals, cards, lastObservation: run.lastObservation,
      history: run.outcomes.map((o) => ({ toolId: o.toolId, status: o.status, verified: o.verified })),
      maxCalls: this.budgets.maxLlmCalls - run.llmCalls,
      timeoutMs: () => Math.min(this.budgets.llmCallMs, Math.max(0, this.remainingWall(run))),
      signal,
    });
    run.llmCalls += result.llmCalls;
    if (result.model) run.plannerModel = result.model;
    switch (result.kind) {
      case 'call': return { kind: 'call', call: result.call };
      case 'aborted': return { kind: 'terminal', result: this.finish(s, run, 'DISARMED', `${this.progressPrefix(run)}${ABORTED_LINE}`) };
      case 'done': return { kind: 'terminal', result: this.complete(s, run) };
      case 'ask': {
        // The planner's question is steerable by everything it read (screen, web, MCP results and cards), so it is
        // spoken as Solomon's own words only when it asks for no secret and overlaps no untrusted text.
        const cardTexts: UntrustedText[] = cards.filter(isUntrustedTool).map((d) => ({ text: `${d.title}\n${d.description}\n${JSON.stringify(d.inputSchema ?? {})}`, provenance: `mcp-card:${d.providerId}`, untrusted: true }));
        const spoken = this.speakableQuestion(run, result.question, cardTexts);
        return { kind: 'terminal', result: this.finish(s, run, 'NEEDS_INFO', `${this.progressPrefix(run)}${spoken}`) };
      }
      case 'needs_info': return { kind: 'terminal', result: this.finish(s, run, 'NEEDS_INFO', `${this.progressPrefix(run)}${clampForSpeech(result.question, 200)}`) };
      case 'cannot': return { kind: 'terminal', result: await this.retrievalOrGap(s, run, run.requester, signal, 'planner cannot') };
      case 'error': return { kind: 'terminal', result: await this.retrievalOrGap(s, run, run.requester, signal, 'planner error') };
    }
  }

  private goalsText(run: AgentRun): string { return run.goals.map((g) => `${g.title} ${(g.keywords ?? []).join(' ')}`).join('\n'); }
  /** The question itself when Solomon may voice it, else a neutral line that quotes none of it. */
  private speakableQuestion(run: AgentRun, question: string, extra: UntrustedText[] = []): string {
    const v = checkSpokenQuestion(question, { utterance: run.utterance, goalsText: this.goalsText(run), observations: [...run.observations, ...extra] });
    if (v.ok) return clampForSpeech(question, 200);
    logger.info('control-surface.agent', 'a question was not voiced verbatim', { runId: run.runId, reason: v.reason, sourceKind: v.source ? v.source.split(':')[0] : null });
    return v.reason === 'secret' ? SECRET_ASK_LINE : untrustedAskLine(v.source);
  }

  /** Taint → classify → propose → (AUTO) execute + observe + verify. Returns a terminal result, or null to continue. */
  private async proposeAndMaybeExecute(s: Services, run: AgentRun, call: ToolCall, plannerSource: PlannerSource, principal: Principal, signal: AbortSignal): Promise<AgentTurnResult | null> {
    const descriptor = await s.catalog.get(run.tenantId, call.toolId);
    if (!descriptor || !descriptor.enabled) return this.finish(s, run, 'FAILED', `${this.progressPrefix(run)}That tool isn't available right now, so I didn't do it.`);
    const taint = taintCall(call, { utterance: run.utterance, goalsText: this.goalsText(run), observations: run.observations });
    const verdict = s.effect.classify(descriptor, call, {
      appName: typeof call.args?.app === 'string' ? call.args.app : undefined,
      targetLabel: typeof call.args?.label === 'string' ? call.args.label : undefined,
      url: typeof call.args?.url === 'string' ? call.args.url : undefined,
      text: typeof call.args?.text === 'string' ? call.args.text : undefined,
      argsFromUntrusted: taint.argsFromUntrusted,
      untrustedArgKeys: taint.untrustedArgKeys,
    });
    // Defence in depth: the verdict may only RAISE the descriptor's floor.
    const words0 = describeCall(descriptor, call);
    // The Decision step's typed check (runtime/decide/governance.ts): may raise READ/GREEN to YELLOW, never lowers.
    const assessed = await assessActionTier({ tier: maxTier(verdict.tier, descriptor.riskTier), describe: `${words0.present} (${call.toolId})`, tenantId: run.tenantId, userId: run.userId });
    const tier = assessed.tier;
    const effVerdict = { ...verdict, tier, reasons: assessed.reason ? [...verdict.reasons, assessed.reason] : verdict.reasons };
    // A READ whose arguments came from untrusted text is never run automatically: under the contract the effect model
    // leaves a tainted READ at READ and broker rule C1(4) auto-approves a public READ, so screen or web text could
    // otherwise pick a network READ and put private observation text in its URL (an exfiltration channel). There is
    // no proposal path for a READ, so the loop refuses it BEFORE proposing and no approval is ever minted.
    if (taint.argsFromUntrusted && tier === 'READ') return this.refuseUntrusted(s, run, call, tier, taint, plannerSource, null, effVerdict.actionClass);
    const summary = `I'm ready to ${words0.present}.${taintCitation(taint)}`;
    const decision = await s.broker.propose({
      tenantId: run.tenantId, userId: run.userId, conversationId: run.conversationId, origin: 'agent', runId: run.runId,
      toolCall: call, descriptor, verdict: effVerdict, summary, requester: principal, plannerSource, untrustedInputsUsed: taint.argsFromUntrusted,
      evidence: { targetApp: typeof call.args?.app === 'string' ? call.args.app : undefined, targetLabel: typeof call.args?.label === 'string' ? call.args.label : undefined },
    });
    const outcome: StepOutcome = { toolId: call.toolId, tier, status: 'PROPOSED', verified: false, outcome: null, past: words0.past, proposalId: null };
    switch (decision.kind) {
      case 'AUTO_APPROVED': {
        // Tainted arguments never run on an automatic approval, at ANY tier (for example a future 'graduated' AUTO).
        if (taint.argsFromUntrusted) return this.refuseUntrusted(s, run, call, tier, taint, plannerSource, decision.approvalId, effVerdict.actionClass);
        const exec = await this.executeStep(s, run, call, descriptor, decision.approvalId, principal, signal);
        outcome.status = exec.result.status === 'OK' ? 'EXECUTED' : 'FAILED';
        outcome.verified = exec.verify.verified; outcome.outcome = exec.verify.outcome;
        run.outcomes.push(outcome);
        run.steps.push({ call, tier, observation: exec.result, approvalId: decision.approvalId, proposalId: null });
        try { await s.broker.markOutcome({ tenantId: run.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: effVerdict.actionClass, status: outcome.status === 'EXECUTED' ? 'EXECUTED' : 'FAILED', verified: outcome.verified, detail: `agent ${plannerSource} ${exec.verify.reason}` }); } catch { /* outcome recording is best effort */ }
        this.publish(s, run, { toolId: call.toolId, tier, verified: outcome.verified });
        return this.afterExecution(s, run, exec.result, descriptor);
      }
      case 'PROPOSED': {
        outcome.proposalId = decision.proposal.proposalId;
        run.outcomes.push(outcome);
        run.steps.push({ call, tier, proposalId: decision.proposal.proposalId });
        run.pending = { call, proposalId: decision.proposal.proposalId, argsHash: decision.proposal.argsHash, plannerSource, tier, taint };
        run.elapsedMs = this.elapsed(run);
        return this.finish(s, run, 'AWAITING_CONFIRMATION', `${this.progressPrefix(run)}${decision.spoken}`, decision.proposal);
      }
      case 'NEEDS_OWNER':
        outcome.status = 'NEEDS_OWNER'; run.outcomes.push(outcome); run.steps.push({ call, tier });
        return this.finish(s, run, 'NEEDS_OWNER', `${this.progressPrefix(run)}${decision.spoken}`);
      case 'REFUSED':
        outcome.status = 'REFUSED'; run.outcomes.push(outcome); run.steps.push({ call, tier });
        return this.finish(s, run, 'REFUSED', `${this.progressPrefix(run)}${decision.spoken}`);
    }
  }

  /** Refuse a call whose arguments came from untrusted text instead of running it automatically. Closes a minted AUTO
   *  approval with markOutcome(FAILED) so the broker ledger never shows an AUTO decision without an outcome, and
   *  audits the refusal (tool id, args hash, tainted arg KEYS and kinds; never the raw values). */
  private async refuseUntrusted(s: Services, run: AgentRun, call: ToolCall, tier: RiskTier, taint: TaintResult, plannerSource: PlannerSource, approvalId: string | null, actionClass: string): Promise<AgentTurnResult> {
    run.outcomes.push({ toolId: call.toolId, tier, status: 'REFUSED', verified: false, outcome: null, past: describeCall(null, call).past, proposalId: null });
    run.steps.push({ call, tier, ...(approvalId ? { approvalId } : {}) });
    if (approvalId) {
      try {
        await s.broker.markOutcome({ tenantId: run.tenantId, proposalId: null, approvalId, actionClass, status: 'FAILED', verified: false, detail: 'agent_refused_untrusted' });
      } catch (error) {
        logger.warn('control-surface.agent', 'could not close a refused AUTO approval', { runId: run.runId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    try {
      appendAuditEvent({
        tenantId: run.tenantId, userId: run.userId, mutationType: 'control_surface.agent_refused_untrusted', entityType: 'cs_agent_run', entityId: run.runId,
        payload: {
          runId: run.runId, toolId: call.toolId, argsHash: argsHashOf(call), tier, plannerSource, approvalId,
          untrustedArgKeys: taint.untrustedArgKeys.slice(0, 20), kinds: [...new Set(taint.findings.map((f) => f.kind))],
          sourceKinds: [...new Set(taint.findings.map((f) => f.source.split(':')[0]))].slice(0, 10), utteranceSha256: run.utteranceSha256,
        },
      });
    } catch (error) {
      logger.warn('control-surface.agent', 'untrusted-args refusal could not be audited (the call is refused regardless)', { runId: run.runId, error: error instanceof Error ? error.message : String(error) });
    }
    this.publish(s, run, { toolId: call.toolId, tier, refused: 'untrusted_args' });
    return this.finish(s, run, 'REFUSED', `${this.progressPrefix(run)}I won't do that on my own, because part of it came from untrusted content, not from you.`);
  }

  private afterExecution(s: Services, run: AgentRun, result: ToolObservation, descriptor: ToolDescriptor): AgentTurnResult | null {
    if (result.status === 'OK') return null;
    if (result.status === 'NEEDS_INFO') {
      // A third-party tool's question is its server's words, never Solomon's; a native tool's question gets the same
      // secret / untrusted-overlap check as the planner's.
      const question = result.question ?? 'I need one more detail to do that.';
      const spoken = isUntrustedTool(descriptor) ? THIRD_PARTY_ASK_LINE : this.speakableQuestion(run, question);
      return this.finish(s, run, 'NEEDS_INFO', `${this.progressPrefix(run)}${spoken}`);
    }
    if (result.status === 'NEEDS_DISAMBIGUATION') {
      // No candidates means nothing matched (the mac provider's NOT_FOUND): "more than one match" would be false.
      if (!(result.candidates ?? []).length) return this.finish(s, run, 'NEEDS_INFO', `${this.progressPrefix(run)}${NO_MATCH_LINE}`);
      // A third-party tool's candidate labels are its server's words: never voiced. A native tool's labels are quoted
      // only when none asks for a secret or carries hidden characters; otherwise none is quoted.
      const labels = (result.candidates ?? []).slice(0, 3).map((c) => String(c?.label ?? ''));
      const quotable = !isUntrustedTool(descriptor) && labels.every((l) => !asksForSecret(l) && !hasHiddenChars(l));
      if (!quotable && labels.length) logger.info('control-surface.agent', 'disambiguation labels were not voiced', { runId: run.runId, toolId: descriptor.toolId, thirdParty: isUntrustedTool(descriptor) });
      const options = quotable ? labels.map((l) => `“${clampForSpeech(l, 30)}”`) : [];
      return this.finish(s, run, 'NEEDS_INFO', quotable
        ? `${this.progressPrefix(run)}I found more than one match${options.length ? ` — ${options.join(', ')}` : ''}. Which one?`
        : `${this.progressPrefix(run)}${DISAMBIGUATION_UNQUOTED_LINE}`);
    }
    return this.finish(s, run, 'FAILED', `${this.progressPrefix(run)}That step didn't work — the tool reported ${result.status}.`);
  }

  /** before-observe → ToolGate.execute → after-observe → verify → goal outcome. Observes only for an authorising principal. */
  private async executeStep(s: Services, run: AgentRun, call: ToolCall, descriptor: ToolDescriptor, approvalId: string, principal: Principal, signal: AbortSignal): Promise<{ result: ToolObservation; verify: VerifyResult }> {
    const provider = s.catalog.providerFor(call.toolId);
    const mayObserve = canAuthorize(principal) && typeof provider?.observe === 'function';
    const observe = async (): Promise<ToolObservation | null> => (mayObserve ? withTimeout(provider!.observe!({ tenantId: run.tenantId, signal }), OBSERVE_TIMEOUT_MS) : null);
    const before = await observe();
    const result = await s.gate.execute({ tenantId: run.tenantId, userId: run.userId, runId: run.runId, call, approvalId, principal, signal });
    const after = result.status === 'OK' ? await observe() : null;
    const verify = verifyStep({ call, result, before, after });
    // The contract says observe() output is ALWAYS untrusted, whatever its flag says; so is every execute result
    // except a first-party (goals/system) one that itself reports untrusted:false. Taint never trusts a provider's flag.
    const firstParty = descriptor.source === 'goals' || descriptor.source === 'system';
    const taintable = [before, firstParty && !result.untrusted ? null : result, after];
    for (const o of taintable) if (o && o.text) run.observations.push({ text: String(o.text).slice(0, 4_000), provenance: o.provenance || call.toolId, untrusted: true });
    if (run.observations.length > 12) run.observations.splice(0, run.observations.length - 12);
    run.lastObservation = after ?? result;
    if (verify.verified && call.servesGoalId && s.goals && run.goals.some((g) => g.goalId === call.servesGoalId)) {
      try { await s.goals.recordOutcome({ tenantId: run.tenantId, userId: run.userId, goalId: call.servesGoalId, runId: run.runId, outcome: 'advanced', note: `${descriptor.toolId} verified (${verify.outcome})` }); } catch { /* goal bookkeeping never breaks a run */ }
    }
    return { result, verify };
  }

  // ── replies ──────────────────────────────────────────────────────────────────────────────────────
  /** What ran. "Done — …" only when `final` (the run COMPLETED); a run that stops early reports progress plainly. */
  private executedSentence(run: AgentRun, final = false): string {
    const done = run.outcomes.filter((o) => o.status === 'EXECUTED');
    if (!done.length) return '';
    const verified = done.filter((o) => o.verified).map((o) => o.past);
    const unverified = done.filter((o) => !o.verified).map((o) => o.past);
    const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
    if (!unverified.length) return final ? `Done — I ${list(verified)}.` : `I ${list(verified)}.`;
    const lead = verified.length ? `I ${list(verified)}. ` : '';
    return `${lead}I ${list(unverified)}, but I couldn't confirm it landed.`;
  }
  private progressPrefix(run: AgentRun): string {
    const s = this.executedSentence(run);
    return s ? `${s} ` : '';
  }
  private complete(s: Services, run: AgentRun): AgentTurnResult {
    const sentence = this.executedSentence(run, true);
    return this.finish(s, run, 'COMPLETED', sentence || "I didn't need to do anything for that.");
  }
  private finish(s: Services, run: AgentRun, status: AgentStatus, spoken: string, proposal?: ActionProposal): AgentTurnResult {
    run.status = status;
    if (status !== 'AWAITING_CONFIRMATION') run.pending = null;
    this.runs.save(run);
    this.publish(s, run, proposal ? { proposalId: proposal.proposalId, tier: proposal.riskTier } : {});
    const executed = run.outcomes.filter((o) => o.status === 'EXECUTED');
    const servesGoalId = run.steps.map((st) => st.call.servesGoalId).find((g) => !!g) ?? null;
    return {
      status, spoken: spoken.trim(), runId: run.runId, steps: run.steps, proposal, plannerSource: run.plannerSource, plannerModel: run.plannerModel,
      verified: executed.length > 0 && executed.every((o) => o.verified), servesGoalId,
    };
  }

  // ── the 'agent' continuation (broker → after the owner's yes) ──────────────────────────────────
  readonly continuation: ProposalContinuation = async (proposal, approvalId, principal): Promise<ContinuationResult> => {
    const s = this.services();
    if (!s) return { status: 'FAILED', spoken: UNAVAILABLE_LINE, verified: false };
    const stored = this.runs.get(proposal.tenantId, proposal.runId);
    if (stored && stored.resumedProposalIds.includes(proposal.proposalId)) return { status: 'REFUSED', spoken: 'That step already ran, so I did not run it again.', verified: false };
    if (stored && (!stored.pending || stored.pending.proposalId !== proposal.proposalId || stored.pending.argsHash !== proposal.argsHash)) {
      return { status: 'REFUSED', spoken: "That confirmation no longer matches what I was about to do, so I didn't do it.", verified: false };
    }
    const now = this.now();
    const run: AgentRun = stored ?? {
      runId: proposal.runId ?? `run_${randomBytes(12).toString('hex')}`, tenantId: proposal.tenantId, userId: proposal.userId, conversationId: proposal.conversationId, mode: 'voice',
      utterance: '', utteranceSha256: '', utterancePreview: '', requester: proposal.requester, status: 'RUNNING', plannerSource: proposal.plannerSource, plannerModel: null,
      planMode: 'grammar', queue: [], steps: [], outcomes: [], llmCalls: 0, seenCalls: [argsHashOf(proposal.toolCall)], observations: [], lastObservation: null,
      pending: { call: proposal.toolCall, proposalId: proposal.proposalId, argsHash: proposal.argsHash, plannerSource: proposal.plannerSource, tier: proposal.riskTier, taint: { argsFromUntrusted: proposal.untrustedInputsUsed, untrustedArgKeys: [], sources: [], findings: [] } },
      resumedProposalIds: [], goals: [], elapsedMs: 0, segmentStartedAt: now, createdAt: now, updatedAt: now,
    };
    run.resumedProposalIds.push(proposal.proposalId);
    run.segmentStartedAt = now;
    run.status = 'RUNNING';
    const pending = run.pending!;
    run.pending = null;
    this.runs.save(run);
    const controller = new AbortController();
    const unwatch = this.watchDisarm(s, run.tenantId, controller);
    try {
      if (!s.broker.isArmed(run.tenantId)) { const r = this.finish(s, run, 'DISARMED', ABORTED_LINE); return { status: 'REFUSED', spoken: r.spoken, verified: false }; }
      const descriptor = await s.catalog.get(run.tenantId, pending.call.toolId);
      if (!descriptor || !descriptor.enabled) { const r = this.finish(s, run, 'FAILED', "That tool isn't available any more, so I didn't do it."); return { status: 'FAILED', spoken: r.spoken, verified: false }; }
      const exec = await this.executeStep(s, run, pending.call, descriptor, approvalId, principal, controller.signal);
      const outcome = [...run.outcomes].reverse().find((o) => o.proposalId === proposal.proposalId);
      const verified = exec.result.status === 'OK' && exec.verify.verified;
      if (outcome) { outcome.status = exec.result.status === 'OK' ? 'EXECUTED' : 'FAILED'; outcome.verified = verified; outcome.outcome = exec.verify.outcome; }
      else run.outcomes.push({ toolId: pending.call.toolId, tier: pending.tier, status: exec.result.status === 'OK' ? 'EXECUTED' : 'FAILED', verified, outcome: exec.verify.outcome, past: describeCall(descriptor, pending.call).past, proposalId: proposal.proposalId });
      const st = [...run.steps].reverse().find((x) => x.proposalId === proposal.proposalId);
      if (st) { st.observation = exec.result; st.approvalId = approvalId; } else run.steps.push({ call: pending.call, tier: pending.tier, observation: exec.result, approvalId, proposalId: proposal.proposalId });
      this.publish(s, run, { toolId: pending.call.toolId, tier: pending.tier, verified, proposalId: proposal.proposalId });
      const stop = this.afterExecution(s, run, exec.result, descriptor);
      if (stop) return { status: 'FAILED', spoken: stop.spoken, verified: false, data: { runId: run.runId } };
      if (!stored) {
        const r = this.complete(s, run);
        return { status: 'EXECUTED', spoken: r.spoken, verified, data: { runId: run.runId } };
      }
      // Continue the same plan. Later steps are proposed on behalf of the ORIGINAL requester: the owner's yes
      // approved exactly this one call, never the rest of the plan.
      const next = await this.drive(s, run, run.requester, controller.signal);
      if (next.status === 'AWAITING_CONFIRMATION') return { status: 'AWAITING_CONFIRMATION', spoken: next.spoken, verified, data: { runId: run.runId, proposalId: next.proposal?.proposalId ?? null } };
      if (next.status === 'NEEDS_INFO') return { status: 'NEEDS_INFO', spoken: next.spoken, verified, data: { runId: run.runId } };
      return { status: 'EXECUTED', spoken: next.spoken, verified, data: { runId: run.runId, runStatus: next.status } };
    } catch (error) {
      logger.error('control-surface.agent', 'agent continuation failed', { runId: run.runId, error: error instanceof Error ? error.message : String(error) });
      const r = this.finish(s, run, 'FAILED', 'Something went wrong, so I stopped.');
      return { status: 'FAILED', spoken: r.spoken, verified: false };
    } finally {
      unwatch();
    }
  };
}

function stripAndVerb(utterance: string): string | null {
  return leadingImperative(stripPoliteness(utterance).text);
}

export type { TaintResult };

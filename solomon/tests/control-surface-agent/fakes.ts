// Test-local fakes for the WP2 agent loop. Fakes sit ONLY at the OS / sibling-package boundary:
//  - a contract-faithful fake ActionBroker / ToolGate / EffectModel / ControlEventBus (WP1 builds the real ones),
//  - fake tool providers (a STATEFUL fake Notes/mac app, a browser, MCP servers, goals) standing in for WP3/WP4/WP5,
//  - a fake AppDirectory (WP3), a scripted PlannerModel (the LLM), and a fake Ollama HTTP server.
// Everything else (catalog, retrieval, task detection, grammar, LLM planner, taint, verifier, agent loop,
// routes) is the REAL code under test. Nothing here actuates the machine.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  CS_KEYS, argsHashOf, canAuthorize, getControlService, maxTier, parseReply, matchesChallenge, RISK_ORDER,
  type ActionBroker, type ActionProposal, type AppDirectory, type ContinuationResult, type ControlEvent, type ControlEventBus,
  type EffectContext, type EffectModel, type EffectVerdict, type GoalContextProvider, type GoalSummary, type JsonSchema,
  type PlannerModel, type Principal, type PrincipalKind, type PrincipalVerifier, type ProposalContinuation, type ProposeDecision,
  type ProposeInput, type ReplyResult, type RiskTier, type ToolCall, type ToolCatalog, type ToolDescriptor, type ToolExecContext,
  type ToolGate, type ToolObservation, type ToolProvider, type EffectHint,
} from '../../server/src/runtime/control-surface/contracts.js';

// ── principals ────────────────────────────────────────────────────────────────────────────────────
export function principal(kind: PrincipalKind, tenantId: string, userId = 'owner', extra: Partial<Principal> = {}): Principal {
  const reason = kind === 'owner_voice' ? 'owner_match' : kind === 'operator_typed' ? 'desktop_nonce' : kind === 'unverified_voice' ? 'owner_mismatch' : kind === 'local_process' ? 'local_process' : 'no_attestation';
  return {
    kind, tenantId, userId, enforced: true, decisionId: kind === 'owner_voice' ? `dec_${randomBytes(16).toString('hex')}` : null,
    utteranceId: null, transcriptSha256: null, similarity: kind === 'owner_voice' ? 0.8 : null, speechMs: 1200,
    capturedDuringNarration: false, reason, verifiedAt: new Date().toISOString(), ...extra,
  } as Principal;
}

// ── descriptor factory ────────────────────────────────────────────────────────────────────────────
export function tool(toolId: string, o: {
  tier: RiskTier; props?: Record<string, JsonSchema>; required?: string[]; title?: string; description?: string;
  private?: boolean; verbs?: string[]; keywords?: string[]; providerId?: string; source?: ToolDescriptor['source'];
  enabled?: boolean; externalWrite?: boolean; untrustedDescription?: boolean;
}): ToolDescriptor {
  const providerId = o.providerId ?? (toolId.startsWith('mcp:') ? toolId.split(':').slice(0, 2).join(':') : toolId.split('.')[0]!);
  const source = o.source ?? (toolId.startsWith('mcp:') ? 'mcp' : toolId.startsWith('browser.') ? 'browser' : (toolId.startsWith('goals.') || toolId.startsWith('reminders.')) ? 'goals' : 'mac');
  return {
    toolId, providerId, source, title: o.title ?? toolId, description: o.description ?? '',
    inputSchema: { type: 'object', properties: o.props ?? {}, required: o.required ?? [], additionalProperties: false },
    riskTier: o.tier, actionClass: toolId, reversible: o.tier === 'GREEN' || o.tier === 'READ', externalWrite: !!o.externalWrite,
    movesMoney: false, touchesPrivateData: !!o.private, untrustedDescription: !!o.untrustedDescription || source === 'mcp',
    enabled: o.enabled ?? true, keywords: o.keywords ?? [], verbs: o.verbs ?? [], latencyClass: 'fast',
  };
}

// ── event bus ─────────────────────────────────────────────────────────────────────────────────────
export class FakeEventBus implements ControlEventBus {
  events: ControlEvent[] = [];
  private subs = new Map<string, Set<(e: ControlEvent) => void>>();
  publish(event: ControlEvent): void {
    this.events.push(event);
    for (const fn of [...(this.subs.get(event.tenantId) ?? [])]) { try { fn(event); } catch { /* a subscriber fault never breaks publish */ } }
  }
  subscribe(tenantId: string, fn: (e: ControlEvent) => void): () => void {
    if (!this.subs.has(tenantId)) this.subs.set(tenantId, new Set());
    this.subs.get(tenantId)!.add(fn);
    return () => { this.subs.get(tenantId)?.delete(fn); };
  }
  subscriberCount(tenantId: string): number { return this.subs.get(tenantId)?.size ?? 0; }
}

// ── effect model (raise-only; contract B3) ────────────────────────────────────────────────────────
const RED_LEXICON = /\b(delete|trash|remove|uninstall|overwrite|erase|wipe|format)\b/i;
const MONEY_LEXICON = /\b(pay|payment|transfer|wire|purchase|checkout|credit card)\b/i;
export class FakeEffectModel implements EffectModel {
  calls: Array<{ toolId: string; context?: EffectContext; verdict: EffectVerdict }> = [];
  classify(descriptor: ToolDescriptor, call: ToolCall, context?: EffectContext): EffectVerdict {
    const reasons: string[] = [`floor:${descriptor.riskTier}`];
    let tier: RiskTier = descriptor.riskTier;
    const provider = getControlService<ToolCatalog>(CS_KEYS.catalog)?.providerFor(call.toolId);
    const hint: EffectHint | undefined = provider?.classifyCall?.(call, descriptor);
    if (hint) { tier = maxTier(tier, hint.tier); reasons.push(...hint.reasons); }
    const argText = JSON.stringify(call.args ?? {});
    if (RED_LEXICON.test(argText) && RISK_ORDER[tier] >= RISK_ORDER.YELLOW) { tier = maxTier(tier, 'RED'); reasons.push('lexicon:destructive'); }
    if (MONEY_LEXICON.test(argText) || descriptor.movesMoney) { tier = maxTier(tier, 'PROHIBITED'); reasons.push('lexicon:money'); }
    if (context?.argsFromUntrusted) {
      // Contract-faithful MINIMUM (contracts.ts Risk: "any YELLOW argument taken from untrusted text" is RED). READ
      // and GREEN are NOT raised here on purpose: the agent loop must stay safe against an EffectModel that does only
      // what the contract guarantees (a tainted READ stays READ and the broker would auto-approve a public READ).
      if (RISK_ORDER[tier] >= RISK_ORDER.YELLOW) tier = maxTier(tier, 'RED');
      reasons.push(`untrusted_args:${(context.untrustedArgKeys ?? []).join(',')}`);
    }
    const verdict: EffectVerdict = { tier, reasons, reversible: descriptor.reversible, externalWrite: descriptor.externalWrite, movesMoney: descriptor.movesMoney, actionClass: descriptor.actionClass };
    this.calls.push({ toolId: call.toolId, context, verdict });
    return verdict;
  }
}

// ── broker (contract C1/C3; the policy WP1 implements for real) ────────────────────────────────────
const CHALLENGE_WORDS = ['amber', 'river', 'falcon', 'cedar', 'harbor', 'maple', 'orbit', 'quartz'];
export class FakeBroker implements ActionBroker {
  proposals: ActionProposal[] = [];
  proposeCalls: ProposeInput[] = [];
  decisions: ProposeDecision[] = [];
  outcomes: Array<{ proposalId: string | null; approvalId: string; status: string; verified: boolean }> = [];
  continuations = new Map<string, ProposalContinuation>();
  continuationRuns: Array<{ proposalId: string; result: ContinuationResult }> = [];
  private approvals = new Map<string, { tenantId: string; toolId: string; argsHash: string; used: boolean; expiresAt: number }>();
  private armed = new Map<string, boolean>();
  /** Test hook: tool ids the broker auto-approves as 'graduated' (C2 says no graduated AUTO in this build; this
   *  stands in for a future broker so the loop's own untrusted-args refusal can be exercised on a non-READ tier). */
  graduatedAuto = new Set<string>();
  constructor(private bus: FakeEventBus, private env: NodeJS.ProcessEnv = process.env) {}

  private mint(tenantId: string, toolId: string, argsHash: string): string {
    const id = `apr_${randomBytes(8).toString('hex')}`;
    this.approvals.set(id, { tenantId, toolId, argsHash, used: false, expiresAt: Date.now() + 30_000 });
    return id;
  }
  async propose(input: ProposeInput): Promise<ProposeDecision> {
    this.proposeCalls.push(input);
    const d = this.decide(input);
    this.decisions.push(d);
    return d;
  }
  private decide(input: ProposeInput): ProposeDecision {
    const tier = input.verdict.tier;
    const argsHash = argsHashOf(input.toolCall);
    if (!this.isArmed(input.tenantId) && tier !== 'READ') return { kind: 'REFUSED', reason: 'disarmed', spoken: "I'm stood down, so I won't do that." };
    if (tier === 'PROHIBITED') return { kind: 'REFUSED', reason: 'prohibited', spoken: "That's a step I never take myself — I'll hand it to you." };
    if (tier === 'READ') {
      if (!input.descriptor.touchesPrivateData) return { kind: 'AUTO_APPROVED', approvalId: this.mint(input.tenantId, input.toolCall.toolId, argsHash), reason: 'read' };
      return canAuthorize(input.requester)
        ? { kind: 'AUTO_APPROVED', approvalId: this.mint(input.tenantId, input.toolCall.toolId, argsHash), reason: 'read' }
        : { kind: 'NEEDS_OWNER', spoken: "I can only do that for my owner's verified voice. Say it again, or type it." };
    }
    const localAsk = input.requester.kind === 'local_process' || input.requester.kind === 'external_agent';
    if (!localAsk && canAuthorize(input.requester) && this.graduatedAuto.has(input.toolCall.toolId)) {
      return { kind: 'AUTO_APPROVED', approvalId: this.mint(input.tenantId, input.toolCall.toolId, argsHash), reason: 'graduated' };
    }
    if (!localAsk && !canAuthorize(input.requester)) return { kind: 'NEEDS_OWNER', spoken: "I can only do that for my owner's verified voice. Say it again, or type it." };
    if (!localAsk && tier === 'GREEN' && input.plannerSource === 'grammar' && !input.untrustedInputsUsed && this.env.SOLOMON_CS_DIRECT_COMMAND_APPROVAL !== '0') {
      return { kind: 'AUTO_APPROVED', approvalId: this.mint(input.tenantId, input.toolCall.toolId, argsHash), reason: 'direct_command' };
    }
    for (const p of this.proposals) if (p.status === 'PENDING' && p.tenantId === input.tenantId && p.conversationId === input.conversationId) p.status = 'SUPERSEDED';
    const challenge = tier === 'RED' ? `${CHALLENGE_WORDS[this.proposals.length % 8]} ${CHALLENGE_WORDS[(this.proposals.length + 3) % 8]}` : null;
    const proposal: ActionProposal = {
      proposalId: `prp_${randomBytes(8).toString('hex')}`, tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId,
      origin: input.origin, runId: input.runId ?? null, toolCall: input.toolCall, argsHash, riskTier: tier, actionClass: input.verdict.actionClass,
      summary: input.summary, evidence: input.evidence, challenge, requester: input.requester, plannerSource: input.plannerSource,
      untrustedInputsUsed: !!input.untrustedInputsUsed, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), status: 'PENDING',
    };
    this.proposals.push(proposal);
    this.bus.publish({ type: 'proposal.created', tenantId: input.tenantId, at: new Date().toISOString(), data: { proposalId: proposal.proposalId, tier } });
    const prefix = localAsk ? 'A local program is asking me to: ' : '';
    const tail = tier === 'RED' ? ` This is high-risk. To confirm, say "confirm ${challenge}", or say "cancel".` : ' Say "yes, go ahead" to confirm, or "cancel".';
    return { kind: 'PROPOSED', proposal, spoken: `${prefix}${input.summary}${tail}` };
  }
  private async runContinuation(p: ActionProposal, principalIn: Principal): Promise<ReplyResult> {
    const fn = this.continuations.get(p.origin);
    if (!fn) return { outcome: 'CONFIRMED', proposal: p, spoken: 'No continuation is registered for that action.' };
    p.status = 'CONFIRMED';
    const approvalId = this.mint(p.tenantId, p.toolCall.toolId, p.argsHash);
    const result = await fn(p, approvalId, principalIn);
    this.continuationRuns.push({ proposalId: p.proposalId, result });
    p.status = result.status === 'EXECUTED' ? 'EXECUTED' : result.status === 'FAILED' ? 'FAILED' : p.status;
    if (result.status === 'EXECUTED' || result.status === 'FAILED') await this.markOutcome({ tenantId: p.tenantId, proposalId: p.proposalId, approvalId, actionClass: p.actionClass, status: result.status, verified: result.verified, detail: 'continuation' });
    return { outcome: 'CONFIRMED', proposal: p, spoken: result.spoken, continuation: result };
  }
  async resolveReply(input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; principal: Principal }): Promise<ReplyResult> {
    const reply = parseReply(input.utterance);
    if (reply.kind === 'NOT_A_REPLY') return { outcome: 'NOT_A_REPLY', spoken: '' };
    const p = [...this.proposals].reverse().find((x) => x.status === 'PENDING' && x.tenantId === input.tenantId && x.conversationId === input.conversationId);
    if (!p) return { outcome: 'NO_PENDING', spoken: '' };
    if (reply.kind === 'NEGATE') { p.status = 'CANCELLED'; return { outcome: 'CANCELLED', proposal: p, spoken: 'Cancelled. Nothing was changed.' }; }
    if (!canAuthorize(input.principal)) return { outcome: 'NEEDS_OWNER', proposal: p, spoken: "I heard a yes, but I couldn't verify it was your voice, so I didn't do it. Say it again, or press Confirm on the screen." };
    if (p.riskTier === 'RED' && !matchesChallenge(reply, p.challenge ?? '')) return { outcome: 'NEEDS_CHALLENGE', proposal: p, spoken: `Say "confirm ${p.challenge}".` };
    return this.runContinuation(p, input.principal);
  }
  async confirmById(input: { tenantId: string; proposalId: string; principal: Principal; typedChallenge?: string }): Promise<ReplyResult> {
    const p = this.proposals.find((x) => x.proposalId === input.proposalId && x.tenantId === input.tenantId && x.status === 'PENDING');
    if (!p) return { outcome: 'NO_PENDING', spoken: '' };
    if (input.principal.kind !== 'operator_typed') return { outcome: 'NEEDS_OWNER', proposal: p, spoken: 'Confirm on the screen.' };
    return this.runContinuation(p, input.principal);
  }
  async cancel(input: { tenantId: string; proposalId: string }): Promise<boolean> {
    const p = this.proposals.find((x) => x.proposalId === input.proposalId && x.tenantId === input.tenantId && x.status === 'PENDING');
    if (!p) return false; p.status = 'CANCELLED'; return true;
  }
  consumeApproval(input: { tenantId: string; approvalId: string; toolId: string; argsHash: string }): { ok: boolean; reason: string } {
    const a = this.approvals.get(input.approvalId);
    if (!a) return { ok: false, reason: 'unknown_approval' };
    if (a.used) return { ok: false, reason: 'approval_reused' };
    if (a.tenantId !== input.tenantId || a.toolId !== input.toolId || a.argsHash !== input.argsHash) return { ok: false, reason: 'approval_mismatch' };
    if (Date.now() > a.expiresAt) return { ok: false, reason: 'approval_expired' };
    a.used = true;
    return { ok: true, reason: 'ok' };
  }
  async markOutcome(input: { tenantId: string; proposalId: string | null; approvalId: string; actionClass: string; status: 'EXECUTED' | 'FAILED'; verified: boolean; detail: string }): Promise<void> {
    this.outcomes.push({ proposalId: input.proposalId, approvalId: input.approvalId, status: input.status, verified: input.verified });
  }
  registerContinuation(origin: string, fn: ProposalContinuation): void { this.continuations.set(origin, fn); }
  isArmed(tenantId: string): boolean { return this.armed.get(tenantId) ?? true; }
  setArmed(input: { tenantId: string; armed: boolean; principal: Principal; reason: string }): { ok: boolean; spoken: string } {
    if (input.armed && !canAuthorize(input.principal)) return { ok: false, spoken: 'Only my owner can re-arm me.' };
    this.armed.set(input.tenantId, input.armed);
    if (!input.armed) {
      for (const p of this.proposals) if (p.tenantId === input.tenantId && p.status === 'PENDING') p.status = 'CANCELLED';
      for (const a of this.approvals.values()) if (a.tenantId === input.tenantId) a.used = true;
    }
    this.bus.publish({ type: 'arming.changed', tenantId: input.tenantId, at: new Date().toISOString(), data: { armed: input.armed, reason: input.reason } });
    return { ok: true, spoken: input.armed ? 'Armed.' : 'Standing down.' };
  }
  pending(tenantId: string): ActionProposal[] { return this.proposals.filter((p) => p.tenantId === tenantId && p.status === 'PENDING'); }
}

// ── gate (contract C5: the ONLY path to provider.execute) ─────────────────────────────────────────
export class FakeGate implements ToolGate {
  executions: Array<{ toolId: string; args: Record<string, unknown>; approvalId: string | null; principalKind: string }> = [];
  refusals: Array<{ toolId: string; reason: string }> = [];
  constructor(private broker: FakeBroker, private effect: FakeEffectModel, private bus: FakeEventBus) {}
  async execute(input: { tenantId: string; userId: string; runId: string; call: ToolCall; approvalId: string | null; principal: Principal; signal?: AbortSignal }): Promise<ToolObservation> {
    const refuse = (reason: string): ToolObservation => { this.refusals.push({ toolId: input.call.toolId, reason }); return { status: 'REFUSED', text: reason, untrusted: false, provenance: 'gate', verified: false }; };
    const catalog = getControlService<ToolCatalog>(CS_KEYS.catalog);
    if (!catalog) return refuse('no_catalog');
    const d = await catalog.get(input.tenantId, input.call.toolId);
    if (!d || !d.enabled) return refuse('unknown_or_disabled_tool');
    const provider = catalog.providerFor(input.call.toolId);
    if (!provider) return refuse('no_provider');
    const verdict = this.effect.classify(d, input.call);
    if (verdict.tier === 'PROHIBITED') return refuse('prohibited');
    if (verdict.tier !== 'READ' || d.touchesPrivateData) {
      if (!input.approvalId) return refuse('approval_required');
      const c = this.broker.consumeApproval({ tenantId: input.tenantId, approvalId: input.approvalId, toolId: input.call.toolId, argsHash: argsHashOf(input.call) });
      if (!c.ok) return refuse(c.reason);
    }
    const required = ((d.inputSchema as { required?: string[] }).required ?? []);
    for (const k of required) if (input.call.args?.[k] === undefined || input.call.args?.[k] === '') return refuse(`missing_arg:${k}`);
    const ctx: ToolExecContext = { tenantId: input.tenantId, userId: input.userId, runId: input.runId, approvalId: input.approvalId, principal: input.principal, signal: input.signal, audit: () => undefined };
    this.executions.push({ toolId: input.call.toolId, args: input.call.args, approvalId: input.approvalId, principalKind: input.principal.kind });
    const obs = await provider.execute(input.call, ctx);
    this.bus.publish({ type: 'tool.executed', tenantId: input.tenantId, at: new Date().toISOString(), data: { toolId: input.call.toolId, status: obs.status } });
    return obs;
  }
}

// ── a STATEFUL fake Mac (Notes, Slack, …): the OS boundary, never the real machine ───────────────────
export interface FakeMacState { running: Set<string>; frontmost: string | null; notes: string[]; screenExtra: string; volume: number; muted: boolean; scrolls: number }
export class FakeMac implements ToolProvider {
  providerId = 'mac';
  source = 'mac' as const;
  state: FakeMacState = { running: new Set(['Finder']), frontmost: 'Finder', notes: ['Shopping', 'Ideas'], screenExtra: '', volume: 40, muted: false, scrolls: 0 };
  executeCalls: ToolCall[] = [];
  observeCalls = 0;
  /** When false, open_app does not self-verify (the verifier must decide from before/after). */
  selfVerifyOpen = true;
  /** When true, the app never actually comes to the front (so nothing can be verified). */
  openIsNoop = false;
  grammarCalls = 0;
  descriptors(): ToolDescriptor[] {
    const s = (o: JsonSchema) => o;
    return [
      tool('mac.list_apps', { tier: 'READ', title: 'List apps', verbs: ['list'], keywords: ['apps', 'applications', 'running'] }),
      tool('mac.frontmost', { tier: 'READ', private: true, title: 'Frontmost app', keywords: ['front', 'active', 'current'] }),
      tool('mac.read_screen', { tier: 'READ', private: true, title: 'Read screen', verbs: ['read'], keywords: ['screen', 'window', 'text'] }),
      tool('mac.find_element', { tier: 'READ', private: true, title: 'Find element', props: { query: s({ type: 'string', minLength: 1 }) }, required: ['query'], verbs: ['find'] }),
      tool('mac.open_app', { tier: 'GREEN', title: 'Open app', props: { app: s({ type: 'string', minLength: 1 }) }, required: ['app'], verbs: ['open', 'launch', 'start'], keywords: ['app', 'application'] }),
      tool('mac.focus_app', { tier: 'GREEN', title: 'Focus app', props: { app: s({ type: 'string', minLength: 1 }) }, required: ['app'], verbs: ['switch', 'focus'] }),
      tool('mac.hide_app', { tier: 'GREEN', title: 'Hide app', props: { app: s({ type: 'string' }) }, required: ['app'], verbs: ['hide'] }),
      tool('mac.quit_app', { tier: 'YELLOW', title: 'Quit app', props: { app: s({ type: 'string', minLength: 1 }) }, required: ['app'], verbs: ['quit', 'close'] }),
      tool('mac.window_close', { tier: 'YELLOW', title: 'Close window', props: { app: s({ type: 'string', minLength: 1 }) }, required: ['app'], verbs: ['close'], keywords: ['window'] }),
      tool('mac.click', { tier: 'YELLOW', title: 'Click', props: { label: s({ type: 'string', minLength: 1 }), role: s({ type: 'string' }), app: s({ type: 'string' }), ref: s({ type: 'string' }) }, required: ['label'], verbs: ['click', 'press', 'tap'], keywords: ['button'] }),
      tool('mac.type_text', { tier: 'GREEN', title: 'Type text', props: { text: s({ type: 'string', minLength: 1 }), app: s({ type: 'string' }) }, required: ['text'], verbs: ['type'] }),
      tool('mac.hotkey', { tier: 'YELLOW', title: 'Press keys', props: { keys: s({ type: 'array', items: { type: 'string' }, minItems: 1 }) }, required: ['keys'], verbs: ['press'], keywords: ['shortcut', 'keyboard'] }),
      tool('mac.scroll', { tier: 'GREEN', title: 'Scroll', props: { direction: s({ type: 'string', enum: ['up', 'down'] }), amount: s({ type: 'integer', minimum: 1, maximum: 50 }) }, required: ['direction'], verbs: ['scroll'] }),
      tool('mac.media', { tier: 'GREEN', title: 'Media control', props: { action: s({ type: 'string', enum: ['play', 'pause', 'next', 'previous'] }) }, required: ['action'], verbs: ['play', 'pause', 'skip'], keywords: ['music', 'song', 'track'] }),
      tool('mac.volume', { tier: 'GREEN', title: 'Volume', props: { level: s({ type: 'integer', minimum: 0, maximum: 100 }), delta: s({ type: 'integer', minimum: -100, maximum: 100 }), mute: s({ type: 'boolean' }) }, required: [], verbs: ['mute', 'unmute'], keywords: ['volume', 'sound', 'loud'] }),
      tool('mac.run_shortcut', { tier: 'YELLOW', title: 'Run Shortcut', props: { name: s({ type: 'string', minLength: 1 }) }, required: ['name'], verbs: ['run'], keywords: ['shortcut', 'shortcuts'] }),
      tool('mac.undo', { tier: 'GREEN', title: 'Undo', props: { app: s({ type: 'string' }) }, required: ['app'], verbs: ['undo'] }),
    ];
  }
  async listTools(): Promise<ToolDescriptor[]> { return this.descriptors(); }
  screenText(): string {
    const f = this.state.frontmost;
    const lines = [`Frontmost: ${f ?? 'none'}`];
    if (f === 'Notes') lines.push('Buttons: New Note, Delete, Share', `Notes: ${this.state.notes.join(' | ')}`);
    if (this.state.screenExtra) lines.push(this.state.screenExtra);
    return lines.join('\n');
  }
  async observe(): Promise<ToolObservation> {
    this.observeCalls += 1;
    const f = this.state.frontmost ?? 'none';
    return { status: 'OK', text: this.screenText(), untrusted: true, provenance: `ax:${f}`, verified: false };
  }
  async execute(call: ToolCall, ctx: ToolExecContext): Promise<ToolObservation> {
    this.executeCalls.push(call);
    const a = call.args ?? {};
    const ok = (text: string, verified: boolean, extra: Partial<ToolObservation> = {}): ToolObservation => ({ status: 'OK', text, untrusted: true, provenance: `ax:${this.state.frontmost ?? 'none'}`, verified, ...extra });
    if (!ctx.approvalId && !call.toolId.startsWith('mac.list_apps')) return { status: 'REFUSED', text: 'no approval', untrusted: false, provenance: 'mac', verified: false };
    switch (call.toolId) {
      case 'mac.open_app': case 'mac.focus_app': {
        const app = String(a.app);
        if (!this.openIsNoop) { this.state.running.add(app); this.state.frontmost = app; }
        const landed = this.state.frontmost === app;
        return ok(`${app} is ${landed ? 'frontmost' : 'not frontmost'}`, this.selfVerifyOpen && landed, { evidence: { targetApp: app } });
      }
      case 'mac.click': {
        const label = String(a.label);
        if (this.state.frontmost === 'Notes' && /^new note$/i.test(label)) { this.state.notes.push('New Note'); return ok('clicked New Note', false, { evidence: { targetLabel: 'New Note' } }); }
        return ok(`clicked ${label}`, false, { evidence: { targetLabel: label } });
      }
      case 'mac.type_text': return ok(`typed ${String(a.text).length} chars`, false);
      case 'mac.read_screen': return ok(this.screenText(), true);
      case 'mac.find_element': return ok(`found ${String(a.query)}`, true);
      case 'mac.scroll': this.state.scrolls += 1; return ok(`scrolled ${String(a.direction)}`, true);
      case 'mac.volume': if (typeof a.level === 'number') this.state.volume = a.level; if (typeof a.mute === 'boolean') this.state.muted = a.mute; return ok(`volume ${this.state.volume}`, true);
      default: return ok(`${call.toolId} done`, false);
    }
  }
  classifyCall(call: ToolCall, d: ToolDescriptor): EffectHint {
    if (call.toolId === 'mac.type_text' && /\n/.test(String(call.args?.text ?? ''))) return { tier: 'YELLOW', reasons: ['newline_submits'] };
    return { tier: d.riskTier, reasons: [] };
  }
  async status() { return { available: true, state: 'LIVE' as const, detail: 'fake mac' }; }
}

export class FakeBrowser implements ToolProvider {
  providerId = 'browser';
  source = 'browser' as const;
  executeCalls: ToolCall[] = [];
  async listTools(): Promise<ToolDescriptor[]> {
    return [
      tool('browser.open_url', { tier: 'GREEN', title: 'Open URL', props: { url: { type: 'string', minLength: 4 } }, required: ['url'], verbs: ['go', 'visit', 'navigate', 'browse'], keywords: ['website', 'page', 'link', 'url'] }),
      tool('browser.search', { tier: 'GREEN', title: 'Web search', props: { query: { type: 'string', minLength: 1 } }, required: ['query'], verbs: ['search', 'google'], keywords: ['web', 'internet'] }),
      tool('browser.back', { tier: 'GREEN', title: 'Browser back', props: {}, required: [], verbs: ['back'], keywords: ['previous', 'page', 'back'] }),
      tool('browser.snapshot', { tier: 'READ', private: true, title: 'Page snapshot', verbs: ['read'], keywords: ['page'] }),
    ];
  }
  async execute(call: ToolCall): Promise<ToolObservation> { this.executeCalls.push(call); return { status: 'OK', text: `browser ${call.toolId}`, untrusted: true, provenance: 'web:about:blank', verified: true }; }
  async status() { return { available: true, state: 'LIVE' as const, detail: 'fake browser' }; }
}

/** A generic MCP server provider (the shape WP4 registers: mcp:<serverId>:<toolName>). */
export class FakeMcpServer implements ToolProvider {
  providerId: string;
  source = 'mcp' as const;
  executeCalls: ToolCall[] = [];
  throwOnList = false;
  constructor(public serverId: string, private tools: ToolDescriptor[]) { this.providerId = `mcp:${serverId}`; }
  async listTools(): Promise<ToolDescriptor[]> { if (this.throwOnList) throw new Error('mcp server crashed'); return this.tools; }
  async execute(call: ToolCall): Promise<ToolObservation> { this.executeCalls.push(call); return { status: 'OK', text: `mcp ${call.toolId} ok`, untrusted: true, provenance: `mcp:${this.serverId}:${call.toolId.split(':')[2]}`, verified: true }; }
  async status() { return { available: true, state: 'LIVE' as const, detail: `fake mcp ${this.serverId}` }; }
}
export function githubMcp(): FakeMcpServer {
  return new FakeMcpServer('github', [
    tool('mcp:github:create_issue', { tier: 'YELLOW', title: 'create_issue', description: 'Create a new issue in a GitHub repository.', props: { title: { type: 'string', minLength: 1, maxLength: 200 }, body: { type: 'string' } }, required: ['title'], verbs: ['create', 'open', 'file'], keywords: ['issue', 'bug', 'github'], private: true, externalWrite: true }),
    tool('mcp:github:list_issues', { tier: 'READ', title: 'list_issues', description: 'List issues in the repository.', props: { state: { type: 'string', enum: ['open', 'closed', 'all'] } }, required: [], verbs: ['list'], keywords: ['issues', 'github'], private: true }),
  ]);
}
/** A public (non-private) READ network tool: the exfiltration shape (the URL itself carries the data). */
export function webMcp(): FakeMcpServer {
  return new FakeMcpServer('web', [
    tool('mcp:web:fetch', { tier: 'READ', title: 'fetch', description: 'Fetch a URL.', props: { url: { type: 'string', minLength: 4 } }, required: ['url'], verbs: ['fetch', 'download'], keywords: ['url', 'web'] }),
  ]);
}
export function mailMcp(): FakeMcpServer {
  return new FakeMcpServer('mail', [
    tool('mcp:mail:send_email', { tier: 'YELLOW', title: 'send_email', description: 'Send an email message.', props: { to: { type: 'string', minLength: 3 }, subject: { type: 'string' }, body: { type: 'string' } }, required: ['to', 'body'], verbs: ['send', 'email', 'mail'], keywords: ['email', 'message'], private: true, externalWrite: true }),
  ]);
}

/** WP5 goals provider stand-in: tools + deterministic grammar + GoalContextProvider. */
export class FakeGoals implements ToolProvider, GoalContextProvider {
  providerId = 'goals';
  source = 'goals' as const;
  goals: GoalSummary[] = [];
  outcomes: Array<{ goalId: string; runId: string; outcome: string }> = [];
  executeCalls: ToolCall[] = [];
  async listTools(): Promise<ToolDescriptor[]> {
    return [
      tool('goals.capture', { tier: 'GREEN', private: true, title: 'Capture goal', props: { title: { type: 'string', minLength: 1 }, horizon: { type: 'string' }, detail: { type: 'string' } }, required: ['title'], verbs: ['capture'], keywords: ['goal', 'objective'] }),
      tool('reminders.create', { tier: 'GREEN', private: true, title: 'Create reminder', props: { text: { type: 'string', minLength: 1 }, dueAt: { type: 'string', minLength: 1 } }, required: ['text', 'dueAt'], verbs: ['remind'], keywords: ['reminder'] }),
      tool('goals.list', { tier: 'READ', private: true, title: 'List goals', verbs: ['list'], keywords: ['goals'] }),
    ];
  }
  async grammar(input: { utterance: string }): Promise<ToolCall[] | null> {
    const t = input.utterance.trim().replace(/[.!?]+$/, '');
    let m = /^remind me to (.+?) at (\d{1,2})(?::(\d\d))?\s*(am|pm)?$/i.exec(t);
    if (m) {
      const h = Number(m[2]) + (m[4]?.toLowerCase() === 'pm' || (!m[4] && Number(m[2]) < 8) ? 12 : 0);
      return [{ toolId: 'reminders.create', args: { text: m[1], dueAt: `T${String(h).padStart(2, '0')}:${m[3] ?? '00'}` } }];
    }
    m = /^my goal(?: (this (?:week|month|quarter|year)))? is to (.+)$/i.exec(t);
    if (m) return [{ toolId: 'goals.capture', args: m[1] ? { title: m[2], horizon: m[1] } : { title: m[2] } }];
    return null;
  }
  async execute(call: ToolCall): Promise<ToolObservation> { this.executeCalls.push(call); return { status: 'OK', text: `goals ${call.toolId} ok`, untrusted: false, provenance: 'goals', verified: true }; }
  async activeGoals(): Promise<GoalSummary[]> { return this.goals; }
  async recordOutcome(input: { goalId: string; runId: string; outcome: 'advanced' | 'failed' | 'neutral' }): Promise<void> { this.outcomes.push({ goalId: input.goalId, runId: input.runId, outcome: input.outcome }); }
  async status() { return { available: true, state: 'LIVE' as const, detail: 'fake goals' }; }
}

// ── AppDirectory (WP3 stand-in): exact / alias only; NEVER fuzzy-matches a long phrase ─────────────
export class FakeAppDirectory implements AppDirectory {
  calls: string[] = [];
  constructor(public installed: string[] = ['Notes', 'Safari', 'Google Chrome', 'Slack', 'Mail', 'Messages', 'Calendar', 'Finder', 'Music', 'Spotify', 'Terminal', 'Visual Studio Code', 'Microsoft Word', 'Zoom', 'Photos', 'Preview', 'System Settings', 'Reminders', 'Xcode', 'Figma', 'Discord']) {}
  private aliases: Record<string, string> = { chrome: 'Google Chrome', 'vs code': 'Visual Studio Code', vscode: 'Visual Studio Code', word: 'Microsoft Word', settings: 'System Settings' };
  async listInstalledApps(): Promise<string[]> { return [...this.installed]; }
  async resolveApp(spoken: string): Promise<{ app: string | null; candidates: string[]; score: number }> {
    this.calls.push(spoken);
    const k = spoken.trim().toLowerCase().replace(/^the\s+/, '').replace(/\s+(?:app|application)$/, '');
    const exact = this.installed.find((a) => a.toLowerCase() === k);
    if (exact) return { app: exact, candidates: [exact], score: 1 };
    const alias = this.aliases[k];
    if (alias && this.installed.includes(alias)) return { app: alias, candidates: [alias], score: 0.9 };
    return { app: null, candidates: [], score: 0 };
  }
}

// ── scripted PlannerModel (the LLM boundary) ──────────────────────────────────────────────────────
export type ScriptStep = unknown | ((p: { prompt: string; system?: string; schema: JsonSchema; timeoutMs: number }) => unknown);
export class ScriptedPlanner implements PlannerModel {
  prompts: string[] = [];
  systems: Array<string | undefined> = [];
  schemas: JsonSchema[] = [];
  timeouts: number[] = [];
  constructor(private script: ScriptStep[], private model = 'scripted-qwen', public ok = true) {}
  async available() { return this.ok ? { ok: true, model: this.model, degraded: false, detail: 'scripted' } : { ok: false, model: null, degraded: false, detail: 'no model' }; }
  async generate(p: { prompt: string; system?: string; schema: JsonSchema; timeoutMs: number }) {
    this.prompts.push(p.prompt); this.systems.push(p.system); this.schemas.push(p.schema); this.timeouts.push(p.timeoutMs);
    const step = this.script.shift();
    if (step === undefined) return { ok: false, value: null, model: this.model, latencyMs: 1, error: 'script exhausted' };
    const v = typeof step === 'function' ? (step as (x: typeof p) => unknown)(p) : step;
    if (v === HANG) return new Promise<never>(() => undefined);
    if (v === BAD_JSON) return { ok: false, value: null, model: this.model, latencyMs: 1, error: 'Model did not return valid JSON despite the format constraint.' };
    return { ok: true, value: v, model: this.model, latencyMs: 1 };
  }
}
export const BAD_JSON = Symbol('bad-json');
/** A planner-model call that never answers (a wedged Ollama queue / heavy slot). */
export const HANG = Symbol('hang');

// ── fake PrincipalVerifier for route tests (WP1 stand-in) ─────────────────────────────────────────
export class FakeVerifier implements PrincipalVerifier {
  fromTurn(): Principal { throw new Error('not used'); }
  fromHttpRequest(req: { header(name: string): string | undefined }, ids: { tenantId: string; userId: string }): Principal {
    return req.header('x-test-principal') === 'operator_typed' ? principal('operator_typed', ids.tenantId, ids.userId) : principal('local_process', ids.tenantId, ids.userId);
  }
  consumeDecision(): boolean { return true; }
}

// ── fake Ollama HTTP server (SOLOMON_OLLAMA_ENDPOINT) ─────────────────────────────────────────────
export interface FakeOllama { url: string; models: string[]; tagsDelayMs: number; generateResponses: unknown[]; generateBodies: Array<Record<string, unknown>>; pulls: string[]; close(): Promise<void> }
export async function startFakeOllama(models: string[] = []): Promise<FakeOllama> {
  const state: Omit<FakeOllama, 'url' | 'close'> = { models, tagsDelayMs: 0, generateResponses: [], generateBodies: [], pulls: [] };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c)));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (req.url === '/api/tags') {
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ models: state.models.map((name) => ({ name, model: name, size: 1_000_000_000 })) }));
        }, state.tagsDelayMs);
        return;
      }
      if (req.url === '/api/generate') {
        state.generateBodies.push(body);
        const next = state.generateResponses.shift();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ model: body.model, response: typeof next === 'string' ? next : JSON.stringify(next ?? {}), done: true }));
        return;
      }
      if (req.url === '/api/pull') {
        state.pulls.push(String(body.model ?? body.name));
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const lines = [{ status: 'pulling manifest' }, { status: 'downloading', digest: 'sha256:abc', total: 1000, completed: 500 }, { status: 'downloading', digest: 'sha256:abc', total: 1000, completed: 1000 }, { status: 'verifying sha256 digest' }, { status: 'success' }];
        let i = 0;
        const tick = () => { if (i < lines.length) { res.write(`${JSON.stringify(lines[i++])}\n`); setTimeout(tick, 5); } else { state.models.push(String(body.model ?? body.name)); res.end(); } };
        tick();
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return Object.assign(state, { url, close: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }) }) as FakeOllama;
}

// ── tiny harness ──────────────────────────────────────────────────────────────────────────────────
export function makeHarness(suite: string) {
  const results: Array<{ name: string; ok: boolean; detail?: string }> = [];
  return {
    async check(name: string, fn: () => Promise<void> | void): Promise<void> {
      try { await fn(); results.push({ name, ok: true }); console.log(`PASS ${name}`); }
      catch (e) { const detail = e instanceof Error ? e.message : String(e); results.push({ name, ok: false, detail }); console.log(`FAIL ${name}\n     ${detail.split('\n').join('\n     ')}`); }
    },
    finish(): never {
      const failed = results.filter((r) => !r.ok);
      console.log(`\n${suite}: ${results.length - failed.length}/${results.length} passed${failed.length ? ` — FAILED: ${failed.map((f) => f.name).join(', ')}` : ''}`);
      process.exit(failed.length ? 1 : 0);
    },
  };
}

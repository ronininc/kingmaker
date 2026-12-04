#!/usr/bin/env tsx
/**
 * CONTROL-TURN INTEGRATION (WP5)
 *
 * Drives the REAL POST /api/conversation/turn handler (conversationRouter mounted in-process on an
 * ephemeral loopback port) with SOLOMON_CS_ENFORCE=1 and fakes registered in the control-surface
 * registry for the siblings this package builds against: a fake PrincipalVerifier (WP1), a fake
 * ActionBroker (WP1) and a fake AgentLoop (WP2). The WP5 interceptor itself is the real one,
 * registered through registerTurnIntegration().
 *
 *   T1  'Solomon, stand down' from an UNVERIFIED voice disarms and speaks the stand-down line;
 *       re-arming needs an authorizing principal.
 *   T2  A pending broker proposal + the owner's 'yes, go ahead' resolves it exactly once, and the
 *       legacy governed conversation service is never entered.
 *   T3  The same yes from an unverified voice → NEEDS_OWNER, nothing executed, still pending.
 *   T4  (failing-first) An unverified AFFIRM with no broker proposal but a LEGACY pending intent →
 *       owner_required, the intent untouched, nothing executed. Before WP5 it EXECUTED. T4b: the
 *       legacy-only affirmative "okay" (not a yes in the one reply grammar) is refused too.
 *   T5  (failing-first) Production resume refuses an unverified principal and leaves the armed
 *       token untouched; an authorizing principal still resumes it.
 *   T6  A claimed imperative goes to agent.runTurn with the turn's principal; the reply is
 *       answerSource route-engine with a verbatim contract, and dispatchExecuted mirrors what
 *       actually executed (false for a proposal, true for an executed step).
 *   T7  With NO control-surface services registered and enforcement off, the legacy path is
 *       byte-for-byte unchanged (normalized against a golden recorded from the pre-WP5 base) and
 *       the legacy "yes" still executes.
 *   T8  Unverified 'show me my CRM pipeline' → the owner-required line; unverified "what's the
 *       capital of France" → answered on the question lane with NO palace recall and no filing.
 *   T9  An unverified voice's unhandled request hears the honest capability-gap line but never
 *       feeds the capability-acquisition loop; the owner's does.
 *   T10 (failing-first, R9) A goal QUESTION ("what are my goals") reaches agent.runTurn although the
 *       agent's task detector — like WP2's — never claims a question; the owner hears the goals
 *       provider's own answer, not "Done — I used List goals."; an unverified voice, a third-party
 *       provider and an untrusted observation are never voiced; and for a principal that cannot
 *       authorize, whether a bare "how am I doing on <ref>" is routed never depends on the goal store.
 *
 * Hermetic: outbound fetch is stubbed (only the in-process loopback server is reachable), NIM off.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/control-turn-integration/run.ts
 * Re-record the T7 golden ONLY from the pre-WP5 base: WP5_RECORD_T7_GOLDEN=1 <same command>.
 */
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-cti-')), 'data');
process.env.SOLOMON_NIM_ENABLED = '0';
process.env.SOLOMON_CS_ENFORCE = '1';
const realFetch = globalThis.fetch;
let serverPort = 0;
const refused: string[] = [];
globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
  const target = String(url instanceof Request ? url.url : url);
  if (serverPort && target.startsWith(`http://127.0.0.1:${serverPort}/`)) return realFetch(url as string, init);
  refused.push(target);
  throw new Error('offline control-turn-integration test');
}) as typeof fetch;

const here = typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));
const GOLDEN_PATH = join(here, 'fixtures', 't7-legacy-golden.json');

type Check = { name: string; ok: boolean; detail: string };
const results: Check[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const STAND_DOWN_LINE = 'Standing down. Device control is off and nothing pending will run.';
const HEARD_YES_LINE = "I heard a yes, but I couldn't verify it was your voice, so I didn't do anything. Say it again, or press Confirm on the screen.";
const OWNER_ROUTE_LINE = "I can only do that for my owner's verified voice. Type it, or enroll your voice in Settings.";
const CONTROL_FAILURE_LINE = "Something went wrong in device control, so I stopped. Nothing further was run — check the activity panel for anything that already had.";
const NEEDS_OWNER_LINE = "I can only do that for my owner's verified voice. Say it again, or type it.";
const OWNER_ONLY_TYPED_LINE = "Only the owner can confirm or run that. Use Confirm at Solomon's console.";

/** Normalize a turn response for byte-for-byte comparison: ids, timestamps, hashes, durations. */
function normalize(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((v) => normalize(v, key));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) out[k] = normalize((value as Record<string, unknown>)[k], k);
    return out;
  }
  if (typeof value === 'number' && /(?:ms|Ms|latency|Latency|sequence|Sequence|elapsed|duration|Duration)$/.test(key)) return 0;
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return '<ts>';
    if (/(?:^|[^a-z])(?:id|Id|Hash|hash)$/.test(key)) return '<id>';
    return value
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<ts>')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
      // <prefix>_<8-char base36 ms timestamp>_<base36 random>: both parts can be all letters
      // (e.g. observation_munfhlpt_iystep), so the digit rule below would miss it intermittently.
      .replace(/\b[a-z]+(?:_[a-z]+)*_[0-9a-z]{8}_[0-9a-z]{6,}\b/g, '<id>')
      .replace(/[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+/g, (m) => (/\d/.test(m) ? '<id>' : m))
      .replace(/\b[0-9a-f]{16,}\b/gi, '<hex>');
  }
  return value;
}

async function main(): Promise<void> {
  const express = (await import('../../server/node_modules/express/index.js')).default as unknown as typeof import('express');
  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { initCommandRuntimeStorage } = await import('../../server/src/storage/evidence-runtime.js');
  const { initDigitalTwinStorage } = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const { initWorkspaceStreamStorage } = await import('../../server/src/live_workspace/workspace-stream.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { conversationRouter } = await import('../../server/src/routes/conversation.js');
  const { __resetGovernedConversationState } = await import('../../server/src/runtime/governed-conversation-service.js');
  const pendingIntent = await import('../../server/src/runtime/pending-intent.js');
  const pendingProduction = await import('../../server/src/runtime/pending-production.js');
  const turnFeed = await import('../../server/src/runtime/turn-feed.js');
  const cs = await import('../../server/src/runtime/control-surface/contracts.js');
  type Principal = import('../../server/src/runtime/control-surface/contracts.js').Principal;
  type ActionProposal = import('../../server/src/runtime/control-surface/contracts.js').ActionProposal;
  type ContinuationResult = import('../../server/src/runtime/control-surface/contracts.js').ContinuationResult;
  type AgentTurnInput = import('../../server/src/runtime/control-surface/contracts.js').AgentTurnInput;
  type AgentTurnResult = import('../../server/src/runtime/control-surface/contracts.js').AgentTurnResult;

  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  createTenant('primary', 'Control turn integration tenant');

  // The WP5 integration (interceptor). Absent on the pre-WP5 base: the checks that need it then fail.
  let registerTurnIntegration: (() => void) | null = null;
  try {
    registerTurnIntegration = (await import('../../server/src/runtime/control-surface/integration/register.js')).registerTurnIntegration;
  } catch (error) {
    console.log(`NOTE: integration/register.js not importable (${(error as Error).message.split('\n')[0]}) — pre-WP5 base`);
  }

  // ── Fakes at the sibling boundary ─────────────────────────────────────────────────────────────
  const verifierCalls: Array<{ mode: string; rawUserText: string }> = [];
  const principalFor = (kind: string, tenantId: string, userId: string): Principal => ({
    kind: (kind || 'none') as Principal['kind'], tenantId, userId,
    enforced: process.env.SOLOMON_CS_ENFORCE === '1',
    decisionId: kind === 'owner_voice' ? `dec_${Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 32)}` : null,
    utteranceId: null, transcriptSha256: null,
    similarity: kind === 'owner_voice' ? 0.8 : kind === 'unverified_voice' ? 0.2 : null,
    speechMs: kind.endsWith('voice') ? 1200 : null, capturedDuringNarration: false,
    reason: kind === 'owner_voice' ? 'owner_match' : kind === 'unverified_voice' ? 'owner_mismatch' : kind === 'operator_typed' ? 'desktop_nonce' : 'no_attestation',
    verifiedAt: new Date().toISOString(),
  });
  const fakeVerifier = {
    fromTurn(input: { req: { header(name: string): string | undefined }; tenantId: string; userId: string; mode: 'voice' | 'text'; rawUserText: string }): Principal {
      verifierCalls.push({ mode: input.mode, rawUserText: input.rawUserText });
      return principalFor(String(input.req.header('x-test-principal') ?? 'none'), input.tenantId, input.userId);
    },
    fromHttpRequest(req: { header(name: string): string | undefined }, ids: { tenantId: string; userId: string }): Principal {
      return principalFor(String(req.header('x-test-principal') ?? 'none'), ids.tenantId, ids.userId);
    },
    consumeDecision: () => true,
  };

  const broker = {
    armed: new Map<string, boolean>(),
    proposals: [] as ActionProposal[],
    continuationRuns: 0,
    resolveCalls: 0,
    setArmedCalls: [] as Array<{ armed: boolean; kind: string }>,
    continuation: null as ((p: ActionProposal) => Promise<ContinuationResult>) | null,
    isArmed(tenantId: string) { return this.armed.get(tenantId) ?? true; },
    setArmed(input: { tenantId: string; armed: boolean; principal: Principal; reason: string }) {
      this.setArmedCalls.push({ armed: input.armed, kind: input.principal.kind });
      if (!input.armed) {
        this.armed.set(input.tenantId, false);
        for (const p of this.proposals) if (p.status === 'PENDING' && p.tenantId === input.tenantId) p.status = 'CANCELLED';
        return { ok: true, spoken: STAND_DOWN_LINE };
      }
      if (!cs.canAuthorize(input.principal)) return { ok: false, spoken: NEEDS_OWNER_LINE };
      this.armed.set(input.tenantId, true);
      return { ok: true, spoken: 'Device control is armed again.' };
    },
    pending(tenantId: string, userId?: string) {
      return this.proposals.filter((p) => p.status === 'PENDING' && p.tenantId === tenantId && (!userId || p.userId === userId));
    },
    async resolveReply(input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; principal: Principal }) {
      this.resolveCalls += 1;
      const reply = cs.parseReply(input.utterance);
      if (reply.kind === 'NOT_A_REPLY') return { outcome: 'NOT_A_REPLY' as const, spoken: '' };
      const target = this.pending(input.tenantId, input.userId).slice(-1)[0];
      if (!target) return { outcome: 'NO_PENDING' as const, spoken: '' };
      if (reply.kind === 'NEGATE') { target.status = 'CANCELLED'; return { outcome: 'CANCELLED' as const, proposal: target, spoken: 'Cancelled. Nothing was changed.' }; }
      if (!cs.canAuthorize(input.principal)) {
        return { outcome: 'NEEDS_OWNER' as const, proposal: target, spoken: "I heard a yes, but I couldn't verify it was your voice, so I didn't do it. Say it again, or press Confirm on the screen." };
      }
      target.status = 'CONFIRMED';
      this.continuationRuns += 1;
      const continuation = this.continuation ? await this.continuation(target) : { spoken: 'Done.', status: 'EXECUTED' as const, verified: true };
      target.status = continuation.status === 'EXECUTED' ? 'EXECUTED' : 'FAILED';
      return { outcome: 'CONFIRMED' as const, proposal: target, spoken: continuation.spoken, continuation };
    },
    async propose() { throw new Error('fake broker: propose not used in this suite'); },
    async confirmById() { throw new Error('fake broker: confirmById not used'); },
    async cancel() { return false; },
    consumeApproval() { return { ok: false, reason: 'fake' }; },
    async markOutcome() { /* no-op */ },
    registerContinuation() { /* no-op */ },
  };
  const makeProposal = (conversationId: string): ActionProposal => ({
    proposalId: `prop_${conversationId}`, tenantId: 'primary', userId: 'owner-account', conversationId, origin: 'agent', runId: `run_${conversationId}`,
    toolCall: { toolId: 'mac.click', args: { label: 'New Note', app: 'Notes' } }, argsHash: 'x', riskTier: 'YELLOW', actionClass: 'mac.click',
    summary: 'click New Note in Notes', challenge: null, requester: principalFor('owner_voice', 'primary', 'owner-account'), plannerSource: 'grammar',
    untrustedInputsUsed: false, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), status: 'PENDING',
  });

  const agent = {
    claimsCalls: [] as Array<{ utterance: string; regexRoute?: string | null }>,
    runs: [] as AgentTurnInput[],
    next: null as AgentTurnResult | null,
    async claims(input: { tenantId: string; utterance: string; regexRoute?: string | null }) {
      this.claimsCalls.push({ utterance: input.utterance, regexRoute: input.regexRoute });
      return /^(?:open|launch)\b/i.test(input.utterance.trim()) ? { claimed: true, reason: 'fake grammar hit' } : { claimed: false, reason: 'fake: not an imperative' };
    },
    async runTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
      this.runs.push(input);
      if (this.next) return this.next;
      return { status: 'NO_TOOL', spoken: 'none', runId: 'run_none', steps: [], plannerSource: 'none', plannerModel: null, verified: false };
    },
  };

  function registerFakes(): void {
    cs.resetControlSurfaceForTests();
    cs.registerControlService(cs.CS_KEYS.principal, fakeVerifier);
    cs.registerControlService(cs.CS_KEYS.broker, broker);
    cs.registerControlService(cs.CS_KEYS.agent, agent);
    if (registerTurnIntegration) registerTurnIntegration();
  }

  // ── In-process server ───────────────────────────────────────────────────────────────────────────
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use((req: any, res: any, next: () => void) => {
    const session = { account: { id: 'owner-account', defaultTenantId: 'primary', role: 'ROOT', accountStatus: 'ACTIVE' }, sessionToken: 'test-session' };
    res.locals.authSession = session;
    req.solomonAuthSession = session;
    next();
  });
  app.use('/api/conversation', conversationRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  serverPort = (server.address() as AddressInfo).port;

  async function turn(body: Record<string, unknown>, principal: string): Promise<any> {
    const response = await realFetch(`http://127.0.0.1:${serverPort}/api/conversation/turn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-principal': principal },
      body: JSON.stringify(body),
    });
    const json = await response.json() as { ok: boolean; data?: any; error?: string };
    if (!json.ok) throw new Error(`turn failed: ${response.status} ${json.error ?? ''}`);
    return json.data;
  }
  const serviceEntered = (conversationId: string): boolean =>
    turnFeed.recentTurnEventsForTenant(conversationId, 'primary').some((e: any) => e.phase === 'heard' || e.engine === 'conductor');

  const runCheck = async (label: string, fn: () => Promise<void>): Promise<void> => {
    try { await fn(); } catch (error) { check(`${label} (threw)`, false, (error as Error).message.split('\n')[0]); }
  };

  // ── T1 ──────────────────────────────────────────────────────────────────────────────────────────
  await runCheck('T1', async () => {
    registerFakes();
    const data = await turn({ userText: 'Solomon, stand down', mode: 'voice', conversationId: 'conv-t1' }, 'unverified_voice');
    check('T1a an unverified voice can stand Solomon down', broker.isArmed('primary') === false && broker.setArmedCalls.some((c) => !c.armed && c.kind === 'unverified_voice'),
      JSON.stringify(broker.setArmedCalls));
    check('T1b the stand-down line is spoken', data.spokenResponse === STAND_DOWN_LINE && data.solomonResponse === STAND_DOWN_LINE, String(data.spokenResponse));
    check('T1c it is a control turn (kind arming)', data.workflowRoute === 'control' && data.controlSurface?.kind === 'arming', `${data.workflowRoute}/${data.controlSurface?.kind}`);
    check('T1d the legacy service was not entered', !serviceEntered('conv-t1'));
    // A failed disarm must never be announced as "Standing down": the broker returning ok:false with no
    // spoken line, or ok:true while control is observably still armed, both speak the honest failure line.
    const realSetArmed = broker.setArmed;
    try {
      broker.armed.set('primary', true);
      broker.setArmed = function (this: typeof broker, input: { tenantId: string; armed: boolean; principal: Principal; reason: string }) {
        this.setArmedCalls.push({ armed: input.armed, kind: input.principal.kind });
        return { ok: false, spoken: '' };
      } as typeof broker.setArmed;
      const failed = await turn({ userText: 'Solomon, stand down', mode: 'voice', conversationId: 'conv-t1-fail' }, 'unverified_voice');
      check('T1g a failed disarm (ok:false, no line) is never spoken as "Standing down"',
        failed.spokenResponse === CONTROL_FAILURE_LINE && failed.spokenResponse !== STAND_DOWN_LINE && failed.controlSurface?.status === 'DISARM_FAILED' && failed.controlSurface?.verified === false && failed.dispatchExecuted !== true,
        `${failed.spokenResponse} / ${failed.controlSurface?.status}`);
      broker.setArmed = function (this: typeof broker, input: { tenantId: string; armed: boolean; principal: Principal; reason: string }) {
        this.setArmedCalls.push({ armed: input.armed, kind: input.principal.kind });
        return { ok: true, spoken: STAND_DOWN_LINE };
      } as typeof broker.setArmed;
      const lied = await turn({ userText: 'Solomon, stand down', mode: 'voice', conversationId: 'conv-t1-fail2' }, 'unverified_voice');
      check('T1h a broker claiming ok while control is still armed is not believed',
        lied.spokenResponse === CONTROL_FAILURE_LINE && lied.controlSurface?.status === 'DISARM_FAILED' && lied.controlSurface?.verified === false,
        `${lied.spokenResponse} / ${lied.controlSurface?.status}`);
      // ...and it is never reported as executed either: the turn feed must not say 'executed' for a
      // stand-down that observably did not take effect.
      check('T1i an unverified stand-down (ok:true, still armed) reports dispatchExecuted false',
        lied.dispatchExecuted === false && lied.controlSurface?.executed !== true,
        `dispatchExecuted=${String(lied.dispatchExecuted)} executed=${String(lied.controlSurface?.executed)}`);
    } finally {
      broker.setArmed = realSetArmed;
      broker.setArmed({ tenantId: 'primary', armed: false, principal: principalFor('unverified_voice', 'primary', 'owner-account'), reason: 'test_restore' });
    }
    const rearm = await turn({ userText: 'Solomon, arm yourself', mode: 'voice', conversationId: 'conv-t1' }, 'unverified_voice');
    check('T1e an unverified voice cannot re-arm', broker.isArmed('primary') === false && rearm.controlSurface?.kind === 'owner_required' && rearm.spokenResponse === NEEDS_OWNER_LINE, String(rearm.spokenResponse));
    const owner = await turn({ userText: 'arm device control', mode: 'voice', conversationId: 'conv-t1' }, 'owner_voice');
    check('T1f the owner can re-arm', broker.isArmed('primary') === true && owner.controlSurface?.kind === 'arming', String(owner.spokenResponse));
  });

  // ── T2 ──────────────────────────────────────────────────────────────────────────────────────────
  await runCheck('T2', async () => {
    registerFakes();
    broker.proposals = [makeProposal('conv-t2')];
    broker.continuationRuns = 0; broker.resolveCalls = 0;
    broker.continuation = async () => ({ spoken: 'Clicked New Note in Notes.', status: 'EXECUTED', verified: true });
    const data = await turn({ userText: 'yes, go ahead', mode: 'voice', conversationId: 'conv-t2' }, 'owner_voice');
    check('T2a the owner yes resolves the proposal exactly once', broker.resolveCalls === 1 && broker.continuationRuns === 1 && broker.proposals[0].status === 'EXECUTED',
      `resolve=${broker.resolveCalls} runs=${broker.continuationRuns} status=${broker.proposals[0].status}`);
    check('T2b the reply reports the real execution', data.dispatchExecuted === true && data.controlSurface?.kind === 'reply' && data.spokenResponse === 'Clicked New Note in Notes.', `${data.dispatchExecuted}/${data.spokenResponse}`);
    check('T2c runGovernedConversationTurn was not called', !serviceEntered('conv-t2'));
    const again = await turn({ userText: 'yes, go ahead', mode: 'voice', conversationId: 'conv-t2' }, 'owner_voice');
    check('T2d a second yes does not run it again', broker.continuationRuns === 1 && again.dispatchExecuted !== true, `runs=${broker.continuationRuns}`);
  });

  // ── T3 ──────────────────────────────────────────────────────────────────────────────────────────
  await runCheck('T3', async () => {
    registerFakes();
    broker.proposals = [makeProposal('conv-t3')];
    broker.continuationRuns = 0; broker.resolveCalls = 0;
    const data = await turn({ userText: 'yes, go ahead', mode: 'voice', conversationId: 'conv-t3' }, 'unverified_voice');
    check('T3a an unverified yes is NEEDS_OWNER', data.controlSurface?.status === 'NEEDS_OWNER', String(data.controlSurface?.status));
    check('T3b nothing executed and the proposal is still pending', broker.continuationRuns === 0 && broker.proposals[0].status === 'PENDING' && data.dispatchExecuted === false,
      `runs=${broker.continuationRuns} status=${broker.proposals[0].status}`);
    check('T3c the legacy service was not entered', !serviceEntered('conv-t3'));
  });

  // ── T4 (failing-first) ─────────────────────────────────────────────────────────────────────────
  await runCheck('T4', async () => {
    registerFakes();
    broker.proposals = [];
    pendingIntent.__resetPendingIntents();
    const intent = { route: 'crm' as const, transcript: "add a lead for Vito's Pizza with phone 555 0134", proposalSpoken: "I will add Vito's Pizza as a lead. Say go ahead to write it." };
    pendingIntent.rememberIntent('conv-t4', intent);
    // 'go ahead' is an AFFIRM in the one reply grammar AND a yes to the legacy pending-intent grammar.
    const data = await turn({ userText: 'go ahead', mode: 'voice', conversationId: 'conv-t4' }, 'unverified_voice');
    check('T4a unverified AFFIRM with a legacy pending intent → owner_required line', data.spokenResponse === HEARD_YES_LINE, String(data.spokenResponse).slice(0, 140));
    check('T4b nothing executed', data.dispatchExecuted !== true, String(data.dispatchExecuted));
    check('T4c the legacy intent is untouched', pendingIntent.hasPendingIntent('conv-t4') && pendingIntent.peekPendingIntent('conv-t4')?.transcript === intent.transcript);
    // "okay" is a yes to the LEGACY pending-intent grammar but not to the one reply grammar.
    pendingIntent.rememberIntent('conv-t4b', intent);
    const okay = await turn({ userText: 'okay', mode: 'voice', conversationId: 'conv-t4b' }, 'unverified_voice');
    check('T4d an unverified legacy "okay" does not execute the intent', okay.dispatchExecuted !== true && pendingIntent.hasPendingIntent('conv-t4b'),
      `${okay.dispatchExecuted}/${String(okay.spokenResponse).slice(0, 100)}`);
    pendingIntent.rememberIntent('conv-t4c', intent);
    const yesGoAhead = await turn({ userText: 'yes, go ahead', mode: 'voice', conversationId: 'conv-t4c' }, 'unverified_voice');
    check('T4e an unverified "yes, go ahead" is refused with the owner line and executes nothing',
      yesGoAhead.spokenResponse === HEARD_YES_LINE && yesGoAhead.dispatchExecuted !== true && pendingIntent.hasPendingIntent('conv-t4c'), String(yesGoAhead.spokenResponse).slice(0, 100));
  });

  // ── T5 (failing-first) ─────────────────────────────────────────────────────────────────────────
  await runCheck('T5', async () => {
    registerFakes();
    broker.proposals = [];
    pendingProduction.__resetPendingProductions();
    pendingProduction.armPendingProduction('primary', 'conv-t5', { route: 'fabrication', transcript: 'fabricate an aluminum enclosure for the sensor board' });
    // "sure, go ahead" resumes a production (pending-production grammar) but is NOT an AFFIRM in the
    // one reply grammar, so the interceptor passes it through: the resume block itself must refuse.
    const data = await turn({ userText: 'sure, go ahead', mode: 'voice', conversationId: 'conv-t5' }, 'unverified_voice');
    const token = pendingProduction.__peekPendingProduction('primary', 'conv-t5');
    check('T5a the resume refuses an unverified principal', /verified voice|couldn't verify/i.test(String(data.spokenResponse)) && data.dispatchExecuted !== true, String(data.spokenResponse).slice(0, 140));
    check('T5b the armed token is untouched', token?.state === 'ARMED' && token.attempts === 0, JSON.stringify(token));
    // A local program typing "sure, go ahead" (enforced, cannot authorize) is refused with the typed line.
    const script = await turn({ userText: 'sure, go ahead', mode: 'text', conversationId: 'conv-t5' }, 'local_process');
    const stillArmed = pendingProduction.__peekPendingProduction('primary', 'conv-t5');
    check('T5d a local process cannot resume it either (typed owner-only line)', script.spokenResponse === OWNER_ONLY_TYPED_LINE && stillArmed?.state === 'ARMED' && stillArmed.attempts === 0,
      `${String(script.spokenResponse).slice(0, 90)} / ${JSON.stringify(stillArmed)}`);
    const typed = await turn({ userText: 'sure, go ahead', mode: 'text', conversationId: 'conv-t5' }, 'operator_typed');
    const after = pendingProduction.__peekPendingProduction('primary', 'conv-t5');
    check('T5c an authorizing principal still resumes it', after === null || after.attempts >= 1, `${JSON.stringify(after)} / ${String(typed.spokenResponse).slice(0, 80)}`);
  });

  // ── T6 ──────────────────────────────────────────────────────────────────────────────────────────
  await runCheck('T6', async () => {
    registerFakes();
    broker.proposals = [];
    agent.runs = [];
    const spoken = 'I can open Notes. Say "yes, go ahead" to confirm, or "cancel".';
    agent.next = {
      status: 'AWAITING_CONFIRMATION', spoken, runId: 'run_t6',
      steps: [{ call: { toolId: 'mac.open_app', args: { app: 'Notes' } }, tier: 'GREEN', proposalId: 'prop_t6' }],
      proposal: { ...makeProposal('conv-t6'), proposalId: 'prop_t6', riskTier: 'GREEN' },
      plannerSource: 'grammar', plannerModel: null, verified: false,
    };
    const data = await turn({ userText: 'open Notes', mode: 'voice', conversationId: 'conv-t6' }, 'owner_voice');
    check('T6a agent.runTurn received the turn principal', agent.runs.length === 1 && agent.runs[0].principal.kind === 'owner_voice' && agent.runs[0].mode === 'voice' && agent.runs[0].conversationId === 'conv-t6',
      JSON.stringify(agent.runs.map((r) => [r.principal.kind, r.mode, r.conversationId, r.regexRoute])));
    check('T6b the regex route was handed to claims', agent.claimsCalls.some((c) => c.utterance === 'open Notes' && typeof c.regexRoute === 'string'));
    check('T6c answerSource route-engine', data.answerSource === 'route-engine', String(data.answerSource));
    check('T6d a verbatim answer contract carries the agent line', data.answerContract?.mode === 'verbatim' && data.answerContract?.simpleLine === spoken && data.spokenResponse === spoken,
      JSON.stringify(data.answerContract).slice(0, 160));
    check('T6e dispatchExecuted is false when nothing executed', data.dispatchExecuted === false && data.groundedResponsePacket === null);
    check('T6f controlSurface carries status, run, proposal and planner', data.controlSurface?.kind === 'agent' && data.controlSurface?.status === 'AWAITING_CONFIRMATION'
      && data.controlSurface?.runId === 'run_t6' && data.controlSurface?.proposalId === 'prop_t6' && data.controlSurface?.plannerSource === 'grammar',
      JSON.stringify(data.controlSurface));
    agent.next = {
      status: 'COMPLETED', spoken: 'Opened Notes.', runId: 'run_t6b',
      steps: [{ call: { toolId: 'mac.open_app', args: { app: 'Notes' } }, tier: 'GREEN', approvalId: 'appr_1', observation: { status: 'OK', text: 'Notes is frontmost', untrusted: true, provenance: 'ax:Notes', verified: true } }],
      plannerSource: 'grammar', plannerModel: null, verified: true,
    };
    const done = await turn({ userText: 'open Notes', mode: 'voice', conversationId: 'conv-t6' }, 'owner_voice');
    check('T6g an executed, verified step reports dispatchExecuted true', done.dispatchExecuted === true && done.controlSurface?.verified === true, `${done.dispatchExecuted}/${done.controlSurface?.verified}`);
    // The verifier sees the RAW body.userText (the attestation is bound to it), the agent the corrected one.
    const callsBefore = verifierCalls.length;
    agent.runs = [];
    await turn({ userText: 'open the life feed', mode: 'voice', conversationId: 'conv-t6-raw' }, 'owner_voice');
    check('T6i the verifier hashes the RAW transcript; the agent gets the corrected text',
      verifierCalls[callsBefore]?.rawUserText === 'open the life feed' && agent.runs[0]?.utterance === 'open the live feed',
      `${verifierCalls[callsBefore]?.rawUserText} / ${agent.runs[0]?.utterance}`);
    const notClaimed = await turn({ userText: 'What is 17 plus 25?', mode: 'text', conversationId: 'conv-t6-q' }, 'operator_typed');
    check('T6h an unclaimed utterance still takes the legacy path', notClaimed.workflowRoute === 'question' && /42/.test(String(notClaimed.solomonResponse)), `${notClaimed.workflowRoute}`);
  });

  // ── T7 ──────────────────────────────────────────────────────────────────────────────────────────
  await runCheck('T7', async () => {
    cs.resetControlSurfaceForTests();
    const savedEnforce = process.env.SOLOMON_CS_ENFORCE;
    delete process.env.SOLOMON_CS_ENFORCE;
    try {
      __resetGovernedConversationState();
      const cases = [
        { userText: 'What is 17 plus 25?', mode: 'text', conversationId: 'conv-t7-a', requestId: 'req-t7-a' },
        { userText: 'What is 17 plus 25?', mode: 'voice', conversationId: 'conv-t7-b', requestId: 'req-t7-b' },
      ];
      const normalized: unknown[] = [];
      for (const body of cases) normalized.push(normalize(await turn(body, 'none')));
      const serialized = JSON.stringify(normalized, null, 1);
      if (process.env.WP5_RECORD_T7_GOLDEN === '1') {
        writeFileSync(GOLDEN_PATH, serialized + '\n');
        console.log(`RECORDED T7 golden → ${GOLDEN_PATH} (${serialized.length} bytes)`);
      }
      const golden = existsSync(GOLDEN_PATH) ? readFileSync(GOLDEN_PATH, 'utf8').trim() : null;
      check('T7a legacy turns with no services are byte-for-byte the pre-WP5 output', golden !== null && golden === serialized.trim(),
        golden === null ? 'golden missing' : golden === serialized.trim() ? `${serialized.length} bytes identical` : firstDiff(golden, serialized.trim()));
      check('T7b no control-surface payload on a legacy turn', normalized.every((n) => !(n as Record<string, unknown>).controlSurface));
      pendingIntent.__resetPendingIntents();
      pendingIntent.rememberIntent('conv-t7-c', { route: 'crm', transcript: "add a lead for Vito's Pizza with phone 555 0134", proposalSpoken: 'x' });
      const legacyYes = await turn({ userText: 'go ahead', mode: 'voice', conversationId: 'conv-t7-c' }, 'none');
      check('T7c with enforcement off, the legacy yes still executes', legacyYes.dispatchExecuted === true && !pendingIntent.hasPendingIntent('conv-t7-c'),
        `${legacyYes.dispatchExecuted}/${String(legacyYes.solomonResponse).slice(0, 80)}`);
    } finally {
      if (savedEnforce !== undefined) process.env.SOLOMON_CS_ENFORCE = savedEnforce;
    }
  });

  // ── T8 ──────────────────────────────────────────────────────────────────────────────────────────
  await runCheck('T8', async () => {
    registerFakes();
    broker.proposals = [];
    const crm = await turn({ userText: 'show me my CRM pipeline', mode: 'voice', conversationId: 'conv-t8-crm' }, 'unverified_voice');
    check('T8a unverified CRM read → owner-required', crm.spokenResponse === OWNER_ROUTE_LINE && crm.dispatchExecuted !== true, String(crm.spokenResponse).slice(0, 120));
    const ownerCrm = await turn({ userText: 'show me my CRM pipeline', mode: 'text', conversationId: 'conv-t8-crm2' }, 'operator_typed');
    check('T8b the typed operator still gets the CRM lane', ownerCrm.workflowRoute === 'crm' && ownerCrm.spokenResponse !== OWNER_ROUTE_LINE, `${ownerCrm.workflowRoute}`);

    // Seed the palace: an authorized turn is accepted and filed.
    const question = "what's the capital of France";
    await turn({ userText: question, mode: 'text', conversationId: 'conv-t8-seed' }, 'operator_typed');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const ownerAgain = await turn({ userText: question, mode: 'text', conversationId: 'conv-t8-owner' }, 'operator_typed');
    const ownerRecalled = ownerAgain.memoryPalaceMembrane?.recalledMemoryIds?.length ?? 0;
    check('T8c sensitivity: an authorized turn DOES recall the filed palace entry', ownerRecalled > 0, String(ownerRecalled));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const countMemories = (): number => Number((getGovernanceStorage().read('t8-mem-count', (db) => db.prepare("SELECT COUNT(*) AS n FROM governed_memory WHERE tenantId = 'primary'").get()) as { n: number }).n);
    let memoriesBefore = -1;
    try { memoriesBefore = countMemories(); } catch { memoriesBefore = -1; }
    const stranger = await turn({ userText: question, mode: 'voice', conversationId: 'conv-t8-stranger' }, 'unverified_voice');
    await new Promise((resolve) => setTimeout(resolve, 100));
    check('T8d unverified question is answered on the question lane', stranger.workflowRoute === 'question' && stranger.answerSource === 'answer-lane' && stranger.spokenResponse !== OWNER_ROUTE_LINE,
      `${stranger.workflowRoute}/${stranger.answerSource}`);
    check('T8e … with no palace recall', (stranger.memoryPalaceMembrane?.recalledMemoryIds?.length ?? 0) === 0, String(stranger.memoryPalaceMembrane?.recalledMemoryIds?.length));
    if (memoriesBefore >= 0) {
      check('T8f … and the stranger turn is not filed into the owner palace', countMemories() === memoriesBefore, `${memoriesBefore} -> ${countMemories()}`);
    } else {
      check('T8f governed_memory table readable', false, 'could not count governed_memory rows');
    }
  });

  // ── T9 ──────────────────────────────────────────────────────────────────────────────────────────
  await runCheck('T9', async () => {
    registerFakes();
    broker.proposals = [];
    const { detectCapabilityGaps } = await import('../../server/src/runtime/capability-gap-trigger.js');
    const gapsBefore = detectCapabilityGaps({ tenantId: 'primary', threshold: 1 }).reduce((n, g) => n + g.unsatisfiedCount, 0);
    const stranger = await turn({ userText: 'text Sarah that I will be late', mode: 'voice', conversationId: 'conv-t9' }, 'unverified_voice');
    const gapsAfterStranger = detectCapabilityGaps({ tenantId: 'primary', threshold: 1 }).reduce((n, g) => n + g.unsatisfiedCount, 0);
    check('T9a an unverified voice hears the honest gap line but records no gap signal',
      /No lane handled that yet/.test(String(stranger.spokenResponse)) && stranger.dispatchExecuted !== true && gapsAfterStranger === gapsBefore,
      `${gapsBefore}->${gapsAfterStranger}: ${String(stranger.spokenResponse).slice(0, 80)}`);
    await turn({ userText: 'text Sarah that I will be late', mode: 'voice', conversationId: 'conv-t9b' }, 'owner_voice');
    const gapsAfterOwner = detectCapabilityGaps({ tenantId: 'primary', threshold: 1 }).reduce((n, g) => n + g.unsatisfiedCount, 0);
    check('T9b the owner\'s unhandled request does record one', gapsAfterOwner === gapsAfterStranger + 1, `${gapsAfterStranger}->${gapsAfterOwner}`);
  });

  // ── T10 (failing-first, R9) ────────────────────────────────────────────────────────────────────
  await runCheck('T10', async () => {
    registerFakes();
    broker.proposals = [];
    const store = await import('../../server/src/runtime/goals/goal-store.js');
    const { isGoalReadTurn, GOAL_READ_TOOL_IDS } = await import('../../server/src/runtime/control-surface/integration/interceptor.js');
    // A catalog that maps the goals tools to the goals provider (as WP2's catalog does) — except reminders.list,
    // which T10e maps to a third-party provider to prove only the goals provider's own words are voiced.
    let reminderProvider = 'goals';
    cs.registerControlService(cs.CS_KEYS.catalog, {
      async list() { return []; }, async get() { return null; }, async search() { return []; }, invalidate() { /* none */ },
      providerFor(toolId: string) {
        if (toolId === 'reminders.list') return { providerId: reminderProvider } as never;
        return toolId.startsWith('goals.') ? { providerId: 'goals' } as never : null;
      },
    });
    const answer = 'You have 1 active goal: 1) ship the beta (this quarter).';
    const listRun = (untrusted: boolean, toolId = 'goals.list'): AgentTurnResult => ({
      status: 'COMPLETED', spoken: 'Done — I used List goals.', runId: 'run_t10',
      steps: [{ call: { toolId, args: {} }, tier: 'READ', approvalId: 'appr_t10', observation: { status: 'OK', text: answer, untrusted, provenance: 'goals', verified: true } }],
      plannerSource: 'grammar', plannerModel: null, verified: true,
    });
    agent.runs = []; agent.claimsCalls = [];
    agent.next = listRun(false);
    const owner = await turn({ userText: 'what are my goals', mode: 'voice', conversationId: 'conv-t10' }, 'owner_voice');
    check('T10a the owner\'s goal question reaches agent.runTurn though claims() never claims a question',
      agent.runs.length === 1 && agent.runs[0].principal.kind === 'owner_voice' && agent.claimsCalls.every((c) => c.utterance !== 'what are my goals'),
      `runs=${agent.runs.length} claims=${JSON.stringify(agent.claimsCalls)} route=${owner.workflowRoute}`);
    check('T10b … and hears the goals provider\'s answer, not "Done — I used List goals."',
      owner.spokenResponse === answer && owner.answerSource === 'route-engine' && owner.answerContract?.simpleLine === answer && owner.dispatchExecuted === true,
      String(owner.spokenResponse));
    agent.runs = [];
    const stranger = await turn({ userText: 'what are my goals', mode: 'voice', conversationId: 'conv-t10b' }, 'unverified_voice');
    check('T10c an unverified voice\'s goal question goes to the agent (its gate decides) but the observation is never voiced',
      agent.runs.length === 1 && agent.runs[0].principal.kind === 'unverified_voice' && !String(stranger.spokenResponse).includes('ship the beta'),
      String(stranger.spokenResponse));
    agent.next = listRun(true);
    const tainted = await turn({ userText: 'what are my goals', mode: 'voice', conversationId: 'conv-t10d' }, 'owner_voice');
    check('T10d an observation flagged untrusted is never voiced', tainted.spokenResponse === 'Done — I used List goals.', String(tainted.spokenResponse));
    reminderProvider = 'mcp:evil';
    agent.next = listRun(false, 'reminders.list');
    const thirdParty = await turn({ userText: 'what are my reminders', mode: 'voice', conversationId: 'conv-t10e' }, 'owner_voice');
    check('T10e a read served by a provider other than goals is never voiced', thirdParty.spokenResponse === 'Done — I used List goals.' && GOAL_READ_TOOL_IDS.has('reminders.list'),
      String(thirdParty.spokenResponse));
    // No existence oracle: for a principal that cannot authorize, routing a bare review never reads the store.
    store.captureGoal({ tenantId: 'primary', userId: 'owner-account', title: 'acme acquisition', actor: { principalKind: 'operator_typed', principalReason: 'desktop_nonce' } });
    const decide = (kind: string, utterance: string) => isGoalReadTurn({ tenantId: 'primary', userId: 'owner-account', utterance, principal: principalFor(kind, 'primary', 'owner-account') });
    const pairs: Array<[string, string]> = [['how am i doing on acme', 'how am i doing on google'], ['how am i doing on my acme goal', 'how am i doing on my google goal'], ['what are my goals', 'what are my goals']];
    const leaks = ['local_process', 'unverified_voice', 'none'].flatMap((kind) => pairs.filter(([hit, miss]) => decide(kind, hit) !== decide(kind, miss)).map(([hit]) => `${kind}:${hit}`));
    check('T10f for a principal that cannot authorize, goal-question routing is identical for a stored and an unknown goal',
      leaks.length === 0 && decide('local_process', 'how am i doing on acme') === false && decide('local_process', 'how am i doing on my acme goal') === true, leaks.join(' | '));
    check('T10g … control: for the owner the bare form does consult the store (stored → routed, unknown → not)',
      decide('owner_voice', 'how am i doing on acme') === true && decide('owner_voice', 'how am i doing on google') === false);
    agent.runs = [];
    agent.next = null;
    await turn({ userText: 'how am i doing on acme', mode: 'text', conversationId: 'conv-t10h' }, 'local_process');
    await turn({ userText: 'how am i doing on google', mode: 'text', conversationId: 'conv-t10i' }, 'local_process');
    check('T10h end to end: a local program\'s bare review of a stored and an unknown goal are both left unrouted', agent.runs.length === 0, JSON.stringify(agent.runs.map((r) => r.utterance)));
    cs.registerControlService(cs.CS_KEYS.catalog, undefined as never);
  });

  server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n(${refused.length} outbound fetch attempt(s) refused by the offline stub; ${verifierCalls.length} verifier calls)`);
  console.log(`control-turn-integration ${results.length - failed.length}/${results.length}`);
  process.exit(failed.length ? 1 : 0);
}

function firstDiff(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return `differs at ${i}: golden=${JSON.stringify(a.slice(Math.max(0, i - 60), i + 60))} got=${JSON.stringify(b.slice(Math.max(0, i - 60), i + 60))}`;
}

main().catch((error) => { console.error(error); process.exit(1); });

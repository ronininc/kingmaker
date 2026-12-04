#!/usr/bin/env tsx
/**
 * CONTROL SURFACE END-TO-END (WP5, integration-time)
 *
 * The whole voice → principal → interceptor → agent → broker → gate → provider chain with the REAL
 * sibling packages: WP1 authority spine, WP2 agent loop, WP3 actuators (with a fake mac backend at
 * the OS boundary — nothing actuates this machine) and WP5 (turn integration + goals). Voice turns
 * carry real solvox2 attestations minted with the golden-vector key.
 *
 *   E2E-1  owner 'open Notes' → AUTO executes (one open_app at the OS boundary)
 *   E2E-2  owner 'open Notes and click New Note' → a proposal; owner 'yes, go ahead' → exactly one click
 *   E2E-3  a stranger's 'yes, go ahead' on a pending proposal → nothing
 *   E2E-4  owner 'my goal this quarter is to ship the beta' → read back; the owner's yes → saved
 *   E2E-5  'what are my goals' → listed for the owner, refused for the stranger
 *   E2E-6  [R9] no existence oracle over the owner's goals: a local program (loopback, no session) and
 *          a stranger's voice each say 'mark <ref> as done', 'how am I doing on <ref>' and 'how am I doing
 *          on my <ref> goal' for a stored and an unknown <ref>; each pair must reply identically (the
 *          referenced phrase masked) and the stored goal stays untouched
 *
 * Exit 2 (honest SKIP, "integration pending") until every register function is importable — the
 * packages are built in parallel worktrees and only meet at integration. A SKIP is never a PASS.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/control-e2e/run.ts
 */
import { mkdtempSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-control-e2e-')), 'data');
process.env.SOLOMON_NIM_ENABLED = '0';
process.env.SOLOMON_CS_ENFORCE = '1';
process.env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED = 'true';
const realFetch = globalThis.fetch;
let serverPort = 0;
globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
  const target = String(url instanceof Request ? url.url : url);
  if (serverPort && target.startsWith(`http://127.0.0.1:${serverPort}/`)) return realFetch(url as string, init);
  throw new Error('offline control-e2e test');
}) as typeof fetch;

type Check = { name: string; ok: boolean; detail: string };
const results: Check[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function importFn(path: string, name: string): Promise<((...args: unknown[]) => unknown) | null> {
  try {
    const mod = await import(path) as Record<string, unknown>;
    return typeof mod[name] === 'function' ? mod[name] as (...args: unknown[]) => unknown : null;
  } catch { return null; }
}

async function main(): Promise<void> {
  const siblings = {
    'WP1 registerAuthoritySpine': await importFn('../../server/src/runtime/control-surface/authority/register.js', 'registerAuthoritySpine'),
    'WP2 registerAgentLoop': await importFn('../../server/src/runtime/control-surface/agent/register.js', 'registerAgentLoop'),
    'WP3 registerActuators': await importFn('../../server/src/runtime/control-surface/providers/register.js', 'registerActuators'),
    'WP5 registerTurnIntegration': await importFn('../../server/src/runtime/control-surface/integration/register.js', 'registerTurnIntegration'),
    'WP5 registerGoals': await importFn('../../server/src/runtime/goals/register.js', 'registerGoals'),
  };
  const missing = Object.entries(siblings).filter(([, fn]) => !fn).map(([name]) => name);
  if (missing.length) {
    console.log(`SKIP control-e2e: integration pending — not importable in this tree: ${missing.join(', ')}`);
    process.exit(2);
  }

  const express = (await import('../../server/node_modules/express/index.js')).default as unknown as typeof import('express');
  const { initDb } = await import('../../server/src/storage/db.js');
  const { initCommandRuntimeStorage } = await import('../../server/src/storage/evidence-runtime.js');
  const { initDigitalTwinStorage } = await import('../../server/src/digital_twin/digital-twin-runtime.js');
  const { initWorkspaceStreamStorage } = await import('../../server/src/live_workspace/workspace-stream.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { conversationRouter } = await import('../../server/src/routes/conversation.js');
  const store = await import('../../server/src/runtime/goals/goal-store.js');
  const cs = await import('../../server/src/runtime/control-surface/contracts.js');
  type ToolCall = import('../../server/src/runtime/control-surface/contracts.js').ToolCall;
  type ToolDescriptor = import('../../server/src/runtime/control-surface/contracts.js').ToolDescriptor;
  type VoiceAttestationPayload = import('../../server/src/runtime/control-surface/contracts.js').VoiceAttestationPayload;

  process.env[cs.ENV.voiceAttestationKey] = cs.ATTESTATION_GOLDEN.keyHex;
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  createTenant('primary', 'Control e2e tenant');
  cs.resetControlSurfaceForTests();

  // Registration order mirrors server/src/index.ts.
  siblings['WP1 registerAuthoritySpine']!();
  siblings['WP2 registerAgentLoop']!();
  siblings['WP3 registerActuators']!();
  siblings['WP5 registerTurnIntegration']!();
  siblings['WP5 registerGoals']!({ startScheduler: false });

  // ── The OS boundary: a recording mac backend. Nothing on this machine is actuated. ──────────────
  // Preferred: WP3's own injectable seam, so its real provider (tiers, drift checks, verification)
  // runs against a recorder. Fallback: a recording 'mac' provider + AppDirectory registered at the
  // same boundary. The label printed below says which one ran.
  const osCalls: Array<{ op: string; args: Record<string, unknown> }> = [];
  let boundary = 'unknown';
  const execSeam = await (async () => {
    for (const [path, names] of [
      ['../../server/src/runtime/control-surface/providers/mac/exec.js', ['setMacExecForTests', '__setMacExecForTests', 'setMacExec', 'injectMacExec']],
      ['../../server/src/runtime/control-surface/providers/mac/mac-provider.js', ['setMacBackendForTests', '__setMacBackendForTests']],
    ] as Array<[string, string[]]>) {
      try {
        const mod = await import(path) as Record<string, unknown>;
        for (const name of names) if (typeof mod[name] === 'function') return { name, fn: mod[name] as (x: unknown) => unknown };
      } catch { /* not present */ }
    }
    return null;
  })();
  if (execSeam && execSeam.name.includes('Backend')) {
    boundary = `WP3 real mac provider over ${execSeam.name}(recording backend)`;
    execSeam.fn({
      frontmost: async () => ({ app: 'Notes', pid: 4242 }),
      observe: async () => [{ ref: 'r1', role: 'AXButton', label: 'New Note', value: null, focused: false, secure: false }],
      find: async () => [{ ref: 'r1', role: 'AXButton', label: 'New Note', value: null, focused: false, secure: false }],
      openApp: async (app: string) => { osCalls.push({ op: 'open_app', args: { app } }); return { ok: true }; },
      click: async (target: unknown) => { osCalls.push({ op: 'click', args: { target } }); return { ok: true }; },
      screenshot: async () => null,
    });
  } else {
    boundary = 'recording mac provider + AppDirectory at the OS boundary (no WP3 backend seam found)';
    const tool = (toolId: string, tier: ToolDescriptor['riskTier'], required: string[]): ToolDescriptor => ({
      toolId, providerId: 'mac', source: 'mac', title: toolId, description: toolId,
      inputSchema: { type: 'object', required, properties: Object.fromEntries(required.map((k) => [k, { type: 'string' }])) },
      riskTier: tier, actionClass: toolId, reversible: tier === 'GREEN', externalWrite: false, movesMoney: false,
      touchesPrivateData: false, untrustedDescription: false, enabled: true, keywords: [], verbs: [toolId.split('.')[1].split('_')[0]], latencyClass: 'fast',
    });
    cs.registerToolProvider({
      providerId: 'mac', source: 'mac',
      async listTools() { return [tool('mac.open_app', 'GREEN', ['app']), tool('mac.click', 'YELLOW', ['label'])]; },
      async execute(call: ToolCall, ctx) {
        if (!ctx.approvalId) return { status: 'REFUSED', text: 'no approval', untrusted: false, provenance: 'mac', verified: false };
        osCalls.push({ op: call.toolId.replace('mac.', ''), args: call.args });
        return { status: 'OK', text: `${call.toolId} done`, untrusted: true, provenance: 'ax:Notes', verified: true };
      },
      async status() { return { available: true, state: 'LIVE', detail: 'recording boundary' }; },
    });
    cs.registerControlService(cs.CS_KEYS.appDirectory, {
      async listInstalledApps() { return ['Notes', 'Safari']; },
      async resolveApp(spoken: string) { const hit = ['Notes', 'Safari'].find((a) => a.toLowerCase() === spoken.trim().toLowerCase()) ?? null; return { app: hit, candidates: hit ? [hit] : [], score: hit ? 1 : 0 }; },
    });
  }
  console.log(`(OS boundary: ${boundary})`);

  // ── In-process server ───────────────────────────────────────────────────────────────────────────
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use((req: any, res: any, next: () => void) => {
    // E2E-6 posts as a local program: a loopback caller with no bearer session and no nonce.
    if (req.headers['x-e2e-no-session'] === '1') { next(); return; }
    const session = { account: { id: 'owner-account', defaultTenantId: 'primary', role: 'ROOT', accountStatus: 'ACTIVE' }, sessionToken: 'test-session' };
    res.locals.authSession = session;
    req.solomonAuthSession = session;
    next();
  });
  app.use('/api/conversation', conversationRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  serverPort = (server.address() as AddressInfo).port;

  const attest = (transcript: string, owner: boolean): string => {
    const payload: VoiceAttestationPayload = {
      v: 1, decisionId: `dec_${randomBytes(16).toString('hex')}`, utteranceId: `utt_${randomBytes(4).toString('hex')}`, voiceSessionId: 'vs_e2e',
      transcriptSha256: cs.transcriptSha256(transcript), ownerMatch: owner, ownerEnrollmentId: owner ? 'owner_e2e' : null,
      similarity: owner ? 0.81 : 0.21, threshold: 0.62, selfSimilarity: 0.05, speechMs: 1400, capturedAt: new Date().toISOString(),
      capturedDuringNarration: false, playbackOverlap: 'NONE', pad: 'UNAVAILABLE', reason: owner ? 'owner_match' : 'owner_mismatch',
    };
    return cs.mintVoiceAttestationToken(cs.ATTESTATION_GOLDEN.keyHex, payload);
  };
  const say = async (userText: string, who: 'owner' | 'stranger' | 'local_program', conversationId: string): Promise<any> => {
    // A local program types (no attestation, no session) and claims the owner's account label in the
    // body — the body userId is only a fallback label, which is exactly the probe E2E-6 guards.
    const response = await realFetch(`http://127.0.0.1:${serverPort}/api/conversation/turn`, {
      method: 'POST',
      headers: who === 'local_program'
        ? { 'content-type': 'application/json', 'x-e2e-no-session': '1' }
        : { 'content-type': 'application/json', [cs.VOICE_ATTESTATION_HEADER]: attest(userText, who === 'owner') },
      body: JSON.stringify(who === 'local_program'
        ? { userText, mode: 'text', conversationId, userId: 'owner-account' }
        : { userText, mode: 'voice', conversationId }),
    });
    const json = await response.json() as { ok: boolean; data?: any; error?: string };
    if (!json.ok) throw new Error(`turn failed ${response.status}: ${json.error}`);
    return json.data;
  };
  const count = (op: string): number => osCalls.filter((c) => c.op === op).length;

  // E2E-1
  const open = await say('open Notes', 'owner', 'e2e-1');
  check('E2E-1 owner "open Notes" AUTO executes exactly one open_app', open.controlSurface?.kind === 'agent' && open.dispatchExecuted === true && count('open_app') === 1,
    `${open.controlSurface?.status}/${open.dispatchExecuted}/${count('open_app')}: ${open.spokenResponse}`);

  // E2E-2
  const opensBefore = count('open_app');
  const plan = await say('open Notes and click New Note', 'owner', 'e2e-2');
  check('E2E-2a "open Notes and click New Note" leaves the click as a proposal', plan.controlSurface?.status === 'AWAITING_CONFIRMATION' && Boolean(plan.controlSurface?.proposalId) && count('click') === 0,
    `${plan.controlSurface?.status}/${plan.controlSurface?.proposalId}/${count('click')}: ${plan.spokenResponse}`);
  const yes = await say('yes, go ahead', 'owner', 'e2e-2');
  check('E2E-2b the owner "yes, go ahead" performs exactly one click', count('click') === 1 && yes.dispatchExecuted === true,
    `${count('click')} clicks, opens ${opensBefore}->${count('open_app')}: ${yes.spokenResponse}`);

  // E2E-3
  const pending = await say('open Notes and click New Note', 'owner', 'e2e-3');
  const clicksBefore = count('click');
  const strangerYes = await say('yes, go ahead', 'stranger', 'e2e-3');
  check('E2E-3 a stranger\'s yes executes nothing', Boolean(pending.controlSurface?.proposalId) && count('click') === clicksBefore && strangerYes.dispatchExecuted !== true,
    `${strangerYes.controlSurface?.status}: ${strangerYes.spokenResponse}`);

  // E2E-4
  // [R7] A goal write is never auto-approved: it is read back first, and stored only on the owner's yes.
  const goal = await say('my goal this quarter is to ship the beta', 'owner', 'e2e-4');
  const notYet = store.listGoals('primary', 'owner-account').filter((g) => g.title === 'ship the beta');
  check('E2E-4a the owner\'s goal is read back, not saved yet', goal.controlSurface?.status === 'AWAITING_CONFIRMATION' && notYet.length === 0
    && /^Save this as a goal: “ship the beta”/.test(String(goal.spokenResponse)), `${goal.controlSurface?.status}/${notYet.length}: ${goal.spokenResponse}`);
  const goalYes = await say('yes', 'owner', 'e2e-4');
  const saved = store.listGoals('primary', 'owner-account').filter((g) => g.title === 'ship the beta');
  check('E2E-4b the owner\'s yes saves it', saved.length === 1 && /Saved your goal: ship the beta/.test(String(goalYes.spokenResponse)), `${saved.length}: ${goalYes.spokenResponse}`);
  const remark = await say('my goal is done', 'owner', 'e2e-4c');
  check('E2E-4c a status remark costs one read-back question, never a stored goal', remark.controlSurface?.status === 'AWAITING_CONFIRMATION'
    && store.listGoals('primary', 'owner-account').every((g) => g.title !== 'done'), `${remark.controlSurface?.status}: ${remark.spokenResponse}`);

  // E2E-5
  const mine = await say('what are my goals', 'owner', 'e2e-5');
  check('E2E-5a "what are my goals" lists them for the owner', /ship the beta/.test(String(mine.spokenResponse)), String(mine.spokenResponse));
  const theirs = await say('what are my goals', 'stranger', 'e2e-5b');
  check('E2E-5b … and refuses the stranger', !/ship the beta/.test(String(theirs.spokenResponse)) && theirs.dispatchExecuted !== true, String(theirs.spokenResponse));

  // E2E-6
  // [R9] Existence oracle: before R8 a stored goal bound a goals.update proposal for a local program
  // while an unknown one fell through to NO_TOOL — one keyword per request told a non-owner which goals
  // exist. The reply must not depend on whether the referenced goal is stored.
  const stored = 'ship the beta';
  const unknown = 'launch the rocket';
  const shape = (d: any, ref: string) => JSON.stringify({
    kind: d?.controlSurface?.kind ?? null,
    status: d?.controlSurface?.status ?? null,
    hasProposal: Boolean(d?.controlSurface?.proposalId),
    tier: d?.controlSurface?.tier ?? null,
    executed: d?.dispatchExecuted === true,
    route: d?.workflowRoute ?? null,
    answerSource: d?.answerSource ?? null,
    spoken: String(d?.spokenResponse ?? '').split(ref).join('<REF>')
      .replace(/\b(?:prop|run|turn|goal|appr)_[A-Za-z0-9_-]+/g, '<ID>').replace(/\b[0-9a-f]{12,}\b/g, '<HEX>'),
  });
  const framings: Array<(ref: string) => string> = [
    (ref) => `mark ${ref} as done`,
    (ref) => `how am I doing on ${ref}`,
    (ref) => `how am I doing on my ${ref} goal`,
  ];
  for (const who of ['local_program', 'stranger'] as const) {
    const diffs: string[] = [];
    const shapes: string[] = [];
    for (const [i, frame] of framings.entries()) {
      const hit = await say(frame(stored), who, `e2e-6-${who}-hit-${i}`);
      const miss = await say(frame(unknown), who, `e2e-6-${who}-miss-${i}`);
      const a = shape(hit, stored);
      const b = shape(miss, unknown);
      shapes.push(`${frame('<REF>')} → ${a}`);
      if (a !== b || hit.dispatchExecuted === true || miss.dispatchExecuted === true || String(hit.spokenResponse).includes('this quarter')) diffs.push(`${frame('<REF>')}: stored=${a} unknown=${b}`);
    }
    const untouched = store.listGoals('primary', 'owner-account').filter((g) => g.title === stored).every((g) => g.status === 'active');
    check(`E2E-6 ${who}: an update/review of a stored goal and of an unknown one reply identically; the goal is untouched`,
      diffs.length === 0 && untouched, diffs.length ? diffs.join(' | ') : shapes.join(' | '));
  }

  server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\ncontrol-e2e ${results.length - failed.length}/${results.length}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });

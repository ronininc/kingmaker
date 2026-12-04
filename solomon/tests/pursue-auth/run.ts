// PURSUE AUTH (WP1 retrofit of /api/pursue, governance-control finding #14 and goal-model #9).
//
// What was wrong at the base (6ff40366):
//   - /api/pursue was mounted with authSessionMiddleware but no role gate, so any session role could drive it;
//   - /conduct with execute:true took tenantId/userId from the request BODY (cross-tenant in public SaaS);
//   - one confirmed:true (or gate AUTO) ran EVERY decomposed hop, with no per-hop proposal;
//   - IRREVERSIBLE_RX missed wipe/erase/format/purge/destroy/drop, so "wipe my Documents folder" was gate AUTO.
// What must hold now:
//   PA-01 a non-ROOT/OPERATOR caller → 403 (ROOT and OPERATOR still plan);
//   PA-02 a body tenant that differs from the session-bound tenant → 403;
//   PA-03 destructive goals are never AUTO ("wipe my Documents folder" et al.);
//   PA-04 a single confirmed:true no longer runs every hop of a gated pursuit;
//   PA-05 execute:true proposes EVERY READY hop through the broker (origin 'pursue') — zero executions before
//         a confirmation, exactly that hop after it, then the next hop is proposed;
//   PA-06 no broker → 503 fail-closed.
// Hermetic: in-process express, an injected route planner (no engine runs), isolated runtime root.

import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('pursue-auth-');
const NONCE = 'ab'.repeat(32);
process.env.SOLOMON_DESKTOP_CONTROL_NONCE = NONCE;
process.env.NODE_ENV = 'test';

async function main(): Promise<void> {
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  try { createTenant('other', 'Other Tenant'); } catch { /* reused root */ }
  const h = createResultsHarness('PURSUE AUTH');
  h.start();

  const { default: express } = await import('../../server/node_modules/express/index.js') as unknown as { default: any };
  const contracts = await import('../../server/src/runtime/control-surface/contracts.js');
  const { planPursuit } = await import('../../server/src/runtime/win-condition-engine.js');
  const conductor = await import('../../server/src/runtime/pursuit-conductor.js') as Record<string, any>;
  const { pursueRouter } = await import('../../server/src/routes/pursue.js');

  const app = express();
  app.use(express.json());
  // Test session: role from x-test-role (the real mount runs authSessionMiddleware first).
  app.use((req: any, res: any, next: any) => {
    const role = String(req.headers['x-test-role'] ?? '');
    if (role) res.locals.authSession = { sessionId: 's', sessionToken: 't', expiresAt: '2099-01-01T00:00:00.000Z', account: { id: 'acct-owner', role, defaultTenantId: 'primary' } };
    next();
  });
  app.use('/api/pursue', pursueRouter);
  const server = await new Promise<any>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/pursue`;
  const post = async (path: string, body: unknown, role = 'ROOT', extra: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(role ? { 'x-test-role': role } : {}), ...extra }, body: JSON.stringify(body) });
    let json: any = null; try { json = await r.json(); } catch { json = null; }
    return { status: r.status, body: json };
  };

  try {
    // ── PA-01 role gate ──
    for (const role of ['CUSTOMER', 'MERCHANT', 'SUPPORT']) {
      const r = await post('/conduct', { goal: 'build my CRM a booking page' }, role);
      h.check(`PA-01 role ${role} → 403`, r.status === 403, `status ${r.status}`);
    }
    const noSession = await post('/', { goal: 'build my CRM a booking page' }, '');
    h.check('PA-01 no session → 403', noSession.status === 403, `status ${noSession.status}`);
    for (const role of ['ROOT', 'OPERATOR']) {
      const r = await post('/', { goal: 'build my CRM a booking page' }, role);
      h.check(`PA-01 role ${role} still plans (200)`, r.status === 200 && r.body?.data?.winCondition?.type === 'BUILDABLE', `status ${r.status}`);
    }

    // ── PA-02 tenant binding ──
    const crossTenant = await post('/conduct', { goal: 'build my CRM a booking page', tenantId: 'other', userId: 'someone-else', conversationId: 'c-x' }, 'ROOT');
    h.check('PA-02 a body tenant that differs from the session tenant → 403', crossTenant.status === 403, `status ${crossTenant.status} ${JSON.stringify(crossTenant.body).slice(0, 160)}`);
    const sameTenant = await post('/conduct', { goal: 'build my CRM a booking page', tenantId: 'primary' }, 'ROOT');
    h.check('PA-02 the session tenant itself is accepted', sameTenant.status === 200, `status ${sameTenant.status}`);

    // ── PA-03 destructive goals are never AUTO ──
    for (const goal of ['wipe my Documents folder', 'erase the old backups', 'format the external drive', 'purge the logs', 'destroy the staging database', 'drop the users table', 'delete all my files']) {
      const gate = planPursuit(goal).gate;
      h.check(`PA-03 "${goal}" is not AUTO`, gate !== 'AUTO', `gate ${gate}`);
    }
    h.check('PA-03 MONEY_NEVER_AUTO is kept', planPursuit('make trades on my webull for profit').gate === 'MONEY_NEVER_AUTO', planPursuit('make trades on my webull for profit').gate);
    h.check('PA-03 a plain build stays AUTO-framed', planPursuit('build my CRM a booking page').gate === 'AUTO', planPursuit('build my CRM a booking page').gate);

    // ── PA-04 one confirmed:true no longer authorises every hop of a gated pursuit ──
    const played: string[] = [];
    const spyRunner = async (hop: { segment: string }) => { played.push(hop.segment); return { ok: true, detail: 'ran' }; };
    const gated = await conductor.conductPursuit('delete the old drafts then build a landing page for them', { confirmed: true, runEngine: spyRunner });
    h.check('PA-04 confirmed:true on a gated (irreversible) pursuit runs NO hop', played.length === 0 && gated.phase === 'AWAITING_CONFIRM', `phase ${gated.phase}, played ${played.length}`);
    const money = await conductor.conductPursuit('make trades on my webull for profit', { confirmed: true, runEngine: spyRunner });
    h.check('PA-04 confirmed:true on a MONEY_NEVER_AUTO pursuit runs NO hop', played.length === 0 && money.phase === 'AWAITING_CONFIRM', `phase ${money.phase}, played ${played.length}`);

    // ── PA-05 execute:true proposes every READY hop through the broker ──
    if (typeof conductor.__setPursuitRoutePlannerForTests !== 'function') {
      h.check('PA-05 execute:true proposes each READY hop through the broker', false, 'no per-hop proposal path exists: execute:true plays every hop through the real engine runner directly (not run here, it would spawn real engines)');
    } else {
      // PA-06 first: no broker → 503.
      contracts.resetControlSurfaceForTests();
      const noBroker = await post('/conduct', { goal: 'research competitors then build a landing page for them', execute: true, conversationId: 'c-1' }, 'ROOT', { 'x-solomon-desktop-nonce': NONCE });
      h.check('PA-06 execute:true with no broker → 503 fail-closed', noBroker.status === 503, `status ${noBroker.status}`);

      const { registerAuthoritySpine } = await import('../../server/src/runtime/control-surface/authority/register.js');
      const spine = registerAuthoritySpine({ startTimers: false });
      const planned: string[] = [];
      const executed: string[] = [];
      conductor.__setPursuitRoutePlannerForTests(async (_route: string, ctx: { transcript: string; tenantId: string; userId: string }) => {
        planned.push(ctx.transcript);
        return { kind: 'READY', spoken: `ready: ${ctx.transcript}`, execute: async () => { executed.push(`${ctx.tenantId}|${ctx.userId}|${ctx.transcript}`); return { spoken: `done: ${ctx.transcript}`, executed: true, artifactId: `art_${executed.length}` }; } };
      });
      const goal = 'research competitors then build a landing page for them';
      const hops = planPursuit(goal).hops;
      const r1 = await post('/conduct', { goal, execute: true, conversationId: 'c-1' }, 'ROOT', { 'x-solomon-desktop-nonce': NONCE });
      const p1 = r1.body?.data?.proposal;
      h.check('PA-05 execute:true → the first READY hop is PROPOSED (202), nothing executed', r1.status === 202 && p1?.origin === 'pursue' && p1?.status === 'PENDING' && executed.length === 0, `status ${r1.status} executed ${executed.length} ${JSON.stringify(r1.body).slice(0, 200)}`);
      h.check('PA-05 the proposal is bound to the SESSION tenant/user, not the body', p1?.tenantId === 'primary' && p1?.userId === 'acct-owner', `${p1?.tenantId}/${p1?.userId}`);
      h.check('PA-05 the pursuit has 2 hops to walk', hops.length === 2, `hops ${hops.length}`);
      const operator = { ...contracts.nonePrincipal('primary', 'acct-owner', 'desktop_nonce', true), kind: 'operator_typed' as const };
      const c1 = await spine.broker.confirmById({ tenantId: 'primary', proposalId: p1?.proposalId, principal: operator });
      h.check('PA-05 confirming hop 1 runs exactly hop 1', c1.outcome === 'CONFIRMED' && executed.length === 1 && executed[0].endsWith(hops[0].segment), `outcome ${c1.outcome} executed ${JSON.stringify(executed)}`);
      h.check('PA-05 the engine ran under the session-bound tenant/user', executed[0]?.startsWith('primary|acct-owner|'), executed[0] ?? '');
      const pending2 = spine.broker.pending('primary');
      const p2 = pending2.find((p) => p.origin === 'pursue');
      h.check('PA-05 hop 2 becomes its own PENDING proposal (not run)', !!p2 && executed.length === 1 && (p2?.toolCall.args as any)?.hopIndex === 1, JSON.stringify(pending2.map((p) => ({ o: p.origin, a: p.toolCall.args }))).slice(0, 200));
      const c2 = await spine.broker.confirmById({ tenantId: 'primary', proposalId: p2!.proposalId, principal: operator });
      h.check('PA-05 confirming hop 2 runs exactly hop 2; chain complete', c2.outcome === 'CONFIRMED' && executed.length === 2 && executed[1].endsWith(hops[1].segment) && spine.broker.pending('primary').length === 0, `outcome ${c2.outcome} executed ${executed.length}`);

      // A stranger's yes on a pursue hop never runs it.
      const r3 = await post('/conduct', { goal, execute: true, conversationId: 'c-2' }, 'ROOT', { 'x-solomon-desktop-nonce': NONCE });
      const stranger = { ...contracts.nonePrincipal('primary', 'acct-owner', 'owner_mismatch', true), kind: 'unverified_voice' as const };
      const before = executed.length;
      const sy = await spine.broker.resolveReply({ tenantId: 'primary', userId: 'acct-owner', conversationId: 'c-2', utterance: 'yes', principal: stranger });
      h.check('PA-05 an unverified "yes" on a pursue hop → NEEDS_OWNER, nothing runs', r3.status === 202 && sy.outcome === 'NEEDS_OWNER' && executed.length === before, `outcome ${sy.outcome}`);

      // "wipe my Documents folder" through execute:true: never AUTO — it is proposed (RED, with a challenge).
      const wipe = await post('/conduct', { goal: 'wipe my Documents folder', execute: true, conversationId: 'c-3' }, 'ROOT', { 'x-solomon-desktop-nonce': NONCE });
      const wp = wipe.body?.data?.proposal;
      h.check('PA-03/05 "wipe my Documents folder" with execute:true is proposed as RED with a challenge, never run', wipe.status === 202 && wp?.riskTier === 'RED' && typeof wp?.challenge === 'string' && executed.length === before, `status ${wipe.status} tier ${wp?.riskTier}`);

      // A local process (no nonce) cannot execute a pursuit; its request is only ever a proposal.
      const local = await post('/conduct', { goal, execute: true, conversationId: 'c-4' }, 'ROOT');
      h.check('PA-05 a local process (no nonce) only proposes, prefixed', local.status === 202 && String(local.body?.data?.proposal?.summary ?? '').startsWith('A local program is asking me to: ') && executed.length === before, `status ${local.status}`);

      // ── PA-07 a stop during a hop is never reported as "stopped" for a step that ran ──
      // (a) the stop lands WHILE the engine executes (not interruptible): the reply says it may still finish, the
      //     proposal stays CONFIRMED (outcome unknown), and once the engine finishes the REAL outcome is recorded
      //     (EXECUTED) and no next hop is proposed.
      let releaseEngine: () => void = () => undefined;
      let engineStarted = false;
      let engineRuns = 0;
      conductor.__setPursuitRoutePlannerForTests(async (_route: string, ctx: { transcript: string }) => ({
        kind: 'READY', spoken: `ready: ${ctx.transcript}`,
        execute: async () => { engineStarted = true; engineRuns += 1; await new Promise<void>((r) => { releaseEngine = r; }); return { spoken: 'done', executed: true, artifactId: 'art_late' }; },
      }));
      const s1 = await post('/conduct', { goal, execute: true, conversationId: 'c-stop-1' }, 'ROOT', { 'x-solomon-desktop-nonce': NONCE });
      const sp1 = s1.body?.data?.proposal;
      const confirming = spine.broker.confirmById({ tenantId: 'primary', proposalId: sp1?.proposalId, principal: operator });
      for (let i = 0; i < 50 && !engineStarted; i += 1) await new Promise((r) => setTimeout(r, 10));
      spine.broker.setArmed({ tenantId: 'primary', armed: false, principal: operator, reason: 'test_stop' });
      const stopReply = await confirming;
      const midStatus = spine.store.getProposal('primary', sp1?.proposalId)?.status;
      h.check('PA-07 a stop during a running engine hop never claims "stopped": it says the step may still finish, proposal stays CONFIRMED',
        engineStarted && /may still finish/.test(stopReply.spoken) && !/^Stopped/.test(stopReply.spoken) && midStatus === 'CONFIRMED',
        `started=${engineStarted} status=${midStatus} spoken=${stopReply.spoken}`);
      releaseEngine();
      let lateStatus: string | undefined;
      for (let i = 0; i < 50; i += 1) { lateStatus = spine.store.getProposal('primary', sp1?.proposalId)?.status; if (lateStatus !== 'CONFIRMED') break; await new Promise((r) => setTimeout(r, 10)); }
      const nextHop = spine.broker.pending('primary').filter((p) => p.origin === 'pursue' && p.conversationId === 'c-stop-1');
      h.check('PA-07 after the engine finishes, the REAL outcome (EXECUTED) is recorded and no next hop is proposed',
        lateStatus === 'EXECUTED' && engineRuns === 1 && nextHop.length === 0, `status=${lateStatus} runs=${engineRuns} next=${nextHop.length}`);

      // (b) the stop lands while the hop is still PLANNING: the engine never starts.
      spine.broker.setArmed({ tenantId: 'primary', armed: true, principal: operator, reason: 'test' });
      let releasePlan: () => void = () => undefined;
      let planning = false;
      let bExecuted = 0;
      // The propose-time plan resolves at once; the continuation's re-plan (installed below) blocks.
      conductor.__setPursuitRoutePlannerForTests(async (_route: string, ctx: { transcript: string }) => ({
        kind: 'READY', spoken: `ready: ${ctx.transcript}`, execute: async () => { bExecuted += 1; return { spoken: 'done', executed: true }; },
      }));
      const s2 = await post('/conduct', { goal, execute: true, conversationId: 'c-stop-2' }, 'ROOT', { 'x-solomon-desktop-nonce': NONCE });
      const sp2 = s2.body?.data?.proposal;
      conductor.__setPursuitRoutePlannerForTests(async (_route: string, ctx: { transcript: string }) => {
        planning = true;
        await new Promise<void>((r) => { releasePlan = r; });
        return { kind: 'READY', spoken: `ready: ${ctx.transcript}`, execute: async () => { bExecuted += 1; return { spoken: 'done', executed: true }; } };
      });
      const confirming2 = spine.broker.confirmById({ tenantId: 'primary', proposalId: sp2?.proposalId, principal: operator });
      for (let i = 0; i < 50 && !planning; i += 1) await new Promise((r) => setTimeout(r, 10));
      spine.broker.setArmed({ tenantId: 'primary', armed: false, principal: operator, reason: 'test_stop' });
      releasePlan();
      const stop2 = await confirming2;
      const st2 = spine.store.getProposal('primary', sp2?.proposalId)?.status;
      h.check('PA-07 a stop during hop PLANNING → the engine never starts, recorded FAILED',
        s2.status === 202 && planning && bExecuted === 0 && st2 === 'FAILED' && /^Stopped/.test(stop2.spoken), `planning=${planning} executed=${bExecuted} status=${st2} spoken=${stop2.spoken}`);
      spine.broker.setArmed({ tenantId: 'primary', armed: true, principal: operator, reason: 'test' });

      conductor.__setPursuitRoutePlannerForTests(null);
      spine.stop();
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
  h.finish();
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

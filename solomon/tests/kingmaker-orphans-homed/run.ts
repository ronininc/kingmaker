#!/usr/bin/env tsx
/**
 * THE ORPHANS, HOMED — two runtimes that had no governed caller now have one.
 *
 *  companion-ideation.ts   ideate → select → BUILD ended at an injected runner no production code supplied. A
 *                          CONFIRMED proposed build now enters the ONE Kingmaker lifecycle (enterKingmakerLifecycle),
 *                          risk-classed like any other request: GREEN → build queue (→ claimable event → the
 *                          event-driven worker), YELLOW → a scope brief for a distinct approver, RED → Founder
 *                          Review Pending. Entering is not building: executed stays false.
 *  operating-pipeline      runOperatingPipeline had no route. It now has a governed ROOT route
 *                          (POST /api/operating/pipeline): plan-only unless the ROOT operator sends approved:true,
 *                          tenant from the ROOT session (never a header), every run audited under the operator.
 *                          (It is NOT called from the lifecycle COMPLETE step: it materializes a NEW transformation
 *                          plan — a new lifecycle — so calling it on COMPLETE would recursively re-enter Kingmaker.)
 *
 *   OH-01  select → PROPOSED; routing without an explicit confirm is REFUSED, stays PROPOSED, enters nothing
 *   OH-02  confirmed GREEN idea → lifecycle BUILD_QUEUED + build program, executed:false, audited under the operator
 *   OH-03  the program's claimable event runs the worker once → BLOCKED ACCEPTANCE_TESTS_REQUIRED (nothing built)
 *   OH-04  a YELLOW idea waits as a scope brief; a RED idea parks at Founder Review Pending with no program
 *   OH-05  re-confirming is idempotent (one lifecycle); a build from another tenant is refused TENANT_MISMATCH
 *   OH-06  HTTP: /kingmaker/ideation/turn + /confirm (ROOT) capture → propose → route; a non-ROOT session is 403;
 *          another tenant's build answers 404 (its existence not disclosed)
 *   OH-07  HTTP: /pipeline — non-ROOT 403; approved:"true" (a string) is NOT approval → plan only, audited planned
 *   OH-08  HTTP: /pipeline approved:true → materialized (lifecycle + tasks + execution packages) in the ROOT
 *          session's tenant even with a forged x-tenant-id header; audited materialized under the operator
 *   OH-09  HTTP: a YELLOW /pipeline request records the ROOT operator (not a system identity) as the lifecycle's
 *          requester, so that operator's own approval of the scope brief is REFUSED (distinct-approver rule, audited)
 *          and the brief stays pending; a distinct authenticated approver can then approve it
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

const root = mkdtempSync(join(tmpdir(), 'kingmaker-orphans-'));
mkdirSync(join(root, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = root;
process.env.SOLOMON_DATA_DIR = join(root, 'data');
process.env.SOLOMON_ENV_PATH = join(root, '.env');
process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
process.env.SOLOMON_OPENDEV_DIR = join(root, 'open-dev');
process.env.SOLOMON_VAULT_DIR = join(root, 'vault');
process.env.SOLOMON_COMPANION_IDEA_STORE = join(root, 'companion-ideas.json');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_PRIMARY_OWNER_EMAIL;
delete process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN;

const TOTAL = 9;
let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

async function main(): Promise<void> {
  console.log('\n=== KINGMAKER ORPHANS HOMED ===');
  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const auth = await import('../../server/src/storage/auth-accounts.js');
  const ci = await import('../../server/src/runtime/companion-ideation.js');
  const lj = await import('../../server/src/runtime/kingmaker-lifecycle-join.js');
  const bp = await import('../../server/src/runtime/build-program-queue-runtime.js');
  const bw = await import('../../server/src/runtime/kingmaker-build-worker.js');
  const { operatingRouter } = await import('../../server/src/routes/operating.js');
  await initDb();
  for (const t of ['primary', 'tenant-orph-a', 'tenant-orph-b']) createTenant(t, t, 'standard');
  const rootSession = auth.createBootstrapRootAccount({ username: 'root-owner', email: 'root-owner@solomon.local', password: 'Root-Owner-9!x' });
  auth.createManagedAccount({ actorAccountId: rootSession.account.id, username: 'operator-ops', email: 'ops@solomon.local', password: 'Operator-Op9!x', role: 'OPERATOR', defaultTenantId: 'primary' });
  const opsToken = auth.loginWithCredentials('operator-ops', 'Operator-Op9!x').sessionToken;
  const audit = (tenantId: string) => getGovernanceStorage().read('t', (db) => db.prepare(
    'SELECT mutationType, userId, payloadJson FROM governed_mutation_events WHERE tenantId = ? ORDER BY sequence ASC',
  ).all(tenantId) as Array<{ mutationType: string; userId: string; payloadJson: string }>);

  // ── runtime-level: companion ideation → lifecycle ──
  const TA = 'tenant-orph-a';
  const rt = new ci.CompanionIdeationRuntime(join(root, 'ideas-runtime.json'));
  rt.resetForTests();
  const conv = 'conv-orphans';
  rt.captureFromTurn(conv, 'what if we built a small text utility that turns titles into url slugs', TA);
  const proposed = rt.select(conv, 'build that', TA);
  assert.equal(proposed.status, 'PROPOSED');
  const lifecyclesBefore = lj.listKingmakerLifecycles(TA).length;
  const unconfirmed = ci.routeProposedBuildToKingmaker({ runtime: rt, buildId: proposed.build!.buildId, tenantId: TA, requesterUserId: 'operator-amy' });
  check('OH-01 a selected idea is PROPOSED; routing it without an explicit confirm is REFUSED (NOT_CONFIRMED), it stays PROPOSED, and no lifecycle is created',
    unconfirmed.status === 'REFUSED' && unconfirmed.code === 'NOT_CONFIRMED' && rt.getBuild(proposed.build!.buildId)?.state === 'PROPOSED'
      && lj.listKingmakerLifecycles(TA).length === lifecyclesBefore);

  const routed = ci.routeProposedBuildToKingmaker({ runtime: rt, buildId: proposed.build!.buildId, tenantId: TA, requesterUserId: 'operator-amy', operatorConfirmed: true });
  assert.equal(routed.status, 'ROUTED', JSON.stringify(routed));
  const r = routed as Extract<typeof routed, { status: 'ROUTED' }>;
  const life = lj.getKingmakerLifecycle({ tenantId: TA, lifecycleId: r.lifecycleId })!;
  const stored = rt.getBuild(proposed.build!.buildId)!;
  const typesA = audit(TA).map((e) => e.mutationType);
  check('OH-02 a CONFIRMED GREEN idea enters the Kingmaker lifecycle (BUILD_QUEUED + a build program, requester = the operator), marked ROUTED_TO_KINGMAKER with executed:false, audited',
    r.riskClass === 'GREEN' && life.stage === 'BUILD_QUEUED' && Boolean(life.programId) && life.requesterUserId === 'operator-amy' && life.requestPlain === stored.ideaText
      && stored.state === 'ROUTED_TO_KINGMAKER' && stored.executed === false && stored.kingmaker?.lifecycleId === life.lifecycleId
      && typesA.includes('companion_ideation.routed_to_kingmaker') && typesA.includes('kingmaker_lifecycle.entered'),
    JSON.stringify({ r, stage: life.stage }));

  await bw.whenKingmakerWorkerIdle();
  const runs = bw.listBuildWorkerRuns(TA);
  check('OH-03 the new program\'s claimable event ran the build worker exactly once → BLOCKED ACCEPTANCE_TESTS_REQUIRED (nothing is built without operator acceptance tests)',
    runs.length === 1 && runs[0].programId === life.programId && runs[0].reasonCode === 'ACCEPTANCE_TESTS_REQUIRED'
      && bp.getBuildProgram({ tenantId: TA, programId: life.programId })!.status === 'BLOCKED',
    JSON.stringify(runs.map((x) => [x.programId, x.outcome, x.reasonCode])));

  rt.captureFromTurn(conv, 'maybe we could build a research tool to investigate the feasibility of a tide widget', TA);
  const yProp = rt.select(conv, 'build that', TA);
  const yellow = ci.routeProposedBuildToKingmaker({ runtime: rt, buildId: yProp.build!.buildId, tenantId: TA, requesterUserId: 'operator-amy', operatorConfirmed: true });
  rt.captureFromTurn(conv, 'we could build a helper that gives medical diagnosis advice to patients', TA);
  const redProp = rt.select(conv, 'build that', TA);
  const red = ci.routeProposedBuildToKingmaker({ runtime: rt, buildId: redProp.build!.buildId, tenantId: TA, requesterUserId: 'operator-amy', operatorConfirmed: true });
  const redLife = red.status === 'ROUTED' ? lj.getKingmakerLifecycle({ tenantId: TA, lifecycleId: red.lifecycleId }) : undefined;
  check('OH-04 a YELLOW idea waits as a scope brief (no program); a RED idea parks at Founder Review Pending with no program and no estimate',
    yellow.status === 'ROUTED' && yellow.riskClass === 'YELLOW' && yellow.stage === 'SCOPE_BRIEF_PENDING_APPROVAL' && !yellow.build.kingmaker?.programId && Boolean(yellow.build.kingmaker?.briefId)
      && red.status === 'ROUTED' && red.riskClass === 'RED' && red.stage === 'FOUNDER_REVIEW_PENDING' && redLife?.publicStatusPlain === 'Founder Review Pending'
      && !redLife?.programId && redLife?.estimate?.estimated === false,
    JSON.stringify([yellow.status === 'ROUTED' ? yellow.riskClass : yellow, red.status === 'ROUTED' ? red.riskClass : red]));

  const again = ci.routeProposedBuildToKingmaker({ runtime: rt, buildId: proposed.build!.buildId, tenantId: TA, requesterUserId: 'operator-amy', operatorConfirmed: true });
  const TB = 'tenant-orph-b';
  const crossBefore = lj.listKingmakerLifecycles(TB).length;
  const cross = ci.routeProposedBuildToKingmaker({ runtime: rt, buildId: proposed.build!.buildId, tenantId: TB, requesterUserId: 'intruder', operatorConfirmed: true });
  check('OH-05 re-confirming is idempotent (the same lifecycle, nothing new); routing a build from another tenant is REFUSED TENANT_MISMATCH and enters nothing there',
    again.status === 'ROUTED' && again.idempotent === true && again.lifecycleId === r.lifecycleId && lj.listKingmakerLifecycles(TA).filter((l) => l.lifecycleId === r.lifecycleId).length === 1
      && cross.status === 'REFUSED' && cross.code === 'TENANT_MISMATCH' && cross.build === null && lj.listKingmakerLifecycles(TB).length === crossBefore
      && audit(TB).some((e) => e.mutationType === 'companion_ideation.route_refused'));

  // ── HTTP ──
  const app = express();
  app.use('/api/operating', express.json(), operatingRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/operating`;
  const post = async (p: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  try {
    // Loopback ROOT = the sovereign owner session (tenant "primary").
    const idea = await post('/kingmaker/ideation/turn', { conversationId: 'conv-http', transcript: 'what if we built a tiny word counter for the notes page' });
    const sel = await post('/kingmaker/ideation/turn', { conversationId: 'conv-http', transcript: 'build that' });
    const buildId = sel.json.data?.build?.buildId;
    const confirmed = await post('/kingmaker/ideation/confirm', { buildId, confirm: true });
    const nonRoot = await post('/kingmaker/ideation/confirm', { buildId, confirm: true }, { authorization: `Bearer ${opsToken}` });
    const foreign = new ci.CompanionIdeationRuntime(process.env.SOLOMON_COMPANION_IDEA_STORE);
    foreign.captureFromTurn('conv-foreign', 'what if we built a shared calendar for the crew', TB);
    const foreignBuild = foreign.select('conv-foreign', 'build that', TB).build!;
    const foreignTry = await post('/kingmaker/ideation/confirm', { buildId: foreignBuild.buildId, confirm: true }, { 'x-tenant-id': TB });
    check('OH-06 HTTP (ROOT): turn captures, turn proposes, confirm enters the lifecycle in the ROOT session\'s tenant; a non-ROOT session is 403; another tenant\'s build (even naming it in x-tenant-id) is 404',
      idea.json.data?.kind === 'idea-captured' && sel.json.data?.kind === 'build-proposed' && confirmed.status === 200 && confirmed.json.data?.status === 'ROUTED'
        && lj.getKingmakerLifecycle({ tenantId: 'primary', lifecycleId: confirmed.json.data.lifecycleId })?.requesterUserId === 'root-owner'
        && nonRoot.status === 403 && foreignTry.status === 404 && foreignTry.json.error === 'BUILD_NOT_FOUND'
        && foreign.getBuild(foreignBuild.buildId)?.state === 'PROPOSED',
      JSON.stringify({ idea: idea.json.data?.kind, sel: sel.json.data?.kind, confirmed: confirmed.status, nonRoot: nonRoot.status, foreign: foreignTry.status }));

    const pipeNonRoot = await post('/pipeline', { request: 'Build a recipe card printer for the kitchen.', approved: true }, { authorization: `Bearer ${opsToken}` });
    const primaryLifecycles = lj.listKingmakerLifecycles('primary').length;
    const planOnly = await post('/pipeline', { request: 'Build a recipe card printer for the kitchen.', approved: 'true' });
    check('OH-07 /pipeline: a non-ROOT session is 403; approved:"true" (a string) is not approval → plan only, nothing materialized, audited operating_pipeline.planned under the operator',
      pipeNonRoot.status === 403 && planOnly.status === 200 && planOnly.json.data?.materialization?.approved === false && planOnly.json.data?.executions?.length === 0
        && planOnly.json.data?.approvedBy === null && lj.listKingmakerLifecycles('primary').length === primaryLifecycles
        && audit('primary').some((e) => e.mutationType === 'operating_pipeline.planned' && e.userId === 'root-owner'),
      JSON.stringify({ nonRoot: pipeNonRoot.status, planOnly: planOnly.json.data?.materialization?.approved }));

    const materialized = await post('/pipeline', { request: 'Build a recipe card printer for the kitchen.', approved: true }, { 'x-tenant-id': TB });
    const mat = materialized.json.data?.materialization?.materialized;
    const matAudit = audit('primary').find((e) => e.mutationType === 'operating_pipeline.materialized');
    check('OH-08 /pipeline approved:true → materialized in the ROOT session\'s tenant (a forged x-tenant-id is ignored): lifecycle + tasks + execution packages, audited operating_pipeline.materialized under the operator',
      materialized.status === 200 && Boolean(mat?.lifecycleId) && lj.getKingmakerLifecycle({ tenantId: 'primary', lifecycleId: mat.lifecycleId }) !== undefined
        && lj.getKingmakerLifecycle({ tenantId: TB, lifecycleId: mat.lifecycleId }) === undefined
        && mat.taskIds.length > 0 && materialized.json.data.executions.length === mat.taskIds.length && materialized.json.data.approvedBy === 'root-owner'
        && Boolean(matAudit) && matAudit!.userId === 'root-owner',
      JSON.stringify({ status: materialized.status, mat, executions: materialized.json.data?.executions?.length, error: materialized.json.message }));

    // OH-09 — the operator who asked is the lifecycle's requester, so they cannot approve their own YELLOW brief.
    const yellowPipe = await post('/pipeline', { request: 'Research the feasibility of a tide-chart widget for the dock.', approved: true });
    const yMat = yellowPipe.json.data?.materialization?.materialized;
    const yLife = yMat?.lifecycleId ? lj.getKingmakerLifecycle({ tenantId: 'primary', lifecycleId: yMat.lifecycleId }) : undefined;
    const selfApprove = await post('/kingmaker/scope-brief/transition', { briefId: yMat?.scopeBriefId, decision: 'APPROVE' });
    const briefAfterSelf = yMat?.scopeBriefId ? lj.getScopeBrief({ tenantId: 'primary', briefId: yMat.scopeBriefId }) : undefined;
    const selfRefusedAudit = audit('primary').some((e) => e.mutationType === 'kingmaker_lifecycle.scope_brief_refused' && e.userId === 'root-owner'
      && JSON.parse(e.payloadJson).briefId === yMat?.scopeBriefId);
    const distinct = await post('/kingmaker/scope-brief/transition', { briefId: yMat?.scopeBriefId, decision: 'APPROVE' }, { authorization: `Bearer ${opsToken}` });
    check('OH-09 a YELLOW /pipeline request records the ROOT operator as the lifecycle requester (not "system-transformation-engine"): their own approval of the brief is REFUSED (audited) and it stays pending; a distinct approver can approve it',
      yellowPipe.status === 200 && yellowPipe.json.data?.materialization?.plan?.riskClass === 'YELLOW' && Boolean(yMat?.scopeBriefId)
        && yLife?.requesterUserId === 'root-owner' && yLife?.riskClass === 'YELLOW'
        && selfApprove.status === 403 && briefAfterSelf?.status === 'PENDING_APPROVAL' && selfRefusedAudit
        && distinct.status === 200 && distinct.json.data?.decision === 'APPROVE',
      JSON.stringify({ status: yellowPipe.status, risk: yellowPipe.json.data?.materialization?.plan?.riskClass, requester: yLife?.requesterUserId, self: [selfApprove.status, selfApprove.json.error], brief: briefAfterSelf?.status, selfRefusedAudit, distinct: [distinct.status, distinct.json.error ?? distinct.json.data?.decision] }));
  } finally {
    server.close();
  }
  await bw.whenKingmakerWorkerIdle();

  console.log(`\nkingmaker-orphans-homed ${passed}/${TOTAL}`);
  rmSync(root, { recursive: true, force: true });
  if (passed !== TOTAL) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

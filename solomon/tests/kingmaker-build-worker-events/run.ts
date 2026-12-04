#!/usr/bin/env tsx
/**
 * KINGMAKER BUILD WORKER — EVENT-DRIVEN proof. Surfaces react to EVENTS, never timers or polling.
 *
 *   build queue (a program becomes QUEUED) ──publishes──▶ `build_program.claimable` on the control-plane event bus
 *   Kingmaker build worker (subscribed) ──────────────────▶ exactly ONE iteration per event, serialized
 *
 * Hermetic: temp SQLite, temp Vault (through the process-wide shared accessor), a stub coder injected through the
 * worker's own `generate` seam (every call still runs as a governed heavy sub-task). Scenarios:
 *   EV-01  importing the operating router installs the autorun subscriber on the bus; the kill switch answers
 *   EV-02  a GREEN lifecycle entry → one claimable event → exactly ONE worker run, triggered by that event
 *   EV-03  no BuildSpec → that one run BLOCKS the program ACCEPTANCE_TESTS_REQUIRED (no model call)
 *   EV-04  redelivering the same event (same idempotency key) does not run the worker again
 *   EV-05  BLOCKED → QUEUED without a BuildSpec is declined (audited), no run; the program just waits
 *   EV-06  BLOCKED → QUEUED WITH a BuildSpec → one run → COMPLETE with a receipt → Vault STAGED, visible through
 *          the shared Vault handle
 *   EV-07  kill switch SOLOMON_KINGMAKER_WORKER_AUTORUN=0 → no run (audited), program stays QUEUED; switching it
 *          back on runs nothing by itself (no event, no run — nothing polls)
 *   EV-08  a burst of 3 events → 3 runs, strictly one at a time (never two in flight, generator never overlapped)
 *   EV-09  a founder-approved (operator-attended) program's event is declined — the worker never runs for it
 *   EV-10  a YELLOW scope brief approved by a distinct approver enqueues → its event → one run
 *   EV-11  a memory-pressure deferral requeues WITHOUT re-announcing (no hot retry loop): one run, one event
 *   EV-12  every autorun decision is on the tenant's governed audit chain
 *   EV-13  the run claims the ANNOUNCED program: an older spec-less QUEUED program (its unblock declined) never
 *          takes a newer program's event — the newer program is built, the older one is left untouched
 *   EV-14  same with an older silently-requeued DEFERRED program; and an event whose program is no longer
 *          claimable runs IDLE instead of taking the leftover
 *   EV-15  a kill-switch-off backlog is not drained by the next event (only the announced program runs); the ROOT
 *          run-once path (no programId) still drains the queue oldest-first
 *   EV-16  HTTP, the trigger is gated like the run-once route: an unblock (BLOCKED → QUEUED with a BuildSpec) by a
 *          SUPPORT account from another tenant, by a ROOT whose home tenant is another tenant, by a non-ROOT operator
 *          of the same tenant cannot move state over HTTP; a direct internal runtime caller without verified ROOT
 *          authority queues work but starts NO build (audited ROOT_IN_TENANT_REQUIRED; no coder call); the ROOT operator of that
 *          tenant unblocking it runs exactly one build
 *   EV-17  HTTP, one serialized tail for both paths: with autorun ON, a ROOT run-once issued while an event-driven
 *          run is in flight waits for it — both programs build, never two runs (or two coder calls) at once, and
 *          the telemetry counts the direct run on the same tail
 *   EV-18  HTTP, the worker's own routes demand the autorun's authority: a ROOT homed in another tenant naming this
 *          tenant (header, body or query) is refused 403 ROOT_IN_TENANT_REQUIRED on spec, run-once and runs (no spec,
 *          no run, no coder call; audited on the caller's own chain only); unnamed, the route acts in the session's
 *          home tenant; the tenant's own ROOT builds the program
 *   EV-19  a deferred program that no event will take is SURFACED: listQueuedAwaitingOperator and GET
 *          /build-worker/runs list it with its REQUEUED/DEFERRED_RETRYABLE run; a QUEUED program whose event run is
 *          still pending on the tail is not listed; the tenant's ROOT block-then-unblock builds it and clears the list
 *
 * (EV-05/06/13 unblock at the runtime level as a ROOT operator of the tenant — actorAuthority is what the route
 * resolves from the session — so their declines are the BuildSpec rule, not the authority rule proven in EV-16.)
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-bw-events-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.SOLOMON_OPENDEV_DIR = join(runtimeRoot, 'open-dev');
process.env.SOLOMON_VAULT_DIR = join(runtimeRoot, 'vault');
process.env.SOLOMON_CAPABILITY_AUDIT_FILE = join(runtimeRoot, 'no-capability-audit.json');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN;
delete process.env.SOLOMON_PRIMARY_OWNER_EMAIL;

const TOTAL = 19;
let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

const WORKER = 'kingmaker-build-worker';
const GREEN_SPEC = 'Build a small text utility: slugify(text) turns a title into a URL slug.';
const COMPONENTS = [{ id: 'slugify', name: 'slugify', purpose: 'slugify(text) lowercases and hyphenates a title', path: 'src/slugify.js', dependsOn: [], acceptance: ['slugify(" Hello World! ") is "hello-world"'] }];
const ACCEPTANCE_TESTS = [{ componentId: 'slugify', files: [{ path: 'test/slugify.test.js', content: `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slugify } from '../src/slugify.js';\ntest('slugify', () => { assert.equal(slugify(' Hello World! '), 'hello-world'); });\n` }] }];
const SCAFFOLD = [{ path: 'package.json', content: JSON.stringify({ name: 'slug-utils', type: 'module', scripts: { test: 'node --test' } }, null, 2) }];
const SLUGIFY = `export function slugify(text) {\n  return String(text).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');\n}\n`;
const buildSpec = () => ({ spec: GREEN_SPEC, scaffold: SCAFFOLD, components: COMPONENTS, acceptanceTests: ACCEPTANCE_TESTS, maxAttemptsPerComponent: 1 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  console.log('\n=== KINGMAKER BUILD WORKER — EVENT-DRIVEN ===');
  const { initDb, getGovernanceStorage, exportReplayProof } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const bus = await import('../../server/src/runtime/control-plane/event-bus.js');
  const bp = await import('../../server/src/runtime/build-program-queue-runtime.js');
  const lj = await import('../../server/src/runtime/kingmaker-lifecycle-join.js');
  const bw = await import('../../server/src/runtime/kingmaker-build-worker.js');
  const { getSharedVault, resetSharedVaults } = await import('../../server/src/runtime/capability-vault.js');
  await initDb();
  const TENANTS = ['tenant-ev-a', 'tenant-ev-kill', 'tenant-ev-burst', 'tenant-ev-founder', 'tenant-ev-yellow', 'tenant-ev-defer', 'tenant-ev-probe', 'tenant-ev-older', 'tenant-ev-backlog', 'primary', 'tenant-ev-foreign', 'tenant-ev-await'];
  for (const t of TENANTS) createTenant(t, t, 'standard');
  resetSharedVaults();

  const claimableEvents = (tenantId: string, programId?: string) => getGovernanceStorage().read('t', (db) => (db.prepare(
    "SELECT id, idempotencyKey, payloadJson FROM meta_system_events WHERE tenantId = ? AND eventType = 'build_program.claimable' ORDER BY createdAt ASC",
  ).all(tenantId) as Array<{ id: string; idempotencyKey: string; payloadJson: string }>)
    .map((row) => ({ ...row, payload: JSON.parse(row.payloadJson) as { programId: string; cause: string } }))
    .filter((row) => !programId || row.payload.programId === programId));
  const auditTypes = (tenantId: string): string[] => exportReplayProof(tenantId).events.map((e: { mutationType: string }) => e.mutationType);
  const auditRows = (tenantId: string, mutationType: string) => (getGovernanceStorage().read('t', (db) => db.prepare(
    'SELECT userId, entityId, payloadJson FROM governed_mutation_events WHERE tenantId = ? AND mutationType = ? ORDER BY sequence ASC',
  ).all(tenantId, mutationType)) as Array<{ userId: string; entityId: string; payloadJson: string }>)
    .map((row) => ({ ...row, payload: JSON.parse(row.payloadJson) as Record<string, unknown> }));
  const declines = (tenantId: string, programId: string) => auditRows(tenantId, 'build_worker.autorun_declined').filter((row) => row.entityId === programId);
  // What the operating route resolves from a ROOT operator's authenticated session, for runtime-level unblocks.
  const rootOf = (tenantId: string) => ({ role: 'ROOT', homeTenantId: tenantId });

  // ── EV-01: the operating router installs the subscriber on load ─────────────────────────────────────────
  await import('../../server/src/routes/operating.js');
  process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN = '0';
  const probe = await bus.publishSystemEvent({ tenantId: 'tenant-ev-probe', userId: 'probe', eventType: bp.BUILD_PROGRAM_CLAIMABLE_EVENT, payload: { programId: '', cause: 'created' }, idempotencyKey: 'probe-1' });
  delete process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN;
  const probeResult = probe.subscriberResults.find((r) => r.subscriberId === bw.KINGMAKER_WORKER_AUTORUN_SUBSCRIBER_ID);
  check('EV-01 loading the operating router subscribes the build worker to build_program.claimable (kill switch answered, nothing ran)',
    Boolean(probeResult) && probeResult!.handled === false && /SOLOMON_KINGMAKER_WORKER_AUTORUN=0/.test(probeResult!.detail) && bw.listBuildWorkerRuns('tenant-ev-probe').length === 0,
    JSON.stringify(probe.subscriberResults));

  // Replace the router's production deps with this suite's stub coder (same subscriber id → replaced, not doubled).
  const gen = { calls: 0, inFlight: 0, maxInFlight: 0, deferNext: false, delayMs: 25 };
  const generate = async (input: { goal: string }) => {
    gen.calls += 1;
    gen.inFlight += 1;
    gen.maxInFlight = Math.max(gen.maxInFlight, gen.inFlight);
    try {
      await sleep(gen.delayMs); // long enough that two unserialized runs WOULD overlap
      if (gen.deferNext) {
        gen.deferNext = false;
        throw Object.assign(new Error('MEMORY_PRESSURE_DEFERRED: the box needs the RAM'), { code: 'MEMORY_PRESSURE_DEFERRED', retryable: true });
      }
      void input;
      return { files: [{ path: 'src/slugify.js', content: SLUGIFY }], provenance: { modelGenerated: true, providerId: 'stub-coder', note: 'events suite stub' } };
    } finally {
      gen.inFlight -= 1;
    }
  };
  const observed: Array<{ runId: string; eventId: string; programId: string | null; outcome: string; reasonCode: string }> = [];
  bw.installKingmakerBuildWorkerAutorun({
    workerId: WORKER,
    deps: () => ({ vault: getSharedVault(), generate: generate as never, decompositionModel: null }),
    onRun: (run, event) => observed.push({ runId: run.runId, eventId: event.id, programId: run.programId, outcome: run.outcome, reasonCode: run.reasonCode }),
  });

  // ── EV-02 / EV-03: GREEN entry → one event → one run → BLOCKED (no BuildSpec) ──────────────────────────
  const TA = 'tenant-ev-a';
  const green = lj.enterKingmakerLifecycle({ tenantId: TA, title: 'Slug utils', requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
  assert.equal(green.riskClass, 'GREEN');
  const programA = green.program!.programId;
  await bw.whenKingmakerWorkerIdle();
  const eventsA = claimableEvents(TA, programA);
  const runsA = bw.listBuildWorkerRuns(TA);
  check('EV-02 a GREEN lifecycle entry publishes ONE claimable event and the worker runs exactly ONE iteration for it',
    eventsA.length === 1 && eventsA[0].payload.cause === 'created' && runsA.length === 1 && observed.length === 1
      && observed[0].eventId === eventsA[0].id && observed[0].programId === programA,
    JSON.stringify({ events: eventsA.length, runs: runsA.length, observed }));
  check('EV-03 that run finds no BuildSpec → program BLOCKED ACCEPTANCE_TESTS_REQUIRED, and no model was called',
    runsA[0].outcome === 'BLOCKED' && runsA[0].reasonCode === 'ACCEPTANCE_TESTS_REQUIRED' && bp.getBuildProgram({ tenantId: TA, programId: programA })!.status === 'BLOCKED' && gen.calls === 0,
    `${runsA[0].outcome}/${runsA[0].reasonCode} calls=${gen.calls}`);

  // ── EV-04: redelivery of the same event is deduped by the bus — still one run ─────────────────────────────
  const replay = await bus.publishSystemEvent({ tenantId: TA, userId: 'redelivery', eventType: bp.BUILD_PROGRAM_CLAIMABLE_EVENT, payload: eventsA[0].payload, idempotencyKey: eventsA[0].idempotencyKey });
  await bw.whenKingmakerWorkerIdle();
  check('EV-04 redelivering the same claimable event (same idempotency key) is a replay: no second run',
    replay.replayed === true && replay.subscriberResults.length === 0 && bw.listBuildWorkerRuns(TA).length === 1);

  // ── EV-05: unblocked WITHOUT a spec → declined ──────────────────────────────────────────────────────────
  const unblockedBare = bp.transitionBuildProgram({ tenantId: TA, programId: programA, toStatus: 'QUEUED', actorId: 'operator-amy', reason: 'retry without a spec', actorAuthority: rootOf(TA) });
  await bw.whenKingmakerWorkerIdle();
  const declined = claimableEvents(TA, programA).at(-1)!;
  const declinedA = declines(TA, programA);
  check('EV-05 BLOCKED → QUEUED without a BuildSpec (even by the tenant\'s ROOT operator) is announced but declined (NO_BUILD_SPEC, audited): no run, the program waits QUEUED',
    unblockedBare.ok && declined.payload.cause === 'unblocked' && bw.listBuildWorkerRuns(TA).length === 1
      && bp.getBuildProgram({ tenantId: TA, programId: programA })!.status === 'QUEUED'
      && declinedA.length === 1 && declinedA[0].payload.reason === 'NO_BUILD_SPEC',
    JSON.stringify(declinedA.map((d) => d.payload)));

  // ── EV-06: BLOCKED → QUEUED WITH a spec → one run → COMPLETE → Vault STAGED ─────────────────────────────
  bp.transitionBuildProgram({ tenantId: TA, programId: programA, toStatus: 'BLOCKED', actorId: 'operator-amy', reason: 'attach the spec first' });
  const attached = bw.attachBuildSpec({ tenantId: TA, programId: programA, spec: buildSpec(), attachedBy: 'operator-amy' });
  assert.ok(attached.ok, JSON.stringify(attached));
  bp.transitionBuildProgram({ tenantId: TA, programId: programA, toStatus: 'QUEUED', actorId: 'operator-amy', reason: 'spec attached', actorAuthority: rootOf(TA) });
  await bw.whenKingmakerWorkerIdle();
  const runsA2 = bw.listBuildWorkerRuns(TA);
  const built = runsA2[0];
  const staged = built.vaultId ? getSharedVault().get(built.vaultId) : undefined;
  check('EV-06 BLOCKED → QUEUED with a BuildSpec → exactly one more run → COMPLETE with a receipt → Vault STAGED (visible on the shared Vault handle)',
    runsA2.length === 2 && built.outcome === 'COMPLETE' && built.reasonCode === 'VALIDATED' && Boolean(built.receiptId)
      && bp.getBuildProgram({ tenantId: TA, programId: programA })!.status === 'COMPLETE' && staged?.status === 'STAGED'
      && staged.lifecycle?.tenantId === TA && staged.lifecycle?.lifecycleId === green.lifecycle.lifecycleId,
    `${built.outcome}/${built.reasonCode}: ${built.reason}`);

  // ── EV-07: kill switch ─────────────────────────────────────────────────────────────────────────────────
  const TK = 'tenant-ev-kill';
  process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN = '0';
  const killed = lj.enterKingmakerLifecycle({ tenantId: TK, title: 'Killed autorun', requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
  await bw.whenKingmakerWorkerIdle();
  const whileOff = bw.listBuildWorkerRuns(TK).length;
  delete process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN;
  await sleep(60);
  await bw.whenKingmakerWorkerIdle();
  check('EV-07 SOLOMON_KINGMAKER_WORKER_AUTORUN=0 → the event is audited as autorun_disabled and nothing runs; turning it back on runs nothing by itself (no event, no run)',
    claimableEvents(TK, killed.program!.programId).length === 1 && whileOff === 0 && bw.listBuildWorkerRuns(TK).length === 0
      && bp.getBuildProgram({ tenantId: TK, programId: killed.program!.programId })!.status === 'QUEUED' && auditTypes(TK).includes('build_worker.autorun_disabled'));

  // ── EV-08: a burst serializes ──────────────────────────────────────────────────────────────────────────
  const TB = 'tenant-ev-burst';
  const before = bw.kingmakerWorkerAutorunState();
  const callsBefore = gen.calls;
  const burst = [1, 2, 3].map((n) => {
    const entered = lj.enterKingmakerLifecycle({ tenantId: TB, title: `Burst ${n}`, requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
    // Attached in the same tick as the event: the run itself starts only after this synchronous block.
    assert.ok(bw.attachBuildSpec({ tenantId: TB, programId: entered.program!.programId, spec: buildSpec(), attachedBy: 'operator-amy' }).ok);
    return entered.program!.programId;
  });
  await bw.whenKingmakerWorkerIdle();
  const after = bw.kingmakerWorkerAutorunState();
  const burstRuns = bw.listBuildWorkerRuns(TB);
  check('EV-08 a burst of 3 claimable events → exactly 3 runs, each building a different program, strictly one at a time (never 2 in flight; the coder never overlapped)',
    after.scheduled - before.scheduled === 3 && burstRuns.length === 3 && new Set(burstRuns.map((r) => r.programId)).size === 3
      && burst.every((id) => bp.getBuildProgram({ tenantId: TB, programId: id })!.status === 'COMPLETE')
      && after.maxConcurrentObserved === 1 && after.inFlight === 0 && gen.maxInFlight === 1 && gen.calls - callsBefore === 3,
    JSON.stringify({ before, after, maxInFlight: gen.maxInFlight, runs: burstRuns.map((r) => [r.programId, r.outcome, r.reasonCode]) }));

  // ── EV-09: founder-approved program → declined ─────────────────────────────────────────────────────────
  const TF = 'tenant-ev-founder';
  const founder = bp.createBuildProgram({ tenantId: TF, projectName: 'Founder-approved RED build', brief: 'approved red', blueprint: 'CAPABILITY_BUILD', satisfiedGates: ['FOUNDER_REVIEW'], source: 'founder_review:rev_events' }).program;
  await bw.whenKingmakerWorkerIdle();
  check('EV-09 a founder-approved (operator-attended) program is announced, but the worker declines it: no run, it stays QUEUED',
    claimableEvents(TF, founder.programId).length === 1 && bw.listBuildWorkerRuns(TF).length === 0
      && bp.getBuildProgram({ tenantId: TF, programId: founder.programId })!.status === 'QUEUED' && auditTypes(TF).includes('build_worker.autorun_declined'));

  // ── EV-10: YELLOW approval enqueues → event → one run ──────────────────────────────────────────────────
  const TY = 'tenant-ev-yellow';
  const yellow = lj.enterKingmakerLifecycle({ tenantId: TY, title: 'Tide research', requestPlain: 'Research the feasibility of a tide-chart widget for the dock.', requesterUserId: 'operator-amy' });
  assert.equal(yellow.riskClass, 'YELLOW');
  await bw.whenKingmakerWorkerIdle();
  const beforeApproval = bw.listBuildWorkerRuns(TY).length;
  const approved = lj.decideScopeBrief({ tenantId: TY, briefId: yellow.brief!.briefId, decision: 'APPROVE', approver: { approverId: 'operator-bo', authMethod: 'SESSION' } });
  assert.ok(approved.ok && approved.decision === 'APPROVE');
  await bw.whenKingmakerWorkerIdle();
  const yellowRuns = bw.listBuildWorkerRuns(TY);
  check('EV-10 a YELLOW brief waits (no event, no run) until a distinct approver approves it; the enqueue is announced and runs once',
    beforeApproval === 0 && approved.ok && approved.decision === 'APPROVE' && claimableEvents(TY, approved.program.programId).length === 1
      && yellowRuns.length === 1 && yellowRuns[0].programId === approved.program.programId);

  // ── EV-11: deferral requeue is not re-announced ────────────────────────────────────────────────────────
  const TD = 'tenant-ev-defer';
  gen.deferNext = true;
  const deferred = lj.enterKingmakerLifecycle({ tenantId: TD, title: 'Deferred build', requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
  assert.ok(bw.attachBuildSpec({ tenantId: TD, programId: deferred.program!.programId, spec: buildSpec(), attachedBy: 'operator-amy' }).ok);
  await bw.whenKingmakerWorkerIdle();
  await sleep(60);
  await bw.whenKingmakerWorkerIdle();
  const deferRuns = bw.listBuildWorkerRuns(TD);
  check('EV-11 a memory-pressure deferral requeues the program WITHOUT announcing it again: one event, one run (REQUEUED), no hot retry loop',
    deferRuns.length === 1 && deferRuns[0].outcome === 'REQUEUED' && deferRuns[0].reasonCode === 'DEFERRED_RETRYABLE'
      && claimableEvents(TD, deferred.program!.programId).length === 1 && bp.getBuildProgram({ tenantId: TD, programId: deferred.program!.programId })!.status === 'QUEUED',
    JSON.stringify(deferRuns.map((r) => [r.outcome, r.reasonCode, r.reason])));

  // ── EV-12: audited ─────────────────────────────────────────────────────────────────────────────────────
  const tA = auditTypes(TA);
  check('EV-12 every event-driven run is on the tenant\'s governed chain (claimed → run_finished), with the declines and the kill switch recorded',
    ['build_worker.claimed', 'build_worker.run_finished', 'build_worker.autorun_declined', 'build_program.spec_attached'].every((t) => tA.includes(t))
      && bw.listBuildWorkerRuns(TA).every((r) => r.auditEventIds.length > 0),
    tA.filter((t) => t.startsWith('build_')).join(','));

  // ── EV-13: an older spec-less QUEUED program never takes the announced program's run ──────────────────────
  const TX = 'tenant-ev-older';
  const olderX = lj.enterKingmakerLifecycle({ tenantId: TX, title: 'Older X', requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
  const xId = olderX.program!.programId;
  await bw.whenKingmakerWorkerIdle();
  assert.equal(bp.getBuildProgram({ tenantId: TX, programId: xId })!.status, 'BLOCKED');
  assert.ok(bp.transitionBuildProgram({ tenantId: TX, programId: xId, toStatus: 'QUEUED', actorId: 'operator-amy', reason: 'unblocked without a spec', actorAuthority: rootOf(TX) }).ok);
  await bw.whenKingmakerWorkerIdle();
  assert.equal(declines(TX, xId).at(-1)?.payload.reason, 'NO_BUILD_SPEC');
  const xRunsBefore = bw.listBuildWorkerRuns(TX).length;
  const observedBefore13 = observed.length;
  const newerY = lj.enterKingmakerLifecycle({ tenantId: TX, title: 'Newer Y', requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
  const yId = newerY.program!.programId;
  assert.ok(bw.attachBuildSpec({ tenantId: TX, programId: yId, spec: buildSpec(), attachedBy: 'operator-amy' }).ok);
  await bw.whenKingmakerWorkerIdle();
  const txRuns = bw.listBuildWorkerRuns(TX);
  const yEvent = claimableEvents(TX, yId);
  const yRun = observed.slice(observedBefore13);
  check('EV-13 an older spec-less QUEUED program (its unblock declined) never takes a newer program\'s event: the announced program is built, the older one is left QUEUED and untouched',
    xRunsBefore === 1 && txRuns.length === 2 && yEvent.length === 1 && yRun.length === 1 && yRun[0].eventId === yEvent[0].id
      && yRun[0].programId === yId && yRun[0].outcome === 'COMPLETE' && bp.getBuildProgram({ tenantId: TX, programId: yId })!.status === 'COMPLETE'
      && bp.getBuildProgram({ tenantId: TX, programId: xId })!.status === 'QUEUED' && txRuns.filter((r) => r.programId === xId).length === 1,
    JSON.stringify({ runs: txRuns.map((r) => [r.programId === xId ? 'X' : r.programId === yId ? 'Y' : r.programId, r.outcome, r.reasonCode]), yRun }));

  // ── EV-14: an older silently-requeued (deferred) program never takes the announced program's run ────────────
  const deferredId = deferred.program!.programId;
  assert.equal(bp.getBuildProgram({ tenantId: TD, programId: deferredId })!.status, 'QUEUED');
  const observedBefore14 = observed.length;
  const fresh = lj.enterKingmakerLifecycle({ tenantId: TD, title: 'Fresh build', requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
  const freshId = fresh.program!.programId;
  assert.ok(bw.attachBuildSpec({ tenantId: TD, programId: freshId, spec: buildSpec(), attachedBy: 'operator-amy' }).ok);
  await bw.whenKingmakerWorkerIdle();
  const freshRun = observed.slice(observedBefore14);
  // Re-announce the finished program (a fresh key, as a late duplicate announcement would carry): it is no longer
  // claimable, so the run is IDLE — the deferred leftover is still not taken in its place.
  await bus.publishSystemEvent({ tenantId: TD, userId: 'late-duplicate', eventType: bp.BUILD_PROGRAM_CLAIMABLE_EVENT, payload: { programId: freshId, cause: 'created', source: 'test' }, idempotencyKey: `late-duplicate:${freshId}` });
  await bw.whenKingmakerWorkerIdle();
  const lateRun = observed.slice(observedBefore14 + 1);
  check('EV-14 an older deferred (silently requeued) program never takes a newer program\'s event; a late event for a program that is no longer claimable runs IDLE instead of taking the leftover',
    freshRun.length === 1 && freshRun[0].programId === freshId && freshRun[0].outcome === 'COMPLETE'
      && lateRun.length === 1 && lateRun[0].outcome === 'IDLE' && lateRun[0].programId === null
      && bp.getBuildProgram({ tenantId: TD, programId: deferredId })!.status === 'QUEUED'
      && bw.listBuildWorkerRuns(TD).filter((r) => r.programId === deferredId).length === 1,
    JSON.stringify({ freshRun, lateRun }));

  // ── EV-15: a kill-switch backlog is not drained by the next event; the ROOT run-once path still drains ─────
  const TQ = 'tenant-ev-backlog';
  process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN = '0';
  const backlog = lj.enterKingmakerLifecycle({ tenantId: TQ, title: 'Backlog', requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
  const backlogId = backlog.program!.programId;
  await bw.whenKingmakerWorkerIdle();
  delete process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN;
  const announcedQ = lj.enterKingmakerLifecycle({ tenantId: TQ, title: 'Announced', requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
  const announcedId = announcedQ.program!.programId;
  assert.ok(bw.attachBuildSpec({ tenantId: TQ, programId: announcedId, spec: buildSpec(), attachedBy: 'operator-amy' }).ok);
  await bw.whenKingmakerWorkerIdle();
  const afterEvent = bw.listBuildWorkerRuns(TQ);
  const backlogStillQueued = bp.getBuildProgram({ tenantId: TQ, programId: backlogId })!.status === 'QUEUED';
  const drained = await bw.runKingmakerBuildWorkerOnce({ tenantId: TQ, workerId: WORKER, triggeredBy: 'root-operator', deps: { vault: getSharedVault(), generate: generate as never, decompositionModel: null } });
  check('EV-15 a kill-switch-off backlog is not drained by the next event (only the announced program runs); the ROOT run-once path (no programId) still drains oldest-first',
    afterEvent.length === 1 && afterEvent[0].programId === announcedId && afterEvent[0].outcome === 'COMPLETE' && backlogStillQueued
      && drained.programId === backlogId && drained.outcome === 'BLOCKED' && drained.reasonCode === 'ACCEPTANCE_TESTS_REQUIRED',
    JSON.stringify({ afterEvent: afterEvent.map((r) => [r.programId, r.outcome]), drained: [drained.programId, drained.outcome, drained.reasonCode] }));

  // ── EV-16 / EV-17: over HTTP, real accounts + bearer sessions + the real optional-auth middleware ─────────────
  const auth = await import('../../server/src/storage/auth-accounts.js');
  const { optionalAuthSessionMiddleware } = await import('../../server/src/runtime/account-auth.js');
  const { operatingRouter } = await import('../../server/src/routes/operating.js');
  const TP = 'primary';
  const TFOREIGN = 'tenant-ev-foreign';
  const owner = auth.createBootstrapRootAccount({ username: 'root-owner', email: 'root-owner@solomon.local', password: 'Root-Owner-9!x' });
  const managed = (username: string, role: string, defaultTenantId: string, password: string) => {
    auth.createManagedAccount({ actorAccountId: owner.account.id, username, email: `${username}@solomon.local`, password, role: role as never, defaultTenantId });
    return auth.loginWithCredentials(username, password).sessionToken;
  };
  const ownerToken = auth.loginWithCredentials('root-owner', 'Root-Owner-9!x').sessionToken;
  const supportForeignToken = managed('support-foreign', 'SUPPORT', TFOREIGN, 'Support-Foreign-9!x');
  const rootForeignToken = managed('root-foreign', 'ROOT', TFOREIGN, 'Root-Foreign-9!x');
  const operatorPrimaryToken = managed('operator-primary', 'OPERATOR', TP, 'Operator-Primary-9!x');
  const app = express();
  app.use('/api/operating', optionalAuthSessionMiddleware, express.json(), operatingRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/operating`;
  // tenantHeader null → no x-tenant-id header at all (the route's tenant then comes from the body/query or the session).
  const headersFor = (token: string, tenantHeader: string | null): Record<string, string> => ({
    'content-type': 'application/json', authorization: `Bearer ${token}`, ...(tenantHeader === null ? {} : { 'x-tenant-id': tenantHeader }),
  });
  const post = async (p: string, body: unknown, token: string, tenantHeader: string | null = TP) => {
    const res = await fetch(base + p, { method: 'POST', headers: headersFor(token, tenantHeader), body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  const get = async (p: string, token: string, tenantHeader: string | null = TP) => {
    const res = await fetch(base + p, { method: 'GET', headers: headersFor(token, tenantHeader) });
    return { status: res.status, json: await res.json() as any };
  };
  try {
    // ── EV-16: only a ROOT operator of the program's own tenant turns an unblock into a build ───────────────────
    const target = lj.enterKingmakerLifecycle({ tenantId: TP, title: 'Unblock target', requestPlain: GREEN_SPEC, requesterUserId: 'root-owner' });
    const targetId = target.program!.programId;
    await bw.whenKingmakerWorkerIdle();
    assert.equal(bp.getBuildProgram({ tenantId: TP, programId: targetId })!.status, 'BLOCKED');
    assert.ok(bw.attachBuildSpec({ tenantId: TP, programId: targetId, spec: buildSpec(), attachedBy: 'root-owner' }).ok);
    const runsBefore16 = bw.listBuildWorkerRuns(TP).length;
    const callsBefore16 = gen.calls;
    const reblock = () => assert.ok(bp.transitionBuildProgram({ tenantId: TP, programId: targetId, toStatus: 'BLOCKED', actorId: 'root-owner', reason: 'reset for the next caller' }).ok);
    const supportRunOnce = await post('/build-worker/run-once', {}, supportForeignToken);
    // State changes now demand ROOT before a move; a foreign ROOT must also use its own tenant.
    const foreignAttempts: Array<{ who: string; status: number; error: string; stillBlocked: boolean }> = [];
    for (const [who, token] of [['SUPPORT@foreign', supportForeignToken], ['ROOT@foreign', rootForeignToken]] as const) {
      const moved = await post('/build-program/transition', { programId: targetId, toStatus: 'QUEUED', reason: `unblock by ${who}` }, token);
      await bw.whenKingmakerWorkerIdle();
      foreignAttempts.push({ who, status: moved.status, error: String(moved.json.error ?? ''), stillBlocked: bp.getBuildProgram({ tenantId: TP, programId: targetId })!.status === 'BLOCKED' });
    }
    const attempts: Array<{ who: string; status: number; error: string; stillBlocked: boolean }> = [];
    for (const [who, token] of [['OPERATOR@primary', operatorPrimaryToken]] as const) {
      const moved = await post('/build-program/transition', { programId: targetId, toStatus: 'QUEUED', reason: `unblock by ${who}` }, token);
      await bw.whenKingmakerWorkerIdle();
      attempts.push({ who, status: moved.status, error: String(moved.json.error ?? ''), stillBlocked: bp.getBuildProgram({ tenantId: TP, programId: targetId })!.status === 'BLOCKED' });
    }
    // A runtime caller with no session binding at all.
    assert.ok(bp.transitionBuildProgram({ tenantId: TP, programId: targetId, toStatus: 'QUEUED', actorId: 'some-runtime-caller', reason: 'no session' }).ok);
    await bw.whenKingmakerWorkerIdle();
    reblock();
    const refused = declines(TP, targetId).filter((d) => d.payload.reason === 'ROOT_IN_TENANT_REQUIRED');
    const noRunYet = bw.listBuildWorkerRuns(TP).length === runsBefore16 && gen.calls === callsBefore16;
    const byRole = refused.map((d) => `${String(d.payload.actorRole)}@${String(d.payload.actorHomeTenantId)}`);
    // The tenant's own ROOT operator: exactly one build.
    const rootMove = await post('/build-program/transition', { programId: targetId, toStatus: 'QUEUED', reason: 'unblock by the tenant ROOT' }, ownerToken);
    await bw.whenKingmakerWorkerIdle();
    const runs16 = bw.listBuildWorkerRuns(TP);
    check('EV-16 HTTP transitions refuse non-ROOT and foreign ROOT before state moves; an internal caller without ROOT authority queues work but starts no build; own ROOT then runs exactly one',
      supportRunOnce.status === 403 && supportRunOnce.json.error === 'ROOT_REQUIRED'
        && foreignAttempts.length === 2 && foreignAttempts.every((a) => a.status === 403 && a.stillBlocked)
        && foreignAttempts[0].error === 'ROOT_REQUIRED' && foreignAttempts[1].error === 'ROOT_IN_TENANT_REQUIRED'
        && attempts.length === 1 && attempts.every((a) => a.status === 403 && a.error === 'ROOT_REQUIRED' && a.stillBlocked) && noRunYet && refused.length === 1
        && byRole.join(',') === 'null@null' && refused[0].payload.movedBy === 'some-runtime-caller'
        && rootMove.status === 200 && runs16.length === runsBefore16 + 1 && runs16[0].programId === targetId && runs16[0].outcome === 'COMPLETE'
        && gen.calls === callsBefore16 + 1 && bp.getBuildProgram({ tenantId: TP, programId: targetId })!.status === 'COMPLETE',
      JSON.stringify({ supportRunOnce: supportRunOnce.status, foreignAttempts, attempts, noRunYet, byRole, rootMove: rootMove.status, runs: runs16.slice(0, 2).map((r) => [r.programId, r.outcome, r.reasonCode]) }));

    // ── EV-17: the ROOT run-once route joins the event autorun's serialized tail ────────────────────────────
    process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN = '0';
    const older = lj.enterKingmakerLifecycle({ tenantId: TP, title: 'Backlog A', requestPlain: GREEN_SPEC, requesterUserId: 'root-owner' });
    const olderId = older.program!.programId;
    assert.ok(bw.attachBuildSpec({ tenantId: TP, programId: olderId, spec: buildSpec(), attachedBy: 'root-owner' }).ok);
    await bw.whenKingmakerWorkerIdle();
    delete process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN;
    assert.equal(bp.getBuildProgram({ tenantId: TP, programId: olderId })!.status, 'QUEUED');
    gen.delayMs = 250; // a slow coder: an unserialized run-once WOULD reach its coder call while B's is still running
    gen.maxInFlight = 0;
    const state0 = bw.kingmakerWorkerAutorunState();
    const observedBefore17 = observed.length;
    const newer = lj.enterKingmakerLifecycle({ tenantId: TP, title: 'Event B', requestPlain: GREEN_SPEC, requesterUserId: 'root-owner' });
    const newerId = newer.program!.programId;
    assert.ok(bw.attachBuildSpec({ tenantId: TP, programId: newerId, spec: buildSpec(), attachedBy: 'root-owner' }).ok);
    await sleep(5); // let the event's run start (its coder call alone takes 250 ms)
    const inFlightWhenPosted = bw.kingmakerWorkerAutorunState().inFlight;
    const direct = await post('/build-worker/run-once', {}, ownerToken);
    const eventRunDoneBeforeDirect = observed.slice(observedBefore17).some((o) => o.programId === newerId);
    await bw.whenKingmakerWorkerIdle();
    gen.delayMs = 25;
    const state1 = bw.kingmakerWorkerAutorunState();
    const eventRun = observed.slice(observedBefore17).find((o) => o.programId === newerId);
    check('EV-17 with autorun ON, a ROOT run-once posted while an event-driven run is in flight waits on the same serialized tail: both programs build (the event run first), never two runs or two coder calls at once, and the direct run is counted on that tail',
      inFlightWhenPosted === 1 && direct.status === 200 && direct.json.data?.run?.programId === olderId && direct.json.data?.run?.outcome === 'COMPLETE'
        && eventRunDoneBeforeDirect && eventRun?.outcome === 'COMPLETE'
        && bp.getBuildProgram({ tenantId: TP, programId: olderId })!.status === 'COMPLETE' && bp.getBuildProgram({ tenantId: TP, programId: newerId })!.status === 'COMPLETE'
        && gen.maxInFlight === 1 && state1.maxConcurrentObserved === 1 && state1.inFlight === 0
        && state1.scheduledDirect - state0.scheduledDirect === 1 && state1.scheduledByEvent - state0.scheduledByEvent === 1 && state1.scheduled - state0.scheduled === 2,
      JSON.stringify({ inFlightWhenPosted, direct: [direct.status, direct.json.data?.run?.programId === olderId ? 'A' : direct.json.data?.run?.programId, direct.json.data?.run?.outcome, direct.json.error], eventRunDoneBeforeDirect, eventRun, maxInFlight: gen.maxInFlight, state0, state1 }));

    // ── EV-18: run-once, spec and runs demand the SAME authority as the autorun: a ROOT in their OWN tenant ─────
    const foreignRefusalsBefore18 = auditRows(TFOREIGN, 'build_worker.route_refused').length;
    const primaryRefusalsBefore18 = auditRows(TP, 'build_worker.route_refused').length;
    // A ROOT homed in another tenant cannot reach this tenant's worker by naming it (header, body or query): the
    // spec attach, the direct build and the run listing are all refused 403 ROOT_IN_TENANT_REQUIRED, audited on the
    // caller's OWN chain (a header never writes into another tenant's chain). With no tenant named, the route acts
    // in the session's home tenant — never a silent 'primary'. The tenant's own ROOT still builds the program.
    const p18 = lj.enterKingmakerLifecycle({ tenantId: TP, title: 'Foreign-ROOT target', requestPlain: GREEN_SPEC, requesterUserId: 'root-owner' });
    const p18Id = p18.program!.programId;
    await bw.whenKingmakerWorkerIdle();
    assert.equal(bp.getBuildProgram({ tenantId: TP, programId: p18Id })!.status, 'BLOCKED');
    const foreignSpec = await post('/build-program/spec', { programId: p18Id, spec: buildSpec() }, rootForeignToken, TP);
    const specAfterForeign = bw.getBuildSpec({ tenantId: TP, programId: p18Id });
    const ownerSpec = await post('/build-program/spec', { programId: p18Id, spec: buildSpec() }, ownerToken, TP);
    process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN = '0'; // the owner's unblock queues it without an autorun
    const ownerUnblock = await post('/build-program/transition', { programId: p18Id, toStatus: 'QUEUED', reason: 'queued for run-once' }, ownerToken, TP);
    await bw.whenKingmakerWorkerIdle();
    delete process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN;
    assert.equal(bp.getBuildProgram({ tenantId: TP, programId: p18Id })!.status, 'QUEUED');
    const primaryRunsBefore18 = bw.listBuildWorkerRuns(TP).length;
    const callsBefore18 = gen.calls;
    const foreignRunHeader = await post('/build-worker/run-once', {}, rootForeignToken, TP);
    const foreignRunBody = await post('/build-worker/run-once', { tenantId: TP }, rootForeignToken, null);
    const foreignListQuery = await get(`/build-worker/runs?tenantId=${TP}`, rootForeignToken, null);
    const foreignListHeader = await get('/build-worker/runs', rootForeignToken, TP);
    await bw.whenKingmakerWorkerIdle();
    const untouched = bw.listBuildWorkerRuns(TP).length === primaryRunsBefore18 && gen.calls === callsBefore18
      && bp.getBuildProgram({ tenantId: TP, programId: p18Id })!.status === 'QUEUED';
    // No tenant named → the foreign ROOT's OWN tenant (nothing queued there → IDLE), and its own run listing.
    const foreignOwn = await post('/build-worker/run-once', {}, rootForeignToken, null);
    const foreignOwnList = await get('/build-worker/runs', rootForeignToken, null);
    const refusedRows = auditRows(TFOREIGN, 'build_worker.route_refused').slice(foreignRefusalsBefore18);
    const refusedOnPrimary = auditRows(TP, 'build_worker.route_refused').slice(primaryRefusalsBefore18);
    const refusals = [foreignSpec, foreignRunHeader, foreignRunBody, foreignListQuery, foreignListHeader];
    // The tenant's own ROOT: run-once builds the program.
    const ownerRun = await post('/build-worker/run-once', {}, ownerToken, TP);
    check('EV-18 run-once, spec and runs admit only a ROOT in their OWN tenant (the autorun\'s authority): a ROOT homed in another tenant naming this one by header, body or query is refused 403 ROOT_IN_TENANT_REQUIRED (no spec, no run, no coder call; audited on the caller\'s own chain only); unnamed, the route acts in the caller\'s home tenant; the tenant\'s ROOT builds it',
      refusals.every((r) => r.status === 403 && r.json.error === 'ROOT_IN_TENANT_REQUIRED') && specAfterForeign === undefined
        && ownerSpec.status === 200 && ownerUnblock.status === 200 && untouched
        && foreignOwn.status === 200 && foreignOwn.json.data?.run?.tenantId === TFOREIGN && foreignOwn.json.data?.run?.outcome === 'IDLE'
        && foreignOwnList.status === 200 && Array.isArray(foreignOwnList.json.data?.runs) && foreignOwnList.json.data.runs.length === 1
        && foreignOwnList.json.data.runs.every((r: { tenantId: string }) => r.tenantId === TFOREIGN)
        && refusedRows.length === 5 && refusedRows.every((r) => r.userId === 'root-foreign' && r.payload.reason === 'ROOT_IN_TENANT_REQUIRED'
          && r.payload.homeTenantId === TFOREIGN && r.payload.requestedTenantId === TP)
        && refusedRows.map((r) => r.entityId).join(',') === 'build-program/spec,build-worker/run-once,build-worker/run-once,build-worker/runs,build-worker/runs'
        && refusedOnPrimary.length === 0
        && ownerRun.status === 200 && ownerRun.json.data?.run?.programId === p18Id && ownerRun.json.data?.run?.outcome === 'COMPLETE'
        && bp.getBuildProgram({ tenantId: TP, programId: p18Id })!.status === 'COMPLETE',
      JSON.stringify({ refusals: refusals.map((r) => [r.status, r.json.error]), specAfterForeign: Boolean(specAfterForeign), ownerSpec: ownerSpec.status, ownerUnblock: ownerUnblock.status, untouched,
        foreignOwn: [foreignOwn.status, foreignOwn.json.data?.run?.tenantId, foreignOwn.json.data?.run?.outcome], foreignOwnList: [foreignOwnList.status, foreignOwnList.json.data?.runs?.length],
        refusedRows: refusedRows.map((r) => [r.userId, r.entityId, r.payload]), refusedOnPrimary: refusedOnPrimary.length, ownerRun: [ownerRun.status, ownerRun.json.data?.run?.outcome, ownerRun.json.error] }));

    // ── EV-19: a deferred program no event will take is surfaced to the operator ──────────────────────────
    const awaitingDirect = bw.listQueuedAwaitingOperator(TD);
    const rootDeferToken = managed('root-defer', 'ROOT', TD, 'Root-Defer-9!x');
    const listed = await get('/build-worker/runs', rootDeferToken, null);
    const listedAwaiting = (listed.json.data?.awaitingOperator ?? []) as Array<{ programId: string; lastRun: { outcome: string; reasonCode: string } | null }>;
    // A QUEUED program whose event run is still pending on the tail is NOT awaiting the operator.
    const TW = 'tenant-ev-await';
    gen.delayMs = 250;
    const w1 = lj.enterKingmakerLifecycle({ tenantId: TW, title: 'Await 1', requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
    assert.ok(bw.attachBuildSpec({ tenantId: TW, programId: w1.program!.programId, spec: buildSpec(), attachedBy: 'operator-amy' }).ok);
    const w2 = lj.enterKingmakerLifecycle({ tenantId: TW, title: 'Await 2', requestPlain: GREEN_SPEC, requesterUserId: 'operator-amy' });
    assert.ok(bw.attachBuildSpec({ tenantId: TW, programId: w2.program!.programId, spec: buildSpec(), attachedBy: 'operator-amy' }).ok);
    await sleep(5);
    const w2QueuedWithPendingRun = bp.getBuildProgram({ tenantId: TW, programId: w2.program!.programId })!.status === 'QUEUED';
    const awaitingWhilePending = bw.listQueuedAwaitingOperator(TW);
    await bw.whenKingmakerWorkerIdle();
    gen.delayMs = 25;
    const bothBuilt = [w1, w2].every((w) => bp.getBuildProgram({ tenantId: TW, programId: w.program!.programId })!.status === 'COMPLETE');
    // The tenant's ROOT blocks, then unblocks it (it carries a BuildSpec): that announces it again → one run.
    const deferRunsBefore = bw.listBuildWorkerRuns(TD).length;
    const blockIt = await post('/build-program/transition', { programId: deferredId, toStatus: 'BLOCKED', reason: 'operator saw it awaiting' }, rootDeferToken, TD);
    const unblockIt = await post('/build-program/transition', { programId: deferredId, toStatus: 'QUEUED', reason: 'retry the deferred build' }, rootDeferToken, TD);
    await bw.whenKingmakerWorkerIdle();
    const deferRunsAfter = bw.listBuildWorkerRuns(TD);
    const listedAfter = await get('/build-worker/runs', rootDeferToken, null);
    check('EV-19 a deferred program no event will take is surfaced (runtime + GET /build-worker/runs awaitingOperator, with its REQUEUED/DEFERRED_RETRYABLE run); a QUEUED program with a pending event run is not listed; the tenant ROOT\'s block-then-unblock builds it and clears the list',
      awaitingDirect.length === 1 && awaitingDirect[0].programId === deferredId && awaitingDirect[0].lastRun?.outcome === 'REQUEUED' && awaitingDirect[0].lastRun?.reasonCode === 'DEFERRED_RETRYABLE'
        && listed.status === 200 && listedAwaiting.length === 1 && listedAwaiting[0].programId === deferredId && listedAwaiting[0].lastRun?.outcome === 'REQUEUED'
        && w2QueuedWithPendingRun && awaitingWhilePending.length === 0 && bothBuilt
        && blockIt.status === 200 && unblockIt.status === 200 && deferRunsAfter.length === deferRunsBefore + 1
        && deferRunsAfter[0].programId === deferredId && deferRunsAfter[0].outcome === 'COMPLETE'
        && bp.getBuildProgram({ tenantId: TD, programId: deferredId })!.status === 'COMPLETE'
        && listedAfter.status === 200 && Array.isArray(listedAfter.json.data?.awaitingOperator) && listedAfter.json.data.awaitingOperator.length === 0
        && bw.listQueuedAwaitingOperator(TD).length === 0,
      JSON.stringify({ awaitingDirect, listed: [listed.status, listedAwaiting], w2QueuedWithPendingRun, awaitingWhilePending, bothBuilt, blockIt: blockIt.status, unblockIt: unblockIt.status,
        deferRuns: deferRunsAfter.slice(0, 2).map((r) => [r.programId === deferredId ? 'D' : r.programId, r.outcome, r.reasonCode]), listedAfter: [listedAfter.status, listedAfter.json.data?.awaitingOperator] }));
  } finally {
    server.close();
  }

  console.log(`\nkingmaker-build-worker-events ${passed}/${TOTAL}`);
  rmSync(runtimeRoot, { recursive: true, force: true });
  if (passed !== TOTAL) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

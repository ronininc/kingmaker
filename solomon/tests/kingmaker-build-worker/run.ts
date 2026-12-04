#!/usr/bin/env tsx
/**
 * KINGMAKER BUILD WORKER proof — Solomon's self-building loop, closed.
 *
 *   GREEN idea → build queue → worker claims → BuildSpec (operator acceptance tests) → build-to-spec on a
 *   sandboxed copy, every coder call a governed heavy sub-task → receipt ONLY when every component is TESTED
 *   and the full suite passes → COMPLETE → lifecycle VALIDATED → Vault STAGED (never auto-approved).
 *
 * Hermetic: temp SQLite, temp Vault, stubbed local model via globalThis.fetch (the REAL generator runs, so the
 * coder-slot eviction contract is observed on every call). Scenarios:
 *   (a) converging model → COMPLETE with receipt → Vault STAGED, not APPROVED; worker cannot approve its own entry
 *   (b) model that never passes → BLOCKED / EXHAUSTED, no receipt, nothing in the Vault
 *   (c) no acceptance tests → BLOCKED ACCEPTANCE_TESTS_REQUIRED, no model call
 *   (d) RED / founder-gated programs are never claimed (the queue moves past them)
 *   (e) two workers racing the claim (in-process AND across two OS processes) → exactly one claims
 *   plus: the authorizer admits code-build only inside the sandbox; the ROOT route runs exactly one iteration, in
 *   the ROOT session's own tenant, and refuses (ROOT_IN_TENANT_REQUIRED, audited) a request naming another tenant.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-build-worker-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.SOLOMON_OPENDEV_DIR = join(runtimeRoot, 'open-dev');
process.env.SOLOMON_VAULT_DIR = join(runtimeRoot, 'vault');
process.env.SOLOMON_CAPABILITY_AUDIT_FILE = join(runtimeRoot, 'no-capability-audit.json');
process.env.NODE_ENV = 'test';
// The chat and coder residency checks must address the SAME synthetic server,
// independent of the parent shell's endpoint. Every request to it is intercepted below.
const STUB_ENDPOINT = 'http://127.0.0.1:19434';
process.env.SOLOMON_OLLAMA_ENDPOINT = STUB_ENDPOINT;
process.env.SOLOMON_LOCAL_CODING_MODEL_URL = STUB_ENDPOINT;
delete process.env.SOLOMON_CODEGEN_KEEP_ALIVE;
// This suite proves the DIRECT path (runKingmakerBuildWorkerOnce and the ROOT run-once route), one explicit
// iteration at a time. Importing the operating router installs the event-driven autorun, which would claim the
// same programs on their `build_program.claimable` events and race these explicit runs — so its kill switch is
// thrown here. The event path (one run per event, serialized, kill switch, BLOCKED without a BuildSpec) is
// proven separately in tests/kingmaker-build-worker-events.
process.env.SOLOMON_KINGMAKER_WORKER_AUTORUN = '0';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');
const TSX = fileURLToPath(new URL('../../server/node_modules/tsx/dist/cli.mjs', import.meta.url));
const CHILD = fileURLToPath(new URL('./claim-child.ts', import.meta.url));

const TOTAL = 17;
let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

const WORKER = 'kingmaker-build-worker';
const WC_ASSERT = 'wordCount of two spaced words should be 2';
const SPEC = 'Build a small text utility library: slugify(text) turns a title into a URL slug; wordCount(text) counts words separated by any whitespace.';
const COMPONENTS = [
  { id: 'slugify', name: 'slugify', purpose: 'slugify(text) lowercases and hyphenates a title', path: 'src/slugify.js', dependsOn: [], acceptance: ['slugify(" Hello World! ") is "hello-world"'] },
  { id: 'word-count', name: 'wordCount', purpose: 'wordCount(text) counts whitespace-separated words', path: 'src/word-count.js', dependsOn: [], acceptance: ['wordCount("a  b") is 2'] },
];
const ACCEPTANCE_TESTS = [
  { componentId: 'slugify', files: [{ path: 'test/slugify.test.js', content: `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slugify } from '../src/slugify.js';\ntest('slugify', () => { assert.equal(slugify(' Hello World! '), 'hello-world'); });\n` }] },
  { componentId: 'word-count', files: [{ path: 'test/word-count.test.js', content: `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { wordCount } from '../src/word-count.js';\ntest('wordCount', () => { assert.equal(wordCount('a  b'), 2, '${WC_ASSERT}'); });\n` }] },
];
const SCAFFOLD = [
  { path: 'package.json', content: JSON.stringify({ name: 'text-utils', type: 'module', scripts: { test: 'node --test' } }, null, 2) },
  { path: 'README.md', content: '# text utils\n' },
];
const SOURCES = {
  slugify: `export function slugify(text) {\n  return String(text).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');\n}\n`,
  wordCountBuggy: `export function wordCount(text) {\n  return String(text).split(' ').length;\n}\n`,
  wordCountFixed: `export function wordCount(text) {\n  return String(text).trim().split(/\\s+/).filter(Boolean).length;\n}\n`,
};
const buildSpec = (extra: Record<string, unknown> = {}) => ({ spec: SPEC, scaffold: SCAFFOLD, components: COMPONENTS, acceptanceTests: ACCEPTANCE_TESTS, maxAttemptsPerComponent: 2, ...extra });

interface StubCall { component: string; occupant: string | null; owner: string | null; activeInferences: number; keepAlive: unknown }

function runChild(tenantId: string, workerId: string, startAt: number): Promise<{ workerId: string; claimed: string | null }> {
  return new Promise((resolveChild, reject) => {
    const child = spawn(process.execPath, ['--experimental-sqlite', '--no-warnings', TSX, CHILD, runtimeRoot, tenantId, workerId, String(startAt)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { err += String(d); });
    child.on('close', (code) => {
      const line = out.trim().split('\n').filter(Boolean).pop() ?? '';
      if (code !== 0) return reject(new Error(`claim child exited ${code}: ${err.slice(-400)}`));
      try { resolveChild(JSON.parse(line)); } catch { reject(new Error(`claim child printed no JSON: ${out} ${err.slice(-400)}`)); }
    });
  });
}

async function main(): Promise<void> {
  console.log('\n=== KINGMAKER BUILD WORKER ===');
  const { initDb, getGovernanceStorage, exportReplayProof } = await import('../../server/src/storage/db.js');
  const bp = await import('../../server/src/runtime/build-program-queue-runtime.js');
  const lj = await import('../../server/src/runtime/kingmaker-lifecycle-join.js');
  const bw = await import('../../server/src/runtime/kingmaker-build-worker.js');
  const { createFileVault } = await import('../../server/src/runtime/capability-vault.js');
  const slot = await import('../../server/src/runtime/heavy-slot-manager.js');
  const sched = await import('../../server/src/runtime/inference-scheduler.js');
  const { operatingRouter } = await import('../../server/src/routes/operating.js');
  const { getRepoWorkspacesDir } = await import('../../server/src/utils/runtime-paths.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  await initDb();
  for (const t of ['tenant-bw-a', 'tenant-bw-b', 'tenant-bw-c', 'tenant-bw-d', 'tenant-bw-e', 'tenant-bw-e2', 'tenant-bw-route', 'primary']) createTenant(t, t, 'standard');

  const receiptsFor = (tenantId: string, programId: string): number => getGovernanceStorage().read('t', (db) => Number((db.prepare(
    'SELECT COUNT(*) AS n FROM solomon_build_validation_receipts WHERE tenantId = ? AND programId = ?',
  ).get(tenantId, programId) as { n: number }).n));

  // ── stubbed sovereign local coder ──
  const calls: StubCall[] = [];
  const stub = { wordCountAlwaysBuggy: false };
  const realFetch = globalThis.fetch;
  let workerFixtureOrigin = '';
  // The coder residency contract probes /api/ps and unloads (empty prompt + keep_alive 0) on the chat
  // endpoint; those are residency traffic, modelled here as "nothing resident", not coder calls.
  const residency = { psProbes: 0, unloads: [] as string[] };
  globalThis.fetch = (async (url: unknown, init: any) => {
    const origin = new URL(String(url)).origin;
    if (origin !== STUB_ENDPOINT) {
      if (workerFixtureOrigin && origin === workerFixtureOrigin) return realFetch(url as string, init);
      throw new Error('Only the stub coder and synthetic worker HTTP fixture are allowed.');
    }
    if (String(url).endsWith('/api/ps')) {
      residency.psProbes += 1;
      return { ok: true, status: 200, json: async () => ({ models: [] }) } as unknown as Response;
    }
    const peek = init?.body ? JSON.parse(String(init.body)) : {};
    if (peek.prompt === '' && peek.keep_alive === 0) {
      residency.unloads.push(String(peek.model));
      return { ok: true, status: 200, json: async () => ({ response: '' }) } as unknown as Response;
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const prompt = String(body.prompt ?? '');
    const component = /Implement the component "([^"]+)"/.exec(prompt)?.[1] ?? '?';
    const taskPart = prompt.slice(prompt.lastIndexOf('Task:'));
    const hadAssertion = /Actual test output:[\s\S]*wordCount of two spaced words should be 2/.test(taskPart);
    const state = slot.heavySlotState();
    calls.push({ component, occupant: state.occupant, owner: state.occupantOwner, activeInferences: sched.inferenceSchedulerState().active, keepAlive: body.keep_alive });
    const create = (path: string, content: string) => ({ edits: [{ path, old: '', new: content }] });
    const response = component === 'slugify' ? create('src/slugify.js', SOURCES.slugify)
      : component === 'wordCount' ? create('src/word-count.js', hadAssertion && !stub.wordCountAlwaysBuggy ? SOURCES.wordCountFixed : SOURCES.wordCountBuggy)
        : { edits: [] };
    return { ok: true, status: 200, json: async () => ({ response: JSON.stringify(response) }) } as unknown as Response;
  }) as typeof fetch;
  // Declare a small synthetic model's size so the REAL 8GB admission policy is exercised.
  // An un-sized tag receives the conservative large-model estimate and correctly holds on this box.
  // No model is loaded; live coder convergence and measured hardware weights remain separate proofs.
  process.env.SOLOMON_LOCAL_CODING_MODEL = 'stub-coder:1.5b';
  process.env.SOLOMON_LOCAL_CODING_MODEL_URL = STUB_ENDPOINT;

  const vault = createFileVault(join(runtimeRoot, 'vault'));
  const green = (tenantId: string, title: string) => {
    const entered = lj.enterKingmakerLifecycle({ tenantId, title, requestPlain: SPEC, requesterUserId: 'operator-amy' });
    assert.equal(entered.riskClass, 'GREEN', 'the text-utils request is GREEN');
    assert.ok(entered.program);
    return entered;
  };

  try {
    // ── (a) GREEN → COMPLETE with receipt → Vault STAGED ─────────────────────────────────────────
    const TA = 'tenant-bw-a';
    const a = green(TA, 'Text utils');
    const attached = bw.attachBuildSpec({ tenantId: TA, programId: a.program!.programId, spec: buildSpec(), attachedBy: 'operator-amy' });
    check('BW-01 a BuildSpec (scaffold + reviewed plan + operator acceptance tests) attaches to the queued program, audited',
      attached.ok && attached.record.spec.acceptanceTests.length === 2 && Boolean(attached.auditEventId), JSON.stringify(attached).slice(0, 300));

    const runA = await bw.runKingmakerBuildWorkerOnce({ tenantId: TA, workerId: WORKER, deps: { vault } });
    const programA = bp.getBuildProgram({ tenantId: TA, programId: a.program!.programId })!;
    const receiptA = runA.receiptId ? bp.getBuildValidationReceipt({ tenantId: TA, receiptId: runA.receiptId }) : undefined;
    check('BW-02 converging model → every component TESTED, program COMPLETE with a passing receipt (per-component + full-suite proofs)',
      runA.outcome === 'COMPLETE' && runA.reasonCode === 'VALIDATED' && programA.status === 'COMPLETE'
        && runA.components.length === 2 && runA.components.every((c) => c.truth === 'TESTED')
        && receiptA?.allPassed === true && receiptA.proofs.map((p) => p.name).join(',') === 'component:slugify,component:word-count,assembly:full-suite'
        && receiptA.proofs.every((p) => /exit=0/.test(p.evidence)),
      `${runA.outcome}/${runA.reasonCode}: ${runA.reason} :: ${JSON.stringify(receiptA?.proofs)} :: ${JSON.stringify(runA.components.map((c) => [c.id, c.truth, (c as { reason?: string }).reason]))}`);
    const wc = runA.components.find((c) => c.id === 'word-count')!;
    check('BW-03 the repair loop was real: wordCount converged on attempt 2 after its failing assertion was fed back',
      wc.attempts === 2, JSON.stringify(runA.components));

    const lifeA = lj.getKingmakerLifecycle({ tenantId: TA, lifecycleId: a.lifecycle.lifecycleId })!;
    const entryA = runA.vaultId ? vault.get(runA.vaultId) : undefined;
    check('BW-04 lifecycle join: VALIDATED → Vault as STAGED (not APPROVED), linked to the program + receipt, promoted by the worker',
      lifeA.stage === 'VAULTED' && lifeA.validationReceiptId === runA.receiptId && entryA?.status === 'STAGED'
        && entryA.lifecycle?.programId === programA.programId && entryA.lifecycle?.validationReceiptId === runA.receiptId && entryA.promotedBy === WORKER,
      `${lifeA.stage} ${entryA?.status} ${entryA?.promotedBy}`);
    const selfApprove = lj.transitionLifecycleVaultEntry({ vault, vaultId: runA.vaultId!, action: 'approve', identity: { approverId: WORKER, authMethod: 'SESSION' } });
    check('BW-05 the worker cannot approve its own Vault entry (distinct human approver still required); entry stays STAGED',
      !selfApprove.result.ok && vault.get(runA.vaultId!)?.status === 'STAGED', JSON.stringify(selfApprove.result));

    check('BW-06 EVICTION CONTRACT + GOVERNANCE: every coder call held the heavy slot as the budget-admitted coder, one inference, keep_alive "0", residency probed + coder unloaded; every call was an authorized heavy sub-task with an intact hash chain; slot released after',
      calls.length === 3 && calls.every((c) => c.occupant === 'coder-model' && /^coder:/.test(String(c.owner)) && c.activeInferences === 1 && c.keepAlive === '0')
        && residency.psProbes >= 3 && residency.unloads.length >= 3
        && runA.subtasks.length === 3 && runA.subtasks.every((s) => s.capability === 'code-build' && s.status === 'succeeded' && s.chainIntact)
        && slot.heavySlotState().occupant === null && sched.inferenceSchedulerState().active === 0,
      JSON.stringify({ calls, subtasks: runA.subtasks }));
    const scaffoldRoot = join(runtimeRoot, 'data', 'build-worker-scaffolds', TA);
    const scaffoldDirs = existsSync(scaffoldRoot) ? readdirSync(scaffoldRoot) : [];
    check('BW-07 the build happened on a sandboxed copy: the source repo has no src/, the copy has the built code + byte-identical operator tests, committed on the copy only',
      scaffoldDirs.length === 1 && !existsSync(join(scaffoldRoot, scaffoldDirs[0], 'src'))
        && runA.sandboxPath!.startsWith(getRepoWorkspacesDir()) && readFileSync(join(runA.sandboxPath!, 'src', 'word-count.js'), 'utf8').includes('\\s+')
        && readFileSync(join(runA.sandboxPath!, 'test', 'word-count.test.js'), 'utf8') === ACCEPTANCE_TESTS[1].files[0].content && Boolean(runA.commit),
      `${scaffoldDirs.join(',')} ${runA.sandboxPath} ${runA.commit}`);

    // ── (b) never passes → BLOCKED / EXHAUSTED, no receipt, nothing in the Vault ─────────────────
    const TB = 'tenant-bw-b';
    stub.wordCountAlwaysBuggy = true;
    const b = green(TB, 'Text utils stubborn');
    bw.attachBuildSpec({ tenantId: TB, programId: b.program!.programId, spec: buildSpec(), attachedBy: 'operator-amy' });
    const vaultBefore = vault.list().length;
    const runB = await bw.runKingmakerBuildWorkerOnce({ tenantId: TB, workerId: WORKER, deps: { vault } });
    stub.wordCountAlwaysBuggy = false;
    const programB = bp.getBuildProgram({ tenantId: TB, programId: b.program!.programId })!;
    check('BW-08 a model that never passes → program BLOCKED with EXHAUSTED; wordCount FAILED after its full budget, slugify still honestly TESTED',
      runB.outcome === 'BLOCKED' && runB.reasonCode === 'EXHAUSTED' && programB.status === 'BLOCKED'
        && runB.components.find((c) => c.id === 'word-count')?.truth === 'FAILED' && runB.components.find((c) => c.id === 'word-count')?.attempts === 2
        && runB.components.find((c) => c.id === 'slugify')?.truth === 'TESTED',
      `${runB.outcome}/${runB.reasonCode}: ${runB.reason}`);
    check('BW-09 no receipt was recorded, nothing entered the Vault, and the lifecycle never left BUILD_QUEUED',
      runB.receiptId === null && receiptsFor(TB, programB.programId) === 0 && vault.list().length === vaultBefore && runB.vaultId === null
        && lj.getKingmakerLifecycle({ tenantId: TB, lifecycleId: b.lifecycle.lifecycleId })!.stage === 'BUILD_QUEUED');

    // ── (c) no acceptance tests → BLOCKED ACCEPTANCE_TESTS_REQUIRED ─────────────────────────────
    const TC = 'tenant-bw-c';
    const c1 = green(TC, 'No spec at all');
    const c2 = green(TC, 'Spec without tests');
    const emptyTests = bw.attachBuildSpec({ tenantId: TC, programId: c2.program!.programId, spec: buildSpec({ acceptanceTests: [] }), attachedBy: 'operator-amy' });
    const callsBeforeC = calls.length;
    const runC1 = await bw.runKingmakerBuildWorkerOnce({ tenantId: TC, workerId: WORKER, deps: { vault } });
    const runC2 = await bw.runKingmakerBuildWorkerOnce({ tenantId: TC, workerId: WORKER, deps: { vault } });
    check('BW-10 no BuildSpec, or a BuildSpec with no acceptance tests → BLOCKED ACCEPTANCE_TESTS_REQUIRED; no model was ever called',
      emptyTests.ok && runC1.programId === c1.program!.programId && runC2.programId === c2.program!.programId
        && [runC1, runC2].every((r) => r.outcome === 'BLOCKED' && r.reasonCode === 'ACCEPTANCE_TESTS_REQUIRED' && r.receiptId === null)
        && bp.getBuildProgram({ tenantId: TC, programId: c1.program!.programId })!.status === 'BLOCKED'
        && bp.getBuildProgram({ tenantId: TC, programId: c2.program!.programId })!.status === 'BLOCKED' && calls.length === callsBeforeC,
      `${runC1.reasonCode} ${runC2.reasonCode} calls=${calls.length - callsBeforeC}`);

    // ── (d) RED / founder-gated never claimed ────────────────────────────────────────────────────
    const TD = 'tenant-bw-d';
    const red = lj.enterKingmakerLifecycle({ tenantId: TD, title: 'Diagnosis assistant', requestPlain: 'Give medical diagnosis advice to patients from their symptoms.', requesterUserId: 'operator-amy' });
    const gated = bp.createBuildProgram({ tenantId: TD, projectName: 'Launch product', brief: 'sell it' }).program; // PRODUCT_LAUNCH: FOUNDER_REVIEW unsatisfied
    const founderApproved = bp.createBuildProgram({ tenantId: TD, projectName: 'Founder-approved RED build', brief: 'approved red', blueprint: 'CAPABILITY_BUILD', satisfiedGates: ['FOUNDER_REVIEW'], source: 'founder_review:rev_test' }).program;
    const dGreen = green(TD, 'Green after red');
    const runD = await bw.runKingmakerBuildWorkerOnce({ tenantId: TD, workerId: WORKER, deps: { vault } });
    const runD2 = await bw.runKingmakerBuildWorkerOnce({ tenantId: TD, workerId: WORKER, deps: { vault } });
    check('BW-11 RED parks with no program; founder-gated and founder-approved RED programs stay QUEUED while the worker claims the GREEN one behind them, then goes IDLE',
      red.riskClass === 'RED' && red.program === undefined && runD.programId === dGreen.program!.programId
        && runD2.outcome === 'IDLE' && runD2.reasonCode === 'NOTHING_CLAIMABLE'
        && bp.getBuildProgram({ tenantId: TD, programId: gated.programId })!.status === 'QUEUED'
        && bp.getBuildProgram({ tenantId: TD, programId: founderApproved.programId })!.status === 'QUEUED',
      `${runD.programId} vs ${dGreen.program!.programId}; ${runD2.outcome}`);

    // ── (e) racing claims ───────────────────────────────────────────────────────────────────────
    const TE = 'tenant-bw-e';
    const eProg = green(TE, 'Race target');
    const [r1, r2] = await Promise.all([
      bw.runKingmakerBuildWorkerOnce({ tenantId: TE, workerId: 'worker-one', deps: { vault } }),
      bw.runKingmakerBuildWorkerOnce({ tenantId: TE, workerId: 'worker-two', deps: { vault } }),
    ]);
    const claimedIn = [r1, r2].filter((r) => r.programId === eProg.program!.programId);
    check('BW-12 two in-process workers race one queued program → exactly one claims it, the other is IDLE',
      claimedIn.length === 1 && [r1, r2].filter((r) => r.outcome === 'IDLE').length === 1, `${r1.outcome}/${r1.programId} ${r2.outcome}/${r2.programId}`);

    const TE2 = 'tenant-bw-e2';
    const e2 = bp.createBuildProgram({ tenantId: TE2, projectName: 'Cross-process race', brief: 'race', blueprint: 'CAPABILITY_BUILD' }).program;
    const startAt = Date.now() + 4000;
    const [p1, p2] = await Promise.all([runChild(TE2, 'proc-worker-one', startAt), runChild(TE2, 'proc-worker-two', startAt)]);
    const winners = [p1, p2].filter((p) => p.claimed === e2.programId);
    check('BW-13 two OS processes race the same WAL database → exactly one claims (compare-and-swap), the program is IN_PROGRESS once',
      winners.length === 1 && [p1, p2].filter((p) => p.claimed === null).length === 1
        && bp.getBuildProgram({ tenantId: TE2, programId: e2.programId })!.status === 'IN_PROGRESS',
      JSON.stringify([p1, p2]));

    // ── authorizer: code-build only inside this run's sandbox ────────────────────────────────────
    const sandboxRoot = runA.sandboxPath!;
    const authorize = bw.createBuildWorkerAuthorizer({ tenantId: TA, workerId: WORKER, sandboxRoot });
    const who = { tenantId: TA, userId: WORKER, authority: 'EXECUTE_AUTONOMOUS' as const };
    const inSandbox = await authorize({ id: 'x', capability: 'code-build', weight: 'heavy', input: { tenantId: TA, copyPath: sandboxRoot } }, who);
    const outside = await authorize({ id: 'x', capability: 'code-build', weight: 'heavy', input: { tenantId: TA, copyPath: runtimeRoot } }, who);
    const otherTenant = await authorize({ id: 'x', capability: 'code-build', weight: 'heavy', input: { tenantId: TB, copyPath: sandboxRoot } }, who);
    const outward = await authorize({ id: 'x', capability: 'code-build', weight: 'heavy', sideEffect: 'outward', input: { tenantId: TA, copyPath: sandboxRoot } }, who);
    const otherCap = await authorize({ id: 'x', capability: 'send-email', weight: 'heavy', input: {} }, who);
    check('BW-14 the fail-closed authorizer admits code-build only in the worker\'s own sandbox (outside path, other tenant, outward effect, other capability all denied)',
      inSandbox.allowed && !outside.allowed && /SANDBOX_ONLY/.test(outside.reason) && !otherTenant.allowed && !outward.allowed && !otherCap.allowed);

    // ── audit + durable run rows ─────────────────────────────────────────────────────────────────
    const auditA = exportReplayProof(TA).events.map((e: { mutationType: string }) => e.mutationType).filter((t: string) => t.startsWith('build_worker.'));
    check('BW-15 every step is audited on the tenant\'s governed chain and recorded as a durable worker-run row (tenant-scoped)',
      ['build_worker.claimed', 'build_worker.sandbox_opened', 'build_worker.subtask', 'build_worker.run_finished'].every((t) => auditA.includes(t))
        && bw.listBuildWorkerRuns(TA).length === 1 && bw.listBuildWorkerRuns(TB).length === 1 && bw.listBuildWorkerRuns(TA)[0].receiptId === runA.receiptId,
      auditA.join(','));

    // ── ROOT route: one iteration per call, no timers — in the ROOT session's OWN tenant ────────────────
    // The loopback ROOT is the sovereign owner, homed in the local primary tenant: the route acts there. A request
    // naming another tenant is refused ROOT_IN_TENANT_REQUIRED (the autorun's authority), and that tenant's
    // program is left untouched.
    const TR = 'primary';
    const TOTHER = 'tenant-bw-route';
    const rProg = green(TR, 'Route target');
    const otherProg = green(TOTHER, 'Other-tenant route target');
    const app = express();
    app.use('/api/operating', express.json(), operatingRouter);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/operating`;
    workerFixtureOrigin = new URL(base).origin;
    try {
      const post = async (tenant = TR) => realFetch(`${base}/build-worker/run-once`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tenant-id': tenant }, body: '{}' });
      const first = await post();
      const firstBody = await first.json() as { ok: boolean; data?: { run: { outcome: string; reasonCode: string; programId: string; workerId: string } } };
      const second = await post();
      const secondBody = await second.json() as { ok: boolean; data?: { run: { outcome: string } } };
      check('BW-16 POST /api/operating/build-worker/run-once (loopback ROOT, its own tenant) runs exactly ONE iteration as the fixed worker identity; the next call finds nothing',
        first.status === 200 && firstBody.data?.run.programId === rProg.program!.programId && firstBody.data?.run.workerId === WORKER
          && firstBody.data?.run.reasonCode === 'ACCEPTANCE_TESTS_REQUIRED' && second.status === 200 && secondBody.data?.run.outcome === 'IDLE',
        `${first.status} ${JSON.stringify(firstBody).slice(0, 300)} / ${second.status} ${JSON.stringify(secondBody).slice(0, 200)}`);
      const foreign = await post(TOTHER);
      const foreignBody = await foreign.json() as { ok: boolean; error?: string; auditEventId?: string | null };
      check('BW-17 the same loopback ROOT naming ANOTHER tenant (x-tenant-id) is refused 403 ROOT_IN_TENANT_REQUIRED, audited on its own chain; that tenant\'s program is not claimed and no worker run is recorded there',
        foreign.status === 403 && foreignBody.error === 'ROOT_IN_TENANT_REQUIRED' && Boolean(foreignBody.auditEventId)
          && bw.listBuildWorkerRuns(TOTHER).length === 0
          && bp.getBuildProgram({ tenantId: TOTHER, programId: otherProg.program!.programId })!.status === 'QUEUED'
          && exportReplayProof(TR).events.some((e: { mutationType: string }) => e.mutationType === 'build_worker.route_refused'),
        `${foreign.status} ${JSON.stringify(foreignBody).slice(0, 300)}`);
    } finally {
      server.close();
    }
  } finally {
    globalThis.fetch = realFetch;
  }

  console.log(`\nkingmaker-build-worker ${passed}/${TOTAL}`);
  rmSync(runtimeRoot, { recursive: true, force: true });
  if (passed !== TOTAL) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== KINGMAKER BUILD WORKER: PASS ===');
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

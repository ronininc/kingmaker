#!/usr/bin/env tsx
// CAPABILITY SEARCH PIPELINE — acceptance proof.
//
// One gap, end to end: gap spec → search/pin/advisories → research → contained trial → proposal → glue build,
// stopping at the owner's tap. The stages themselves are proven by their own suites; this proves the
// sequencing and the authority around it, hermetically (every stage injected, no network, no sandbox run):
// a step the owner's authority does not cover stops the run; an unproven trial never reaches a proposal unless
// an owner-tap reason parks it; a commit is proposed once; a glue build is attached only to a GREEN program
// with a proven trial and build authority. ACT-01/02 prove the activation continuation refuses to activate
// anything without an authorizing principal, a proposal for that exact commit, and a Vault entry.

import { join } from 'node:path';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-capability-search-pipeline-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import type { CapabilitySearchPipelineDeps } from '../../server/src/runtime/capability-search-pipeline.js';
import type { GapResolution } from '../../server/src/runtime/capability-gap-specs.js';
import type { CandidateRecord } from '../../server/src/runtime/github-capability-contracts.js';

const TENANT = 'tenant-capability-search-pipeline';
const TOTAL = 11;
const SHA = 'a'.repeat(40);

async function main(): Promise<void> {
  const { initDb, appendAuditEvent } = await import('../../server/src/storage/db.js');
  const pipeline = await import('../../server/src/runtime/capability-search-pipeline.js');
  const specs = await import('../../server/src/runtime/capability-gap-specs.js');
  const { CAPABILITY_SEARCH_AUDIT, CAPABILITY_SEARCH_ENTITY } = await import('../../server/src/runtime/github-capability-contracts.js');
  const activation = await import('../../server/src/runtime/capability-activation-continuation.js');
  await initDb();
  let passed = 0;

  const searchable = specs.listCuratedGapKeys().map((key) => specs.gapSpecForKey(key)).filter((spec) => spec !== null);
  const ownerTestKey = specs.listCuratedGapKeys().find((key) => specs.needsOwnerTestForKey(key) !== null);
  assert.ok(searchable.length > 0, 'at least one curated gap is searchable');
  const spec = searchable[0]!;

  const candidate = (over: Partial<CandidateRecord> = {}): CandidateRecord => ({
    gapKey: spec.key, fullName: 'fixtures/glue-candidate', url: 'https://github.com/fixtures/glue-candidate', defaultBranch: 'main',
    pinnedSha: SHA, spdx: 'MIT', licenceClass: 'permissive', stars: 120, forks: 4, pushedAt: '2026-09-01T00:00:00Z', archived: false,
    inactive: false, sizeKb: 300, primaryLanguage: 'JavaScript', openAdvisories: [], scorecard: null, platformFit: 'partial',
    score: 70, scoreReasons: [], snapshotSha256: 'f'.repeat(64), ...over,
  });
  const resolution = (c: CandidateRecord, licence: string | null = c.spdx): GapResolution => ({
    capabilityKey: spec.key, specKey: spec.key, status: 'RESOLVED', why: 'resolved', searchSource: 'saved-run', candidate: c,
    resource: {
      id: `github:${c.fullName}@${c.pinnedSha}`, name: spec.capability, kind: 'tool', capabilities: [spec.capability], license: licence,
      description: 'structured', pinnedSha: c.pinnedSha, advisories: c.openAdvisories,
      activity: { pushedAt: c.pushedAt, archived: c.archived, monthsSincePush: 1, inactive: c.inactive },
    },
    provenance: null,
  });
  const research = (route: 'glue-build' | 'clean-room' | 'no-fit') => ({
    route, reasons: route === 'no-fit' ? ['platform mismatch'] : [], eligibleUnderStandingPermission: route !== 'no-fit',
    buildSpec: route === 'glue-build' ? { spec: 'glue', scaffold: [{ path: 'package.json', content: '{}' }], acceptanceTests: [{ componentId: 'glue', files: [{ path: 'test/glue.test.mjs', content: 'import test from "node:test"; test("ok", () => {});' }] }] } : undefined,
    auditEventIds: [],
  });
  const receipt = (over: Record<string, unknown> = {}) => ({
    receiptId: 'trial_1', gapKey: spec.key, fullName: 'fixtures/glue-candidate', pinnedSha: SHA, passed: true, executed: true, exitCode: 0,
    timedOut: false, peakRssMb: 40, memoryBudgetMb: spec.memoryBudgetMb, withinBudget: true, networkDenied: true, logsSha256: 'b'.repeat(64),
    isolation: 'contained', containment: 'macos-sandbox-exec', reasons: [], logsDir: null, ...over,
  });
  type Calls = { resolve: number; research: number; trial: number; propose: number; attach: number; keepWorkdirs: boolean | undefined };
  const harness = (over: Partial<CapabilitySearchPipelineDeps> & { riskClass?: string; trialOver?: Record<string, unknown>; route?: 'glue-build' | 'clean-room' | 'no-fit'; resolved?: GapResolution } = {}) => {
    const calls: Calls = { resolve: 0, research: 0, trial: 0, propose: 0, attach: 0, keepWorkdirs: undefined };
    const resolved = over.resolved ?? resolution(candidate());
    const deps: CapabilitySearchPipelineDeps = {
      isAllowed: () => false,
      resolve: (async () => { calls.resolve += 1; return { authority: 'operator-request', networkWhy: 'operator', resolutions: [resolved], resourceFor: () => null, provenanceFor: () => null }; }) as never,
      researchCandidate: (async () => { calls.research += 1; return research(over.route ?? 'glue-build'); }) as never,
      runTrial: (async (_input: unknown, d: { keepWorkdirs?: boolean }) => { calls.trial += 1; calls.keepWorkdirs = d.keepWorkdirs; return receipt(over.trialOver); }) as never,
      propose: (() => { calls.propose += 1; return [{ gap: {}, proposal: {}, acquisitionStarted: false, lifecycle: { riskClass: over.riskClass ?? 'GREEN', lifecycle: { lifecycleId: `kml_${calls.propose}` }, program: (over.riskClass ?? 'GREEN') === 'GREEN' ? { programId: 'bp_1' } : undefined } }]; }) as never,
      prepareBuildRoot: () => ({ ok: true, reason: 'ok', repoRoot: '/tmp/root', spec: { spec: 'glue', repoRoot: '/tmp/root', acceptanceTests: [] } }),
      attach: (() => { calls.attach += 1; return { ok: true, record: {}, auditEventId: 'evt' }; }) as never,
      ...over,
    };
    return { deps, calls };
  };
  const run = (deps: CapabilitySearchPipelineDeps, operatorRequested = true, gapKey = spec.key) =>
    pipeline.runCapabilitySearchPipeline({ tenantId: TENANT, gapKey, actorId: 'owner-1', operatorRequested }, deps);

  // ── PIPE-01 the gap step: an unknown key stops; a gap without an acceptance test waits for the owner ──
  {
    const h = harness();
    const unknown = await run(h.deps, true, 'no-such-gap');
    assert.equal(unknown.status, 'STOPPED');
    assert.equal(unknown.reached, 'gap');
    if (ownerTestKey) {
      const owner = await run(h.deps, true, ownerTestKey);
      assert.equal(owner.status, 'WAITING_FOR_OWNER');
      assert.equal(owner.reached, 'gap');
    }
    assert.equal(h.calls.resolve, 0, 'nothing is searched without a curated, tested gap');
    console.log('PASS PIPE-01 an unknown gap stops; a gap without an acceptance test waits for the owner; neither is searched');
    passed += 1;
  }

  // ── PIPE-02 no owner request and no standing permission → nothing runs ──
  {
    const h = harness();
    const result = await run(h.deps, false);
    assert.equal(result.status, 'STOPPED');
    assert.equal(result.authority, 'standing-permission');
    assert.match(result.why, /standing permission does not cover the search step/);
    assert.equal(h.calls.resolve, 0);
    console.log('PASS PIPE-02 without the owner\'s request or standing permission the search never starts');
    passed += 1;
  }

  // ── PIPE-03 a search the resolver could not complete stops the run with the resolver's reason ──
  {
    const off: GapResolution = { capabilityKey: spec.key, specKey: spec.key, status: 'CHANNEL_OFF', why: 'The github-capability-search channel is not approved.', searchSource: null, candidate: null, resource: null, provenance: null };
    const h = harness({ resolved: off });
    const result = await run(h.deps);
    assert.equal(result.reached, 'search');
    assert.equal(result.why, off.why);
    assert.equal(h.calls.research, 0);
    console.log('PASS PIPE-03 a search stopped by its gate stops the run with that gate\'s reason');
    passed += 1;
  }

  // ── PIPE-04 the full owner-requested path ends at the owner's tap with a glue build queued ──
  {
    const h = harness();
    const result = await run(h.deps);
    assert.equal(result.status, 'WAITING_FOR_OWNER');
    assert.equal(result.reached, 'build');
    assert.deepEqual([h.calls.resolve, h.calls.research, h.calls.trial, h.calls.propose, h.calls.attach], [1, 1, 1, 1, 1]);
    assert.equal(h.calls.keepWorkdirs, true, 'a glue build keeps the trialled checkout for the build root');
    assert.equal(result.build?.attached, true);
    assert.match(result.why, /activates only on the owner's tap/);
    console.log('PASS PIPE-04 search → research → contained trial → GREEN proposal → glue build attached, then it waits for the owner');
    passed += 1;
  }

  // ── PIPE-05 an executed trial that failed never reaches a proposal ──
  {
    const h = harness({ trialOver: { passed: false, reasons: ['acceptance test exited 1'] } });
    const result = await run(h.deps);
    assert.equal(result.reached, 'trial');
    assert.equal(result.status, 'STOPPED');
    assert.match(result.why, /exited 1/);
    assert.equal(h.calls.propose, 0);
    const budget = harness({ trialOver: { withinBudget: false } });
    assert.equal((await run(budget.deps)).reached, 'trial');
    assert.equal(budget.calls.propose, 0, 'over budget is not proven');
    console.log('PASS PIPE-05 a failed or over-budget trial stops before any proposal');
    passed += 1;
  }

  // ── PIPE-06 a trial refused for an owner-tap reason parks the proposal for the owner; nothing builds ──
  {
    const unknownLicence = candidate({ fullName: 'fixtures/no-licence', spdx: null, licenceClass: 'unknown', pinnedSha: 'c'.repeat(40) });
    const h = harness({ resolved: resolution(unknownLicence, null), riskClass: 'YELLOW', trialOver: { executed: false, passed: false, pinnedSha: unknownLicence.pinnedSha, reasons: ['licence needs the owner'] } });
    const result = await run(h.deps);
    assert.equal(result.reached, 'proposal');
    assert.equal(result.status, 'WAITING_FOR_OWNER');
    assert.match(result.why, /LICENCE_UNKNOWN/);
    assert.equal(h.calls.propose, 1);
    assert.equal(h.calls.attach, 0);
    console.log('PASS PIPE-06 an unknown licence: the trial refuses, the proposal parks with the owner-tap reason, nothing builds');
    passed += 1;
  }

  // ── PIPE-07 standing permission without the build step: GREEN proposal, no build attached ──
  {
    const h = harness({ isAllowed: (_tenant, step) => step !== 'build' });
    const result = await run(h.deps, false);
    assert.equal(result.authority, 'standing-permission');
    assert.equal(result.reached, 'proposal');
    assert.match(result.why, /does not cover the build step/);
    assert.equal(h.calls.attach, 0);
    console.log('PASS PIPE-07 standing permission is per step: without "build" the glue spec is not attached');
    passed += 1;
  }

  // ── PIPE-08 one proposal per exact commit; clean-room and no-fit routes never build ──
  {
    const sha = 'd'.repeat(40);
    appendAuditEvent({
      tenantId: TENANT, userId: 'system-capability-gap-trigger', mutationType: CAPABILITY_SEARCH_AUDIT.proposal, entityType: CAPABILITY_SEARCH_ENTITY, entityId: spec.key, operation: CAPABILITY_SEARCH_AUDIT.proposal,
      payload: { gapKey: spec.key, candidate: { fullName: 'fixtures/glue-candidate', pinnedSha: sha }, riskClass: 'GREEN', lifecycleId: 'kml_prior', programId: 'bp_prior' },
    });
    const again = harness({ resolved: resolution(candidate({ pinnedSha: sha })), trialOver: { pinnedSha: sha } });
    const result = await run(again.deps);
    assert.equal(again.calls.propose, 0, 'the same commit is not proposed twice');
    assert.equal(result.proposal?.reused, true);
    assert.equal(result.proposal?.lifecycleId, 'kml_prior');
    const cleanRoom = harness({ route: 'clean-room' });
    assert.equal((await run(cleanRoom.deps)).reached, 'proposal');
    assert.equal(cleanRoom.calls.attach, 0);
    const noFit = harness({ route: 'no-fit' });
    const noFitResult = await run(noFit.deps);
    assert.equal(noFitResult.reached, 'research');
    assert.equal(noFit.calls.trial, 0);
    console.log('PASS PIPE-08 a commit is proposed once; clean-room waits for the owner; no-fit stops before the trial');
    passed += 1;
  }

  // ── PIPE-09 the build root is the trialled checkout at vendor/candidate plus the glue scaffold, committed ──
  {
    const trialDir = mkdtempSync(join(tmpdir(), 'solomon-trial-'));
    mkdirSync(join(trialDir, 'logs'), { recursive: true });
    mkdirSync(join(trialDir, 'checkout', 'lib'), { recursive: true });
    writeFileSync(join(trialDir, 'checkout', 'lib', 'index.js'), 'module.exports = 1;\n');
    const prepared = pipeline.prepareCandidateBuildRoot({
      gapKey: spec.key, fullName: 'fixtures/glue-candidate', pinnedSha: SHA, dataDir: process.env.SOLOMON_DATA_DIR!,
      trial: receipt({ logsDir: join(trialDir, 'logs') }) as never,
      spec: research('glue-build').buildSpec as never,
    });
    assert.equal(prepared.ok, true, prepared.reason);
    assert.ok(prepared.repoRoot && existsSync(join(prepared.repoRoot, 'vendor', 'candidate', 'lib', 'index.js')));
    assert.equal(readFileSync(join(prepared.repoRoot!, 'package.json'), 'utf8'), '{}');
    assert.equal(prepared.spec?.repoRoot, prepared.repoRoot);
    assert.equal(prepared.spec?.scaffold, undefined, 'the spec now builds against the root, not a scaffold');
    const tracked = spawnSync('git', ['ls-files'], { cwd: prepared.repoRoot!, encoding: 'utf8' }).stdout;
    assert.match(tracked, /vendor\/candidate\/lib\/index\.js/);
    const wrongSha = pipeline.prepareCandidateBuildRoot({ gapKey: spec.key, fullName: 'x/y', pinnedSha: 'e'.repeat(40), dataDir: process.env.SOLOMON_DATA_DIR!, trial: receipt({ logsDir: join(trialDir, 'logs') }) as never, spec: research('glue-build').buildSpec as never });
    assert.equal(wrongSha.ok, false, 'a build root only comes from the commit the trial ran');
    console.log('PASS PIPE-09 the build root holds the trialled commit at vendor/candidate and the glue scaffold, committed; another commit is refused');
    passed += 1;
  }

  // ── ACT-01 only an authorizing principal has an approver identity ──
  {
    const base = { tenantId: TENANT, userId: 'owner-1', enforced: true, decisionId: null, utteranceId: null, transcriptSha256: null, similarity: null, speechMs: null, capturedDuringNarration: false, reason: 'bearer_session', verifiedAt: new Date().toISOString() };
    assert.deepEqual(activation.approverForPrincipal({ ...base, kind: 'operator_typed' } as never), { approverId: 'owner-1', authMethod: 'SESSION' });
    assert.deepEqual(activation.approverForPrincipal({ ...base, kind: 'owner_voice' } as never), { approverId: 'owner-1', authMethod: 'SIGNED_TOKEN' });
    assert.equal(activation.approverForPrincipal({ ...base, kind: 'unverified_voice' } as never), null);
    assert.equal(activation.approverForPrincipal({ ...base, kind: 'owner_voice', capturedDuringNarration: true } as never), null);
    console.log('PASS ACT-01 only the owner\'s verified voice or typed session can approve; unverified or narration-captured speech cannot');
    passed += 1;
  }

  // ── ACT-02 the continuation activates nothing without a proposal for the exact commit and a Vault entry ──
  {
    const principal = { kind: 'operator_typed', tenantId: TENANT, userId: 'owner-1', enforced: true, decisionId: null, utteranceId: null, transcriptSha256: null, similarity: null, speechMs: null, capturedDuringNarration: false, reason: 'bearer_session', verifiedAt: new Date().toISOString() };
    const proposal = (args: Record<string, unknown>) => ({ proposalId: 'p1', tenantId: TENANT, userId: 'owner-1', toolCall: { toolId: 'capability-search.activate', args } }) as never;
    const unverified = await activation.capabilityActivationContinuation(proposal({ gapKey: spec.key, fullName: 'fixtures/glue-candidate', pinnedSha: SHA }), 'a1', { ...principal, kind: 'unverified_voice' } as never);
    assert.equal(unverified.status, 'REFUSED');
    const noProposal = await activation.capabilityActivationContinuation(proposal({ gapKey: spec.key, fullName: 'fixtures/glue-candidate', pinnedSha: 'f'.repeat(40) }), 'a2', principal as never);
    assert.equal(noProposal.status, 'REFUSED');
    assert.equal((noProposal.data as { outcome: string }).outcome, 'NO_PROPOSAL_FOR_COMMIT');
    const notBuilt = await activation.capabilityActivationContinuation(proposal({ gapKey: spec.key, fullName: 'fixtures/glue-candidate', pinnedSha: 'd'.repeat(40) }), 'a3', principal as never);
    assert.equal(notBuilt.status, 'REFUSED');
    assert.equal((notBuilt.data as { outcome: string; activated: boolean }).activated, false);
    console.log('PASS ACT-02 the owner\'s confirmation activates nothing without a proposal for that commit and a Vault entry, and says why');
    passed += 1;
  }

  console.log(`\ncapability search pipeline: ${passed}/${TOTAL}`);
  if (passed !== TOTAL) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

#!/usr/bin/env tsx
// CAPABILITY GAP SPECS — acceptance proof.
//
// Step 1 of the GitHub capability search: Solomon's known gaps as GapSpecs code turns into a search. This
// proves the curated table is searchable as written (every searchable spec has an acceptance test and fits
// the 48-search plan), that a gap without a test is listed as NEEDS_OWNER_TEST and is never searched, that
// matching an owner's phrase is deterministic, that the listing is audited only when it changes, that the
// resolver searches only with an approved channel AND the operator's request or the owner's standing
// permission, and that the standing permission is OFF by default, audited, revocable and never covers
// activation. Hermetic: temp data dir, every network step injected, nothing leaves the machine.

import { join } from 'node:path';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-capability-gap-specs-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import type { CandidateRecord, GapSpec } from '../../server/src/runtime/github-capability-contracts.js';

const TENANT = 'tenant-capability-gap-specs';
const TENANT_PERM = 'tenant-capability-search-permission';
const NOW = new Date('2026-10-03T12:00:00.000Z');
const TOTAL = 10;

async function main(): Promise<void> {
  const { initDb, exportReplayProof, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const specs = await import('../../server/src/runtime/capability-gap-specs.js');
  const gt = await import('../../server/src/runtime/capability-gap-trigger.js');
  const perm = await import('../../server/src/runtime/capability-search-permission.js');
  const { planGapSearchQueries, MAX_PLAN_QUERIES } = await import('../../server/src/runtime/github-capability-search.js');
  const { CAPABILITY_SEARCH_AUDIT } = await import('../../server/src/runtime/github-capability-contracts.js');
  const { SERVER_FEATURES } = await import('../../server/src/runtime/feature-readiness.js');
  const { buildGovernedProposal, structuredCapabilityRequest } = await import('../../server/src/runtime/capability-build-proposal.js');
  const { classifyKingmakerRiskClass } = await import('../../server/src/runtime/kingmaker-risk-classifier.js');
  await initDb();
  let passed = 0;

  const signal = (capability: string) => { for (const who of ['amy', 'bo', 'cy']) gt.recordUnsatisfiedCapabilityRequest({ tenantId: TENANT, capability, userId: who }); };
  const countEvents = (tenantId: string, mutationType: string): number => getGovernanceStorage().read('test', (db) => Number((db.prepare(
    'SELECT COUNT(*) AS n FROM governed_mutation_events WHERE tenantId = ? AND mutationType = ?',
  ).get(tenantId, mutationType) as { n: number }).n));
  const candidate = (gapKey: string, fullName: string, pinnedSha: string): CandidateRecord => ({
    gapKey, fullName, url: `https://github.com/${fullName}`, defaultBranch: 'main', pinnedSha, spdx: 'MIT', licenceClass: 'permissive',
    stars: 340, forks: 20, pushedAt: '2026-09-20T10:00:00Z', archived: false, inactive: false, sizeKb: 4200, primaryLanguage: 'TypeScript',
    openAdvisories: [], scorecard: null, platformFit: 'partial', score: 81.5, scoreReasons: [], snapshotSha256: 'e'.repeat(64),
  });

  // Injected network steps: every call is recorded; pin and scorecard must never be reached here.
  const searchCalls: string[] = [];
  const advisoryCalls: string[] = [];
  const fakeSearch = (async (gap: GapSpec) => {
    searchCalls.push(gap.key);
    return {
      gapKey: gap.key, plan: [], sort: 'stars', order: 'desc', snapshots: [{ runId: NOW.toISOString() }],
      candidates: [candidate(gap.key, 'solomon-fixtures/scad-kernel', 'c'.repeat(40))], rejected: [], pinFailures: [],
      itemCount: 1, malformed: 0, incompleteResults: false, authenticated: false, auditEventId: 'injected',
    };
  }) as any;
  const fakeAdvisories = (async (fullName: string, opts: { pinnedSha?: string }) => {
    advisoryCalls.push(`${fullName}@${opts.pinnedSha}`);
    return { fullName, checkedAt: NOW.toISOString(), pinnedSha: opts.pinnedSha ?? null, open: [], decisions: [], feeds: [], complete: true, auditEventId: 'injected' };
  }) as any;
  const neverPin = (async () => { throw new Error('pin must not be reached: the candidate is already pinned'); }) as any;
  const neverScorecard = (async () => { throw new Error('scorecard must not be reached: its channel is not approved'); }) as any;
  const APPROVED = { ...process.env, SOLOMON_APPROVED_OUTBOUND_CHANNELS: 'github-capability-search' };
  const OFF = { ...process.env, SOLOMON_APPROVED_OUTBOUND_CHANNELS: '' };
  const deps = (env: NodeJS.ProcessEnv) => ({ env, now: () => NOW, search: fakeSearch, pin: neverPin, checkAdvisories: fakeAdvisories, scorecard: neverScorecard });

  // ── SPEC-01 every searchable spec has an acceptance test and fits the 48-search plan ──
  const first = specs.listCapabilityGaps({ tenantId: TENANT });
  assert.ok(first.searchable.length >= 1, 'at least one curated gap is searchable');
  for (const spec of first.searchable) {
    const test = spec.acceptanceTest;
    assert.ok(test && test.description.trim().length > 0, `${spec.key}: the acceptance test says what passing proves`);
    assert.ok(Array.isArray(test.command) && test.command.length > 0 && test.command.every((part) => typeof part === 'string' && part.length > 0), `${spec.key}: argv, never a shell string`);
    assert.ok(test.timeoutMs > 0, `${spec.key}: bounded`);
    assert.ok(spec.topics.length * spec.languages.length <= 6, `${spec.key}: topics × languages ≤ 6`);
    for (const topic of spec.topics) assert.match(topic, /^[a-z0-9][a-z0-9-]{0,49}$/, `${spec.key}: each topic is one GitHub topic token`);
    const plan = planGapSearchQueries(spec, NOW);
    assert.ok(plan.length >= 1 && plan.length <= MAX_PLAN_QUERIES, `${spec.key}: plan of ${plan.length} fits the cap`);
    assert.ok(plan.every((entry) => !/^topic:|^language:|^license:/.test(entry.query)), `${spec.key}: never a qualifier-only search`);
    assert.ok(spec.memoryBudgetMb > 0 && ['8gb-mac', '16gb', 'server'].includes(spec.tier));
    assert.deepEqual(specs.gapSpecForKey(spec.key), spec, 'gapSpecForKey returns the same spec');
  }
  console.log(`PASS SPEC-01 ${first.searchable.length} searchable specs each carry an acceptance test and fit the ${MAX_PLAN_QUERIES}-search plan`);
  passed += 1;

  // ── SPEC-02 gaps without a test are NEEDS_OWNER_TEST, listed in key order, never as specs ──
  const keys = (list: Array<{ key: string }>) => list.map((entry) => entry.key);
  assert.deepEqual(keys(first.searchable), [...keys(first.searchable)].sort(), 'searchable in key order');
  assert.deepEqual(keys(first.needsOwnerTest), [...keys(first.needsOwnerTest)].sort(), 'needs-owner-test in key order');
  assert.ok(keys(first.needsOwnerTest).includes('speaker-diarization'));
  for (const gap of first.needsOwnerTest) {
    assert.equal(gap.status, 'NEEDS_OWNER_TEST');
    assert.ok(gap.reason.length > 0);
    assert.equal(specs.gapSpecForKey(gap.key), null, `${gap.key}: no test → no searchable spec`);
    assert.deepEqual(specs.needsOwnerTestForKey(gap.key), gap);
    assert.ok(!keys(first.searchable).includes(gap.key));
  }
  assert.equal(countEvents(TENANT, CAPABILITY_SEARCH_AUDIT.gapSpecs), 1, 'the first listing is audited');
  assert.deepEqual(specs.listCapabilityGaps({ tenantId: TENANT }), first, 'same state → same listing');
  assert.equal(countEvents(TENANT, CAPABILITY_SEARCH_AUDIT.gapSpecs), 1, 'an unchanged listing is not audited again');
  console.log(`PASS SPEC-02 ${first.needsOwnerTest.length} gaps without a test are NEEDS_OWNER_TEST; an unchanged listing is audited once`);
  passed += 1;

  // ── SPEC-03 recorded signals: uncovered → NEEDS_OWNER_TEST (gap-signal); named curated gaps fold in ──
  signal('Supplier price feed');
  signal('Speaker diarisation please');
  signal('OpenSCAD import');
  const second = specs.listCapabilityGaps({ tenantId: TENANT });
  const supplier = second.needsOwnerTest.find((gap) => gap.key === 'supplier-price-feed');
  assert.ok(supplier, 'an uncovered recorded gap needs a test from the owner');
  assert.equal(supplier!.source, 'gap-signal');
  assert.equal(supplier!.capability, 'Supplier price feed');
  assert.ok(!keys(second.needsOwnerTest).includes('speaker-diarisation-please'), 'a signal naming a curated gap folds into it');
  assert.ok(!keys(second.needsOwnerTest).includes('openscad-import'));
  assert.deepEqual(keys(second.searchable), keys(first.searchable), 'signals never create a searchable spec');
  assert.equal(countEvents(TENANT, CAPABILITY_SEARCH_AUDIT.gapSpecs), 2, 'a changed listing is audited');
  specs.listCapabilityGaps({ tenantId: TENANT });
  assert.equal(countEvents(TENANT, CAPABILITY_SEARCH_AUDIT.gapSpecs), 2);
  console.log('PASS SPEC-03 uncovered signals become NEEDS_OWNER_TEST (gap-signal); signals naming a curated gap fold into it; audited on change only');
  passed += 1;

  // ── SPEC-04 a gap without a test is NEVER searched (search injected and watched) ──
  const resolved = await specs.resolveGapResources({ tenantId: TENANT, operatorRequested: true, actorId: 'owner-robbie', deps: deps(APPROVED) });
  const status = new Map(resolved.resolutions.map((r) => [r.capabilityKey, r]));
  assert.equal(status.get('supplier-price-feed')!.status, 'NO_SPEC');
  assert.equal(status.get('speaker-diarisation-please')!.status, 'NEEDS_OWNER_TEST');
  assert.equal(status.get('speaker-diarisation-please')!.specKey, 'speaker-diarization');
  assert.deepEqual(searchCalls, ['openscad-modelling'], 'only the gap with an acceptance test was searched');
  const scad = status.get('openscad-import')!;
  assert.equal(scad.status, 'RESOLVED');
  const scadSpec = specs.gapSpecForKey('openscad-modelling')!;
  const resource = scad.resource!;
  assert.equal(resource.id, `github:solomon-fixtures/scad-kernel@${'c'.repeat(40)}`);
  assert.equal(resource.name, scadSpec.capability, 'the name is Solomon-owned (from the spec)');
  assert.deepEqual(resource.capabilities, [scadSpec.capability]);
  assert.equal(resource.acceptanceProof, scadSpec.acceptanceTest.description);
  assert.equal(resource.license, 'MIT');
  assert.equal(resource.pinnedSha, 'c'.repeat(40));
  assert.match(resource.description, /^solomon-fixtures\/scad-kernel at commit c{12} for gap openscad-modelling: permissive licence \(MIT\), 340 stars/, 'the description is built from structured fields');
  assert.ok(resource.hardware?.platform);
  assert.deepEqual(resource.advisories, []);
  assert.deepEqual(advisoryCalls, [`solomon-fixtures/scad-kernel@${'c'.repeat(40)}`], 'the pinned commit had its advisories checked');
  assert.equal(scad.provenance!.snapshotSha256, 'e'.repeat(64));
  assert.equal(scad.provenance!.advisories, 'checked');
  const asGap = (capabilityKey: string) => ({ capabilityKey, capability: capabilityKey, unsatisfiedCount: 3, distinctRequesters: 3, firstSeenAt: '', lastSeenAt: '' });
  assert.equal(resolved.resourceFor(asGap('openscad-import')), resource);
  assert.equal(resolved.resourceFor(asGap('speaker-diarisation-please')), null, 'no resource → the trigger keeps the native default');
  assert.equal(resolved.resourceFor(asGap('supplier-price-feed')), null);
  assert.equal(resolved.authority, 'operator-request');
  console.log('PASS SPEC-04 gaps without a test are never searched; the one searchable gap resolves to a pinned, advisory-checked resource built from spec + structured fields');
  passed += 1;

  // ── SPEC-05 searching needs an approved channel AND the operator's request or the standing permission ──
  searchCalls.length = 0;
  const channelOff = await specs.resolveGapResources({ tenantId: TENANT, operatorRequested: true, deps: deps(OFF) });
  assert.equal(channelOff.resolutions.find((r) => r.capabilityKey === 'openscad-import')!.status, 'CHANNEL_OFF');
  assert.equal(channelOff.authority, null);
  const notAsked = await specs.resolveGapResources({ tenantId: TENANT, operatorRequested: false, deps: deps(APPROVED) });
  assert.equal(notAsked.resolutions.find((r) => r.capabilityKey === 'openscad-import')!.status, 'NOT_PERMITTED');
  assert.deepEqual(searchCalls, [], 'channel off, or no request and no standing permission → nothing searched');
  perm.grantStandingCapabilitySearchPermission({ tenantId: TENANT, grantedBy: 'owner-robbie', scope: ['gaps', 'search'] });
  const standing = await specs.resolveGapResources({ tenantId: TENANT, operatorRequested: false, deps: deps(APPROVED) });
  assert.equal(standing.authority, 'standing-permission');
  assert.equal(standing.resolutions.find((r) => r.capabilityKey === 'openscad-import')!.status, 'RESOLVED');
  assert.deepEqual(searchCalls, ['openscad-modelling'], 'the standing permission lets the search run without a per-run request');
  perm.revokeStandingCapabilitySearchPermission({ tenantId: TENANT, revokedBy: 'owner-robbie' });
  const revoked = await specs.resolveGapResources({ tenantId: TENANT, operatorRequested: false, deps: deps(APPROVED) });
  assert.equal(revoked.resolutions.find((r) => r.capabilityKey === 'openscad-import')!.status, 'NOT_PERMITTED', 'revoking takes effect at once');
  assert.equal(searchCalls.length, 1);
  console.log('PASS SPEC-05 no search with the channel off, or without the operator\'s request or the standing permission; grant enables, revoke disables');
  passed += 1;

  // ── SPEC-06 matchGapSpec / matchGapKey are deterministic keyword matches ────
  assert.equal(specs.matchGapKey('speaker diarization'), 'speaker-diarization');
  assert.equal(specs.matchGapSpec('speaker diarization'), null, 'a named gap that still needs the owner\'s test is never a searchable spec');
  assert.equal(specs.matchGapKey('Who spoke when in this call?'), 'speaker-diarization');
  assert.equal(specs.matchGapKey('SPEAKER—DIARIZATION!!'), 'speaker-diarization', 'case and punctuation do not matter');
  assert.equal(specs.matchGapSpec('Can you render my OpenSCAD file?')?.key, 'openscad-modelling');
  assert.equal(specs.matchGapSpec('connect an MCP server')?.key, 'mcp-connector');
  assert.equal(specs.matchGapKey('mcp server on google drive'), 'google-workspace-ingestion', 'the longest matching phrase wins');
  assert.equal(specs.matchGapKey('mcpx tooling'), null, 'whole words only');
  assert.equal(specs.matchGapKey('order more napkins'), null);
  assert.equal(specs.matchGapKey(''), null);
  const phrase = 'please add speaker diarisation to calls';
  const once = specs.matchGapKey(phrase);
  for (let i = 0; i < 50; i += 1) assert.equal(specs.matchGapKey(phrase), once);
  console.log('PASS SPEC-06 owner phrases match curated gaps deterministically (whole words, longest phrase, no model)');
  passed += 1;

  // ── SPEC-07 standing permission: OFF by default, fails closed, never covers activation ──
  const off = perm.getStandingCapabilitySearchPermission(TENANT_PERM);
  assert.equal(off.granted, false);
  assert.deepEqual(off.scope, []);
  assert.equal(off.coversActivation, false);
  assert.throws(() => perm.assertAutonomousCapabilitySearchAllowed(TENANT_PERM), /FAIL_CLOSED/);
  assert.equal(perm.autonomousCapabilitySearchAllowed(TENANT_PERM), false);
  assert.throws(() => perm.grantStandingCapabilitySearchPermission({ tenantId: TENANT_PERM, grantedBy: 'owner-robbie', scope: ['search', 'activate'] }), /activation is never covered/);
  assert.throws(() => perm.grantStandingCapabilitySearchPermission({ tenantId: TENANT_PERM, grantedBy: 'owner-robbie', scope: [] }), /FAIL_CLOSED/);
  assert.throws(() => perm.grantStandingCapabilitySearchPermission({ tenantId: TENANT_PERM, grantedBy: 'system-capability-gap-trigger', scope: ['search'] }), /never a system actor/);
  assert.throws(() => perm.grantStandingCapabilitySearchPermission({ tenantId: TENANT_PERM, grantedBy: 'owner-robbie', scope: ['search', 'gardening'] }), /not a capability search step/);
  assert.throws(() => perm.grantStandingCapabilitySearchPermission({ tenantId: TENANT_PERM, grantedBy: 'owner-robbie', scope: ['build', 'deploy'] }), /activation is never covered/);
  assert.equal(countEvents(TENANT_PERM, perm.STANDING_PERMISSION_AUDIT.granted), 0, 'a refused grant records nothing');
  console.log('PASS SPEC-07 the standing permission is OFF by default, fails closed, and refuses any scope naming activation');
  passed += 1;

  // ── SPEC-08 grant and revoke are audited; scope is honoured; revoke fails closed again ──
  const granted = perm.grantStandingCapabilitySearchPermission({ tenantId: TENANT_PERM, grantedBy: 'owner-robbie', scope: ['trial', 'search'] });
  assert.equal(granted.granted, true);
  assert.deepEqual(granted.scope, ['search', 'trial'], 'scope is kept in pipeline order');
  assert.equal(granted.grantedBy, 'owner-robbie');
  assert.equal(granted.coversActivation, false);
  assert.ok(granted.auditEventId);
  assert.doesNotThrow(() => perm.assertAutonomousCapabilitySearchAllowed(TENANT_PERM, 'search'));
  assert.throws(() => perm.assertAutonomousCapabilitySearchAllowed(TENANT_PERM, 'build'), /does not cover the build step/);
  assert.throws(() => perm.assertAutonomousCapabilitySearchAllowed(TENANT_PERM, 'activate' as never), /never autonomous/);
  assert.equal(perm.getStandingCapabilitySearchPermission(TENANT).granted, false, 'a grant is per tenant');
  const after = perm.revokeStandingCapabilitySearchPermission({ tenantId: TENANT_PERM, revokedBy: 'owner-robbie' });
  assert.equal(after.granted, false);
  assert.equal(after.revokedBy, 'owner-robbie');
  assert.throws(() => perm.assertAutonomousCapabilitySearchAllowed(TENANT_PERM), /FAIL_CLOSED/);
  perm.revokeStandingCapabilitySearchPermission({ tenantId: TENANT_PERM, revokedBy: 'owner-robbie' });
  assert.equal(countEvents(TENANT_PERM, perm.STANDING_PERMISSION_AUDIT.granted), 1);
  assert.equal(countEvents(TENANT_PERM, perm.STANDING_PERMISSION_AUDIT.revoked), 1, 'revoking an already-off permission records nothing');
  assert.equal(exportReplayProof(TENANT_PERM).verification.valid, true);
  assert.equal(exportReplayProof(TENANT).verification.valid, true);
  console.log('PASS SPEC-08 grant and revoke are audited on a verifiable chain; scope is honoured; after revoke the check fails closed');
  passed += 1;

  // ── SPEC-09 the wiring and readiness tables only name known gaps / features ──
  const curated = new Set(specs.listCuratedGapKeys());
  for (const key of Object.keys(gt.CAPABILITY_GAP_WIRING)) assert.ok(curated.has(key), `wiring entry ${key} names a curated gap`);
  assert.deepEqual(Object.keys(specs.FEATURE_READINESS_GAP_DISPOSITION).sort(), [...SERVER_FEATURES].sort(), 'every server readiness feature has a disposition');
  for (const [feature, entry] of Object.entries(specs.FEATURE_READINESS_GAP_DISPOSITION)) {
    if (entry.disposition === 'component-gap') assert.ok(entry.gapKey && curated.has(entry.gapKey), `${feature}: a component gap names a curated key`);
    else assert.equal(entry.gapKey, null, `${feature}: a configuration fix is never a gap`);
  }
  console.log('PASS SPEC-09 every wiring entry names a curated gap; every readiness feature is dispositioned');
  passed += 1;

  // ── SPEC-10 Solomon-owned labels never trip the classifier: a clean candidate can be GREEN ──
  for (const spec of first.searchable) {
    const res = specs.gapCandidateResource(spec, candidate(spec.key, 'solomon-fixtures/clean-candidate', 'd'.repeat(40)), NOW);
    const proposal = buildGovernedProposal(res, { registeredSkillIds: [] });
    const wiring = gt.sensitiveWiringForGapKey(spec.key);
    const request = structuredCapabilityRequest(res, proposal, { wiring });
    if (wiring.length === 0) {
      assert.equal(classifyKingmakerRiskClass({ domain: 'GENERAL', requestText: request.requestPlain }).riskClass, 'GREEN', `${spec.key}: its labels and acceptance text carry no risk marker`);
      assert.equal(request.structuredRiskFloor.riskClass, 'GREEN');
    } else {
      assert.equal(request.structuredRiskFloor.riskClass, 'RED', `${spec.key}: sensitive wiring floors at RED`);
    }
  }
  console.log('PASS SPEC-10 a clean candidate for each searchable spec classifies GREEN (or RED by fixed wiring) from Solomon-owned text alone');
  passed += 1;

  console.log(`\ncapability gap specs: ${passed}/${TOTAL}`);
  if (passed !== TOTAL) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

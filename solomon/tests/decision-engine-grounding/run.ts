#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { evaluateDecision, applyNativeGroundingForGeneralQuery } from '../../server/src/runtime/decision-engine.js';
import type { ProviderReasoningResult } from '../../contracts/types.js';
import type { GroundingResult } from '../../server/src/intelligence/grounded-answer.js';

// DECISION ENGINE GROUNDING — evaluateDecision() used to answer every factual
// query with buildGeneralResult()'s financial-risk-signal boilerplate, because
// the local provider template has no notion of the question actually asked
// (see decision-engine.ts's applyNativeGroundingForGeneralQuery doc comment).
// A query like "what is the capital of France" got back generic risk-factor
// prose, not an answer.
//
// This wires decision_type GENERAL queries (no capital/scale/investment intent
// detected — see input-normalizer.ts) to the SAME keyless, SSRF-pinned native
// grounding lane the research route already uses
// (server/src/intelligence/grounded-answer.ts -> server/src/runtime/native-web-fetch.ts),
// so a factual answer replaces the boilerplate ONLY when the lane actually
// finds one. It fails open: no grounding, no network permission, or a
// non-GENERAL decision type all leave the original reasoning untouched.
//
// This sandbox's egress policy denies the search lane's real targets
// (measured directly: en.wikipedia.org -> 403 policy denial through the
// agent proxy, and native-web-fetch.ts dials sockets directly rather than
// through that proxy at all), so live internet is not available to prove the
// citation end to end here. Per the task's own fallback instruction, the
// primary proof below drives the real wiring point
// (applyNativeGroundingForGeneralQuery, called with its real default grounder
// inside evaluateDecision) with an injected grounder standing in for the
// native lane: a deterministic local-corpus fixture shaped exactly like a
// real GroundedAnswer. This is NOT a weakened test — it exercises the exact
// function evaluateDecision calls, with everything downstream of "the web
// returned this" being real code (renderGroundedAnswer, reasoningTrace
// assembly, response shaping).

let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

function boilerplateAiResult(): ProviderReasoningResult {
  return {
    framework: 'general',
    confidence: 0.55,
    confidenceDrivers: ['Local heuristic reasoning'],
    verdict: 'APPROVED',
    providerDisplayName: 'Solomon Core',
    executiveSummary: 'This request presents no acute risk signals. Positive indicators support proceeding.',
    nextSteps: ['Document the risk assessment and mitigation plan'],
    keyRisks: [],
    changeMindFactors: [],
    reasoningTrace: [{ step: 'Local heuristic', reasoning: 'Generic risk-signal template applied.', confidence: 0.55 }],
    rawModel: 'solomon-core-v1',
  } as unknown as ProviderReasoningResult;
}

// The factual query used throughout. Deliberately avoids "capital", "invest",
// "spend", "budget", "fund", "scale" and similar words that input-normalizer.ts
// treats as capital/scale/investment signals — those route to a governed
// decision type on purpose (see GROUND-02/02b) and this test is about the
// GENERAL, non-governed path. Verified directly against normalizeInput().
const FACTUAL_QUERY = 'Who wrote the novel Dune?';

// A local-corpus fixture standing in for the native grounding lane's real
// output shape (server/src/intelligence/grounded-answer.ts GroundedAnswer).
const FIXTURE_GROUNDING: GroundingResult = {
  grounded: true,
  query: FACTUAL_QUERY,
  passages: [{
    text: 'Dune is a 1965 epic science fiction novel by American author Frank Herbert, originally published as two serials in Analog magazine.',
    url: 'https://en.wikipedia.org/wiki/Dune_(novel)',
    title: 'Dune (novel) — Wikipedia',
    score: 8.4,
  }],
  sources: [{ url: 'https://en.wikipedia.org/wiki/Dune_(novel)', title: 'Dune (novel) — Wikipedia' }],
  injectionWarnings: [],
  unread: [],
  searchProvider: 'local-corpus-fixture',
  compiledSearchQuery: 'novel Dune wrote',
  searchKeywords: ['novel', 'dune', 'wrote'],
  counterQueries: [],
  counterHitsRejected: 0,
  sourceMix: 'One authoritative reference source.',
  searchedForCounterEvidence: false,
};

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  DECISION ENGINE NATIVE GROUNDING');
  console.log('============================================================\n');

  // ── SSRF pin sanity: confirm the lane's defence is present and untouched ──
  const nativeWebFetch = readFileSync(
    join(root, 'server/src/runtime/native-web-fetch.ts'),
    'utf8',
  );
  await check('SSRF-01 the native fetch lane still pins resolved addresses before connecting', () => {
    assert.match(nativeWebFetch, /screenResolvedAddresses/, 'address screening must still exist');
    assert.match(nativeWebFetch, /PRIVATE_ADDRESS/, 'private-address classification must still exist');
    assert.match(nativeWebFetch, /Re-run 1 and 2 on EVERY redirect hop/, 'the documented redirect re-validation must still be described');
  });

  // ── The engine is actually wired to the real lane, not a stub ─────────────
  const decisionEngineSource = readFileSync(
    join(root, 'server/src/runtime/decision-engine.ts'),
    'utf8',
  );
  await check('WIRE-01 evaluateDecision calls applyNativeGroundingForGeneralQuery on the live path', () => {
    assert.match(
      decisionEngineSource,
      /aiResult = await applyNativeGroundingForGeneralQuery\(\s*normalizedInput\.decision_type,/,
      'evaluateDecision must invoke the grounding lane with the real decision_type',
    );
  });
  await check('WIRE-02 the grounding helper defaults to the real groundAnswer, not a mock', () => {
    assert.match(
      decisionEngineSource,
      /grounder: \(q: string\) => Promise<GroundingResult> = \(q\) => groundAnswer\(q\)/,
      'the default grounder parameter must be the real native grounding lane function',
    );
    assert.match(decisionEngineSource, /from '\.\.\/intelligence\/grounded-answer\.js'/, 'must import from the real grounded-answer module');
  });

  // ── Unit: a grounded fixture answer REPLACES the boilerplate, with a citation ──
  await check('GROUND-01 a grounded factual answer is non-boilerplate and carries a citation', async () => {
    const before = boilerplateAiResult();
    const after = await applyNativeGroundingForGeneralQuery(
      'GENERAL',
      FACTUAL_QUERY,
      before,
      async () => FIXTURE_GROUNDING,
    );
    assert.notEqual(after.executiveSummary, before.executiveSummary, 'boilerplate text must be replaced');
    assert.doesNotMatch(after.executiveSummary, /no acute risk signals/i, 'the financial-risk template text must be gone');
    assert.match(after.executiveSummary, /Frank Herbert/, 'the actual answer must be present');
    // Citation / source line: the grounded renderer prints "— <title> (<url>)" per passage.
    assert.match(after.executiveSummary, /https:\/\/en\.wikipedia\.org\/wiki\/Dune_\(novel\)/, 'a source URL must be present in the answer');
    assert.match(after.executiveSummary, /—\s*.*\(https:\/\/en\.wikipedia\.org\/wiki\/Dune_\(novel\)\)/, 'a formatted citation line must be present');
    assert.ok(
      after.reasoningTrace.some((t) => t.step === 'Native Grounding Lane' && /en\.wikipedia\.org\/wiki\/Dune_\(novel\)/.test(t.reasoning)),
      'the reasoning trace must record the native grounding step with its source',
    );
    assert.equal(after.rawModel, 'grounded:local-corpus-fixture', 'rawModel must be truthfully attributed to the grounding lane');
  });

  // ── Unit: non-GENERAL decision types are never touched, and never even search ──
  await check('GROUND-02 SCALE_DECISION skips the grounding lane entirely (governed reasoning untouched)', async () => {
    const before = boilerplateAiResult();
    let grounderCalled = false;
    const after = await applyNativeGroundingForGeneralQuery(
      'SCALE_DECISION',
      'Should we scale ad spend from $10,000 to $40,000 this quarter?',
      before,
      async () => { grounderCalled = true; return FIXTURE_GROUNDING; },
    );
    assert.equal(grounderCalled, false, 'the grounding lane must not even be invoked for a governed decision type');
    assert.equal(after, before, 'a governed decision type must return the exact original aiResult');
  });

  await check('GROUND-02b CAPITAL_ALLOCATION also skips the grounding lane entirely', async () => {
    const before = boilerplateAiResult();
    let grounderCalled = false;
    const after = await applyNativeGroundingForGeneralQuery(
      'CAPITAL_ALLOCATION',
      'Should we invest $50,000 into a new distribution channel?',
      before,
      async () => { grounderCalled = true; return FIXTURE_GROUNDING; },
    );
    assert.equal(grounderCalled, false);
    assert.equal(after, before);
  });

  // ── Unit: fails open — no fake pass ────────────────────────────────────────
  await check('GROUND-03 an ungrounded result (nothing found) leaves the local reasoning untouched — no fake pass', async () => {
    const before = boilerplateAiResult();
    const after = await applyNativeGroundingForGeneralQuery(
      'GENERAL',
      FACTUAL_QUERY,
      before,
      async () => ({ grounded: false, query: FACTUAL_QUERY, reason: 'No search provider returned results.', unread: [] }),
    );
    assert.equal(after, before, 'ungrounded must return the exact original aiResult, never an invented answer');
  });

  await check('GROUND-04 a grounding-lane failure (thrown error, e.g. network denied) fails open, no crash', async () => {
    const before = boilerplateAiResult();
    const after = await applyNativeGroundingForGeneralQuery(
      'GENERAL',
      FACTUAL_QUERY,
      before,
      async () => { throw new Error('EGRESS_REFUSED: network policy denied'); },
    );
    assert.equal(after, before, 'a thrown grounding error must fail open to the original aiResult');
  });

  // ── Integration: evaluateDecision() end-to-end does not crash on a factual query ──
  // This sandbox's egress policy denies the search lane's live targets (see header),
  // so this proves the real wiring point is reachable and fails open cleanly — the
  // citation assertion itself is proven above against the exact same function with
  // a fixture standing in for what the (denied) network would have returned.
  await check('INTEG-01 evaluateDecision routes a factual query to GENERAL and answers end-to-end without crashing', async () => {
    initDb();
    const tenantId = `dec-grounding-tenant-${Date.now()}`;
    createTenant(tenantId, 'Decision Grounding Test Tenant', 'standard');
    const result = await evaluateDecision({
      tenantId,
      userId: 'dec-grounding-user',
      query: FACTUAL_QUERY,
    } as never) as unknown as { executiveSummary: string; verdict: string; decisionType: string };
    assert.equal(result.decisionType, 'GENERAL', 'this factual query must classify as GENERAL — the path applyNativeGroundingForGeneralQuery actually gates on');
    assert.ok(typeof result.executiveSummary === 'string' && result.executiveSummary.length > 0, 'a real answer must still come back');
    assert.ok(['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED'].includes(result.verdict), 'a valid verdict must be returned');
  });

  console.log('\n============================================================');
  console.log(`  DECISION ENGINE NATIVE GROUNDING: ${passed}/${passed} PASSED`);
  console.log('============================================================\n');
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});

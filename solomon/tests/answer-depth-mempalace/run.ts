#!/usr/bin/env tsx
// ANSWER DEPTH × MEM-PALACE — a category question WITH stored knowledge returns a DEEPER answer.
//
// Builds on the #110 compose seam (buildGroundedInformationalResult composes from category TOPIC_CONTENT
// + mem-palace recall + live-source citations; the small model only PHRASES). This proves the DEPTH pass:
//   * The recall broadens over the category's DEFINED VARIABLES (relatedTerms + label), so it surfaces
//     MORE and MORE-RELEVANT stored facts than a raw-query recall — from a LARGER candidate pool, RANKED
//     down to distinct facts, cheaply (lexical SQLite, semantic OFF, no vector warm-up).
//   * A deeper recall CITES MORE distinct mem-palace facts and COVERS MORE category variables than the
//     pre-depth baseline, and coverage/CONFIDENCE rises with it.
//   * The deterministic fast path is untouched (arithmetic stays instant, never touches recall).
//
// Real governed SQLite is used (seeded via rememberInPalace); the recall path is the REAL production
// recall (recallInformationalPalace). No network, no Ollama, no LanceDB (semantic recall bypassed).

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

const CLASSIFICATION = { type: 'INFORMATIONAL', confidence: 0.8, signals: [] } as never;
const TENANT = 'primary';
const USER = 'local-owner';
const RAW_QUERY = 'should we raise prices 10 percent this quarter';

// Genuinely ON-TOPIC live sources so the compose path runs (two distinct domains → real grounded breadth).
const ON_TOPIC_PRICING = {
  grounded: true as const,
  query: 'q',
  searchProvider: 'test-web',
  injectionWarnings: [] as string[],
  unread: [] as unknown[],
  sources: [
    { url: 'https://restaurantowner.example/pricing', title: 'When to raise menu prices' },
    { url: 'https://posinsights.example/margin', title: 'Phased price increases and margin' },
  ],
  passages: [
    { text: 'Raise prices in small increments across the quarter, watching demand at each step.', url: 'https://restaurantowner.example/pricing', title: 'When to raise menu prices', score: 8 },
    { text: 'A phased increase protects margin when close rate and repeat purchase stay flat.', url: 'https://posinsights.example/margin', title: 'Phased price increases and margin', score: 7 },
  ],
};

// Six DISTINCT stored pricing facts. Some literally repeat the operator's words (raise/prices/quarter) so
// a RAW-query baseline recall catches them; others only touch the category's DEFINED VARIABLES (average
// ticket, price elasticity, profit margin) so ONLY the depth recall — which broadens over those variables —
// surfaces them. This is exactly the "more, more-relevant" recall the depth pass is meant to deliver.
const STORED_FACTS: string[] = [
  'When you raise prices, watch churn and repeat purchase the following quarter.',           // baseline + depth
  'Competitor pricing sits below yours on lunch, limiting how far you can raise prices.',      // baseline + depth
  'Your average ticket rose the last time you ran a price test on dinner.',                    // depth only (average/ticket)
  'Demand elasticity on your dinner entrees is low, so small price moves held volume.',        // depth only (elasticity)
  'Gross margin on beverages is your strongest profit lever right now.',                       // depth only (margin/profit)
  'Repeat purchase rate improved margin after the loyalty program launched.',                  // depth only (margin)
];

function countBullets(text: string): number {
  return (text.match(/^\s*•/gm) ?? []).length;
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'solomon-answer-depth-'));
  let passed = 0;
  try {
    initMetaGovernanceTestRuntime('solomon-answer-depth-storage-');
    await bootstrapMetaGovernanceStorage();
    const engine = await import('../../server/src/intelligence/informational-engine.js');
    const palace = await import('../../server/src/runtime/mempalace-solomon-adapter.js');

    // Seed the informational working room's evidence drawer with the six governed facts.
    let receipt = 0;
    for (const verbatim of STORED_FACTS) {
      receipt += 1;
      await palace.rememberInPalace({
        tenantId: TENANT, userId: USER, room: 'domain:informational', drawer: 'evidence',
        verbatim, evidenceReceiptIds: [`depth-receipt-${receipt}`],
      });
    }

    // ── (i) BASELINE (pre-depth): raw query, small flat limit, no category broadening. ────────────────
    const baselineRecall = await palace.recallFromPalace({
      tenantId: TENANT, room: 'domain:informational', drawer: 'evidence', query: RAW_QUERY, limit: 4, semantic: false,
    });
    const baselineEntries = baselineRecall.entries.map((e) => String(e.verbatim ?? '')).filter(Boolean);
    const catVars = engine.categoryVariableTerms('PRICING');
    const baselineVarsCovered = catVars.filter((v) => baselineEntries.some((t) => t.toLowerCase().includes(v)));
    assert.ok(baselineEntries.length > 0, 'baseline must recall at least the literally-matching facts');
    console.log(`PASS (i) pre-depth baseline: ${baselineEntries.length} fact(s), ${baselineVarsCovered.length} category variable(s) covered [${baselineVarsCovered.join(', ')}]`);
    passed += 1;

    // ── (ii) DEPTH: the REAL production recall broadens + ranks → MORE distinct facts, MORE variables. ─
    const depth = await engine.recallInformationalPalace({ tenantId: TENANT, query: RAW_QUERY, topic: 'PRICING' });
    assert.equal(depth.invoked, true, 'the depth recall must run');
    const depthTexts = depth.entries.map((e) => e.text);
    const distinct = new Set(depthTexts.map((t) => t.toLowerCase().trim()));
    assert.equal(distinct.size, depthTexts.length, 'the depth recall must return DISTINCT facts (dedup)');
    assert.ok(depth.entries.length > baselineEntries.length, `depth must cite MORE facts than baseline (${depth.entries.length} > ${baselineEntries.length})`);
    assert.ok((depth.variablesCovered?.length ?? 0) > baselineVarsCovered.length, `depth must cover MORE category variables than baseline (${depth.variablesCovered?.length} > ${baselineVarsCovered.length})`);
    assert.ok((depth.candidatesConsidered ?? 0) >= depth.entries.length, 'depth ranks from a candidate pool at least as large as the kept set');
    console.log(`PASS (ii) depth recall: ${depth.entries.length} distinct fact(s) (from ${depth.candidatesConsidered} candidates), ${depth.variablesCovered?.length} category variable(s) covered [${depth.variablesCovered?.join(', ')}]`);
    passed += 1;

    // ── (iii) DEEPER ANSWER — the composed answer weaves MORE facts AND confidence RISES vs a shallow recall.
    // Same on-topic grounding for both; only the recall depth differs (injected), isolating the depth effect.
    const shallowInjected = async () => ({ entries: baselineEntries.slice(0, 2).map((t, i) => ({ text: t, memoryId: `b${i}` })), invoked: true, candidatesConsidered: baselineEntries.length, variablesCovered: baselineVarsCovered.slice(0, 2) });
    const deepInjected = async () => depth;

    const shallowAnswer = await engine.buildGroundedInformationalResult(
      { tenantId: TENANT, userId: USER, query: RAW_QUERY } as never,
      CLASSIFICATION,
      async () => ON_TOPIC_PRICING as never,
      { forceRefresh: true, palaceRecall: shallowInjected as never },
    );
    const deepAnswer = await engine.buildGroundedInformationalResult(
      { tenantId: TENANT, userId: USER, query: RAW_QUERY } as never,
      CLASSIFICATION,
      async () => ON_TOPIC_PRICING as never,
      { forceRefresh: true, palaceRecall: deepInjected as never },
    );
    assert.equal(deepAnswer.framework, 'informational-grounded', 'the deep answer stays on the grounded compose path');
    // The deeper recall weaves MORE distinct mem-palace facts into the brief…
    assert.ok(countBullets(deepAnswer.executiveSummary) > countBullets(shallowAnswer.executiveSummary), `the deep answer must cite MORE mem-palace facts (${countBullets(deepAnswer.executiveSummary)} > ${countBullets(shallowAnswer.executiveSummary)} bullets)`);
    // …and every recalled fact actually appears (woven, not dropped).
    for (const fact of depthTexts) assert.ok(deepAnswer.executiveSummary.includes(fact.slice(0, 40)), `recalled fact must be woven into the answer: "${fact.slice(0, 40)}…"`);
    // …coverage/CONFIDENCE rises with the richer recall.
    assert.ok(deepAnswer.confidence > shallowAnswer.confidence, `deeper recall must RAISE confidence (${deepAnswer.confidence.toFixed(2)} > ${shallowAnswer.confidence.toFixed(2)})`);
    // …and the confidence drivers disclose the depth (distinct facts + variables covered).
    assert.ok(deepAnswer.confidenceDrivers.some((d) => /distinct stored fact/i.test(d) && /category's defined variables/i.test(d)), 'the drivers must disclose distinct facts + category-variable coverage');
    console.log(`PASS (iii) deeper answer: ${countBullets(deepAnswer.executiveSummary)} facts @ confidence ${deepAnswer.confidence.toFixed(2)} vs shallow ${countBullets(shallowAnswer.executiveSummary)} @ ${shallowAnswer.confidence.toFixed(2)}`);
    passed += 1;

    // ── (iv) STILL FAST + LOCAL — deterministic arithmetic never touches the recall/compose path. ──────
    let palaceTouched = false;
    const t0 = Date.now();
    const trivial = await engine.buildGroundedInformationalResult(
      { tenantId: TENANT, userId: USER, query: 'what is the square root of 16' } as never,
      CLASSIFICATION,
      async () => ({ grounded: false, query: 'x', reason: 'x', unread: [] } as never),
      { palaceRecall: (async () => { palaceTouched = true; return { entries: [], invoked: true }; }) as never },
    );
    const elapsed = Date.now() - t0;
    assert.equal(trivial.intentType, 'DETERMINISTIC', 'arithmetic resolves on the deterministic lane');
    assert.match(trivial.executiveSummary, /\b4\b/, 'the deterministic answer contains 4');
    assert.equal(palaceTouched, false, 'a deterministic question must NOT touch the mem-palace recall');
    assert.ok(elapsed < 1500, `deterministic answer must be fast, took ${elapsed}ms`);
    console.log(`PASS (iv) "square root of 16" → 4 in ${elapsed}ms, deterministic path untouched by the depth recall`);
    passed += 1;

    console.log(`\nanswer-depth-mempalace ${passed}/4`);
    if (passed !== 4) { console.error('INCOMPLETE'); process.exit(1); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });

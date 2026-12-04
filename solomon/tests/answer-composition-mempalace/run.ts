#!/usr/bin/env tsx
// ANSWER-COMPOSITION × MEM-PALACE — the engine COMPOSES a complete answer from the operator's
// compute-efficient retrieval architecture on small hardware, instead of stitching verbatim
// extractive spans.
//
// The live defect this build fixes (diagnosed 2026-08-24): a grounded query captured real dated live
// sources, but composeExtractiveAnswer STITCHED the highest-ranked verbatim spans as the answer and
// shipped a weak fragment (confidence ~0.2). The replacement, in buildGroundedInformationalResult:
//   (1) selects the detected CATEGORY's TOPIC_CONTENT and fills its defined variables from the query,
//   (2) recalls relevant STORED knowledge from the memory palace on the SMALLEST compute (lexical), and
//   (3) integrates the captured live sources as STRUCTURED CITATIONS (title+extract+url), never dumps,
//   (4) sets confidence to reflect retrieval + category coverage (high when covered).
// The small local model, when enabled, is used ONLY to PHRASE — the structure + retrieval supply the
// substance, so the answer stands complete without it.
//
// These tests DO NOT launch the app — they exercise the real functions directly with injected seams
// (grounder, mem-palace recall, reasoner). No network, no Ollama, no LanceDB.

import assert from 'node:assert/strict';
import {
  buildGroundedInformationalResult,
  type PalaceEnrichment,
} from '../../server/src/intelligence/informational-engine.js';
import { resolveDeterministicAnswer } from '../../server/src/intelligence/deterministic-answers.js';

const CLASSIFICATION = { type: 'INFORMATIONAL', confidence: 0.8, signals: [] } as never;
const REQUEST = { tenantId: 'primary', userId: 'local-owner' };

// Genuinely ON-TOPIC live sources for the pricing decision — two DISTINCT registrable domains so the
// grounded breadth is real, each with a captured passage that becomes a citation extract.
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
    { text: 'Operators should raise prices in small increments across the quarter, watching demand at each 10 percent step before taking the next.', url: 'https://restaurantowner.example/pricing', title: 'When to raise menu prices', score: 8 },
    { text: 'A phased price increase protects margin when close rate and repeat purchase behavior stay flat after each step.', url: 'https://posinsights.example/margin', title: 'Phased price increases and margin', score: 7 },
  ],
};

const PRICING_QUERY = 'should we raise prices 10 percent this quarter';

// A mem-palace entry the operator already has stored — the compose path must recall it cheaply and
// weave it into the answer. The unique marker string proves it was actually USED, not just fetched.
const PALACE_MARKER = 'PALACE_RECALL_MARKER_last_price_test_lifted_margin_without_churn';
function spyPalace() {
  let invoked = false;
  const recall = async (input: { tenantId: string; query: string; topic: string }): Promise<PalaceEnrichment> => {
    invoked = true;
    // The recall is real lexical retrieval in production; here we return a known governed entry so the
    // test can prove the compose path both INVOKES it and USES its text.
    return {
      entries: [
        { text: `Your last price test: ${PALACE_MARKER}.`, memoryId: 'mem_palace_1' },
        { text: 'Segment by price sensitivity before migrating existing customers.', memoryId: 'mem_palace_2' },
      ],
      invoked: true,
    };
  };
  return { recall, wasInvoked: () => invoked };
}

async function main(): Promise<void> {
  let passed = 0;

  // ── (i) CATEGORY COMPOSITION — complete on-topic answer from TOPIC_CONTENT + filled vars + sources ──
  const palaceI = spyPalace();
  const composed = await buildGroundedInformationalResult(
    { ...REQUEST, query: PRICING_QUERY } as never,
    CLASSIFICATION,
    async () => ON_TOPIC_PRICING as never,
    { forceRefresh: true, palaceRecall: palaceI.recall },
  );
  assert.equal(composed.framework, 'informational-grounded', 'a covered category question stays on the grounded compose path');
  // Built from the PRICING category framework (not a generic dump):
  assert.equal(composed.topicLabel, 'Pricing · grounded research', `topic must resolve to Pricing, got ${composed.topicLabel}`);
  assert.match(composed.executiveSummary, /^On pricing/i, 'the answer LEADS with the composed pricing framework, not a stitched source span');
  assert.match(composed.executiveSummary, /churn|close rate|repeat purchase/i, 'the PRICING TOPIC_CONTENT levers are present as the substance');
  // Filled variables lifted from the query (magnitude + timeframe):
  assert.match(composed.executiveSummary, /10%/, 'the composed answer fills the magnitude variable (10%) from the query');
  assert.match(composed.executiveSummary, /this quarter/i, 'the composed answer fills the timeframe variable (this quarter) from the query');
  // Confidence reflects coverage (>0.5 when covered), NOT a 0.2 extractive fragment:
  assert.ok(composed.confidence > 0.5, `a covered category answer must reflect coverage (>0.5), got ${composed.confidence}`);
  // Never a verbatim OFF-topic extract — and this build is a real category answer, not a receipt fragment.
  assert.doesNotMatch(composed.executiveSummary, /tariff|imported goods|consumer prices climbed/i, 'no off-topic verbatim text');
  console.log(`PASS (i) category question → complete on-topic PRICING answer (filled 10%/this quarter), confidence ${composed.confidence.toFixed(2)} > 0.5`);
  passed += 1;

  // ── (ii) MEM-PALACE RETRIEVAL invoked in the compose path AND its result actually used ───────────
  assert.equal(palaceI.wasInvoked(), true, 'the mem-palace recall MUST be invoked in the compose path');
  assert.ok(composed.executiveSummary.includes(PALACE_MARKER), 'the recalled mem-palace knowledge must actually appear in the composed answer');
  assert.ok(
    composed.confidenceDrivers.some((d) => /memory palace/i.test(d)),
    'the confidence drivers must disclose the mem-palace enrichment',
  );
  console.log('PASS (ii) mem-palace recall is invoked in the compose path and its recalled text is woven into the answer');
  passed += 1;

  // ── (iii) LIVE SOURCES as STRUCTURED CITATIONS (title+extract+url), not stitched verbatim ─────────
  // The composed answer carries a citation block naming each source's title, a trimmed extract, and its url.
  assert.match(composed.executiveSummary, /Grounded in live sources/i, 'the answer exposes a structured citation block');
  assert.match(composed.executiveSummary, /When to raise menu prices/, 'citation carries the source TITLE');
  assert.match(composed.executiveSummary, /https:\/\/restaurantowner\.example\/pricing/, 'citation carries the source URL');
  assert.match(composed.executiveSummary, /small increments across the quarter/i, 'citation carries the source EXTRACT');
  // The captured live sources are surfaced with a renderable passage on the result object too.
  const cited = composed.sources?.find((s) => s.url === 'https://restaurantowner.example/pricing');
  assert.ok(cited, 'the live source must be present on the result');
  assert.ok(String(cited!.title ?? '').length > 0 && String(cited!.relevantPassage ?? '').length > 0, 'the source exposes title + extract (title+extract+url), not just a label');
  // Anti-stitch guard: the source span is NOT the leading sentence of the answer — it appears only inside
  // the citation block, after the framework prose.
  const citeIndex = composed.executiveSummary.indexOf('Grounded in live sources');
  const spanIndex = composed.executiveSummary.indexOf('small increments across the quarter');
  assert.ok(citeIndex > 0 && spanIndex > citeIndex, 'the verbatim source span must sit INSIDE the citation block, never lead the answer');
  console.log('PASS (iii) live sources appear as structured citations (title+extract+url), not stitched verbatim into the answer prose');
  passed += 1;

  // ── (iii-b) LOCAL-FIRST PHRASING — the small model ONLY phrases; structure+retrieval supply substance ──
  let phraserPrompt = '';
  const phrased = await buildGroundedInformationalResult(
    { ...REQUEST, query: PRICING_QUERY } as never,
    CLASSIFICATION,
    async () => ON_TOPIC_PRICING as never,
    {
      forceRefresh: true,
      palaceRecall: spyPalace().recall,
      phrase: true,
      reasoner: async (prompt: string) => {
        phraserPrompt = prompt;
        return { ok: true, tier: 'local' as const, model: 'qwen3:0.6b', response: 'Raising prices this quarter is defensible if demand holds and margin has room; phase it in and watch churn.', escalated: false };
      },
    },
  );
  // The model was handed the already-complete brief and told to add nothing.
  assert.match(phraserPrompt, /Do NOT add facts/i, 'the phraser is instructed to PHRASE only, never to supply substance');
  assert.ok(phrased.confidenceDrivers.some((d) => /Phrased by the local model/i.test(d)), 'a phrased answer discloses the local model phrasing');
  // Even when the model phrases, the EXACT structured citations are still appended verbatim from retrieval.
  assert.match(phrased.executiveSummary, /https:\/\/restaurantowner\.example\/pricing/, 'phrasing never drops the exact citations — they come from retrieval, not the model');
  console.log('PASS (iii-b) local model is used ONLY to phrase; structured citations still come from retrieval, not the model');
  passed += 1;

  // ── (iv) DETERMINISTIC fast path preserved — trivial arithmetic resolves instantly, no compose path ──
  const sqrt = resolveDeterministicAnswer('what is the square root of 16');
  assert.ok(sqrt && sqrt.reading === '4', 'square root of 16 resolves deterministically to 4');
  let grounderCalled = false; let palaceCalled = false; let reasonerCalled = false;
  const t0 = Date.now();
  const trivial = await buildGroundedInformationalResult(
    { ...REQUEST, query: 'square root of 16' } as never,
    CLASSIFICATION,
    async () => { grounderCalled = true; return { grounded: false, query: 'x', reason: 'x', unread: [] } as never; },
    {
      palaceRecall: async () => { palaceCalled = true; return { entries: [], invoked: true }; },
      phrase: true,
      reasoner: async () => { reasonerCalled = true; return { ok: true, tier: 'local' as const, model: 'x', response: 'x', escalated: false }; },
    },
  );
  const elapsed = Date.now() - t0;
  assert.equal(trivial.intentType, 'DETERMINISTIC', 'arithmetic must resolve on the deterministic lane');
  assert.match(trivial.executiveSummary, /\b4\b/, 'the deterministic answer contains 4');
  assert.equal(trivial.confidence, 1, 'an exact calculation is fully confident');
  assert.equal(grounderCalled, false, 'a deterministic question must NOT ground');
  assert.equal(palaceCalled, false, 'a deterministic question must NOT touch the mem-palace compose path');
  assert.equal(reasonerCalled, false, 'a deterministic question must NOT invoke the model');
  assert.ok(elapsed < 1500, `deterministic answer must be fast, took ${elapsed}ms`);
  console.log(`PASS (iv) "square root of 16" → 4 deterministically in ${elapsed}ms, no compose/grounding/mem-palace/model call`);
  passed += 1;

  // ── (v) GENERAL (no business category) — a general-knowledge question must answer FROM THE
  // SOURCES, never the business-advice blurb. Live 8GB-M3 defect: "who won the 2022 World Cup",
  // "how tall is Everest" all came back as "On business concept: Solomon answers business-advice
  // questions..." + citations, because detectTopic() fell to GENERAL and the answer was scaffolded
  // from the GENERAL business TOPIC_CONTENT. The fix leads GENERAL with the grounded reasoned answer.
  const ON_TOPIC_GENERAL = {
    grounded: true as const, query: 'q', searchProvider: 'test-web',
    injectionWarnings: [] as string[], unread: [] as unknown[],
    sources: [
      { url: 'https://sports.example/world-cup-2022', title: '2022 FIFA World Cup final' },
      { url: 'https://news.example/argentina-champions', title: 'Argentina crowned champions' },
    ],
    passages: [
      { text: 'Argentina won the 2022 FIFA World Cup, defeating France on penalties after a 3-3 draw in Qatar.', url: 'https://sports.example/world-cup-2022', title: '2022 FIFA World Cup final', score: 9 },
      { text: 'Lionel Messi lifted the trophy as Argentina were crowned champions.', url: 'https://news.example/argentina-champions', title: 'Argentina crowned champions', score: 8 },
    ],
  };
  const general = await buildGroundedInformationalResult(
    { ...REQUEST, query: 'who won the 2022 fifa world cup' } as never,
    CLASSIFICATION,
    async () => ON_TOPIC_GENERAL as never,
    { forceRefresh: true, palaceRecall: async () => ({ entries: [], invoked: true }) },
  );
  assert.doesNotMatch(general.executiveSummary, /On business concept|business-advice questions|practical levers/i,
    'a general-knowledge question must NOT be answered with the business-advice blurb');
  assert.match(general.executiveSummary, /Argentina|World Cup final/i, 'the answer reflects the grounded sources, not a template');
  assert.match(general.executiveSummary, /Grounded in live sources/i, 'the grounded sources are attached as structured citations');
  assert.match(general.executiveSummary, /https:\/\/sports\.example\/world-cup-2022/, 'the citation carries the source URL');
  assert.ok(general.confidenceDrivers.some((d) => /no business category matched|business-advice framework was NOT used/i.test(d)),
    'the drivers disclose that no business category matched and the business framework was not used');
  console.log('PASS (v) GENERAL (no business category) answers FROM THE SOURCES (Argentina + citations), never the business-advice blurb');
  passed += 1;

  console.log(`\nanswer-composition-mempalace ${passed}/6`);
  if (passed !== 6) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });

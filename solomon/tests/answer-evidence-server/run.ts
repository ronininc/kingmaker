import { strict as assert } from 'node:assert';
import { buildAnswerEvidence, buildConfidenceReport, packetSourceNodes, classifyProvenance } from '../../server/src/intelligence/answer-evidence.js';

// SERVER-SIDE ANSWER EVIDENCE — proof that evidence is emitted where the truth is known.
//
// The failure this fixes was real: evidence was assembled in the BROWSER, so (a) the client had to
// guess whether the internet was reached, and (b) a voice turn — which has no browser — carried no
// evidence at all. These cases pin the doctrine that must not regress:
//
//   1. A deterministic question is settled by ONE local source (a fixed variable → one source spot).
//   2. An answer with nothing behind it reports `ungrounded` and SAYS so — it never renders bare.
//   3. Sufficiency is judged on PROVEN sources only; asserted-but-unchecked sources never ground
//      a conclusion. This is the exact fake-readiness the evidence surface exists to prevent.
//   4. A complex conclusion needs MODALITY SPREAD, not volume — 40 web hits is still `partial`.

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

// --- 1. Deterministic: one local source fully settles a fixed variable ------------------------
check('a time question is grounded by exactly one deterministic local source', () => {
  const ev = buildAnswerEvidence({ query: 'what time is it' });
  assert.equal(ev.sufficiency, 'grounded');
  assert.equal(ev.sources.length, 1, 'a fixed variable takes exactly one source spot');
  assert.equal(ev.sources[0].provenance, 'deterministic_tool');
  assert.equal(ev.sources[0].state, 'LOCAL_PROVEN', 'a local tool is LOCAL_PROVEN, never dressed up as online');
  assert.match(ev.rationale, /fixed variable/i);
});

check('the deterministic reading is the REAL clock, not a template', () => {
  const at = new Date('2026-07-20T18:47:09Z');
  const ev = buildAnswerEvidence({ query: "what's the date", now: at });
  assert.equal(ev.sources[0].provenance, 'deterministic_tool');
  assert.match(ev.sources[0].value, /2026/, 'the source value carries an actual reading');
});

// --- 2. Nothing reached ⇒ say so ---------------------------------------------------------------
check('an answer with no sources reports ungrounded and names itself model-only', () => {
  const ev = buildAnswerEvidence({
    query: 'what is the capital of France',
    answerText: 'Paris is the capital of France.',
  });
  assert.equal(ev.sufficiency, 'ungrounded');
  assert.equal(ev.sources.length, 1, 'an empty board would read as "no claim made" — say it plainly instead');
  assert.equal(ev.sources[0].provenance, 'reasoning');
  assert.equal(ev.sources[0].state, 'UNVERIFIED');
  assert.match(ev.rationale, /model-only/i);
});

check('reaching the internet but getting nothing back is reported truthfully', () => {
  const ev = buildAnswerEvidence({ query: 'who won yesterday', internetUsed: true, answerText: 'Unclear.' });
  assert.equal(ev.sufficiency, 'ungrounded');
  assert.match(String(ev.sources[0].detail), /returned no usable source/i);
});

// --- 3. Sufficiency counts PROVEN sources only -------------------------------------------------
check('asserted-but-unverified sources never ground a conclusion', () => {
  // A packet node with no URL and no verified fetch is an ASSERTION, not a checked source.
  const ev = buildAnswerEvidence({
    query: 'what is the capital of France',
    packetNodes: [
      { kind: 'source', label: 'General knowledge', accessibleText: 'Widely known fact' },
      { kind: 'source', label: 'Prior reasoning', accessibleText: 'Consistent with earlier turn' },
    ],
    internetUsed: false,
  });
  assert.equal(ev.sufficiency, 'ungrounded', 'two unverified assertions are still zero evidence');
  assert.ok(ev.sources.every((s) => s.state === 'UNVERIFIED'));
  assert.match(ev.rationale, /none verified/i);
});

check('a packet source is ONLINE_PROVEN only when the internet was truly reached', () => {
  const node = [{ kind: 'source', label: 'Reuters', accessibleText: 'Report', sourceRef: 'https://reuters.com/x' }];
  const reached = buildAnswerEvidence({ query: 'latest news', packetNodes: node, internetUsed: true });
  const notReached = buildAnswerEvidence({ query: 'latest news', packetNodes: node, internetUsed: false });
  assert.equal(reached.sources[0].state, 'ONLINE_PROVEN');
  assert.equal(notReached.sources[0].state, 'UNVERIFIED', 'a URL alone does not prove it was fetched');
  assert.equal(reached.sufficiency, 'grounded');
  assert.equal(notReached.sufficiency, 'ungrounded');
});

check('Wikipedia reference-index pages never become ONLINE_PROVEN evidence', () => {
  const ev = buildAnswerEvidence({
    query: 'what is the capital of France',
    retrievalSources: [
      { title: 'Paris', url: 'https://en.wikipedia.org/wiki/Paris', domain: 'en.wikipedia.org' },
      { title: 'France', url: 'https://en.wikipedia.org/wiki/France', domain: 'en.wikipedia.org' },
    ],
    packetNodes: [
      { kind: 'source', label: 'Paris', sourceRef: 'https://en.wikipedia.org/wiki/Paris' },
    ],
    internetUsed: true,
    answerText: 'Paris is the capital of France.',
  });
  assert.equal(ev.sufficiency, 'ungrounded', 'Wikipedia is a citation-discovery bridge, not factual authority');
  assert.ok(ev.sources.every((source) => source.state !== 'ONLINE_PROVEN'));
});

check('a signed clean uploaded derivative used by reasoning is visible as local proven evidence', () => {
  const ev = buildAnswerEvidence({
    query: 'should I allocate this budget?',
    uploadedSources: [{
      id: 'upload-1',
      filename: 'merchant-metrics.sanitized.csv',
      status: 'EXTRACTED',
      summary: 'Validated merchant metrics.',
      extractedFields: [{ field: 'monthly_revenue', value: '8000' }],
    }],
    answerText: 'Use the uploaded monthly revenue as a constraint.',
  });
  assert.equal(ev.sources[0].provenance, 'uploaded_file');
  assert.equal(ev.sources[0].state, 'LOCAL_PROVEN');
  assert.match(ev.sources[0].value, /sanitized\.csv/);
  assert.match(String(ev.sources[0].detail), /monthly_revenue=8000/);
  assert.equal(ev.sufficiency, 'partial', 'one uploaded modality supports but does not fully settle a complex recommendation');
});

// --- 4. Complex conclusions need modality spread, not volume ------------------------------------
check('40 web sources on a complex question is still only partial', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ title: `Result ${i}`, url: `https://blog${i}.com/post`, domain: `blog${i}.com` }));
  const ev = buildAnswerEvidence({ query: 'should I refactor this codebase to microservices', retrievalSources: many, internetUsed: true });
  assert.equal(ev.sufficiency, 'partial', 'volume is not the job being done');
  assert.match(ev.rationale, /literature|studies/i);
});

check('a complex question grounded across modalities is grounded', () => {
  const ev = buildAnswerEvidence({
    query: 'should I invest in this migration strategy',
    retrievalSources: [
      { title: 'Migration cost study', url: 'https://arxiv.org/abs/1', domain: 'arxiv.org' },
      { title: 'Market report', url: 'https://reuters.com/a', domain: 'reuters.com' },
    ],
    internetUsed: true,
  });
  assert.equal(ev.sufficiency, 'grounded');
  assert.match(ev.rationale, /evidence types/i);
});

// --- Provenance classification -------------------------------------------------------------
check('provenance is classified from the domain', () => {
  assert.equal(classifyProvenance('arxiv.org'), 'literature');
  assert.equal(classifyProvenance('https://www.cdc.gov/data'), 'study');
  assert.equal(classifyProvenance('reuters.com'), 'news');
  assert.equal(classifyProvenance('someblog.io'), 'web');
});

// --- Packet projection ---------------------------------------------------------------------
check('only `source`-kind nodes are lifted out of a packet renderPlan', () => {
  const packet = {
    renderPlan: [
      { nodes: [{ kind: 'source', label: 'A' }, { kind: 'claim', label: 'B' }] },
      { nodes: [{ kind: 'proof', label: 'C' }, { kind: 'source', label: 'D' }] },
    ],
  };
  const nodes = packetSourceNodes(packet);
  assert.equal(nodes.length, 2, 'claims and proof gates are not sources');
  assert.deepEqual(nodes.map((n) => n.label), ['A', 'D']);
  assert.deepEqual(packetSourceNodes(null), [], 'a withheld packet yields no sources, never a crash');
});

check('internal runtime handles are never cited as evidence', () => {
  // Caught on the live server: /api/conversation/turn commits a `source` node for the operator's
  // own input (runtime:conv_xyz:input). Echoing the question back as support FOR the answer is
  // circular, so these are dropped before they ever reach the board.
  const packet = {
    renderPlan: [{
      nodes: [
        { kind: 'source', label: 'Source: runtime:conv_abc:input', sourceRef: 'runtime:conv_abc:input' },
        { kind: 'source', label: 'trace handle', sourceRef: 'trace:tr_123' },
        { kind: 'source', label: 'Reuters', sourceRef: 'https://reuters.com/x' },
      ],
    }],
  };
  const nodes = packetSourceNodes(packet);
  assert.equal(nodes.length, 1, 'only the real citation survives');
  assert.equal(nodes[0].label, 'Reuters');
});

// --- Corroboration counts AGREEING sources only (Finding 2) ------------------------------------
// "N independent domains corroborate" must count the domains that actually SUPPORT the claim, not
// every proven source that was fetched. A proven source that does not agree is still on the board,
// but it corroborates nothing — counting its domain overstates how independently confirmed the
// answer is.
check('a proven-but-non-agreeing source does not inflate the corroboration count', () => {
  const ev = buildAnswerEvidence({
    query: 'do solar panels reduce electricity bills',
    answerText: 'Solar panels reduce household electricity bills.',
    internetUsed: true,
    retrievalSources: [
      { title: 'Solar savings analysis', url: 'https://energysage.com/solar', domain: 'energysage.com',
        sourceExtract: 'Solar panels reduce household electricity bills for most homeowners over time.' },
      { title: 'Unrelated market note', url: 'https://reuters.com/markets', domain: 'reuters.com',
        sourceExtract: 'Global shipping rates rose amid port congestion this quarter.' },
    ],
  });
  assert.ok(ev.synthesis, 'a grounded multi-source answer carries a cross-source synthesis');
  // Two proven domains were fetched, but only ONE (energysage.com) agrees with the claim.
  assert.equal(ev.synthesis!.independentDomains, 1, 'only the agreeing domain corroborates');
  assert.match(ev.synthesis!.note, /^1 independent domain/, 'the note reports the agreeing-domain count, not the fetched count');
});

// --- Snippet-only grounding is tiered below a full page-body read (Finding 3) -------------------
// A snippet fallback answer is grounded on search-result SUMMARIES only — no page body was read. It
// is real, attributed evidence, but a SHALLOW read: it must not be presented as the full deep-read
// ONLINE_PROVEN that floors confidence to 85%. Same source, same model %, tiered lower.
check('summaries-only grounding yields weaker provenance and lower confidence than a deep read', () => {
  const retrievalSources = [
    { title: 'Standings recap', url: 'https://espn.com/standings', domain: 'espn.com',
      sourceExtract: 'The home team leads the standings after a strong week of results across the division.' },
  ];
  const base = { query: 'who leads the standings', answerText: 'The home team leads the standings.', internetUsed: true } as const;
  const deep = buildAnswerEvidence({ ...base, retrievalSources });
  const summariesOnly = buildAnswerEvidence({ ...base, snippetOnly: true, retrievalSources });

  assert.notEqual(deep.snippetOnly, true, 'a real page-body read is not marked snippet-only');
  assert.equal(summariesOnly.snippetOnly, true, 'a summaries-only read is marked snippet-only at the top level');
  assert.match(String(summariesOnly.sources[0].acceptedBecause), /summary only|shallow read/i,
    'the source card is honest that only the summary was read');

  const deepConf = buildConfidenceReport(90, deep, base.query);
  const snippetConf = buildConfidenceReport(90, summariesOnly, base.query);
  // Evidence-calibrated: a SINGLE deep source is MODERATE (HIGH is earned by corroboration across
  // several) — but a page read is still tiered strictly ABOVE the same source read as a summary only.
  assert.equal(deepConf.band, 'MODERATE', 'one deep-read source is MODERATE; HIGH is earned by corroboration');
  assert.equal(snippetConf.band, 'MODERATE', 'summaries-only grounding is held in MODERATE');
  assert.ok(snippetConf.percent < deepConf.percent, 'summaries-only confidence is strictly below the deep read');
  assert.equal(snippetConf.isGuess, false, 'grounded-on-summaries is still not a guess');
});

console.log(`\nanswer-evidence (server): ${passed}/${passed} passed`);

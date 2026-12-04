import assert from 'node:assert/strict';

// OSIRIS news briefing: the agnostic clarify->synthesize shape. Broad news ask clarifies the KIND; the
// facet reply produces a GROUNDED per-facet report with the confidence and its reason, never a bare
// count and never an invented take. Pure/offline.
async function main() {
  const m = await import('../../server/src/runtime/osiris-news-briefing.js');
  const { isBroadNewsBriefingRequest, parseRequestedFacets, buildClarifyPrompt, buildFacetBriefing, confidenceReason } = m;

  // ── Broad ask detection ─────────────────────────────────────────────────────────────────────────
  assert.equal(isBroadNewsBriefingRequest('hey Solomon what happened in the news cycle this week'), true);
  assert.equal(isBroadNewsBriefingRequest("what's going on in the world"), true);
  // names a facet -> not broad (answer directly)
  assert.equal(isBroadNewsBriefingRequest('what is the finance news this week'), false);
  // names a specific OSIRIS op -> not a news-briefing clarify
  assert.equal(isBroadNewsBriefingRequest('show me earthquakes near Phoenix'), false);

  // ── Facet parse (order preserved) ────────────────────────────────────────────────────────────────
  assert.deepEqual(parseRequestedFacets('politics, public opinion and finance'), ['politics', 'public-opinion', 'finance']);
  assert.deepEqual(parseRequestedFacets('nothing relevant here'), []);

  // ── Clarify prompt names the count + kinds, does NOT assert a confidence ─────────────────────────
  const clarify = buildClarifyPrompt(9);
  assert.match(clarify, /9 sources are on your dashboard/);
  assert.match(clarify, /what kind of news/i);
  assert.doesNotMatch(clarify, /confidence/i);

  // ── Confidence REASON explains the number ────────────────────────────────────────────────────────
  const obs = [
    { operation: 'news', sourceFamily: 'OSIRIS OSINT news aggregation', confidence: 0.48,
      summary: '9 OSINT news records returned. Latest listed: Senate passes budget bill; Nasdaq slips as AI valuations wobble; New poll shows approval at record low; Chipmaker unveils new model. Linked records still require corroboration.' },
  ];
  const reason = confidenceReason(obs, 9);
  assert.match(reason, /9 live listings/);
  assert.match(reason, /single source family|source famil/);
  assert.match(reason, /cross-checked/);

  // ── Facet briefing: GROUNDED per-facet lines, confidence + reason, honest quiet ───────────────────
  const briefing = buildFacetBriefing({ observations: obs, contextSources: [{ id: 'fred', name: 'FRED', category: 'finance' }], facets: ['politics', 'finance', 'public-opinion'], confidence: 0.48, sourceCount: 9 });
  assert.equal(briefing.confidencePercent, 48);
  assert.match(briefing.confidenceReason, /9 live listings/);
  // politics grounded from the "Senate passes budget bill" headline
  const politics = briefing.perFacet.find((f: any) => f.id === 'politics');
  assert.ok(politics && politics.grounded);
  assert.match(politics.line, /Politics:/);
  assert.match(politics.line, /Senate passes budget bill/);
  // finance grounded from the Nasdaq/AI-valuations headline AND names FRED on the dashboard
  const finance = briefing.perFacet.find((f: any) => f.id === 'finance');
  assert.ok(finance && finance.grounded);
  assert.match(finance.line, /Nasdaq slips as AI valuations wobble/);
  assert.match(finance.line, /FRED/);
  // public opinion grounded from the approval-poll headline
  const opinion = briefing.perFacet.find((f: any) => f.id === 'public-opinion');
  assert.ok(opinion && opinion.grounded);
  assert.match(opinion.line, /approval at record low/);
  // the spoken line assembles facets + confidence + reason + dashboard pointer
  assert.match(briefing.spoken, /Politics:.*Finance:.*Public opinion:/s);
  assert.match(briefing.spoken, /48% confidence — 9 live listings/);
  assert.match(briefing.spoken, /sources are on your dashboard/);

  // ── Honest quiet: a facet with no matching source is reported quiet, not invented ─────────────────
  const quiet = buildFacetBriefing({ observations: obs, contextSources: [], facets: ['disasters'], confidence: 0.48, sourceCount: 9 });
  const dis = quiet.perFacet[0];
  assert.equal(dis.grounded, false);
  assert.match(dis.line, /quiet|no source/i);

  // ── Determinism ────────────────────────────────────────────────────────────────────────────────
  assert.equal(
    buildFacetBriefing({ observations: obs, contextSources: [], facets: ['politics'], confidence: 0.48, sourceCount: 9 }).spoken,
    buildFacetBriefing({ observations: obs, contextSources: [], facets: ['politics'], confidence: 0.48, sourceCount: 9 }).spoken,
  );

  console.log('osiris-news-briefing: broad-ask detection, facet parse, clarify prompt, confidence reason, grounded per-facet briefing, honest quiet, determinism — all passed');
}

main().catch((error) => { console.error(error); process.exit(1); });

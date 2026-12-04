import './isolated-data-root.js';
import { strict as assert } from 'node:assert';
import { createFrontierPassRunner, type FrontierResearchDeps } from '../../server/src/providers/frontier-research-runtime.js';
import { runGroundedFrontier } from '../../server/src/providers/grounded-frontier-controller.js';
import type { SearchResponse, SearchResult } from '../../server/src/enrichment/search-api.js';

// Live frontier research runtime proof: the brain proposes searches, SOLOMON executes them through
// its governed lane, the controller filters the surfaced sources by the real domain-authority bar
// and re-drives until confident. Stubbed search + brain, real filter — the full loop, zero network.

const SEARCH_DB: Record<string, SearchResult[]> = {
  'what forensic errors does this crime drama make': [
    { title: 'r/CrimeDrama megathread', url: 'https://www.reddit.com/r/CrimeDrama/comments/x', snippet: 'fans discuss goofs' },
  ],
  'forensic science accuracy television dramatization': [
    { title: 'DOJ — forensic science', url: 'https://www.justice.gov/forensics/overview', snippet: 'official forensic standards' },
    { title: 'NIST forensic report', url: 'https://www.nist.gov/forensic-science/report', snippet: 'primary-record findings' },
  ],
};

function stubDeps(): { deps: FrontierResearchDeps; searched: string[]; synthRounds: number[] } {
  const searched: string[] = [];
  const synthRounds: number[] = [];
  const deps: FrontierResearchDeps = {
    async search(query): Promise<SearchResponse> {
      searched.push(query);
      return { query, results: SEARCH_DB[query] ?? [] };
    },
    async synthesize({ corpus, round }) {
      synthRounds.push(round);
      // Confidence tracks credible corpus: with only the forum it's weak + proposes the real query;
      // once official sources are in the corpus, it's confident.
      const hasOfficial = corpus.some((s) => /\.gov/.test(s.url));
      return hasOfficial
        ? { answer: 'The show overstates instant DNA/forensic turnaround; real labs take days–weeks.', confidence: 0.9, additionalQueries: [] }
        : { answer: 'Tentative — insufficient authoritative sourcing.', confidence: 0.45, additionalQueries: ['forensic science accuracy television dramatization'] };
    },
    inspectAnswer: () => true,
  };
  return { deps, searched, synthRounds };
}

async function main(): Promise<void> {
  const { deps, searched, synthRounds } = stubDeps();
  const question = 'what forensic errors does this crime drama make';
  const runner = createFrontierPassRunner(question, deps);
  const outcome = await runGroundedFrontier(
    { query: question, confidenceThreshold: 0.75, minAcceptedSources: 2, minSourceRank: 3, maxRounds: 4 },
    runner,
  );

  // ── The brain drove a second search; Solomon executed both ─────────────────────────────────────
  assert.equal(searched[0], question, 'round 1 searches the original question (Solomon executes it)');
  assert.ok(searched.includes('forensic science accuracy television dramatization'), 'the brain proposed a follow-up and SOLOMON executed it');
  assert.ok(synthRounds.length >= 2, 'the brain synthesized across at least two rounds');
  console.log(`  DRIVE     brain proposed a follow-up; Solomon executed ${searched.length} governed searches across ${synthRounds.length} rounds`);

  // ── Converged only once credible (official) sources backed it ──────────────────────────────────
  assert.equal(outcome.status, 'CONFIDENT', 'converges once authoritative sources back the answer');
  assert.ok(outcome.confidence >= 0.75, `final confidence ${outcome.confidence} met the threshold`);
  assert.ok(outcome.acceptedSources.some((s) => /justice\.gov/.test(s.url)) && outcome.acceptedSources.some((s) => /nist\.gov/.test(s.url)), 'both official sources were accepted');
  assert.equal(outcome.acceptedSources.length, 2, 'exactly the two credible sources accepted');
  console.log(`  GROUNDED  CONFIDENT at ${(outcome.confidence * 100).toFixed(0)}% on ${outcome.acceptedSources.length} accepted official source(s)`);

  // ── The forum was rejected by the real credibility engine ──────────────────────────────────────
  assert.ok(outcome.rejectedSources.some((s) => /reddit\.com/.test(s.url)), 'the reddit forum was rejected below the governance bar');
  console.log(`  FILTERED  reddit forum rejected (${outcome.rejectedSources.length} rejected total) — the live accept/reject trail is populated`);

  console.log('frontier research runtime proof passed: the brain proposes searches, Solomon executes them governed, the controller filters cited sources by real domain-authority, re-drives until confident, and surfaces the accepted (official) vs rejected (forum) trail. Live alley-oop, no attack surface.');
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });

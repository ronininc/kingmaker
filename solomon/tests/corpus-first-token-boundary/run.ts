#!/usr/bin/env tsx
// CORPUS-FIRST TOKEN-BOUNDARY GATE — the corpus-COVERAGE predicate must match query
// terms on WORD boundaries, not by raw substring.
//
// The bug: extractAround computed a document's matched terms with haystack.includes(term)
// (anchored with lower.indexOf(term)). For the question "cost of Ford", a document that
// only ever says "affordable costumes" was scored as carrying BOTH terms — 'cost' inside
// 'costumes', 'ford' inside 'affordable'. Two such VERIFIED documents then cleared the
// two-distinct-strong-docs bar, coverage went FULL, and the network lookup was suppressed
// — grounding an off-topic local answer while looking fully grounded.
//
// The fix tokenizes the haystack and matches with the SAME asymmetric inflectional rule
// source-attribution.ts landed in Wave 5 (tokenMatchesTerm): a term matches a TOKEN when
// equal, or the token is the term plus a ≤2-char inflection — never a shorter word matching
// a longer term, never a mid-word substring.
//
// This test drives researchCorpusFirst through its `documents` seam so the coverage
// predicate is exercised directly. Two "affordable costumes" documents must NOT cover
// cost/ford (network still asked); two documents genuinely about the cost of a Ford must.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { researchCorpusFirst } from '../../server/src/runtime/corpus-first-research.js';
import type { CorpusDocument } from '../../server/src/runtime/local-corpus.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function doc(sourceId: string, title: string, text: string): CorpusDocument {
  return { sourceId, title, text, origin: 'BOOTSTRAP' } as CorpusDocument;
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'solomon-corpus-token-'));
  const env = {
    ...process.env,
    SOLOMON_CORPUS_LEDGER: join(root, 'ledger.json'),
  } as NodeJS.ProcessEnv;

  const query = 'cost of Ford';

  // ── SCENARIO A: substring-only coincidences must NOT count as coverage. ──────────────
  // Neither document contains 'cost' or 'ford' as a word — only inside 'costumes' and
  // 'affordable'. Under the old includes()/indexOf() predicate both scored as carrying
  // BOTH terms, giving two distinct strong docs → FULL → the network was suppressed.
  const costumeText =
    'Our affordable costumes are affordable, and the affordable costumes shop sells affordable '
    + 'costumes for parties. We stock more affordable costumes plus affordable costumes accessories '
    + 'in the affordable costumes catalog, where every affordable costume stays affordable.';
  const badDocs = [
    doc('costume-a', 'Affordable Costumes A', costumeText),
    doc('costume-b', 'Affordable Costumes B', costumeText + ' Second affordable costumes listing.'),
  ];

  const badResult = await researchCorpusFirst({ query, tenantId: 'tenant-token', env, documents: badDocs });
  check('substring-only docs do NOT reach FULL coverage', badResult.coverage !== 'FULL',
    `coverage=${badResult.coverage}`);
  check('substring-only docs do NOT suppress the network lookup', badResult.networkNeeded === true,
    `networkNeeded=${badResult.networkNeeded}`);
  const badMatched = badResult.passages.flatMap((p) => p.matchedTerms);
  check('no query term is matched inside costumes/affordable', badMatched.length === 0,
    `matchedTerms=${JSON.stringify(badMatched)}`);

  // ── SCENARIO B: genuine whole-word occurrences DO count. ─────────────────────────────
  const fordText =
    'The cost of a new Ford truck depends on the trim you pick. Ford lists the base cost online, '
    + 'and the cost of the Ford dealership add-ons changes the final Ford price. This cost breakdown '
    + 'for Ford covers the sticker cost and the Ford incentives that lower the cost.';
  const goodDocs = [
    doc('ford-a', 'Ford Cost Guide A', fordText),
    doc('ford-b', 'Ford Cost Guide B', fordText + ' A second Ford cost reference for the same query.'),
  ];

  const goodResult = await researchCorpusFirst({ query, tenantId: 'tenant-token', env, documents: goodDocs });
  const goodMatched = new Set(goodResult.passages.flatMap((p) => p.matchedTerms));
  check('a genuine Ford-cost document matches both cost and ford',
    goodMatched.has('cost') && goodMatched.has('ford'),
    `matchedTerms=${JSON.stringify([...goodMatched])}`);
  check('two genuine documents reach FULL coverage', goodResult.coverage === 'FULL',
    `coverage=${goodResult.coverage}`);
  check('genuine coverage suppresses the redundant network lookup', goodResult.networkNeeded === false,
    `networkNeeded=${goodResult.networkNeeded}`);

  console.log(`CORPUS_FIRST_TOKEN_BOUNDARY PASS · ${passed} checks · coverage matches on word boundaries, not substrings`);
}

main().catch((error) => { console.error(error); process.exit(1); });

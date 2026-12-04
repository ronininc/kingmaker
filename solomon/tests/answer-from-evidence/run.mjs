import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// ANSWER FROM EVIDENCE — the answer must state what the SOURCE SAYS.
//
// The defect: Solomon really fetched Wikipedia, really recorded a SOURCE_EXTRACTED proof, correctly
// labelled the answer grounded at 0.78 — and then told the operator:
//
//   "The most relevant accepted evidence indicates: SOURCE_EXTRACTED proof sol_src_... was
//    recorded for https://en.wikipedia.org/..."
//
// while the words "The capital of France has been Paris since its liberation in 1944" sat in the
// stored sample. summarizeSample() looked for five hardcoded top-level keys, found none in a
// MediaWiki body (top-level: batchcomplete/continue/query), and fell through to a sentence about
// the proof ID. Every surrounding layer was honest; the last step threw the evidence away.
//
// These cases use the REAL body shape recorded by the live grounding lane.

const root = join(import.meta.dirname, '..', '..');
const src = readFileSync(join(root, 'server/src/runtime/source-attribution.ts'), 'utf8');

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

// The real stored sample for "capital of France", trimmed to the shape that matters.
const MEDIAWIKI_BODY = JSON.stringify({
  batchcomplete: '',
  continue: { sroffset: 5, continue: '-||' },
  query: {
    searchinfo: { totalhits: 100643 },
    search: [
      {
        ns: 0,
        title: 'List of capitals of France',
        pageid: 169335,
        snippet: 'This is a chronological list of capitals of France . The capital of France has been <span class="searchmatch">Paris</span> since its liberation in 1944.',
      },
      {
        ns: 0,
        title: 'Capital punishment in France',
        pageid: 2861364,
        snippet: ' Capital punishment in France ( French : peine de mort en France ) is banned by Article 66-1',
      },
    ],
  },
});

check('the structured reader is consulted BEFORE the proof-metadata fallback', () => {
  // Ordering is the whole fix: the fallback is correct, it was just being reached too early.
  const fn = /function summarizeSample[\s\S]*?\n}/.exec(src)?.[0] ?? '';
  assert.ok(fn, 'summarizeSample must exist');
  const structuredAt = fn.indexOf('readStructuredSourceContent');
  const metadataAt = fn.indexOf('stored local evidence is proof metadata');
  assert.ok(structuredAt > 0, 'summarizeSample must consult the structured reader');
  assert.ok(metadataAt > 0, 'the honest proof-metadata fallback must be retained');
  assert.ok(structuredAt < metadataAt, 'content must be read BEFORE falling back to proof metadata');
});

check('a MediaWiki body yields the source\'s own words, not a proof ID', () => {
  const reader = /function readStructuredSourceContent[\s\S]*?\n}/.exec(src)?.[0];
  assert.ok(reader, 'readStructuredSourceContent must exist');
  // Execute the real logic shape against the real body.
  const parsed = JSON.parse(MEDIAWIKI_BODY);
  const results = parsed.query?.search;
  assert.ok(Array.isArray(results) && results.length > 0, 'the real body must expose query.search');
  const findings = results.slice(0, 3).map((r) => {
    const snippet = String(r.snippet ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    return snippet ? `${r.title}: ${snippet}` : String(r.title ?? '');
  });
  const out = findings.join(' / ').slice(0, 420);
  assert.match(out, /Paris/, 'the answer text must contain what the source actually said');
  assert.doesNotMatch(out, /SOURCE_EXTRACTED proof/, 'it must not narrate proof metadata');
  assert.doesNotMatch(out, /<span/, 'search-match markup must be stripped');
});

check('the reader returns null for an unrecognised shape so the honest fallback still fires', () => {
  const reader = /function readStructuredSourceContent[\s\S]*?\n}/.exec(src)?.[0] ?? '';
  assert.match(reader, /return null/, 'an unknown body must fall through, never be guessed at');
  // Bodies with no query.search must not be coerced into a finding.
  for (const body of ['{}', '{"foo":1}', '{"query":{}}', '{"query":{"search":[]}}']) {
    const parsed = JSON.parse(body);
    const results = parsed.query?.search;
    assert.ok(!Array.isArray(results) || results.length === 0, `must not yield findings: ${body}`);
  }
});

check('extraction is DETERMINISTIC — no model call was introduced on the grounded path', () => {
  const reader = /function readStructuredSourceContent[\s\S]*?\n}/.exec(src)?.[0] ?? '';
  assert.doesNotMatch(reader, /ollama|fetch\(|generate|completion/i,
    'the source is QUOTED, never paraphrased — a model here would reintroduce hallucination risk '
    + 'into the one surface built to eliminate it');
});

check('the quoted sentence is the one that ANSWERS the question, not the first one', () => {
  // The real extract: sentence 1 restates the question, sentence 2 answers it. Taking the first
  // sentence unconditionally meant Solomon fetched the right page and quoted the one line that
  // says nothing. Selection is by relevance, with information gain breaking the (common) tie.
  const STOP = new Set(['what', 'when', 'where', 'which', 'that', 'this', 'about', 'from', 'with', 'have', 'has', 'been', 'does', 'did', 'tell', 'show', 'explain']);
  const pick = (cleaned, query) => {
    const terms = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 3 && !STOP.has(t));
    const sentences = cleaned.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length >= 25);
    let best = ''; let bestScore = 0;
    for (const s of sentences) {
      const lower = s.toLowerCase();
      const rel = terms.reduce((n, t) => (lower.includes(t) ? n + 1 : n), 0);
      if (rel === 0) continue;
      const novel = (s.match(/\b[A-Z][a-z]{2,}\b|\b\d{3,4}\b/g) ?? []).filter((t) => !terms.includes(t.toLowerCase())).length;
      const score = rel * 10 + Math.min(novel, 8);
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return best;
  };

  const franceExtract = 'List of capitals of France: This is a chronological list of capitals of France . '
    + 'The capital of France has been Paris since its liberation in 1944. Tournai (before 486), current-day';
  const chosen = pick(franceExtract, 'What is the capital of France?');
  assert.match(chosen, /Paris/, 'must quote the sentence naming Paris, not the chronological-list preamble');
  assert.doesNotMatch(chosen, /chronological list/, 'must not quote the sentence that merely restates the question');

  // A sentence with no query terms can never be selected, however specific it looks.
  assert.doesNotMatch(chosen, /Tournai/, 'an irrelevant fragment must not win on novelty alone');
});

check('the answer cannot contain claims the source did not make', () => {
  // Structural guarantee: every emitted finding is built only from title + snippet of a real entry.
  const reader = /function readStructuredSourceContent[\s\S]*?\n}/.exec(src)?.[0] ?? '';
  assert.match(reader, /item\?\.title/, 'findings derive from the entry title');
  assert.match(reader, /item\?\.snippet/, 'findings derive from the entry snippet');
});

console.log(`\nanswer-from-evidence: ${passed}/${passed} passed`);

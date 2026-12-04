#!/usr/bin/env tsx
// GROUNDED-ANSWER-TERMS — the relevance-term compiler must not (a) strip a subjectless
// current-events query down to nothing/the-year-only, nor (b) expand a bare 'AI' query so
// that an unrelated sentence about a car/pricing/business "model" scores full coverage.
// Both queryTerms and termCoverage are pure and imported from the real module — no network.
import assert from 'node:assert/strict';
import { queryTerms, termCoverage, scorePassage } from '../../server/src/intelligence/grounded-answer.js';

let passed = 0;
function check(label: string, cond: boolean): void {
  assert.ok(cond, `FAIL ${label}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function main(): void {
  const YEAR = String(new Date().getFullYear());

  // ── (a) subjectless current-events query keeps a usable relevance term ──────────────
  // Regression: 'latest'/'news' are both TEMPORAL_FILLER, so queryTerms('latest news')
  // returned [] and the compiled 'latest news <year>' returned only the year — leaving the
  // filter requiring the year and the scorer with an empty term list (guaranteed ungrounded).
  const bareNews = queryTerms('latest news');
  check('A1 "latest news" retains a relevance term (non-empty)', bareNews.length > 0);
  check('A1b "latest news" term is not year-only', bareNews.some((t) => !/^\d{4}$/.test(t)));
  check('A1c "latest news" keeps a broad news topic token', bareNews.includes('news'));

  const newsToday = queryTerms('news today');
  check('A2 "news today" retains a non-empty, non-year term', newsToday.length > 0 && newsToday.some((t) => !/^\d{4}$/.test(t)));

  // The COMPILED current-events form (subject-free but carrying the freshness year) must not
  // collapse to only the year — that is the exact list searchWeb feeds its relevance filter.
  const compiledNews = queryTerms(`news today ${YEAR}`);
  check('A3 compiled "news today <year>" is not the year alone', compiledNews.some((t) => !/^\d{4}$/.test(t)));

  // A current-events query that DOES carry a subject is untouched — no 'news' injected, so its
  // coverage bar is not raised (the pre-existing working path).
  const aiNews = queryTerms('latest AI news');
  check('A4 "latest AI news" keeps the subject and does NOT inject news', aiNews.includes('ai') && !aiNews.includes('news'));

  // ── (b) bare 'AI' must not lend full coverage to an unrelated "model" sentence ───────
  const aiTerms = queryTerms('AI');
  check('B0 "AI" resolves to the ai subject term', aiTerms.includes('ai'));

  // A sentence about a business/pricing model, nothing to do with AI. Before the fix, the 'ai'
  // synonym list included the bare word 'model'/'models', so this scored coverage 1.0.
  const carModelSentence = 'The luxury car brand refreshed its flagship business model and cut its pricing this spring.';
  check(
    'B1 unrelated "business model" sentence does NOT get full AI coverage',
    termCoverage(carModelSentence, aiTerms) < 0.6,
  );
  const fashionModelSentence = 'The runway show featured a new model wearing the season model collection.';
  check(
    'B2 unrelated "fashion model" sentence gets zero AI coverage',
    termCoverage(fashionModelSentence, aiTerms) === 0,
  );

  // Genuinely AI-specific phrasing still matches (the fix qualifies the phrase, not removes it).
  const aiSentence = 'The new language model from the lab beats prior systems on reasoning benchmarks.';
  check('B3 real "language model" sentence still covers the AI query', termCoverage(aiSentence, aiTerms) >= 0.6);
  const openaiSentence = 'OpenAI announced a research preview at its developer event.';
  check('B4 "OpenAI" sentence still covers the AI query', termCoverage(openaiSentence, aiTerms) >= 0.6);

  // ── (c) WHOLE-TOKEN boundary (Codex 3827306709). A short term must be bounded on BOTH sides — the
  // old leading-only `\bTERM` let 'ai' match 'aircraft', 'us' match 'users', 'ev' match 'every', so an
  // off-topic passage reached coverage 1 / score 10.3 and cleared the grounding gates. Tested on the raw
  // matcher (explicit term arrays) so the fix is isolated from queryTerms filtering. ──
  check('C1 "ai" does NOT cover "aircraft"', termCoverage('An aircraft carrier deployed overseas.', ['ai']) === 0);
  check('C2 "us" does NOT cover "users"', termCoverage('The platform has many users today.', ['us']) === 0);
  check('C3 "ev" does NOT cover "every"', termCoverage('This happens every single day.', ['ev']) === 0);
  // scorePassage shares the matcher — the off-topic sentence must not earn a grounding score.
  check('C4 scorePassage("aircraft…", ["ai"]) === 0 (was 10.3)', scorePassage('An aircraft carrier deployed overseas.', ['ai']) === 0);
  // A genuine standalone token (and multi-word synonym) still matches on BOTH matchers.
  check('C5 "ai" still covers a standalone "ai" token', termCoverage('The new ai tool shipped today.', ['ai']) >= 0.99);
  check('C6 scorePassage counts a standalone "ai" token', scorePassage('The new ai tool shipped today.', ['ai']) > 0);

  // ── (d) 3-char CONTENT words still inflect (only the 2-char acronyms get the strict boundary). A passage
  // that carries only the PLURAL of a 3-letter query term must still count as covering it — the strict
  // boundary at ≤3 chars silently dropped these and discarded genuinely relevant passages. ──
  check('C7 3-char term "car" still covers its plural "cars"', termCoverage('used cars are cheaper this year', ['car']) >= 0.99);
  check('C7b 3-char term "job" still covers "jobs"', termCoverage('tech jobs grew last quarter', ['job']) >= 0.99);
  check('C7c 3-char term "tax" still covers "taxes"', termCoverage('property taxes rose again', ['tax']) >= 0.99);
  // ...while the 2-char acronyms stay strictly bounded (the original finding).
  check('C7d "ai" (2 chars) still does NOT cover "aircraft"', termCoverage('an aircraft carrier deployed', ['ai']) === 0);

  // ── (e) a 3-char term matches ONLY its plural/possessive inflection, never an unrelated longer word —
  // the inflectional boundary must not re-open the over-match a strict-vs-lenient length gate couldn't
  // avoid (car→career/carbon/card, law→lawn/lawyer, art→artificial). ──
  check('C8 "car" does NOT cover "career"/"carbon"/"cards" (unrelated longer words)',
    termCoverage('a career in carbon-credit cards', ['electric', 'car', 'reviews']) === 0);
  check('C8b "law" does NOT cover "lawn"/"lawyer"', termCoverage('the lawyer mowed the lawn', ['law']) === 0);
  check('C8c "art" does NOT cover "artificial"', termCoverage('artificial sweeteners', ['art']) === 0);
  // ...but the possessive/plural inflection still counts.
  check('C8d "car" covers its possessive "car\'s"', termCoverage("the car's engine", ['car']) >= 0.99);

  console.log(`\ngrounded-answer-terms ${passed}/25`);
  if (passed !== 25) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== GROUNDED-ANSWER-TERMS: PASS ===');
}
main();

import assert from 'node:assert/strict';
import { cleanSearchSnippet, parseSearxngResults } from '../../server/src/intelligence/grounded-answer.js';

// The evidence board showed "We would like to show you a description here but the site won't allow us"
// as the ANSWER (2026-09-27): a search engine's robots-blocked placeholder passed the 40-char snippet
// floor and was synthesised. Placeholders are dropped as snippets; real summaries are untouched.
const blocked = "We would like to show you a description here but the site won't allow us.";
assert.equal(cleanSearchSnippet(blocked), undefined, 'robots placeholder dropped');
assert.equal(cleanSearchSnippet('Please enable JavaScript to view this page.'), undefined, 'JS shell dropped');
assert.equal(cleanSearchSnippet(`${blocked} Evidence is an open source, code-based alternative to drag-and-drop BI tools.`),
  'Evidence is an open source, code-based alternative to drag-and-drop BI tools.', 'placeholder stripped, real text kept');
const real = 'Argentina won the 2022 FIFA World Cup, beating France on penalties after a 3-3 draw in Lusail.';
assert.equal(cleanSearchSnippet(real), real, 'real summary untouched');
const hits = parseSearxngResults(JSON.stringify({ results: [
  { url: 'https://example.com/a', title: 'Blocked page', content: blocked },
  { url: 'https://example.com/b', title: 'Real page', content: real },
] }), 'searxng');
assert.equal(hits.length, 2, 'the blocked hit is kept (its page may still be fetched)');
assert.equal(hits[0].snippet, undefined, 'but carries no placeholder snippet');
assert.equal(hits[1].snippet, real);
console.log('SEARCH PLACEHOLDER PASS 7/7');

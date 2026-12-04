#!/usr/bin/env tsx
// SPOKEN ACRONYMS — the fix for the TTS spelling out acronyms/emphasis-caps letter-by-letter,
// which broke colloquial speech. Genuine letter-initialisms (API, URL, RFC) stay spelled; every
// other all-caps run is spoken as a word (NEVER→Never, NASA→Nasa). Pronunciation only — the
// displayed/audited text is never touched by this path.

import assert from 'node:assert/strict';
import { speakAcronymsNaturally, normalizeSpokenText, SPEAK_AS_LETTERS } from '../../server/src/runtime/voice-text-normalize.ts';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, label); console.log(`PASS ${label}`); passed += 1; }

// Emphasis caps become words (the "sounds like shit" case).
check('SA-01 NEVER → Never', speakAcronymsNaturally('I will NEVER do that') === 'I will Never do that');
check('SA-02 ALWAYS → Always', speakAcronymsNaturally('We ALWAYS confirm first') === 'We Always confirm first');

// Word-acronyms become words.
check('SA-03 NASA → Nasa', speakAcronymsNaturally('NASA launched it') === 'Nasa launched it');
check('SA-04 unknown acronym ACME → Acme', speakAcronymsNaturally('the ACME corp') === 'the Acme corp');

// Genuine letter-initialisms stay spelled.
check('SA-05 API kept', speakAcronymsNaturally('the API is down') === 'the API is down');
check('SA-06 URL kept', speakAcronymsNaturally('open the URL') === 'open the URL');
check('SA-07 CEO/CFO kept', speakAcronymsNaturally('the CEO and CFO agree') === 'the CEO and CFO agree');
check('SA-08 TSS (product) kept', speakAcronymsNaturally('TSS runtime') === 'TSS runtime');

// Caps glued to digits read cleanly, and the initialism is still recognised.
check('SA-09 RFC9110 → RFC 9110 (kept spelled)', speakAcronymsNaturally('see RFC9110 today') === 'see RFC 9110 today');
check('SA-10 unknown glued caps split + word-ified', speakAcronymsNaturally('model GEMMA2 ran') === 'model Gemma 2 ran');

// Single letters and ordinary words untouched.
check('SA-11 single-letter caps untouched', speakAcronymsNaturally('I gave A grade') === 'I gave A grade');
check('SA-12 ordinary words untouched', speakAcronymsNaturally('hello there world') === 'hello there world');

// Mixed sentence: keep API, word-ify NASA.
check('SA-13 mixed keep+wordify', speakAcronymsNaturally('the API talks to NASA') === 'the API talks to Nasa');

// Idempotent.
const once = speakAcronymsNaturally('NEVER call the API for NASA');
check('SA-14 idempotent', speakAcronymsNaturally(once) === once);

// Every whitelisted token is preserved verbatim by the pass.
check('SA-15 all SPEAK_AS_LETTERS preserved', [...SPEAK_AS_LETTERS].every((a) => speakAcronymsNaturally(`x ${a} y`) === `x ${a} y`));

// Integration: normalizeSpokenText still strips markdown AND repairs acronyms.
check('SA-16 normalizeSpokenText: markdown + acronym', normalizeSpokenText('**API** is down. We will NEVER retry.') === 'API is down. We will Never retry.');
check('SA-17 normalizeSpokenText: newline join + acronym', normalizeSpokenText('NASA update\nHTTP fine') === 'Nasa update HTTP fine');

console.log(`\nspoken-acronyms ${passed}/${passed}`);

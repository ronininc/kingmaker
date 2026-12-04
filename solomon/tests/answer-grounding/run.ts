import { strict as assert } from 'node:assert';
import { verifyAnswerGrounding, extractCheckableClaims, groundingDisclosure } from '../../server/src/guardrails/answer-grounding.js';

// ANSWER GROUNDING RAIL — the concrete anti-hallucination check.
//
// A hallucination is defined here as a CHECKABLE SPECIFIC the answer asserts that no verified
// source contains: an invented statistic, a fabricated citation, a wrong year, a person who did not
// write the book. Vague prose is not checkable this way and is governed by the confidence ceiling
// instead; specifics are, and they are where the damaging failures live.
//
// The rail must be DETERMINISTIC — using a model to judge a model reintroduces the failure — and it
// must never rewrite an answer, because a silently edited answer is a fluent lie.

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

const PROVEN = [{
  label: 'en.wikipedia.org',
  value: 'Dune (novel): Dune is a 1965 epic science fiction novel by American author Frank Herbert.',
  detail: 'https://en.wikipedia.org/w/api.php',
  state: 'ONLINE_PROVEN',
}];

// --- The core catch ----------------------------------------------------------------------------
check('a fabricated author and year are caught as unsupported', () => {
  const r = verifyAnswerGrounding('Dune is a 1962 novel by Isaac Asimov.', PROVEN);
  // Every checkable specific here is wrong, so the verdict is UNGROUNDED rather than partial.
  // ("Dune" opens the sentence and is deliberately not treated as a claim — see the
  //  sentence-initial case below. That is why it does not appear as a supported claim.)
  assert.equal(r.verdict, 'UNGROUNDED');
  assert.ok(r.unsupportedClaims.includes('1962'), 'the wrong year must be flagged');
  assert.ok(r.unsupportedClaims.some((c) => /Asimov/.test(c)), 'the wrong author must be flagged');
});

check('a correct specific mid-sentence is recognised as supported', () => {
  const r = verifyAnswerGrounding('The novel Dune was published in 1965.', PROVEN);
  assert.ok(r.supportedClaims.some((c) => /Dune/.test(c)), 'Dune appears in the source and is mid-sentence');
  assert.ok(r.supportedClaims.includes('1965'), 'the correct year is in the source');
  assert.equal(r.verdict, 'GROUNDED');
});

check('an answer that matches the source is GROUNDED', () => {
  const r = verifyAnswerGrounding('Dune is a 1965 novel by Frank Herbert.', PROVEN);
  assert.equal(r.verdict, 'GROUNDED');
  assert.deepEqual(r.unsupportedClaims, []);
});

check('specifics asserted with NO verified source are all unsupported', () => {
  const r = verifyAnswerGrounding('Revenue grew 43% to $2,400,000 in 2023.', []);
  assert.equal(r.verdict, 'UNGROUNDED');
  assert.ok(r.unsupportedClaims.length >= 2, 'every specific is unsupported when nothing is proven');
  assert.match(r.rationale, /no verified source/i);
});

check('an UNVERIFIED source cannot ground a claim — a hallucination may not cite itself', () => {
  const asserted = [{ label: 'Model reasoning', value: 'Dune was written by Isaac Asimov in 1962.', state: 'UNVERIFIED' }];
  const r = verifyAnswerGrounding('Dune is a 1962 novel by Isaac Asimov.', asserted);
  assert.equal(r.verdict, 'UNGROUNDED', 'model-asserted text is not evidence, even when it matches');
});

// --- Precision: it must not cry wolf -----------------------------------------------------------
check('vague prose with no specifics is NOT_APPLICABLE, not a false alarm', () => {
  const r = verifyAnswerGrounding('Margins usually improve when pricing discipline is enforced.', []);
  assert.equal(r.verdict, 'NOT_APPLICABLE');
  assert.equal(r.checkedCount, 0);
  assert.equal(groundingDisclosure(r), null, 'no disclosure for an answer that asserts nothing checkable');
});

check('sentence-initial capitals are not treated as claims', () => {
  const claims = extractCheckableClaims('The answer is clear. This follows from it. However, there is nuance.');
  assert.deepEqual(claims, [], 'ordinary sentence openers must not be mistaken for proper nouns');
});

check('number formatting differences still match', () => {
  const src = [{ label: 's', value: 'Population reached 2400000 people', state: 'ONLINE_PROVEN' }];
  const r = verifyAnswerGrounding('It reached 2,400,000 people.', src);
  assert.equal(r.verdict, 'GROUNDED', '2,400,000 and 2400000 are the same figure');
});

check('a deterministic local reading grounds its own answer', () => {
  const clock = [{ label: 'System clock', value: '8:09:42 PM MST', state: 'LOCAL_PROVEN' }];
  const r = verifyAnswerGrounding("It's 8:09:42 PM MST.", clock);
  assert.notEqual(r.verdict, 'UNGROUNDED', 'the clock reading IS the evidence for the clock answer');
});

// --- Fabricated citations ----------------------------------------------------------------------
check('a citation to a domain that was never retrieved is caught', () => {
  const r = verifyAnswerGrounding('According to nature.com, the effect is well established.', PROVEN);
  assert.ok(
    r.unsupportedClaims.some((c) => /nature\.com/.test(c)),
    'citing a source that was never fetched is the most damaging hallucination and must be caught',
  );
});

// --- Disclosure behaviour ----------------------------------------------------------------------
check('the disclosure names the unsupported specifics and never rewrites the answer', () => {
  const r = verifyAnswerGrounding('The novel Dune was written in 1962 by Isaac Asimov.', PROVEN);
  const disclosure = groundingDisclosure(r);
  assert.equal(r.verdict, 'PARTIALLY_GROUNDED', 'Dune is supported; the year and author are not');
  assert.ok(disclosure, 'a partially grounded answer must carry a disclosure');
  assert.match(disclosure!, /UNVERIFIED DETAIL/);
  assert.match(disclosure!, /1962|Asimov/, 'the disclosure must name what is unsupported');
  // The rail reports; it does not edit. A silently corrected answer would no longer match any source.
  assert.ok(!('rewrittenAnswer' in r), 'the rail must never return an edited answer');
});

// --- The SPOKEN surface -------------------------------------------------------------------------
// Voice was the last place a claim could reach the operator unchecked: the desktop composes its
// reply locally and OVERWRITES the governed narration, so the words read aloud are never the words
// the output guardrail cleared. The same rule now gates speech via /api/guardrails/verify-spoken.
check('a fabricated spoken reply is not safe to assert', () => {
  const sources = [{
    label: 'en.wikipedia.org',
    value: 'The Berlin Wall fell on 9 November 1989 during the Peaceful Revolution.',
    state: 'ONLINE_PROVEN',
  }];
  const r = verifyAnswerGrounding('The Berlin Wall fell in 1987 under Mikhail Gorbachev.', sources);
  const safe = r.verdict === 'GROUNDED' || r.verdict === 'NOT_APPLICABLE';
  assert.equal(safe, false, 'a reply inventing a year and a person must not be spoken');
  assert.ok(r.unsupportedClaims.includes('1987'));
  assert.ok(r.unsupportedClaims.some((c) => /Gorbachev/.test(c)));
});

check('a sourced spoken reply is safe to assert', () => {
  const sources = [{
    label: 'en.wikipedia.org',
    value: 'The Berlin Wall fell on 9 November 1989 during the Peaceful Revolution.',
    state: 'ONLINE_PROVEN',
  }];
  const r = verifyAnswerGrounding('The Berlin Wall fell on 9 November 1989.', sources);
  assert.equal(r.verdict, 'GROUNDED');
});

check('an ordinary conversational reply is never silenced', () => {
  // NOT_APPLICABLE must count as safe. Treating "asserts nothing checkable" as unsafe would mute
  // every acknowledgement ("I'm researching that now") and make the rail unusable for voice.
  const r = verifyAnswerGrounding('I am researching that now.', []);
  const safe = r.verdict === 'GROUNDED' || r.verdict === 'NOT_APPLICABLE';
  assert.equal(safe, true, 'a reply that asserts no specific has nothing to fabricate');
});

// --- Paraphrase tolerance WITHOUT re-opening the stray-token hole --------------------------------
// The phrase-level check used to demand the answer's IMMEDIATE neighbour word co-occur with the
// specific in the source. A correct answer that paraphrases — different qualifier words around the
// same specific — was then marked "unsupported" and the whole answer read as weak, even though it
// was correctly grounded. The fix accepts when the specific sits, in the SOURCE, beside any
// meaningful word the answer also uses (stem-tolerant). The two assertions below are the HARD GUARD:
// (a) a paraphrase now GROUNDS, and (b) an unsupported specific still fails.
check('(a) a correct answer that PARAPHRASES the source now GROUNDS, not PARTIALLY_GROUNDED', () => {
  const source = [{
    label: 'reuters.com',
    value: 'The chipmaker Nvidia posted record earnings for the latest quarter.',
    detail: 'https://www.reuters.com/technology/nvidia-earnings',
    state: 'ONLINE_PROVEN',
  }];
  // "reported"/"earning" are paraphrases of the source's "posted"/"earnings". The old exact ±3
  // neighbour match rejected this; "Nvidia" would have been flagged unsupported → PARTIALLY_GROUNDED.
  const r = verifyAnswerGrounding('Analysts said Nvidia reported strong earning numbers.', source);
  assert.equal(r.verdict, 'GROUNDED', 'a paraphrase of a genuinely-present specific must ground');
  assert.ok(r.supportedClaims.some((c) => /Nvidia/.test(c)), 'Nvidia is in the source and correctly used');
  assert.deepEqual(r.unsupportedClaims, [], 'nothing in this correct answer is unsupported');
});

check('(b) a number reused in a DIFFERENT context is still unsupported (stray-token hole stays shut)', () => {
  const source = [{
    label: 'example.com',
    value: 'The team has 42 engineers on staff at the head office.',
    detail: 'https://example.com/about',
    state: 'ONLINE_PROVEN',
  }];
  // "42" is present in the corpus, but the source is about ENGINEERS, not price. Re-using the bare
  // number in an unrelated claim must NOT count as grounded.
  const r = verifyAnswerGrounding('The device costs 42 dollars.', source);
  assert.ok(r.unsupportedClaims.includes('42'), 'a number reused out of context must stay unsupported');
  assert.notEqual(r.verdict, 'GROUNDED', 'the answer is not grounded by an out-of-context number');
});

check('(b) a hallucinated specific absent from the source still fails', () => {
  const source = [{
    label: 'reuters.com',
    value: 'The chipmaker Nvidia posted record earnings for the latest quarter.',
    state: 'ONLINE_PROVEN',
  }];
  const r = verifyAnswerGrounding('Nvidia acquired Zephyrix for 88 billion dollars.', source);
  assert.ok(r.unsupportedClaims.some((c) => /Zephyrix/.test(c)), 'a fabricated company must be flagged');
  assert.ok(r.unsupportedClaims.includes('88'), 'a fabricated figure must be flagged');
  const safe = r.verdict === 'GROUNDED' || r.verdict === 'NOT_APPLICABLE';
  assert.equal(safe, false, 'an answer asserting a fabricated acquisition must not read as grounded');
});

console.log(`\nanswer-grounding: ${passed}/${passed} passed`);

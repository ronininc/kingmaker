#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  detectRhetoricalRegister,
  carriesFigure,
  extractFigures,
  findNumericConflicts,
  registrableDomain,
  toHypothesis,
  whatWouldSettleIt,
  reason,
  renderReasoning,
  type ReadPassage,
} from '../../server/src/intelligence/reasoning-scaffold.js';
import type { GroundingResult } from '../../server/src/intelligence/grounded-answer.js';

// The previous design classified each passage SUPPORTS/CONTRADICTS by regex,
// counted them, and emitted a confidence float. Running it over realistic
// sentences showed the classifier was ANTI-CORRELATED with source quality:
// marketing copy scored as support, careful trade writing as contradiction.
// These tests exist to make sure that inversion can never come back.

function grounded(passages: Array<{ text: string; url?: string; title?: string }>): GroundingResult {
  return {
    grounded: true,
    query: 'q',
    passages: passages.map((p, i) => ({ text: p.text, url: p.url ?? `https://s${i}.example.com/a`, title: p.title ?? `Source ${i}`, score: 5 })),
    sources: passages.map((p, i) => ({ url: p.url ?? `https://s${i}.example.com/a`, title: p.title ?? `Source ${i}` })),
    injectionWarnings: [],
    unread: [],
    searchProvider: 'test',
  };
}

function main(): void {
  let passed = 0;

  // RS-01: THE INVERSION THAT KILLED THE OLD DESIGN. Marketing vocabulary may
  // only ever downgrade a source. It must never read as support.
  for (const spam of [
    'This proven best practice is highly effective and works for every restaurant.',
    'Our platform helps you unlock margin — trusted by 10,000 operators.',
    'A revolutionary, seamless way to guarantee higher profits.',
  ]) {
    const { register, note } = detectRhetoricalRegister(spam);
    assert.equal(register, 'PROMOTIONAL_LANGUAGE', `"${spam.slice(0, 40)}" must be flagged as marketing`);
    assert.match(note, /MORE suspicion/i, 'the note must say this LOWERS trust');
  }
  console.log('PASS RS-01 marketing vocabulary is flagged as a reason for suspicion — never as support');
  passed += 1;

  // RS-02: hedged wording is NOT disagreement. "however", "warns" and "but" are
  // the vocabulary of careful trade writing, and the old design read all three
  // of these — every one of which argues FOR the proposition — as contradictions.
  for (const careful of [
    // All three argue FOR raising prices. The old design read all three as
    // CONTRADICTS, on "but", "warn" and "However" respectively.
    'Raising prices is the most effective lever on margin, but it must be phased in over two quarters.',
    'Analysts warn that operators who hold prices flat will not survive the year.',
    'However, a study of 1,200 venues found no churn effect from phased increases.',
  ]) {
    const { register, note } = detectRhetoricalRegister(careful);
    assert.notEqual(register, 'PROMOTIONAL_LANGUAGE', `careful analysis must not be flagged as marketing: "${careful.slice(0, 45)}"`);
    // Where hedging IS detected, the note must disclaim that it means disagreement.
    if (register === 'CAUTION_LANGUAGE') {
      assert.match(note, /NOT a sign the passage disagrees/i, 'hedged wording must be explicitly disclaimed as non-directional');
    }
  }
  // "most effective lever" is analysis, not marketing — flagging it would be the
  // same inversion running the other way.
  assert.equal(detectRhetoricalRegister('the most effective lever on margin').register, 'PLAIN');
  console.log('PASS RS-02 hedged analysis is never read as disagreement, and analytical wording is not mistaken for marketing');
  passed += 1;

  // RS-03: no stance, no score. The type itself must not carry one.
  const result = reason('should I raise prices', grounded([
    { text: 'Operators should raise prices gradually across the menu.', url: 'https://a.example.com/x' },
  ]));
  assert.equal((result as unknown as { confidence?: number }).confidence, undefined, 'there must be NO confidence score');
  assert.equal((result as unknown as { conclusion?: string }).conclusion, undefined, 'there must be NO verdict field');
  assert.equal(result.method, 'EVIDENCE_RECEIPT_V2');
  for (const p of result.passages) {
    assert.ok(!['SUPPORTS', 'CONTRADICTS'].includes(p.register as string), 'no passage may carry a stance');
  }
  console.log('PASS RS-03 the result carries no confidence score, no verdict, and no per-passage stance');
  passed += 1;

  // ── Provenance ─────────────────────────────────────────────────────────────

  // RS-04: three pages on ONE site are ONE source. Counting distinct URLs as
  // corroboration is how citation cascades manufacture false agreement.
  assert.equal(registrableDomain('https://www.foo.co.uk/a'), 'foo.co.uk');
  assert.equal(registrableDomain('https://blog.foo.com/a'), 'foo.com');
  assert.equal(registrableDomain('https://foo.com/a'), 'foo.com');
  const sameSite = reason('should I raise prices', grounded([
    { text: 'Raise prices gradually across the whole menu.', url: 'https://foo.com/a' },
    { text: 'A phased increase protects repeat custom over time.', url: 'https://foo.com/b' },
    { text: 'Operators report better retention with staged pricing.', url: 'https://blog.foo.com/c' },
  ]));
  assert.equal(sameSite.receipt.distinctDomains, 1, 'three pages on one site must count as ONE source');
  assert.equal(sameSite.receipt.pagesFetched, 3);
  assert.match(sameSite.standing, /single site/i, 'the operator must be told it is uncorroborated');
  assert.ok(sameSite.unknowns.some((u) => /only one site/i.test(u)));
  console.log('PASS RS-04 pages on one site count as ONE source; three URLs never read as corroboration');
  passed += 1;

  // RS-05: a count must name where its denominator came from, or it reads as a
  // sample size when it is really a truncation setting.
  assert.match(result.standing, /describes my search, not the state of the evidence/i);
  assert.match(result.standing, /at most 2 passages per page/i);
  console.log('PASS RS-05 every count states that it describes the search, not the evidence');
  passed += 1;

  // ── The banned sentence ────────────────────────────────────────────────────

  // RS-06: THE MOST DANGEROUS LINE. "None of the sources contradict it" turns
  // not-having-looked into evidence. It is impossible unless a counter-search ran.
  assert.match(result.standing, /did NOT search for evidence against this/i);
  assert.match(result.standing, /Absence of disagreement above means nothing/i);
  assert.ok(!/none (?:of the sources )?contradict/i.test(result.standing), 'the banned sentence must never appear');
  assert.ok(result.unknowns.some((u) => /strongest case against/i.test(u)));
  // And when a counter-search DID run, it says so instead.
  const searched = reason('should I raise prices', grounded([
    { text: 'Operators should raise prices gradually.', url: 'https://a.example.com/x' },
  ]), { searchedForCounterEvidence: true });
  assert.match(searched.standing, /also searched specifically for evidence against/i);
  assert.ok(!/did NOT search/i.test(searched.standing));
  console.log('PASS RS-06 absence of counter-evidence is only claimable after a counter-search actually ran');
  passed += 1;

  // ── The only sound conflict detection ──────────────────────────────────────

  // RS-07: figures are extracted with their units.
  assert.equal(carriesFigure('margins run about 40% after cost'), true);
  assert.equal(carriesFigure('margins are healthy in this sector'), false);
  assert.deepEqual(extractFigures('between 15% and 60 percent'), [{ value: 15, unit: '%' }, { value: 60, unit: '%' }]);
  // Currency symbols PRECEDE the number; every other unit follows it. Matching
  // only one order silently dropped every price from the evidence.
  assert.deepEqual(extractFigures('costs $250 per unit'), [{ value: 250, unit: 'USD' }]);
  // Figures come back in READING order, whichever side the unit sits on.
  assert.deepEqual(extractFigures('from $19 up to 45%'), [{ value: 19, unit: 'USD' }, { value: 45, unit: '%' }]);
  assert.equal(carriesFigure('a unit price of $19'), true);
  console.log('PASS RS-07 figures and their units are extracted, and prose without a figure is marked as such');
  passed += 1;

  // RS-08: DISAGREEMENT MEANS DIFFERENT NUMBERS, not different tone. Two sources
  // giving 15% and 60% for the same thing genuinely conflict.
  const conflicting: ReadPassage[] = [
    { text: 'A good dropshipping margin is 15% after costs.', source: 'A', url: 'https://a.example.com/x', register: 'PLAIN', registerNote: '', carriesFigure: true },
    { text: 'Expect 60% margin after product cost.', source: 'B', url: 'https://b.example.com/y', register: 'PLAIN', registerNote: '', carriesFigure: true },
  ];
  const conflicts = findNumericConflicts(conflicting);
  assert.equal(conflicts.length, 1, 'materially different figures in the same unit are a conflict');
  assert.equal(conflicts[0]!.quantity, '%');
  // Close figures are NOT a conflict.
  assert.equal(findNumericConflicts([
    { ...conflicting[0]!, text: 'about 40% after costs' },
    { ...conflicting[1]!, text: 'roughly 45% after costs' },
  ]).length, 0, 'similar figures must not be reported as disagreement');
  // Two figures on the SAME page are not a disagreement between sources.
  assert.equal(findNumericConflicts([
    { ...conflicting[0]!, text: '15% here' },
    { ...conflicting[1]!, text: '60% here', url: 'https://a.example.com/x' },
  ]).length, 0, 'one page disagreeing with itself is not two sources disagreeing');
  console.log('PASS RS-08 only materially different FIGURES count as disagreement; tone and same-page figures do not');
  passed += 1;

  // RS-09: no figures anywhere is itself worth saying — there is nothing the
  // operator could check against their own numbers.
  assert.match(result.standing, /no passage carried a checkable figure/i);
  const withNumbers = reason('what margin', grounded([
    { text: 'A good dropshipping margin is 40% after product cost.', url: 'https://a.example.com/x' },
  ]));
  assert.equal(withNumbers.receipt.passagesWithFigures, 1);
  console.log('PASS RS-09 an answer with no checkable figure says so; figures are counted when present');
  passed += 1;

  // RS-10: no evidence means no receipt to speak of, and the standing says so
  // rather than the structure implying a finding.
  const nothing = reason('should I raise prices', { grounded: false, query: 'q', reason: 'Internet access is disabled.', unread: [] });
  assert.match(nothing.standing, /nothing to go on/i);
  assert.match(nothing.standing, /Internet access is disabled/);
  assert.equal(nothing.passages.length, 0);
  assert.equal(nothing.receipt.distinctDomains, 0);
  assert.ok(nothing.unknowns.some((u) => /Everything/i.test(u)));
  console.log('PASS RS-10 with no evidence the receipt is empty and says so, rather than implying a finding');
  passed += 1;

  // RS-11: framing and the settle-it tests still reach the operator.
  assert.match(toHypothesis('should I raise prices?'), /right move: raise prices/i);
  const tests = whatWouldSettleIt('what margin should I target');
  assert.ok(tests.some((t) => /did not copy each other/i.test(t)), 'independence is what settles a figure');
  assert.ok(tests.some((t) => /your own numbers/i.test(t)), 'the operator\'s figures always override');
  console.log('PASS RS-11 the question becomes a falsifiable proposition with tests that name independence');
  passed += 1;

  // RS-12: the rendered answer shows the receipt and NEVER a score or a stance.
  const rendered = renderReasoning(sameSite);
  assert.match(rendered, /What would change this/);
  assert.match(rendered, /Still unknown/);
  assert.match(rendered, /What would settle it/);
  assert.match(rendered, /https:\/\/foo\.com\/a/, 'every quote keeps its URL');
  for (const forbidden of ['[FOR]', '[AGAINST]', 'confidence', 'DISAGREE:', '%)']) {
    assert.ok(!rendered.includes(forbidden), `the render must not contain "${forbidden}"`);
  }
  assert.ok(!/\b\d{1,3}\.\d\s*%/.test(rendered), 'no decimal percentage may be rendered as a confidence');
  console.log('PASS RS-12 the render shows the receipt with no score, no stance badges and no decimal confidence');
  passed += 1;

  console.log(`evidence receipt PASS (${passed}/12)`);
}

main();

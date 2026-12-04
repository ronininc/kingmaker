#!/usr/bin/env tsx
// SYNTHESIS-COMPOSER — composeExtractiveAnswer turns accepted passages into a direct,
// source-bound answer where every sentence is a VERBATIM span carrying an [n] marker
// bound to a real source. It invents nothing, never emits an uncited sentence, never
// leads with marketing copy, and fails closed (null) when there is nothing to compose.
import assert from 'node:assert/strict';
import {
  composeExtractiveAnswer,
  type ReadPassage,
  type ReasonedAnswer,
} from '../../server/src/intelligence/reasoning-scaffold.js';

let passed = 0;
function check(label: string, cond: boolean): void {
  assert.ok(cond, `FAIL ${label}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function passage(text: string, extra: Partial<ReadPassage> = {}): ReadPassage {
  return {
    text, source: 'Example', url: 'https://example.com/a',
    fromCounterSearch: false, register: 'PLAIN', registerNote: '', carriesFigure: false,
    ...extra,
  };
}
function reasoned(passages: ReadPassage[]): ReasonedAnswer {
  return {
    method: 'EVIDENCE_RECEIPT_V2', question: 'q', hypothesis: 'h', wouldSettleIt: [],
    passages, receipt: {}, numericConflicts: [], standing: '', wouldChangeIt: [], unknowns: [],
  } as unknown as ReasonedAnswer;
}

function main(): void {
  const p1 = passage('Margins improved by 12% after the price change. Extra tail sentence.', { source: 'Study A', url: 'https://a.test/1', carriesFigure: true });
  const p2 = passage('Customers accepted the new prices without churn.', { source: 'Report B', url: 'https://b.test/2' });

  const c = composeExtractiveAnswer(reasoned([p1, p2]));
  check('SC-01 composes a non-null answer from accepted passages', c !== null);
  const answer = c!.answer;
  const markers = answer.match(/\[\d+\]/g) || [];
  check('SC-02 every citation index appears as an [n] marker in the answer', c!.citations.every((cit) => answer.includes(`[${cit.n}]`)));
  check('SC-03 marker count === citation count (no [n] without a bound source)', markers.length === c!.citations.length && markers.length > 0);

  // EXTRACTIVE: each composed span (text before its [n]) is a verbatim substring of a passage.
  const spans = answer.split(/\s*\[\d+\]\s*/).map((s) => s.trim()).filter(Boolean);
  const passageText = [p1, p2].map((p) => p.text.replace(/\s+/g, ' ').trim());
  check('SC-04 every composed span is verbatim from a passage (invents nothing)',
    spans.length > 0 && spans.every((sp) => passageText.some((t) => t.includes(sp.replace(/…$/, '').trim()))));

  check('SC-05 figure-bearing plain passage leads the answer (most checkable first)', c!.citations[0].source === 'Study A');
  check('SC-09 each citation binds to a REAL passage source+url (never fabricated)',
    c!.citations.every((cit) => [p1, p2].some((p) => p.source === cit.source && p.url === cit.url)));

  // FAIL CLOSED.
  check('SC-06 no accepted passages -> null (receipt/NOT_GROUNDED path untouched)', composeExtractiveAnswer(reasoned([])) === null);
  const promo = passage('This revolutionary guaranteed solution is industry-leading.', { register: 'PROMOTIONAL_LANGUAGE' });
  check('SC-07 only-promotional passages -> null (marketing never composes an answer)', composeExtractiveAnswer(reasoned([promo])) === null);

  const mixed = composeExtractiveAnswer(reasoned([promo, p2]));
  check('SC-08 promotional excluded; a plain passage still composes from itself only',
    mixed !== null && mixed.citations.length === 1 && mixed.citations[0].source === 'Report B');

  // SC-10 abbreviation: the period inside "U.S." is NOT a sentence boundary — the FULL first sentence
  // is the span, never the fragment "According to the U.S." (which would misquote the cited source).
  const abbrevP = passage('According to the U.S. Department of Commerce, exports rose 8% last quarter. A trailing note follows here.', { source: 'Gov', url: 'https://gov.test/x', carriesFigure: true });
  const abbrevC = composeExtractiveAnswer(reasoned([abbrevP]));
  const abbrevSpan = abbrevC?.answer.replace(/\s*\[\d+\]\s*$/, '') ?? '';
  check('SC-10 abbreviation (U.S.) kept in-sentence — full sentence emitted, no misleading fragment',
    abbrevSpan === 'According to the U.S. Department of Commerce, exports rose 8% last quarter.');

  // SC-11 a source-native [1] marker is stripped so ONLY the composer's [n] maps to the Sources list —
  // otherwise two identical [1] markers would appear and the source's footnote would look like ours.
  const markedP = passage('Revenue fell 10% in Q3 [1] versus the prior year figure.', { source: 'Filing', url: 'https://f.test/y', carriesFigure: true });
  const markedC = composeExtractiveAnswer(reasoned([markedP]));
  check('SC-11 source-native [1] stripped; exactly one [1] (the composer marker) remains',
    markedC !== null
      && (markedC.answer.match(/\[1\]/g) || []).length === 1
      && markedC.answer.includes('Revenue fell 10% in Q3 versus the prior year figure.'));

  // SC-12 a bracketed numeric INTERVAL is data, not a citation — it must be PRESERVED, not deleted.
  const intervalP = passage('The normalized score remains within [0, 1] for every valid input value.', { source: 'Spec', url: 'https://s.test/z', carriesFigure: true });
  const intervalC = composeExtractiveAnswer(reasoned([intervalP]));
  check('SC-12 a numeric interval [0, 1] is preserved (not mistaken for a citation marker)',
    intervalC !== null && intervalC.answer.includes('within [0, 1] for every valid input value.'));

  // SC-13 a bracketed subscript/index ATTACHED to an identifier (beta[1]) is data, not a citation —
  // it must survive; only a standalone [n] token (boundary on both sides) is stripped.
  const subscriptP = passage('The coefficient beta[1] remains negative across every tested sample.', { source: 'Paper', url: 'https://p.test/w', carriesFigure: true });
  const subscriptC = composeExtractiveAnswer(reasoned([subscriptP]));
  check('SC-13 an attached subscript beta[1] is preserved (only standalone [n] tokens are stripped)',
    subscriptC !== null && subscriptC.answer.includes('The coefficient beta[1] remains negative across every tested sample.'));

  // SC-14 QA-lite: for a WH-RESULT question, the passage that ANSWERS it leads — even when a
  // definitional passage with higher query-overlap AND a figure is fed first. Before this, the
  // extractive lead picked the most keyword-similar passage ("...was the 22nd...") over the answer
  // ("Argentina won..."); answerAffinity now surfaces the answer.
  const whoResult = {
    method: 'EVIDENCE_RECEIPT_V2', question: 'who won the 2022 world cup', hypothesis: 'h', wouldSettleIt: [],
    receipt: {}, numericConflicts: [], standing: '', wouldChangeIt: [], unknowns: [],
    passages: [
      passage('The 2022 World Cup was the 22nd edition of the tournament.', { source: 'Def', url: 'https://d.test/1', carriesFigure: true }),
      passage('Argentina won the 2022 World Cup, defeating France on penalties in the final.', { source: 'Result', url: 'https://r.test/2' }),
    ],
  } as unknown as ReasonedAnswer;
  const whoC = composeExtractiveAnswer(whoResult);
  check('SC-14 QA-lite: the answering passage ("Argentina won…") leads a WH-result question, not the definitional one',
    whoC !== null && whoC.citations[0].source === 'Result');

  // SC-15 a non-numeric "what is the X" IDENTITY question: the passage that NAMES the answer (Paris) leads
  // over a higher-rank definitional passage ("The capital of France is a frequently asked question…", which
  // carries a figure and opens with "The"). Before answerAffinity's identity branch + the sentence-initial
  // function-word fix, the definitional passage won on composeRank (figure-bearing plain first).
  const whatCapital = {
    method: 'EVIDENCE_RECEIPT_V2', question: 'what is the capital of France', hypothesis: 'h', wouldSettleIt: [],
    receipt: {}, numericConflicts: [], standing: '', wouldChangeIt: [], unknowns: [],
    passages: [
      passage('The capital of France is a frequently asked geography question with a long history.', { source: 'Def', url: 'https://d.test/3', carriesFigure: true }),
      passage('Paris is the capital of France and its largest city.', { source: 'Atlas', url: 'https://a.test/4' }),
    ],
  } as unknown as ReasonedAnswer;
  const capC = composeExtractiveAnswer(whatCapital);
  check('SC-15 QA-lite: a "what is the capital" identity question is led by the passage that NAMES the answer',
    capC !== null && capC.citations[0].source === 'Atlas');

  // SC-16 the sentence-initial "The" on a definitional passage must NOT count as a new answer entity —
  // otherwise it earns spurious affinity and out-ranks the passage that names the acquirer (Facebook).
  const whichCompany = {
    method: 'EVIDENCE_RECEIPT_V2', question: 'which company acquired Instagram', hypothesis: 'h', wouldSettleIt: [],
    receipt: {}, numericConflicts: [], standing: '', wouldChangeIt: [], unknowns: [],
    passages: [
      passage('The acquisition of Instagram remains a widely studied business case.', { source: 'Case', url: 'https://c.test/5', carriesFigure: true }),
      passage('Facebook acquired Instagram in a deal announced in 2012.', { source: 'News', url: 'https://n.test/6' }),
    ],
  } as unknown as ReasonedAnswer;
  const compC = composeExtractiveAnswer(whichCompany);
  check('SC-16 QA-lite: a sentence-initial "The" is not a new entity; the passage naming the acquirer leads',
    compC !== null && compC.citations[0].source === 'News');

  console.log(`\nsynthesis-composer ${passed}/16`);
  if (passed !== 16) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== SYNTHESIS-COMPOSER: PASS ===');
}
main();

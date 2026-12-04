#!/usr/bin/env tsx
// SPOKEN-ANSWER PURIFIER — the operator's rule: SPEAK ONLY THE ANSWER. Process/coverage/attribution
// meta ("Source coverage is…", "Sources used:", "Local operating framework…", "Searched and found N
// candidate pages…") must never be voiced (it stays in the evidence box). These fixtures are the
// ACTUAL strings pulled from the live voice log + the exhaustive source map.

import assert from 'node:assert/strict';
import { purifySpokenText } from '../../server/src/runtime/voice-text-normalize.ts';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, label); console.log(`PASS ${label}`); passed += 1; }

// Whole-answer retrieval refusal → one clean spoken refusal (operator sample #1).
const refusal = purifySpokenText('Searched and found 5 candidate page(s) (5 discarded as being about other subjects), but nothing in them addressed the question. I do not have a grounded answer, and will not invent one.');
check('SP-01 retrieval-failure → clean refusal', refusal === "I don't have a grounded answer for that yet.");
check('SP-02 refusal has NO process detail', !/candidate page|discarded|Searched and found/i.test(refusal));

// Appended "Local operating framework" block stripped, answer kept (operator sample #2).
const framework = purifySpokenText('Margins in this sector run 30 to 40 percent.\n\nLocal operating framework (separate from the live findings): find your biggest constraint first, then sequence actions.');
check('SP-03 keeps the answer', /Margins in this sector run 30 to 40 percent\./.test(framework));
check('SP-04 drops the local-framework meta', !/Local operating framework/i.test(framework));

// "Sources used:" inline attribution → natural spoken source names (operator sample #5).
const sources = purifySpokenText('The market is growing steadily. Sources used: statista from statista.com; reuters from reuters.com.');
check('SP-05 keeps answer + speaks natural source names', sources === "The market is growing steadily. That's from statista and reuters.");
check('SP-05b domains/URLs/label never voiced', !/statista\.com|reuters\.com|https?:|Sources used:/i.test(sources));

// Coverage sentence dropped, finding kept (operator sample #3).
const coverage = purifySpokenText('The short version: demand is seasonal. Source coverage is high, mainly because coverage is bounded to the 5 accepted sources and does not claim an exhaustive internet survey.');
check('SP-06 strips "short version" prefix, keeps finding', /^demand is seasonal\./.test(coverage));
check('SP-07 drops the "Source coverage is…" sentence', !/Source coverage/i.test(coverage) && !/coverage is bounded/i.test(coverage));

// "The supporting signal…" prefix stripped, keeps the finding (operator sample #4).
const supporting = purifySpokenText('The short version: profit margins rose. The supporting signal I would keep next to it is: unit costs fell 8 percent.');
check('SP-08 keeps both findings, no meta prefixes', supporting === 'profit margins rose. unit costs fell 8 percent.');

// "I would treat this as a current snapshot" dropped.
const snapshot = purifySpokenText('The short version: it works today. I would treat this as a current snapshot, not a comprehensive brief.');
check('SP-09 drops the "snapshot" meta', snapshot === 'it works today.');

// "I found N usable references / set aside N weaker candidates" dropped.
const found = purifySpokenText('I found 5 usable references and set aside 3 weaker candidates. The short version: revenue climbed 12 percent.');
check('SP-10 drops the found/set-aside coverage sentence', found === 'revenue climbed 12 percent.');

// Inline [n] citation markers removed (voiced as bare numbers otherwise).
const markers = purifySpokenText('It costs five dollars [1]. Demand is high in Q4 [2].');
check('SP-11 strips inline [n] markers', markers === 'It costs five dollars. Demand is high in Q4.');

// Casual-advisory self-description preamble stripped, guidance kept.
const casual = purifySpokenText('This is a personal food or meal question. I am built for institutional decision accountability, but here is a practical framing for this kind of personal choice: eat balanced meals and hydrate.');
check('SP-12 strips casual-advisory preamble, keeps guidance', casual === 'eat balanced meals and hydrate.');

// Report section headers dropped.
const sectioned = purifySpokenText('Executive Summary\nThe deal closes in March.\nSource Coverage\nHigh. Unknowns: pricing.');
check('SP-13 drops report section headers', /The deal closes in March\./.test(sectioned) && !/Executive Summary|Source Coverage/i.test(sectioned));

// A clean answer with NO meta is returned unchanged (no over-stripping).
const clean = purifySpokenText('Your busiest hours are Friday and Saturday evenings, so schedule extra staff then.');
check('SP-14 clean answer passes through untouched', clean === 'Your busiest hours are Friday and Saturday evenings, so schedule extra staff then.');

// Fail-safe: never returns empty for non-empty input.
check('SP-15 never empties a real answer', purifySpokenText('Some genuine answer here.').length > 0);
check('SP-16 empty in → empty out', purifySpokenText('') === '' && purifySpokenText(null) === '');

// SP-17 single source → no "and".
const one = purifySpokenText('Revenue rose 12 percent. Sources used: Statista from statista.com.');
check('SP-17 single source names it, no conjunction', one === "Revenue rose 12 percent. That's from Statista.");

// SP-18 three sources → Oxford join.
const three = purifySpokenText('Demand is up. Sources used: Statista from statista.com; Reuters from reuters.com; IBISWorld from ibisworld.com.');
check('SP-18 three sources → "X, Y, and Z"', three === "Demand is up. That's from Statista, Reuters, and IBISWorld.");

// SP-19 inline attribution survives WHILE robotic coverage sentence still drops.
const mixed = purifySpokenText('Revenue rose 12 percent. Source coverage is high: 5 sources met validation criteria. Sources used: Statista from statista.com.');
check('SP-19 drops coverage audit, keeps finding + natural attribution', mixed === "Revenue rose 12 percent. That's from Statista.");

// SP-20 multi-line raw dump is STILL fully stripped (not converted).
const dump = purifySpokenText('Demand is high.\nSources used:\n- Source 1 (Statista): the market grew.\n- Source 2 (Reuters): prices rose.');
check('SP-20 raw multi-line source dump stays stripped', dump === 'Demand is high.');

// SP-21 no-source answer unchanged (no spurious attribution).
check('SP-21 answer with no source line untouched', purifySpokenText('Your busiest hours are Friday and Saturday evenings.') === 'Your busiest hours are Friday and Saturday evenings.');

// SP-22 bare-domain source (untitled page) is NEVER voiced as a domain — attribution dropped.
const bareDomain = purifySpokenText('The market is growing steadily. Sources used: statista.com.');
check('SP-22 bare domain not voiced, answer kept', bareDomain === 'The market is growing steadily.');
check('SP-22b no domain leaked to speech', !/statista\.com|That's from statista\.com/i.test(bareDomain));

// SP-23 mix of a real name + a bare domain → only the real name is voiced.
const mixDomain = purifySpokenText('Demand is up. Sources used: Reuters from reuters.com; statista.com.');
check('SP-23 mixed: real name voiced, bare domain dropped', mixDomain === "Demand is up. That's from Reuters.");

console.log(`\nspoken-purifier ${passed}/${passed}`);

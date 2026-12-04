#!/usr/bin/env tsx
// Proves two grounding-classification fixes on the governed answer lane (Codex Wave 10 findings 3826787923
// + 3826787924), at the buildAnswerEvidence / buildConfidenceReport contract the route wiring depends on.
//
// 923 — self-repair receipts are LOCAL evidence. A real internal receipt (a re-verified before->after or a
//   proposed fix) carries a `solomon:<layer>` domain, no URL, and a passage. Marked origin:'local' it is
//   LOCAL_PROVEN and the 90% self-assessment stays grounded/high — NOT demoted to web/UNVERIFIED and spoken
//   as a 35% low-confidence guess. The control (no origin) reproduces the exact pre-fix breakage the finding
//   describes, so this suite fails if the receipts ever stop being marked local.
//
// 924 — a "show me the sources" recall restores the RECORDED verification (internetUsed) of the retained
//   sources, so accepted online receipts stay ONLINE_PROVEN/grounded instead of being demoted because the
//   recall turn itself performed no fetch. The control (internetUsed:false) reproduces the pre-fix breakage.
import { strict as assert } from 'node:assert';
import { buildAnswerEvidence, buildConfidenceReport } from '../../server/src/intelligence/answer-evidence.js';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

// The EXACT shape the self-repair route emits (governed-conversation-service.ts), with/without the fix's origin.
const repairReceipts = (origin?: 'local') => ([
  { title: 'Fixed: stale token cache', url: '', domain: 'solomon:runtime', relevantPassage: 'expired -> refreshed. Rotated the cache key.', proofId: 'repair:auto:w1', ...(origin ? { origin } : {}) },
  { title: 'Proposed fix: widen the retry window', url: '', domain: 'solomon:runtime', relevantPassage: '[medium] Raise the backoff ceiling to 30s.', proofId: 'repair:proposal:w2', ...(origin ? { origin } : {}) },
]);

// 923 (fixed): origin:'local' ⇒ LOCAL_PROVEN ⇒ grounded ⇒ the 90% stays high, not a guess.
check('923 self-repair receipts marked origin:local are LOCAL_PROVEN and keep the answer grounded', () => {
  const ev = buildAnswerEvidence({ query: 'run a self assessment', retrievalSources: repairReceipts('local'), internetUsed: false, answerText: 'Found 2, cleared 1.' });
  assert.ok(ev.sources.some((s) => s.state === 'LOCAL_PROVEN'), 'a real internal receipt is LOCAL_PROVEN');
  assert.equal(ev.sufficiency, 'grounded', 'internal receipts ground the self-assessment');
  const report = buildConfidenceReport(90, ev, 'run a self assessment');
  assert.equal(report.isGuess, false, 'a grounded self-assessment is not a low-confidence guess');
  assert.ok(report.percent >= 70, `confidence stays high, got ${report.percent}`);
});

// 923 (control = pre-fix wiring): the SAME receipts without origin:'local' are UNVERIFIED ⇒ 35% guess.
check('923 control: the same receipts WITHOUT origin:local are UNVERIFIED and spoken as a guess', () => {
  const ev = buildAnswerEvidence({ query: 'run a self assessment', retrievalSources: repairReceipts(undefined), internetUsed: false, answerText: 'Found 2, cleared 1.' });
  assert.ok(!ev.sources.some((s) => s.state === 'LOCAL_PROVEN' || s.state === 'ONLINE_PROVEN'), 'pre-fix: nothing proven');
  assert.equal(ev.sufficiency, 'ungrounded');
  const report = buildConfidenceReport(90, ev, 'run a self assessment');
  assert.equal(report.isGuess, true, 'pre-fix: a real 90% self-report demoted to a low-confidence guess');
  assert.ok(report.percent <= 35, `pre-fix: clamped low, got ${report.percent}`);
});

// The retained online receipts a recall re-displays.
const onlineReceipts = [
  { title: 'Reuters', url: 'https://www.reuters.com/tech/x', domain: 'reuters.com', relevantPassage: 'The agency reported the figure on Tuesday.', proofId: 'p1' },
];

// 924 (fixed): recall restores internetUsed ⇒ retained online sources stay ONLINE_PROVEN/grounded.
check('924 recall restores internetUsed ⇒ retained online sources stay ONLINE_PROVEN/grounded', () => {
  const ev = buildAnswerEvidence({ query: 'show me the sources you used', retrievalSources: onlineReceipts, internetUsed: true, answerText: 'Here are the sources.' });
  assert.ok(ev.sources.some((s) => s.state === 'ONLINE_PROVEN'), 'the retained online source stays proven');
  assert.equal(ev.sufficiency, 'grounded');
  const report = buildConfidenceReport(90, ev, 'show me the sources you used');
  assert.equal(report.isGuess, false, 'a recall of accepted sources is not a guess');
});

// 924 (control = pre-fix recall): forcing internetUsed:false demotes them to UNVERIFIED ⇒ 35% guess.
check('924 control: forcing internetUsed:false demotes retained online sources to UNVERIFIED', () => {
  const ev = buildAnswerEvidence({ query: 'show me the sources you used', retrievalSources: onlineReceipts, internetUsed: false, answerText: 'Here are the sources.' });
  assert.ok(!ev.sources.some((s) => s.state === 'ONLINE_PROVEN'), 'pre-fix: demoted to unverified');
  assert.equal(ev.sufficiency, 'ungrounded');
  const report = buildConfidenceReport(90, ev, 'show me the sources you used');
  assert.equal(report.isGuess, true, 'pre-fix: appended a low-confidence-guess warning to accepted sources');
});

console.log(`\nself-repair-and-recall-grounding ${passed}/4 PASS`);
if (passed !== 4) process.exit(1);

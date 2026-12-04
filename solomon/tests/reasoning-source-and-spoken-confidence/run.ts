#!/usr/bin/env tsx
// Proves the operator directive (tss-reasoning-as-inspectable-source): Solomon's OWN reasoning is a
// first-class INSPECTABLE evidence source alongside grounded sources — advisory/UNVERIFIED, never
// grounding a conclusion or anchoring the lead — and the confidence SCORE is voiced, not left silent.
import { strict as assert } from 'node:assert';
import { buildAnswerEvidence, buildConfidenceReport, spokenConfidencePhrase } from '../../server/src/intelligence/answer-evidence.js';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

// RS-01: reasoning rides ALONGSIDE a grounded source — as its own box, but never as proof or the lead.
check('RS-01 reasoning is a first-class UNVERIFIED source beside grounded evidence, not the lead', () => {
  const ev = buildAnswerEvidence({
    query: 'latest news',
    packetNodes: [{ kind: 'source', label: 'Reuters', accessibleText: 'Report', sourceRef: 'https://reuters.com/x' }],
    internetUsed: true,
    reasonedAnalysis: 'The two reports agree on the figure, so the trend is likely real.',
  });
  const reasoning = ev.sources.find((s) => s.provenance === 'reasoning');
  assert.ok(reasoning, "Solomon's reasoning must appear as its own source");
  assert.equal(reasoning!.state, 'UNVERIFIED', 'reasoning is advisory, never certified');
  assert.equal(reasoning!.label, "Solomon's reasoning");
  assert.match(reasoning!.excerpt || '', /trend is likely real/, 'the full reasoning is inspectable in the box');
  assert.ok(!reasoning!.isLead, 'reasoning never anchors the lead');
  const lead = ev.sources.find((s) => s.isLead);
  assert.ok(lead && lead.provenance !== 'reasoning', 'a PROVEN source anchors the lead, not the reasoning');
  assert.equal(ev.sufficiency, 'grounded', 'reasoning does not change grounded sufficiency');
});

// RS-02: with nothing external, reasoning is still shown, but the answer stays ungrounded.
check('RS-02 reasoning-only answer shows the reasoning box yet reports ungrounded', () => {
  const ev = buildAnswerEvidence({ query: 'is this a good idea', reasonedAnalysis: 'On balance the upside outweighs the risk.' });
  const reasoning = ev.sources.find((s) => s.provenance === 'reasoning' && s.label === "Solomon's reasoning");
  assert.ok(reasoning, 'the reasoning source is present');
  assert.equal(ev.sufficiency, 'ungrounded', 'reasoning never grounds a conclusion');
});

// RS-03: absent reasoning ⇒ no "Solomon's reasoning" box (purely additive; existing behavior unchanged).
check('RS-03 no reasoning text ⇒ no reasoning box added', () => {
  const ev = buildAnswerEvidence({
    query: 'latest news',
    packetNodes: [{ kind: 'source', label: 'Reuters', accessibleText: 'Report', sourceRef: 'https://reuters.com/x' }],
    internetUsed: true,
  });
  assert.ok(!ev.sources.some((s) => s.label === "Solomon's reasoning"), 'no reasoning box when no reasoning text');
});

// RS-04: the confidence SCORE is voiced (grounded names the number + band; a guess keeps its nudge).
check('RS-04 confidence is spoken: grounded names the percent+band, a guess names the low number', () => {
  const grounded = buildAnswerEvidence({
    query: 'latest news',
    packetNodes: [{ kind: 'source', label: 'Reuters', accessibleText: 'Report', sourceRef: 'https://reuters.com/x' }],
    internetUsed: true,
  });
  const gReport = buildConfidenceReport(90, grounded, 'latest news');
  const gPhrase = spokenConfidencePhrase(gReport);
  assert.match(gPhrase, /\d+% confident/, 'a grounded answer voices its confidence percentage');
  assert.match(gPhrase, /high|moderate/, 'and its band');

  const guess = buildAnswerEvidence({ query: 'who won yesterday', internetUsed: true, answerText: 'Unclear.' });
  const guessReport = buildConfidenceReport(80, guess, 'who won yesterday'); // ungrounded ⇒ clamped low ⇒ isGuess
  const guessPhrase = spokenConfidencePhrase(guessReport);
  assert.match(guessPhrase, /low-confidence guess/, 'a guess is voiced as a low-confidence guess');
  assert.match(guessPhrase, /\d+%/, 'with the actual (clamped) number');

  assert.equal(spokenConfidencePhrase(null), '', 'nothing to voice ⇒ empty phrase');
});

// RS-05: a self-repair turn carries a non-URL packet receipt (repair:proposal:*) — which the packet loop
// ALSO classifies with the broad 'reasoning' provenance — plus the model's own narration. The narration
// must NOT be suppressed just because a receipt happens to share that provenance; dedupe is by CONTENT, so
// the opaque receipt and the inspectable narration coexist. (Regression: Codex Wave 10 finding 3826787911.)
check('RS-05 an opaque reasoning-provenance receipt does not suppress the model narration', () => {
  const ev = buildAnswerEvidence({
    query: 'why did that fail',
    packetNodes: [{ kind: 'source', label: 'repair:proposal:x', accessibleText: 'repair:proposal:x', sourceRef: 'repair:proposal:x' }],
    internetUsed: false,
    reasonedAnalysis: 'I retried the failed step against the local tool and it resolved cleanly.',
  });
  const reasoningSources = ev.sources.filter((s) => s.provenance === 'reasoning');
  const narration = reasoningSources.find((s) => (s.excerpt || '').includes('retried the failed step'));
  assert.ok(narration, "the model's narration must be an inspectable reasoning source, not suppressed by the receipt");
  assert.equal(narration!.label, "Solomon's reasoning");
  assert.ok(reasoningSources.length >= 2, 'the opaque receipt and the narration are distinct reasoning sources');
});

console.log(`\nreasoning-source-and-spoken-confidence ${passed}/5 PASS`);
if (passed !== 5) process.exit(1);

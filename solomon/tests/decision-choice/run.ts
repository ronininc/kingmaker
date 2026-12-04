#!/usr/bin/env tsx
// Proof: a CHOICE question gets an advisory PICK from the decision engine's own accepted evidence,
// spoken first — and the governed verdict stays the certified record, verbatim. Measured 2026-09-23
// (sbench): "Should I host new client restaurant sites on Cloudflare Workers or Cloudflare Pages?"
// returned only the risk template; the advisory analysis timed out at 12s every time (no output cap)
// and its prompt asked it to explain a risk verdict, never to pick. Hermetic: engine + reasoner injected.
import assert from 'node:assert/strict';
import { planRoute, __setDecisionEngineForTest } from '../../server/src/runtime/route-dispatch.js';
import { reasonDecisionSummary, isChoiceQuery, trimToSentence, pickSupportedByEvidence, NO_GROUNDED_PICK, officialRecommendation, __setDecisionReasonerForTests, __resetDecisionReasoner } from '../../server/src/runtime/decision-reasoner.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

const Q = 'Should I host new client restaurant sites on Cloudflare Workers or Cloudflare Pages?';
const TEMPLATE = 'Request presents no acute risk signals. Insufficient context to assess fully — standard governance conditions apply.';
const EVIDENCE = {
  summary: 'For new projects Cloudflare recommends Workers with static assets; Pages remains supported for static sites.',
  sources: [{ title: 'Migrate from Pages to Workers', url: 'https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/', snippet: 'For new projects, Cloudflare recommends Workers.' }],
};
const ctx = (transcript: string) => ({ tenantId: 'primary', userId: 'robbie', conversationId: 'c', transcript });

async function main() {
  // ── The reasoner is asked to PICK for a choice, and to explain the verdict otherwise ──
  check('DC-01 choice detection: "X or Y" with a choice lead', isChoiceQuery(Q) && isChoiceQuery('which is better, Stripe or Square?') && !isChoiceQuery('should I raise prices') && !isChoiceQuery('what is Cloudflare Workers or Pages pricing like'));
  let prompt = '';
  __setDecisionReasonerForTests(async (p) => { prompt = p; return 'I would pick Workers: Cloudflare recommends Workers with static assets for new projects.'; });
  const pick = await reasonDecisionSummary({ query: Q, verdict: 'CONDITIONS', confidence: 0.76, evidence: EVIDENCE });
  check('DC-02 a choice gets the PICK prompt with the accepted evidence', /Your job is to PICK/.test(prompt) && /For new projects Cloudflare recommends Workers/.test(prompt) && !/explain the reasoning behind it/.test(prompt), prompt.split('\n')[0]!.slice(0, 80));
  check('DC-03 …and returns the pick', pick?.startsWith('I would pick Workers') === true, String(pick));
  // "should I raise prices" is now the operator's OWN decision (advice lane, Machine UI branch: tests/decision-operator-advice), so a non-operator non-choice decision stands in.
  await reasonDecisionSummary({ query: 'should the board approve the merger', verdict: 'CONDITIONS', confidence: 0.7, evidence: EVIDENCE });
  check('DC-04 a non-choice decision keeps the explain-the-verdict prompt', /explain the reasoning behind it/.test(prompt) && !/Your job is to PICK/.test(prompt));
  await reasonDecisionSummary({ query: Q, verdict: 'CONDITIONS', confidence: 0.2, evidence: null });
  check('DC-05 no evidence → the model is told to say it cannot pick, not to answer from memory', /none — say you cannot pick without evidence/.test(prompt));
  __setDecisionReasonerForTests(async () => 'Go ahead and proceed with Workers.');
  const blockedRead = await reasonDecisionSummary({ query: Q, verdict: 'BLOCKED', confidence: 0.9, evidence: EVIDENCE });
  check('DC-06 a pick contradicting a BLOCKED verdict is never shown (honest no-pick instead)', blockedRead === NO_GROUNDED_PICK, String(blockedRead).slice(0, 60));

  __setDecisionReasonerForTests(async (p) => { prompt = p; return null; });
  await reasonDecisionSummary({ query: Q, verdict: 'CONDITIONS', confidence: 0.76, evidence: { groundedAnswer: 'Here is what the sources actually say: "For new projects, Cloudflare recommends Workers." — developers.cloudflare.com' } });
  check('DC-12 natively grounded quotes reach the reasoner when Perplexity retrieval is null', /Live sources \(quoted\):\nHere is what the sources actually say/.test(prompt) && !/Accepted evidence: none/.test(prompt));
  check('DC-13 the pick prompt steers away from approval words (which the CONDITIONS guard drops)', /do not use the words approve, proceed/.test(prompt));
  check('DC-11 a cap-truncated analysis is kept, trimmed to its last full sentence', trimToSentence('I would pick Workers because Cloudflare recommends it. It also leaves room for ordering logic and the') === 'I would pick Workers because Cloudflare recommends it.' && trimToSentence('too short. and') === null);

  // ── Picks must be supported by their evidence (measured live: invented reasons) ──
  const FORBES = 'Summary: "Square and Stripe are two of the popular payment-processing platforms for small business owners to take customer payments either online or in person."';
  const LIVE_SQUARE = 'I would pick Square. Square is well-suited for small businesses due to its lower processing fees, ease of use, and strong community support.';
  check('DC-14 the live Square pick (fees/community not in the Forbes snippet) is UNSUPPORTED', !pickSupportedByEvidence(LIVE_SQUARE, FORBES, 'Should I use Stripe or Square for card payments at a small taco shop?'));
  check('DC-15 a pick whose reasons ARE in the evidence is supported', pickSupportedByEvidence('I would pick Workers: Cloudflare recommends Workers with static assets for new projects.', 'For new projects Cloudflare recommends Workers with static assets; Pages remains supported.', Q));
  check('DC-16 an honest "cannot pick" is always acceptable', pickSupportedByEvidence('I cannot pick without evidence about fees.', '', Q));
  const savedKey = process.env.OLLAMA_API_KEY; delete process.env.OLLAMA_API_KEY;
  __setDecisionReasonerForTests(async () => LIVE_SQUARE);
  const guarded = await reasonDecisionSummary({ query: 'Should I use Stripe or Square for card payments at a small taco shop?', verdict: 'CONDITIONS', confidence: 0.76, evidence: { groundedAnswer: FORBES } });
  check('DC-17 an unsupported local pick with no overflow model → the honest no-pick line, never the invented reasons', guarded === NO_GROUNDED_PICK, String(guarded).slice(0, 80));
  if (savedKey !== undefined) process.env.OLLAMA_API_KEY = savedKey;

  // ── The maker said so: an official recommendation settles it, no model ──
  const LIVE_G = `Here is what the sources actually say:\n\n• "Aug 25, 2026 ... It is Cloudflare's primary platform for building applications. Start new projects with Workers. Create full-stack applications that are ..."\n  — Overview · Cloudflare Pages docs (https://developers.cloudflare.com/pages/)\n• "Challenge: Develop a reliable and scalable online ordering site for a restaurant chain · Cloudflare Workers and Pages keep Dig's website up"\n  — Dig - Cloudflare (https://www.cloudflare.com/case-studies/dig/)\n• "Web host: Cloudflare Pages, Netlify; we recommend Pages for simple sites"\n  — How to Choose a Web Stack | ValiantWeb (https://valiantweb.co/build/how-to-choose-a-web-stack/)`;
  const rec = officialRecommendation(Q, { groundedAnswer: LIVE_G });
  check('DC-18 the maker\'s own "Start new projects with Workers." is found (a blog\'s "we recommend Pages" is not official)', rec?.option === 'Cloudflare Workers' && rec?.sentence === 'Start new projects with Workers.' && rec?.url === 'https://developers.cloudflare.com/pages/', JSON.stringify(rec));
  let modelCalled = false;
  __setDecisionReasonerForTests(async () => { modelCalled = true; return 'I would pick Cloudflare Pages, as the Dig case study shows.'; });
  const settled = await reasonDecisionSummary({ query: Q, verdict: 'CONDITIONS', confidence: 0.76, evidence: { groundedAnswer: LIVE_G } });
  check('DC-19 the live misread ("Pages", citing a case study) can no longer win: the quoted official pick is used, no model call', /^The maker's own documentation settles it: "Start new projects with Workers\." .*So I'd pick Cloudflare Workers\.$/.test(String(settled)) && !modelCalled, String(settled).slice(0, 120));
  check('DC-20 no official recommendation → no deterministic pick', officialRecommendation(Q, { groundedAnswer: '• "Pages and Workers both host sites."\n  — Blog (https://example.com/x)' }) === null);

  // ── planDecision: pick first (advisory), governed review verbatim after ──
  __setDecisionEngineForTest((async () => ({ executiveSummary: TEMPLATE, verdict: 'CONDITIONS', reasonedAnalysis: 'I would pick Workers — Cloudflare recommends it for new projects.' })) as never);
  const plan = await planRoute('decision', ctx(Q));
  const spoken = plan.kind === 'ANSWER' ? plan.spoken : '';
  check('DC-07 the choice is ANSWERED first, labelled advisory', spoken.startsWith('My read (advisory): I would pick Workers'), spoken.slice(0, 70));
  check('DC-08 the governed verdict is still spoken VERBATIM (certified record untouched)', spoken.endsWith(`Governed review (CONDITIONS): ${TEMPLATE}`));
  // "should I raise prices" is now the operator's OWN decision (advice lane, Machine UI branch: tests/decision-operator-advice), so a non-operator non-choice decision stands in.
  const plain = await planRoute('decision', ctx('should the board approve the merger'));
  check('DC-09 a non-choice decision keeps the governed-first shape', plain.kind === 'ANSWER' && plain.spoken.startsWith(TEMPLATE), plain.kind === 'ANSWER' ? plain.spoken.slice(0, 60) : plain.kind);
  __setDecisionEngineForTest((async () => ({ executiveSummary: TEMPLATE, verdict: 'CONDITIONS' })) as never);
  // Q names the operator's own business, so with no pick it now falls through to the operator-advice lane (Machine UI branch); a non-operator choice keeps the no-pick line.
  const noPick = await planRoute('decision', ctx('which is better for the docs site, Cloudflare Workers or Cloudflare Pages?'));
  check('DC-10 no pick available → still answers, says it could not settle it, governed review verbatim', noPick.kind === 'ANSWER' && noPick.spoken.startsWith("My read (advisory): I couldn't settle the choice in time") && noPick.spoken.endsWith(TEMPLATE), noPick.kind === 'ANSWER' ? noPick.spoken.slice(0, 80) : noPick.kind);

  __setDecisionEngineForTest(null); __resetDecisionReasoner();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `decision-choice checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('DECISION_CHOICE_PASS\n');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });

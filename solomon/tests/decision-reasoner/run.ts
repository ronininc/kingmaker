#!/usr/bin/env tsx
// DECISION-REASONER — reasonDecisionSummary reasons a decision's executive summary from the
// question + governed verdict + evidence via a local model, and FAILS SAFE to null (the template)
// when the model is unavailable/empty/errors. evaluateDecision then surfaces the reasoned summary
// through the governance gates when a reasoner is present, and the deterministic template when not.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
const RT = mkdtempSync(join(tmpdir(), 'decision-reasoner-'));
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');
process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:1'; // dead -> default reasoner returns null (fast)

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; }

async function main(): Promise<void> {
  const { reasonDecisionSummary, __setDecisionReasonerForTests, __resetDecisionReasoner } =
    await import('../../server/src/runtime/decision-reasoner.js');

  // 1. injected reasoner -> its (sanitized) summary.
  __setDecisionReasonerForTests(async () => 'The evidence indicates a measured, conditional posture given the stated budget and scope.');
  const r1 = await reasonDecisionSummary({ query: 'Approve a $25k SaaS contract?', verdict: 'CONDITIONS', confidence: 0.7 });
  check('DR-01 injected reasoner produces the reasoned summary', typeof r1 === 'string' && r1.includes('measured, conditional posture'));

  // 2. empty query -> null (never calls the model).
  check('DR-02 empty query -> null (fail-safe)', (await reasonDecisionSummary({ query: '   ', verdict: 'CONDITIONS', confidence: 0.5 })) === null);

  // 3. too-short model output -> null (keep the template).
  __setDecisionReasonerForTests(async () => 'ok');
  check('DR-03 too-short model output -> null', (await reasonDecisionSummary({ query: 'why?', verdict: 'APPROVED', confidence: 1 })) === null);

  // 4. reasoner throws -> null (never throws upward).
  __setDecisionReasonerForTests(async () => { throw new Error('model down'); });
  check('DR-04 reasoner throw -> null (never throws)', (await reasonDecisionSummary({ query: 'proceed?', verdict: 'BLOCKED', confidence: 0 })) === null);

  // 5. over-long output -> bounded + ellipsis.
  __setDecisionReasonerForTests(async () => `${'word '.repeat(1000)}`);
  const r5 = await reasonDecisionSummary({ query: 'scale?', verdict: 'CONDITIONS', confidence: 0.5 });
  check('DR-05 over-long output -> bounded (<=1401, ellipsis)', typeof r5 === 'string' && r5.length <= 1401 && r5.endsWith('…'));

  // 6. default reasoner with dead Ollama -> null (template preserved).
  __resetDecisionReasoner();
  check('DR-06 dead Ollama default reasoner -> null (fail-safe = template)', (await reasonDecisionSummary({ query: 'Should we hire another rep?', verdict: 'CONDITIONS', confidence: 0.6 })) === null);

  // ── INTEGRATION through evaluateDecision + the governance gates ──
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { evaluateDecision } = await import('../../server/src/runtime/decision-engine.js');
  initDb();
  createTenant('dr-tenant', 'Decision reasoner tenant');
  const REQ = { tenantId: 'dr-tenant', userId: 'op', query: 'Should we approve a $25,000 annual SaaS contract within existing budget?', framework: 'procurement', declaredValue: 25000, governanceMode: 'standard' };
  const MARK = 'RSNMARKER';

  __setDecisionReasonerForTests(async () => `${MARK} A $25,000 annual SaaS commitment within the existing operations budget presents contained, well-scoped risk, and the governed verdict reflects standard approval conditions for a spend of this scale.`);
  const reasoned = await evaluateDecision(REQ as never) as { executiveSummary?: string; reasonedAnalysis?: string; verdict?: string };
  check('DR-07 reasoned prose is surfaced as an ADVISORY field, NOT the certified executiveSummary',
    typeof reasoned.reasonedAnalysis === 'string' && reasoned.reasonedAnalysis.includes(MARK)
      && typeof reasoned.executiveSummary === 'string' && !reasoned.executiveSummary.includes(MARK));
  check('DR-08 governed verdict is still set (governance intact)', typeof reasoned.verdict === 'string' && reasoned.verdict.length > 0);

  __resetDecisionReasoner();
  const templated = await evaluateDecision(REQ as never) as { executiveSummary?: string; reasonedAnalysis?: string; verdict?: string };
  check('DR-09 reset -> no advisory analysis, and the certified executiveSummary is IDENTICAL with/without the reasoner (reasoner-independent)',
    !templated.reasonedAnalysis && typeof templated.executiveSummary === 'string' && templated.executiveSummary === reasoned.executiveSummary);
  check('DR-10 verdict is identical reasoned vs template (reasoner adds advisory prose only, never the decision)', reasoned.verdict === templated.verdict);

  // ── VERDICT-CONTRADICTION GUARD ── the reasoner runs AFTER the governance output-validator/uncertainty
  //    scrub, so its prose is re-checked here: a summary whose decision language contradicts the finalized
  //    verdict is dropped (fail-safe to the template), never returned/ledgered/placed in the certificate.
  __setDecisionReasonerForTests(async () => 'Proceed — this contract is fully approved and the team is cleared to go ahead immediately.');
  check('DR-11 BLOCKED verdict + "proceed/approved" prose -> null (contradiction dropped)',
    (await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'BLOCKED', confidence: 0.2 })) === null);

  __setDecisionReasonerForTests(async () => 'This request should be denied and the purchase rejected until compliance signs off on the vendor.');
  check('DR-12 APPROVED verdict + "denied/rejected" prose -> null (contradiction dropped)',
    (await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'APPROVED', confidence: 0.9 })) === null);

  __setDecisionReasonerForTests(async () => 'The team may proceed provided the budget owner signs off and the spend is capped at $25k — a conditional approval, not an unqualified one.');
  const r13 = await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'CONDITIONS', confidence: 0.6 });
  check('DR-13 CONDITIONS verdict + qualified "proceed provided..." prose -> kept (not a false contradiction)',
    typeof r13 === 'string' && r13.includes('conditional approval'));

  // A compliant explanation of a BLOCKED verdict — "do not proceed" — must NOT be misread as an approval just
  // because it contains the bare word "proceed"; the negated approval is itself a denial, so it is kept.
  __setDecisionReasonerForTests(async () => 'Given the unresolved compliance findings, I recommend that you do not proceed with this purchase until the vendor is cleared.');
  const r14 = await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'BLOCKED', confidence: 0.2 });
  check('DR-14 BLOCKED verdict + compliant "do not proceed" prose -> KEPT (negated approval is a denial, not a false contradiction)',
    typeof r14 === 'string' && r14.includes('do not proceed'));
  __resetDecisionReasoner();

  console.log(`\ndecision-reasoner ${passed}/14`);
  if (passed !== 14) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== DECISION-REASONER: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });

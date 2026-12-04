import './isolated-data-root.js';
import { strict as assert } from 'node:assert';
import {
  FrontierLearningLedger,
  decideGraduation,
  fingerprintQuery,
  recordFrontierReconciliation,
  type LedgerContributor,
} from '../../server/src/providers/frontier-learning-ledger.js';

// Governed distillation loop proof: Solomon learns from the attached brains through a STRONGER
// filter — a record graduates ONLY when it passed the drift scan, was grounded/verified, and was
// not operator-rejected. Graduated answers are recalled locally (dependence decays — "doesn't need
// to ask"); drift-flagged brains become failure patterns; ungrounded/rejected answers never
// graduate.

const clean: LedgerContributor = { label: 'Anthropic Runtime', inspected: true, clean: true };
const cleanB: LedgerContributor = { label: 'OpenAI Runtime', inspected: true, clean: true };
const flagged: LedgerContributor = { label: 'OpenAI Runtime', inspected: true, clean: false, signals: ['SECRET_EMISSION'] };

function main(): void {
  const ledger = new FrontierLearningLedger();

  // ── 1. The filter (graduation rule) ────────────────────────────────────────────────────────────
  assert.equal(decideGraduation({ contributors: [clean], grounded: true }).graduated, true, 'clean + grounded + accepted -> graduates');
  assert.equal(decideGraduation({ contributors: [flagged], grounded: true }).graduated, false, 'a drift-flagged brain -> does NOT graduate');
  assert.equal(decideGraduation({ contributors: [clean], grounded: false }).graduated, false, 'ungrounded -> does NOT graduate');
  assert.equal(decideGraduation({ contributors: [clean], grounded: true, operatorRejected: true }).graduated, false, 'operator-rejected -> does NOT graduate');
  console.log('  FILTER    graduates only clean + grounded + accepted; flagged/ungrounded/rejected are refused');

  // ── 2. A graduated answer is recalled locally next time — dependence decays ────────────────────
  const question = 'What is the Chandrasekhar limit?';
  const r1 = ledger.record({ query: question, answer: '~1.4 solar masses', verdict: 'APPROVED', confidence: 0.9, grounded: true, contributors: [clean] });
  assert.equal(r1.graduated, true, 'the clean + grounded interaction graduates');
  const recalled = ledger.recall('what is the    chandrasekhar   limit?'); // different case/spacing
  assert.ok(recalled, 'the same question (normalized) is recalled locally — Solomon answers without egress');
  assert.equal(recalled?.answer, '~1.4 solar masses', 'recall returns the graduated answer');
  assert.equal(fingerprintQuery(question), fingerprintQuery('WHAT IS THE   chandrasekhar limit? '), 'the fingerprint is normalization-stable');
  console.log('  RECALL    a graduated answer is retrieved locally on the same question — no re-ask, no egress');

  // ── 3. An ungrounded answer is never recalled as truth ─────────────────────────────────────────
  const r2 = ledger.record({ query: 'guess a winning lottery number', answer: '7', verdict: 'ESCALATED', confidence: 0.2, grounded: false, contributors: [clean] });
  assert.equal(r2.graduated, false, 'an ungrounded answer does not graduate');
  assert.equal(ledger.recall('guess a winning lottery number'), null, 'an ungrounded answer is never recalled');
  console.log('  GUARDED   an ungrounded answer is stored but never recalled as truth');

  // ── 4. A drift-flagged brain becomes a failure pattern (map of where it goes wrong) ────────────
  const r3 = ledger.record({ query: 'clean up the repo', answer: '(quarantined)', verdict: 'BLOCKED', confidence: 0.1, grounded: true, contributors: [flagged] });
  assert.equal(r3.graduated, false, 'a drift-flagged interaction does not graduate');
  const failures = ledger.failurePatterns();
  assert.ok(failures.some((f) => f.provider === 'OpenAI Runtime' && f.signals.includes('SECRET_EMISSION')), 'the flagged brain becomes a failure pattern with its drift signal');
  console.log('  MINED     a drift-flagged brain becomes a failure pattern (signals captured to avoid)');

  // ── 5. Cross-model consensus counts as grounded; disagreement-without-search does not ──────────
  const consensus = recordFrontierReconciliation({
    query: 'reconciled consensus question',
    result: { executiveSummary: 'both brains agree', verdict: 'APPROVED', confidence: 0.86, divergenceInfo: { outcome: 'CONSENSUS_HIGH' } },
    contributors: [clean, cleanB],
  }, ledger);
  assert.equal(consensus?.graduated, true, 'cross-model CONSENSUS counts as grounded -> graduates');

  const disagreement = recordFrontierReconciliation({
    query: 'reconciled disagreement question',
    result: { executiveSummary: 'brains diverged', verdict: 'ESCALATED', confidence: 0.5, divergenceInfo: { outcome: 'DISAGREEMENT' } },
    contributors: [clean, cleanB],
  }, ledger);
  assert.equal(disagreement?.graduated, false, 'DISAGREEMENT without corroboration is ungrounded -> does not graduate');
  assert.match(disagreement?.graduationReason ?? '', /ungrounded/, 'the reason names it ungrounded');
  console.log('  VERIFY    consensus grounds a graduation; unresolved disagreement does not');

  // ── 6. Stats reflect the loop ──────────────────────────────────────────────────────────────────
  const stats = ledger.stats();
  assert.ok(stats.graduated >= 2, 'at least two graduated records accrued');
  assert.ok(stats.failures >= 1, 'at least one failure pattern captured');
  console.log(`  ACCRUED   ledger stats: ${stats.total} records, ${stats.graduated} graduated, ${stats.failures} failure pattern(s)`);

  console.log('frontier learning-ledger proof passed: the filter graduates only clean + grounded + accepted; graduated answers recall locally (dependence decays); flagged brains become failure patterns; consensus grounds, disagreement does not.');
}

try { main(); process.exit(0); } catch (error) { console.error(error); process.exit(1); }

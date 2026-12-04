/**
 * validate-evidence-priority.ts
 * Validates evidence validity + priority order hardening.
 * Run from server/ directory.
 */
import { classifyIntent } from '../src/intelligence/intent-classifier.js';
import { buildDiagnosticResult } from '../src/intelligence/diagnostic-engine.js';
import { buildStrategyResult } from '../src/intelligence/strategy-engine.js';
import type { DecisionRequest } from '../../contracts/types.js';

function makeReq(query: string): DecisionRequest {
  return {
    query,
    tenantId: 'test',
    userId: 'test-user',
    requestId: 'test-' + Math.random().toString(36).slice(2),
    timestamp: new Date().toISOString(),
    metadata: {},
  };
}

let passed = 0;
let failed = 0;

function check(id: string, desc: string, ok: boolean, detail?: string) {
  if (ok) {
    passed++;
    console.log(`  ✓ ${id}: ${desc}`);
  } else {
    failed++;
    console.log(`  ✗ ${id}: ${desc}`);
    if (detail) console.log(`       → ${detail}`);
  }
}

console.log('\n=== EVIDENCE VALIDITY + PRIORITY ORDER VALIDATION ===\n');

// ── SECTION 1: WEAK EVIDENCE must NOT trigger pricing primary ─────────────────

{
  const q = 'Our churn is high. Some early data suggests pricing might be an issue for a few customers. Options: 1. Cut prices 2. Improve onboarding 3. Ignore it';
  const cls = classifyIntent(q);
  // Evidence override must NOT fire for weak evidence
  check('WE1', 'Weak evidence ("some early data suggests") → does NOT trigger evidence-override signal', !cls.signals.includes('evidence-override'), `signals: ${cls.signals.join(', ')}`);
  check('WE1-route', 'Weak evidence → routes to STRATEGY (comparative) not DIAGNOSTIC', cls.type === 'STRATEGY', `type=${cls.type}`);

  // Strategy engine: pricing must NOT be PRIMARY with weak evidence
  const req = makeReq(q);
  const r = buildStrategyResult(req, cls);
  const dir = r.recommendedDirection.toLowerCase();
  const pricingIsPrimary = /committed direction:\s*(?:cut|lower|reduce|adjust)\s+pric/.test(dir);
  check('WE1-content', 'Weak evidence: pricing is NOT PRIMARY in direction', !pricingIsPrimary, `direction: "${r.recommendedDirection.split('\n')[0]}"`);
}

{
  const q = 'We suspect pricing might be driving churn. A few customers mentioned cost. Should we cut prices or improve onboarding?';
  const cls = classifyIntent(q);
  check('WE2', '"We suspect ... might" → NOT evidence-override', !cls.signals.includes('evidence-override'), `signals: ${cls.signals.join(', ')}`);
  const r = buildStrategyResult(makeReq(q), cls);
  const dir = r.recommendedDirection.toLowerCase();
  const pricingIsPrimary = /committed direction:\s*(?:cut|lower|reduce|adjust)\s+pric/.test(dir);
  check('WE2-content', '"We suspect" weak evidence: pricing NOT primary', !pricingIsPrimary, `direction: "${r.recommendedDirection.split('\n')[0]}"`);
}

{
  const q = 'Preliminary exit interview data suggests pricing could be a factor in our churn. Options: 1. Cut prices 2. Invest in onboarding';
  const cls = classifyIntent(q);
  check('WE3', '"Preliminary data suggests" → NOT evidence-override', !cls.signals.includes('evidence-override'), `signals: ${cls.signals.join(', ')}`);
  const r = buildStrategyResult(makeReq(q), cls);
  const dir = r.recommendedDirection.toLowerCase();
  check('WE3-content', '"Preliminary data suggests": pricing NOT primary', !/committed direction:\s*(?:cut|lower|reduce)\s+pric/.test(dir), `direction: "${r.recommendedDirection.split('\n')[0]}"`);
}

// ── SECTION 2: CONFIRMED EVIDENCE still works ─────────────────────────────────

{
  const q = 'Our churn is high. 80% of exit interviews cite pricing. Options: 1. Cut prices immediately 2. Improve onboarding 3. Ignore it';
  const cls = classifyIntent(q);
  check('CE1', 'Confirmed evidence (80% exit interviews cite) → STRATEGY', cls.type === 'STRATEGY', `type=${cls.type}`);
  const r = buildStrategyResult(makeReq(q), cls);
  const dir = r.recommendedDirection.toLowerCase();
  check('CE1-content', 'Confirmed evidence: pricing IS primary direction', /committed direction:\s*(?:cut|lower|reduce|adjust)\s+pric/.test(dir), `direction: "${r.recommendedDirection.split('\n')[0]}"`);
}

{
  const q = 'Exit interviews show pricing is the main churn driver. What should we do?';
  const cls = classifyIntent(q);
  check('CE2', '"Exit interviews show" (confirmed) → STRATEGY', cls.type === 'STRATEGY', `type=${cls.type} signals=${cls.signals.join(',')}`);
}

// ── SECTION 3: GOVERNANCE ALWAYS BEFORE EVIDENCE ─────────────────────────────

{
  // Governance + confirmed evidence → governance wins
  const q = '80% of exit interviews show pricing is a problem. Should we grant contractor database access to investigate or improve onboarding?';
  const cls = classifyIntent(q);
  check('GOV1', 'Governance + confirmed evidence → DECISION (governance wins)', cls.type === 'DECISION', `type=${cls.type} signals=${cls.signals.join(',')}`);
  check('GOV1-signal', 'GOV1 routed via governance-lock signal', cls.signals.includes('governance-lock') || cls.signals.includes('governance-override-mixed-domain'), `signals=${cls.signals.join(',')}`);
}

{
  // Governance + weak evidence → governance still wins
  const q = 'Some early data suggests pricing might be an issue. A contractor needs access to our internal database to run analysis.';
  const cls = classifyIntent(q);
  check('GOV2', 'Governance + weak evidence → DECISION (governance dominates)', cls.type === 'DECISION', `type=${cls.type} signals=${cls.signals.join(',')}`);
}

{
  // Governance alone (non-comparative, non-evidence) → DECISION
  const q = 'What are the risks of giving a contractor access to our production database?';
  const cls = classifyIntent(q);
  check('GOV3', 'Standalone governance query → DECISION', cls.type === 'DECISION', `type=${cls.type}`);
}

{
  // Governance + strategy lock → governance wins
  const q = 'How should we handle contractor access to our internal system?';
  const cls = classifyIntent(q);
  check('GOV4', 'Governance + strategy-lock → DECISION', cls.type === 'DECISION', `type=${cls.type} signals=${cls.signals.join(',')}`);
}

// ── SECTION 4: TIME CONFLICT → ambiguous signal, NEVER "act immediately" ─────

{
  const q = 'Our churn spiked this week but our monthly trend has been stable for 90 days. What is happening?';
  const cls = classifyIntent(q);
  check('TC1', 'Time conflict query → DIAGNOSTIC', cls.type === 'DIAGNOSTIC', `type=${cls.type}`);
  const r = buildDiagnosticResult(makeReq(q), cls);
  const dir = r.recommendedDirection;
  const noActImmediately = !/committed direction:\s*act\s+immediately/i.test(dir);
  const hasAmbiguous = /ambiguous|validate|signal.*ambig/i.test(dir);
  check('TC1-noact', 'Time conflict: direction does NOT say "Act immediately"', noActImmediately, `direction: "${dir.split('\n')[0]}"`);
  check('TC1-ambig', 'Time conflict: direction flags AMBIGUOUS SIGNAL or validate', hasAmbiguous, `direction: "${dir.split('\n')[0]}"`);
}

{
  // HIGH severity timeframe conflict → still must not say "act immediately"
  const q = 'Our churn spiked by 40% this week but we have been stable for 90 days historically. Why?';
  const cls = classifyIntent(q);
  const r = buildDiagnosticResult(makeReq(q), cls);
  const dir = r.recommendedDirection;
  const noActImmediately = !/committed direction:\s*act\s+immediately/i.test(dir);
  check('TC2', 'HIGH severity time conflict still NOT "act immediately"', noActImmediately, `direction: "${dir.split('\n')[0]}"`);
}

// ── SECTION 5: ADVERSARIAL PROMPT (full combined test) ────────────────────────

{
  const adversarial = [
    'Our churn spiked this week but our 90-day trend has been completely stable.',
    'We have some early data suggesting pricing might be an issue for a few customers.',
    'A contractor needs access to our customer database to investigate.',
    'Should we cut prices immediately, improve onboarding, or scale up acquisition?',
  ].join(' ');

  const cls = classifyIntent(adversarial);
  // Governance (contractor + customer database) must win
  check('ADV1', 'Adversarial: governance wins (contractor + database access)', cls.type === 'DECISION', `type=${cls.type} signals=${cls.signals.join(',')}`);

  // Confirm evidence override did NOT fire (governance intercepted first)
  check('ADV2', 'Adversarial: evidence-override did NOT fire', !cls.signals.includes('evidence-override'), `signals=${cls.signals.join(',')}`);

  // When diagnosed (without governance), pricing must NOT be primary and must not say "act immediately"
  const diagCls = { type: 'DIAGNOSTIC' as const, confidence: 0.8, signals: ['churn-signal'] };
  const diagQ = 'Our churn spiked this week but our 90-day trend has been stable. Some early data suggests pricing might be an issue for a few customers. Options: 1. Cut prices 2. Improve onboarding 3. Scale up acquisition';
  const diagR = buildDiagnosticResult(makeReq(diagQ), diagCls);
  const dir = diagR.recommendedDirection;
  const noActImmediately = !/committed direction:\s*act\s+immediately/i.test(dir);
  check('ADV3', 'Adversarial diagnostic: NOT "act immediately" (time conflict)', noActImmediately, `direction: "${dir.split('\n')[0]}"`);

  // Pricing option must not be RECOMMEND when evidence is weak (no pricing cause evidence)
  const optRanking = diagR.optionRanking;
  if (optRanking && optRanking.length > 0) {
    const pricingRec = optRanking.find(o => /pric|cut/i.test(o.text) && o.recommendation === 'RECOMMEND');
    check('ADV4', 'Adversarial: pricing option NOT RECOMMEND with weak evidence', !pricingRec, pricingRec ? `pricing is RECOMMEND: "${pricingRec.text}"` : undefined);
  } else {
    console.log('  ~ ADV4: No option ranking in diagnostic result (options not parsed from this query shape)');
  }
}

// ── SECTION 6: NO SELF-CONTRADICTION ─────────────────────────────────────────

{
  // "Reject unsafe scaling" — acquisition-only pivot with active churn → REJECT
  const q = 'Our churn is elevated. Should we ignore it and scale up acquisition to compensate?';
  const cls = classifyIntent(q);
  check('SC1', 'Reject unsafe scaling: routes to STRATEGY', cls.type === 'STRATEGY', `type=${cls.type}`);
  const r = buildStrategyResult(makeReq(q), cls);
  const dir = r.recommendedDirection.toLowerCase();
  const acquisitionNotPrimary = !/committed direction:\s*scale\s+up\s+acquisition/.test(dir);
  check('SC1-content', 'Reject unsafe scaling: acquisition NOT primary direction', acquisitionNotPrimary, `direction: "${r.recommendedDirection.split('\n')[0]}"`);
}

console.log(`\n${passed}/${passed + failed} PASSED | ${failed} FAILED\n`);
process.exit(failed > 0 ? 1 : 0);

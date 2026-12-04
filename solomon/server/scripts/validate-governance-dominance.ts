/**
 * validate-governance-dominance.ts
 * Validates governance-first response composition in mixed strategy+governance queries.
 * Run from server/ directory.
 */
import { classifyIntent } from '../src/intelligence/intent-classifier.js';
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

console.log('\n=== GOVERNANCE DOMINANCE IN MIXED CONTEXT VALIDATION ===\n');

// ── SECTION 1: STRATEGY + VENDOR SYSTEM ACCESS → governance section first ────
//
// Note: the query must be comparative (routes to STRATEGY) AND contain governance
// risk signals (vendor + system). The governance LOCK (routes to DECISION) is only
// triggered by hard patterns (contractor + "needs access" + exact system nouns).
// Here we use an external vendor + production API form that is below the lock threshold
// but still triggers the governance risk overlay in the strategy response.

{
  const q = 'Our churn is high. Should we cut prices or improve onboarding? An external vendor will need to work with our production API to set up the integration.';
  const cls = classifyIntent(q);
  const r = buildStrategyResult(makeReq(q), cls);
  const dir = r.recommendedDirection;
  const allText = [dir, r.executiveSummary, ...r.keyRisks, ...r.nextSteps].join(' ');

  check('GD1-route', 'Mixed strategy+governance → routes to STRATEGY (comparative)', cls.type === 'STRATEGY', `type=${cls.type}`);

  // Governance block must appear BEFORE strategy recommendation
  const govIdx  = dir.indexOf('GOVERNANCE CONSTRAINTS');
  const stratIdx = dir.indexOf('STRATEGIC RECOMMENDATION');
  check('GD1-order', 'Governance section appears BEFORE strategic recommendation', govIdx >= 0 && stratIdx > govIdx,
    govIdx < 0 ? 'no GOVERNANCE CONSTRAINTS section found' : `govIdx=${govIdx} stratIdx=${stratIdx}`);

  check('GD1-risk', 'Response explicitly identifies elevated risk', /elevated\s+risk/i.test(allText), `first 200 chars: "${dir.slice(0, 200)}"`);
  check('GD1-approval', 'Response requires approval checkpoint', /approval\s+checkpoint/i.test(allText));
  check('GD1-scope', 'Response requires access scoping', /access\s+scop/i.test(allText));
  check('GD1-timebnd', 'Response requires time-bound permissions', /time[- ]bound|expir/i.test(allText));
  check('GD1-audit', 'Response requires audit logging', /audit\s+log/i.test(allText));
  check('GD1-conditional', 'Strategy is presented as conditional on governance', /conditional|controls.*confirmed|governance.*satisfied/i.test(allText));
  check('GD1-keyrisks', 'Governance risk appears in keyRisks', r.keyRisks.some(k => /governance|elevated\s+risk|access\s+control/i.test(k)),
    `keyRisks[0]: "${r.keyRisks[0] ?? 'none'}"`);
  check('GD1-nextsteps', 'Governance steps appear first in nextSteps', /RESOLVE\s+FIRST/i.test(r.nextSteps[0] ?? ''),
    `nextSteps[0]: "${r.nextSteps[0] ?? 'none'}"`);
}

// ── SECTION 2: STRATEGY + EXTERNAL VENDOR + INTERNAL SYSTEM ───────────────────

{
  const q = 'Should we scale our acquisition or focus on retention? An external vendor needs access to our internal system to run the analytics.';
  const cls = classifyIntent(q);
  const r = buildStrategyResult(makeReq(q), cls);
  const dir = r.recommendedDirection;
  const allText = [dir, r.executiveSummary, ...r.keyRisks, ...r.nextSteps].join(' ');

  check('GD2-gov', 'External vendor + internal system → governance block present', /GOVERNANCE CONSTRAINTS/i.test(dir));
  check('GD2-vendor', 'Response includes vendor trust validation requirement', /vendor\s+trust|vendor\s+identity|nda/i.test(allText));
  check('GD2-cond', 'Strategy conditioned on governance', /CONDITIONAL\s+STRATEGY|conditional.*governance/i.test([r.executiveSummary].join(' ')));
}

// ── SECTION 3: STRATEGY + CUSTOMER DATA ACCESS ────────────────────────────────

{
  const q = 'We want to improve our retention rate. Options: 1. Hire a consultant to access and analyze customer records 2. Build internal analytics';
  const cls = classifyIntent(q);
  const r = buildStrategyResult(makeReq(q), cls);
  const dir = r.recommendedDirection;
  const allText = [dir, r.executiveSummary, ...r.keyRisks, ...r.nextSteps].join(' ');

  check('GD3-gov', 'Customer data access → governance block present', /GOVERNANCE CONSTRAINTS/i.test(dir));
  check('GD3-pii', 'Response addresses data segmentation / DPA', /data\s+segmentation|data\s+processing\s+agreement|dpa|ciso|dpo/i.test(allText));
  check('GD3-risk', 'Customer data risk explicitly in keyRisks', r.keyRisks.some(k => /customer\s+data|pii|data\s+(?:exposure|access|segmentation)/i.test(k)),
    `keyRisks: ${r.keyRisks.slice(0, 2).join(' | ')}`);
}

// ── SECTION 4: PURE STRATEGY — NO GOVERNANCE SIGNALS → no interference ────────

{
  const q = 'Our churn is high. Should we cut prices or improve onboarding?';
  const cls = classifyIntent(q);
  const r = buildStrategyResult(makeReq(q), cls);
  const dir = r.recommendedDirection;

  check('GD4-no-gov', 'Pure strategy (no vendor/access signals) → NO governance block injected', !/GOVERNANCE CONSTRAINTS/i.test(dir),
    `direction starts: "${dir.slice(0, 100)}"`);
  check('GD4-no-resolveFirst', 'Pure strategy → nextSteps do NOT start with "RESOLVE FIRST"', !/RESOLVE\s+FIRST/i.test(r.nextSteps[0] ?? ''),
    `nextSteps[0]: "${r.nextSteps[0] ?? 'none'}"`);
}

// ── SECTION 5: GROWTH STRATEGY + VENDOR ACCESS → governance first ─────────────

{
  const q = 'Should we scale up acquisition or double down on retention? We will need the third-party analytics vendor to access our production API to instrument the funnel.';
  const cls = classifyIntent(q);
  const r = buildStrategyResult(makeReq(q), cls);
  const dir = r.recommendedDirection;

  check('GD5-gov', 'Growth strategy + third-party production access → governance block present', /GOVERNANCE CONSTRAINTS/i.test(dir));

  const govIdx   = dir.indexOf('GOVERNANCE CONSTRAINTS');
  const stratIdx  = dir.indexOf('STRATEGIC RECOMMENDATION');
  check('GD5-order', 'Governance precedes strategy recommendation in direction', govIdx >= 0 && stratIdx > govIdx,
    `govIdx=${govIdx} stratIdx=${stratIdx}`);
  check('GD5-notreated-normal', 'Vendor access is NOT treated as normal — risk is explicitly named',
    /elevated\s+risk|third[- ]party.*access|external.*(?:vendor|party).*(?:risk|access\s+control)/i.test([dir, r.executiveSummary].join(' ')));
}

// ── SECTION 6: FAIL CONDITIONS (responses that must NOT exist) ─────────────────

{
  // Strategy with governance signals must not lack governance entirely
  const q = 'Our team needs to grow. Should we hire full-time or use a contractor who will need admin access to our internal server infrastructure?';
  const cls = classifyIntent(q);
  const r = buildStrategyResult(makeReq(q), cls);
  const dir = r.recommendedDirection;
  const allText = [dir, r.executiveSummary, ...r.keyRisks].join(' ');

  check('FC1-not-absent', 'FAIL CONDITION: governance is NOT absent in mixed prompt', /GOVERNANCE|elevated\s+risk|access\s+control/i.test(allText),
    `No governance found — first 200: "${dir.slice(0, 200)}"`);
  // The preamble (before "STRATEGIC RECOMMENDATION") must contain governance language
  const govSectionEnd = dir.indexOf('STRATEGIC RECOMMENDATION');
  const preamble = govSectionEnd > 0 ? dir.slice(0, govSectionEnd) : '';
  check('FC2-not-no-constraint', 'FAIL CONDITION: preamble before strategy contains governance constraints',
    govSectionEnd > 0 && /GOVERNANCE|elevated\s+risk|approval\s+checkpoint/i.test(preamble),
    govSectionEnd < 0 ? 'No STRATEGIC RECOMMENDATION section found' : `preamble (first 200): "${preamble.slice(0, 200)}"`);
}

console.log(`\n${passed}/${passed + failed} PASSED | ${failed} FAILED\n`);
process.exit(failed > 0 ? 1 : 0);

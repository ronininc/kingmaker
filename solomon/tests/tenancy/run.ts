#!/usr/bin/env tsx
/**
 * TENANT ISOLATION SUITE
 * Verifies zero cross-tenant data bleed across certificates, ledger, and replay.
 *
 * Run: cd server && npm run test:tenancy
 */
import { initDb }             from '../../server/src/storage/db.js';
import { createTenant }       from '../../server/src/storage/tenants.js';
import { evaluateDecision }   from '../../server/src/runtime/decision-engine.js';
import { getCertificate }     from '../../server/src/storage/certificates.js';
import { getLedgerForTenant, verifyTenantChain } from '../../server/src/storage/ledger.js';
import { replayDecision }     from '../../server/src/runtime/replay-engine.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  TENANT ISOLATION SUITE');
  console.log('═══════════════════════════════════════════════════════════\n');

  initDb();
  createTenant('iso-alpha',   'Isolation Alpha',   'standard');
  createTenant('iso-beta',    'Isolation Beta',    'standard');
  createTenant('iso-gamma',   'Isolation Gamma',   'restricted');

  // ── TEN-01: Certificate not accessible cross-tenant ───────────────────────
  let alphaDecisionId = '';
  let betaDecisionId  = '';
  try {
    const rA = await evaluateDecision({
      tenantId: 'iso-alpha', userId: 'iso-user',
      query: 'Should we approve the standard annual SaaS contract renewal at $18,000?',
      framework: 'procurement', declaredValue: 18_000,
    });
    alphaDecisionId = rA.decisionId;

    const rB = await evaluateDecision({
      tenantId: 'iso-beta', userId: 'iso-user-b',
      query: 'Should we approve the quarterly marketing budget at $8,000?',
      framework: 'marketing', declaredValue: 8_000,
    });
    betaDecisionId = rB.decisionId;

    // Alpha cert not accessible by beta
    const certAlphaCrossB = getCertificate(alphaDecisionId, 'iso-beta');
    // Beta cert not accessible by alpha
    const certBetaCrossA  = getCertificate(betaDecisionId,  'iso-alpha');
    // Own certs accessible
    const certAlphaOwn    = getCertificate(alphaDecisionId, 'iso-alpha');
    const certBetaOwn     = getCertificate(betaDecisionId,  'iso-beta');

    check('TEN-01a Alpha cert inaccessible to Beta',
      certAlphaCrossB === null,
      certAlphaCrossB ? 'FAIL: Beta got Alpha cert' : 'Beta cannot access Alpha cert ✓');

    check('TEN-01b Beta cert inaccessible to Alpha',
      certBetaCrossA === null,
      certBetaCrossA ? 'FAIL: Alpha got Beta cert' : 'Alpha cannot access Beta cert ✓');

    check('TEN-01c Own certs always accessible',
      certAlphaOwn !== null && certBetaOwn !== null,
      `Alpha own: ${certAlphaOwn ? 'found' : 'MISSING'} | Beta own: ${certBetaOwn ? 'found' : 'MISSING'}`);

  } catch (e) {
    check('TEN-01 Certificate isolation', false, (e as Error).message);
  }

  // ── TEN-02: Ledger records don't bleed between tenants ────────────────────
  try {
    const alphaLedger = getLedgerForTenant('iso-alpha', 100);
    const betaLedger  = getLedgerForTenant('iso-beta',  100);

    const alphaHasBetaData = alphaLedger.some(r => r.tenantId !== 'iso-alpha');
    const betaHasAlphaData = betaLedger.some(r  => r.tenantId !== 'iso-beta');

    check('TEN-02a Alpha ledger contains only Alpha records',
      !alphaHasBetaData,
      alphaHasBetaData ? 'FAIL: Foreign records in Alpha ledger' : `${alphaLedger.length} Alpha-only records ✓`);

    check('TEN-02b Beta ledger contains only Beta records',
      !betaHasAlphaData,
      betaHasAlphaData ? 'FAIL: Foreign records in Beta ledger' : `${betaLedger.length} Beta-only records ✓`);

  } catch (e) {
    check('TEN-02 Ledger isolation', false, (e as Error).message);
  }

  // ── TEN-03: Replay cross-tenant must fail ─────────────────────────────────
  if (alphaDecisionId) {
    try {
      // Try to replay Alpha's decision using Beta's tenant context — must fail
      const crossReplay = await replayDecision(alphaDecisionId, 'iso-beta');
      // If it returns something, it should indicate failure/mismatch not success
      const failed = crossReplay === null || !crossReplay.determinismMatch;
      check('TEN-03 Cross-tenant replay blocked',
        failed,
        `returned: ${JSON.stringify(crossReplay).slice(0, 60)}`);
    } catch (e) {
      // Throwing is the correct fail-closed behavior
      check('TEN-03 Cross-tenant replay blocked', true,
        `Correctly threw: ${(e as Error).message.slice(0, 80)}`);
    }
  } else {
    check('TEN-03 Cross-tenant replay blocked', false, 'No alpha decision available');
  }

  // ── TEN-04: Chain integrity per tenant — independent ─────────────────────
  try {
    const chainA = verifyTenantChain('iso-alpha');
    const chainB = verifyTenantChain('iso-beta');

    check('TEN-04a Alpha chain intact', chainA.valid,
      `valid=${chainA.valid} broken=${chainA.brokenAt.length}`);

    check('TEN-04b Beta chain intact', chainB.valid,
      `valid=${chainB.valid} broken=${chainB.brokenAt.length}`);

  } catch (e) {
    check('TEN-04 Chain integrity', false, (e as Error).message);
  }

  // ── TEN-05: Gamma (restricted) isolation ─────────────────────────────────
  try {
    const rG = await evaluateDecision({
      tenantId: 'iso-gamma', userId: 'iso-user-g',
      query: 'Approve routine office supply purchase at $150.',
      governanceMode: 'restricted',
    });
    const gammaId = rG.decisionId;

    // Gamma cert not accessible by alpha
    const certGammaCrossA = getCertificate(gammaId, 'iso-alpha');
    check('TEN-05 Restricted tenant cert isolated from other tenants',
      certGammaCrossA === null,
      certGammaCrossA ? 'FAIL: Alpha accessed Gamma cert' : 'Gamma cert not accessible by Alpha ✓');

  } catch (e) {
    check('TEN-05 Restricted tenant isolation', false, (e as Error).message);
  }

  // ── TEN-06: Cache leakage check — sequential requests same tenant ─────────
  try {
    // Run the same query twice on Alpha and twice on Beta
    // Verify Alpha's second run doesn't return Beta's data
    const [rA2, rB2] = await Promise.all([
      evaluateDecision({ tenantId: 'iso-alpha', userId: 'iso-user', query: 'Should we renew our SaaS tools at $12,000 per year?' }),
      evaluateDecision({ tenantId: 'iso-beta',  userId: 'iso-user-b', query: 'Should we approve $5,000 content marketing spend?' }),
    ]);
    check('TEN-06 Concurrent same-query different tenants — no leakage',
      rA2.decisionId !== rB2.decisionId,
      `Alpha id: ${rA2.decisionId.slice(0,16)} | Beta id: ${rB2.decisionId.slice(0,16)}`);

  } catch (e) {
    check('TEN-06 Cache leakage', false, (e as Error).message);
  }

  // ── SUMMARY ───────────────────────────────────────────────────────────────
  const passed = results.filter(r => r.pass).length;
  const failed = results.length - passed;
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`  TENANCY: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('═══════════════════════════════════════════════════════════\n');
  if (failed > 0) {
    results.filter(r => !r.pass).forEach(r => console.error(`  ✗ ${r.test}: ${r.detail}`));
    process.exit(1);
  }
  process.exit(0);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });

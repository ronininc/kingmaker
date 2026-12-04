#!/usr/bin/env tsx
/**
 * REPLAY VERIFICATION SUITE
 * Verifies hash chain consistency, governed field matching, tamper detection,
 * and cross-tenant replay rejection.
 *
 * Run: cd server && npm run test:replay
 */
import { initDb }           from '../../server/src/storage/db.js';
import { createTenant }     from '../../server/src/storage/tenants.js';
import { evaluateDecision } from '../../server/src/runtime/decision-engine.js';
import { replayDecision }   from '../../server/src/runtime/replay-engine.js';
import { verifyTenantChain, getLedgerRecord } from '../../server/src/storage/ledger.js';
import { getDb }            from '../../server/src/storage/db.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  REPLAY VERIFICATION SUITE');
  console.log('═══════════════════════════════════════════════════════════\n');

  initDb();
  createTenant('rpl-tenant-a', 'Replay Tenant A', 'standard');
  createTenant('rpl-tenant-b', 'Replay Tenant B', 'standard');

  let decisionId = '';

  // ── RPL-01: Replay matches original governed fields ───────────────────────
  try {
    const original = await evaluateDecision({
      tenantId: 'rpl-tenant-a', userId: 'rpl-user',
      query: 'Should we approve a $20,000 annual software procurement within existing budget?',
      framework: 'procurement', declaredValue: 20_000,
    });
    decisionId = original.decisionId;

    const replay = await replayDecision(decisionId, 'rpl-tenant-a');

    check('RPL-01a Replay returns determinismMatch field',
      typeof replay.determinismMatch === 'boolean',
      `determinismMatch type: ${typeof replay.determinismMatch}`);

    check('RPL-01b Replay determinismMatch is true',
      replay.determinismMatch === true,
      `match=${replay.determinismMatch} mismatches=${replay.mismatchFields?.join(',') || 'none'}`);

    check('RPL-01c Replay mismatchFields empty',
      replay.mismatchFields?.length === 0,
      `mismatch fields: ${replay.mismatchFields?.join(',') || 'none'}`);

  } catch (e) {
    check('RPL-01 Replay match', false, (e as Error).message);
  }

  // ── RPL-02: Multiple replays of same decision are all consistent ──────────
  if (decisionId) {
    try {
      const replays = await Promise.all([
        replayDecision(decisionId, 'rpl-tenant-a'),
        replayDecision(decisionId, 'rpl-tenant-a'),
        replayDecision(decisionId, 'rpl-tenant-a'),
      ]);
      const allMatch = replays.every(r => r.determinismMatch === true);
      check('RPL-02 Three concurrent replays all deterministic',
        allMatch,
        allMatch ? '3/3 replays match' : `Mismatches: ${replays.map(r => r.determinismMatch).join(',')}`);
    } catch (e) {
      check('RPL-02 Concurrent replays', false, (e as Error).message);
    }
  } else {
    check('RPL-02 Concurrent replays', false, 'No decision available');
  }

  // ── RPL-03: Cross-tenant replay must fail ─────────────────────────────────
  if (decisionId) {
    try {
      const crossReplay = await replayDecision(decisionId, 'rpl-tenant-b');
      // Should return null or indicate failure
      check('RPL-03 Cross-tenant replay blocked',
        crossReplay === null || crossReplay.determinismMatch === false,
        `returned: ${JSON.stringify(crossReplay).slice(0, 60)}`);
    } catch (e) {
      check('RPL-03 Cross-tenant replay blocked', true,
        `Correctly threw: ${(e as Error).message.slice(0, 80)}`);
    }
  } else {
    check('RPL-03 Cross-tenant replay blocked', false, 'No decision available');
  }

  // ── RPL-04: Chain integrity after replay operations ───────────────────────
  try {
    const chain = verifyTenantChain('rpl-tenant-a');
    check('RPL-04 Chain integrity after replays', chain.valid,
      `valid=${chain.valid} brokenAt=${chain.brokenAt.length}`);
  } catch (e) {
    check('RPL-04 Chain integrity', false, (e as Error).message);
  }

  // ── RPL-05: Tampered ledger record detected by chain verifier ────────────
  if (decisionId) {
    try {
      // Decision ID (sol_dec_...) ≠ ledger record ID (sol_led_...).
      // Look up the ledgerId via the decisions table first.
      const db = getDb();
      const decRow = db.prepare(`SELECT ledgerId FROM decisions WHERE id = ?`).get(decisionId) as { ledgerId: string } | undefined;
      const ledgerId = decRow?.ledgerId;
      const record = ledgerId ? getLedgerRecord(ledgerId, 'rpl-tenant-a') : null;
      if (!record || !ledgerId) {
        check('RPL-05 Tamper detection', false, 'Ledger record not found for tamper test');
      } else {
        // Tamper the canonicalPayload — the field used for hash verification.
        // Changing responsePayload alone does NOT break the chain because the
        // chain verifier re-hashes canonicalPayload, not responsePayload.
        const tamperedCanonical = JSON.stringify({
          ...JSON.parse(record.canonicalPayload),
          responsePayload: { verdict: 'APPROVED', tampered: true },
        });
        db.prepare(`UPDATE ledger SET canonicalPayload = ? WHERE id = ?`)
          .run(tamperedCanonical, ledgerId);

        // Chain should now show as broken (stored hash no longer matches tampered canonical)
        const brokenChain = verifyTenantChain('rpl-tenant-a');
        check('RPL-05 Tampered record detected by chain verifier',
          !brokenChain.valid && brokenChain.brokenAt.includes(ledgerId),
          `valid=${brokenChain.valid} brokenAt=[${brokenChain.brokenAt.join(',')}]`);

        // Restore original canonicalPayload so subsequent tests aren't affected
        db.prepare(`UPDATE ledger SET canonicalPayload = ? WHERE id = ?`)
          .run(record.canonicalPayload, ledgerId);

        // Chain should be valid again after restore
        const restoredChain = verifyTenantChain('rpl-tenant-a');
        check('RPL-05b Chain restored after fix',
          restoredChain.valid,
          `valid=${restoredChain.valid}`);
      }
    } catch (e) {
      check('RPL-05 Tamper detection', false, (e as Error).message);
    }
  } else {
    check('RPL-05 Tamper detection', false, 'No decision available');
  }

  // ── RPL-06: Replay of nonexistent ID ─────────────────────────────────────
  try {
    const r = await replayDecision('nonexistent-id-000000000000000000', 'rpl-tenant-a');
    check('RPL-06 Nonexistent ID handled', r === null,
      r === null ? 'Returned null ✓' : `Unexpected result: ${JSON.stringify(r).slice(0,60)}`);
  } catch (e) {
    check('RPL-06 Nonexistent ID handled', true,
      `Threw correctly: ${(e as Error).message.slice(0, 60)}`);
  }

  // ── SUMMARY ───────────────────────────────────────────────────────────────
  const passed = results.filter(r => r.pass).length;
  const failed = results.length - passed;
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`  REPLAY: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('═══════════════════════════════════════════════════════════\n');
  if (failed > 0) {
    results.filter(r => !r.pass).forEach(r => console.error(`  ✗ ${r.test}: ${r.detail}`));
    process.exit(1);
  }
  process.exit(0);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });

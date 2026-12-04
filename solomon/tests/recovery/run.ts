#!/usr/bin/env tsx
/**
 * RESTART + RECOVERY SUITE
 * Verifies idempotent DB init, ledger integrity after multiple writes,
 * tenant idempotency, and chain consistency after simulated restart.
 *
 * Run: cd server && npm run test:recovery
 */
import { getDb, initDb }    from '../../server/src/storage/db.js';
import { createTenant }     from '../../server/src/storage/tenants.js';
import { evaluateDecision } from '../../server/src/runtime/decision-engine.js';
import { verifyTenantChain, getTenantLedgerCount } from '../../server/src/storage/ledger.js';
import { getCertificate }   from '../../server/src/storage/certificates.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  RESTART + RECOVERY SUITE');
  console.log('═══════════════════════════════════════════════════════════\n');

  // ── REC-01: initDb is idempotent ─────────────────────────────────────────
  try {
    initDb();
    initDb();
    initDb(); // call 3 times — must not throw or corrupt
    check('REC-01 initDb() idempotent (3 calls)', true, '3x initDb() no error');
  } catch (e) {
    check('REC-01 initDb() idempotent', false, (e as Error).message);
  }

  try {
    const db = getDb();
    const pragmaValue = (name: string): unknown => {
      const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined;
      return row ? Object.values(row)[0] : undefined;
    };
    const journalMode = pragmaValue('journal_mode');
    const synchronous = pragmaValue('synchronous');
    const foreignKeys = pragmaValue('foreign_keys');
    const busyTimeout = pragmaValue('busy_timeout');
    const walAutocheckpoint = pragmaValue('wal_autocheckpoint');
    check(
      'REC-01B operational SQLite durability and contention settings are explicit',
      journalMode === 'wal'
        && synchronous === 2
        && foreignKeys === 1
        && busyTimeout === 10_000
        && walAutocheckpoint === 1_000,
      `journal=${String(journalMode)} synchronous=${String(synchronous)} foreignKeys=${String(foreignKeys)} busyTimeout=${String(busyTimeout)} checkpoint=${String(walAutocheckpoint)}`,
    );
  } catch (e) {
    check('REC-01B operational SQLite settings', false, (e as Error).message);
  }

  createTenant('rec-tenant', 'Recovery Tenant', 'standard');

  // ── REC-02: Tenant creation is idempotent ────────────────────────────────
  try {
    createTenant('rec-tenant', 'Recovery Tenant', 'standard');
    createTenant('rec-tenant', 'Recovery Tenant', 'standard');
    check('REC-02 createTenant() idempotent (3 calls)', true, '3x createTenant() no error');
  } catch (e) {
    check('REC-02 createTenant() idempotent', false, (e as Error).message);
  }

  // ── REC-03: Ledger chain valid after sequential writes ───────────────────
  const WRITE_COUNT = 10;
  const ids: string[] = [];
  try {
    for (let i = 0; i < WRITE_COUNT; i++) {
      const r = await evaluateDecision({
        tenantId: 'rec-tenant', userId: 'rec-user',
        query: `Should we approve routine procurement item #${i + 1} at $${(i + 1) * 500}?`,
        framework: 'procurement', declaredValue: (i + 1) * 500,
      });
      ids.push(r.decisionId);
    }
    const chain = verifyTenantChain('rec-tenant');
    check(`REC-03 Chain valid after ${WRITE_COUNT} sequential writes`,
      chain.valid,
      `valid=${chain.valid} broken=${chain.brokenAt.length} total-records=${ids.length}`);
  } catch (e) {
    check('REC-03 Sequential writes + chain', false, (e as Error).message);
  }

  // ── REC-04: No data loss after re-init ───────────────────────────────────
  try {
    const countBefore = getTenantLedgerCount('rec-tenant');
    initDb(); // Simulate restart
    const countAfter  = getTenantLedgerCount('rec-tenant');
    check('REC-04 No data loss after re-init (restart sim)',
      countAfter === countBefore && countAfter > 0,
      `before=${countBefore} after=${countAfter}`);
  } catch (e) {
    check('REC-04 Data persistence after re-init', false, (e as Error).message);
  }

  // ── REC-05: All certificates recoverable after restart ───────────────────
  if (ids.length > 0) {
    try {
      initDb(); // Another restart
      const cert = getCertificate(ids[0], 'rec-tenant');
      check('REC-05 Certificate recoverable after restart',
        cert !== null,
        cert ? `cert found: id=${cert.decisionId?.slice(0,16)}` : 'cert not found');
    } catch (e) {
      check('REC-05 Certificate recovery', false, (e as Error).message);
    }
  } else {
    check('REC-05 Certificate recovery', false, 'No decisions written');
  }

  // ── REC-06: Chain integrity valid after re-init + new writes ─────────────
  try {
    initDb();
    createTenant('rec-tenant', 'Recovery Tenant', 'standard'); // idempotent

    // Write 3 more decisions
    for (let i = 0; i < 3; i++) {
      await evaluateDecision({
        tenantId: 'rec-tenant', userId: 'rec-user',
        query: `Post-restart procurement check #${i + 1} at $${(i + 1) * 1000}.`,
        framework: 'procurement', declaredValue: (i + 1) * 1000,
      });
    }

    const chain = verifyTenantChain('rec-tenant');
    check('REC-06 Chain valid after restart + new writes',
      chain.valid,
      `valid=${chain.valid} brokenAt=${chain.brokenAt.length}`);
  } catch (e) {
    check('REC-06 Post-restart chain', false, (e as Error).message);
  }

  // ── SUMMARY ───────────────────────────────────────────────────────────────
  const passed = results.filter(r => r.pass).length;
  const failed = results.length - passed;
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`  RECOVERY: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('═══════════════════════════════════════════════════════════\n');
  if (failed > 0) {
    results.filter(r => !r.pass).forEach(r => console.error(`  ✗ ${r.test}: ${r.detail}`));
    process.exit(1);
  }
  process.exit(0);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });

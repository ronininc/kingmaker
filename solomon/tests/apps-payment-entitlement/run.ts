#!/usr/bin/env tsx
/**
 * APPS PAYMENT-ENTITLEMENT GATE (Codex Wave 12 finding 3827060054)
 *
 * The paid artifact producers (/appforge/build, /leadengine/run) gated only on requireEntitledSession (a
 * session exists) + requireBuildingTier (the DEPLOYMENT-WIDE runtime tier) — neither checks the TENANT'S
 * payment contract. So with payment enforcement enabled (SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS=1), a tenant
 * whose contract is inactive/suspended could still obtain the ZIP/CSV for free. The fix adds
 * requireTenantPaymentEntitlement, mirroring the evaluation lane: resolve the tenant's entitlement and refuse
 * 402 when it is not ACTIVE; a no-op when enforcement is off (local/dev).
 *
 *   PE-01  enforcement OFF  => next() (no 402) — local/dev unchanged
 *   PE-02  enforcement ON, tenant NOT entitled => 402 (payment_entitlement_required / _unproven)
 *
 * GATE SENSITIVITY: drop requireTenantPaymentEntitlement from the routes (or make it always next()) and
 * PE-02 flips — an unentitled tenant reaches the heavy job under enforcement.
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface MockRes { statusCode: number; body: any; status: (c: number) => MockRes; json: (b: unknown) => MockRes; }
function mockRes(): MockRes {
  return { statusCode: 0, body: undefined, status(c) { this.statusCode = c; return this; }, json(b) { if (this.statusCode === 0) this.statusCode = 200; this.body = b; return this; } };
}
function reqFor(tenantId: string): Record<string, unknown> {
  return { solomonAuthSession: { account: { id: 'acct-x', defaultTenantId: tenantId, role: 'MERCHANT', accountStatus: 'ACTIVE' } } };
}

async function main(): Promise<void> {
  console.log('\n=== APPS PAYMENT-ENTITLEMENT GATE ===\n');
  process.env.SOLOMON_DATA_DIR = await mkdtemp(join(tmpdir(), 'solomon-apps-entitlement-'));
  const { loadEnvironment } = await import('../../server/src/config/load-env.js');
  loadEnvironment();
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const { requireTenantPaymentEntitlement } = await import('../../server/src/routes/apps.js');

  // PE-01: enforcement OFF → next() runs, no response written.
  delete process.env.SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS;
  {
    const res = mockRes(); let nexted = false;
    requireTenantPaymentEntitlement(reqFor('tenant-free') as never, res as never, (() => { nexted = true; }) as never);
    assert.equal(nexted, true, 'with enforcement OFF the gate must call next()');
    assert.equal(res.statusCode, 0, 'no response is written when enforcement is off');
    console.log('PASS PE-01 enforcement OFF → next() (local/dev unchanged)');
  }

  // PE-02: enforcement ON, tenant has no ACTIVE entitlement → 402, next() NOT called.
  process.env.SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS = '1';
  {
    const res = mockRes(); let nexted = false;
    requireTenantPaymentEntitlement(reqFor('tenant-unpaid') as never, res as never, (() => { nexted = true; }) as never);
    assert.equal(nexted, false, 'an unentitled tenant must NOT pass the gate');
    assert.equal(res.statusCode, 402, `an unentitled tenant is refused 402 — got ${res.statusCode}`);
    assert.match(String(res.body?.error ?? ''), /payment_entitlement_(required|unproven)/, 'the refusal names the payment-entitlement blocker');
    console.log('PASS PE-02 enforcement ON + unentitled tenant → 402');
  }
  delete process.env.SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS;

  console.log('\napps payment-entitlement PASS (2/2)');
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });

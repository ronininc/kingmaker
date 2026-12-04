#!/usr/bin/env tsx
// THE CAPABILITY VAULT proof — makes the North Star Lock's "Vault Registry" real + governed. A graduated
// capability promotes into the Vault; a non-graduated one is refused; customer data never enters; a
// contribution never increases price; and — the JV reconciliation — a Company asset cannot be canonized
// until its ownership is reconciled with the Solomon Enterprises LLC JV. Durable across a restart. Hermetic.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  const m = await import('../../server/src/runtime/capability-vault.js') as any;
  const { promoteToVault, canCanonize, reconcileOwnership, canChargeAdditionalPriceForVaultContribution, createFileVault, createMemoryVault, VaultPromotionError } = m;

  // 1. Only a GRADUATED capability may be promoted.
  const entry = promoteToVault({ capabilityId: 'native-extraction', displayName: 'Native Capability Extraction', graduated: true, contributorWatermark: 'Orosolu LLC' }, '2026-08-20T00:00:00.000Z');
  assert.equal(entry.status, 'STAGED', 'a promoted capability is STAGED (not auto-canon)');
  assert.equal(entry.graduated, true, 'only graduated capabilities are promoted');
  assert.throws(() => promoteToVault({ capabilityId: 'x', displayName: 'X', graduated: false }), (e: any) => e instanceof VaultPromotionError, 'a non-graduated capability is refused');

  // 2. Customer data NEVER enters the Vault; a contribution NEVER raises price.
  assert.equal(entry.customerDataIncluded, false, 'customer data never enters the Vault');
  assert.equal(entry.noPriceIncreaseFromContribution, true, 'a contribution never increases price');
  assert.equal(canChargeAdditionalPriceForVaultContribution(entry), false, 'and no extra charge is ever allowed for a contribution');
  assert.ok(entry.watermark.roninWatermark === 'Ronin Inc.' && entry.watermark.contributorWatermark === 'Orosolu LLC', 'Ronin + contributor watermarks (durable credit)');

  // 3. JV OWNERSHIP RECONCILIATION — a Solomon capability is the Company's, not Ronin-sole; it cannot be
  //    canonized until reconciled with the Solomon Enterprises LLC JV.
  assert.equal(entry.ownership.assignedTo, 'SOLOMON_ENTERPRISES_LLC', 'a Solomon-derived capability is owned by the Company (JV), not Ronin-sole');
  assert.equal(entry.ownership.proprietaryToRoninSole, false, 'never proprietary-to-Ronin-sole by default');
  const before = canCanonize(entry);
  assert.ok(!before.ok && before.blockers.some((b: string) => /reconciled with the Solomon Enterprises LLC JV/.test(b)), 'canon is refused until ownership is reconciled with the JV');

  const reconciled = reconcileOwnership(entry, { keepWithCompany: true, notePlain: 'Confirmed Company-owned under the JV.' }, '2026-08-20T01:00:00.000Z');
  assert.ok(reconciled.ownership.reconciledWithJV === true && canCanonize(reconciled).ok, 'once reconciled (kept with the Company), canon is allowed');
  // A founder MAY explicitly reconcile to Ronin-sole — but only explicitly, never silently.
  const toRonin = reconcileOwnership(entry, { keepWithCompany: false, notePlain: 'Founder decision: retained by Ronin per §5 scope.' });
  assert.ok(toRonin.ownership.proprietaryToRoninSole === true && toRonin.ownership.reconciledWithJV === true, 'a Ronin-sole outcome requires an explicit reconciliation, never a silent one');

  // 4. Durable across a "restart".
  const dir = mkdtempSync(join(tmpdir(), 'vault-'));
  try {
    const v = createFileVault(dir);
    v.add(entry);
    const reopened = createFileVault(dir);
    assert.equal(reopened.list().length, 1, 'the Vault persists across a restart');
    assert.equal(reopened.countByStatus().STAGED, 1, 'and reports counts by status');
  } finally { rmSync(dir, { recursive: true, force: true }); }

  const mem = createMemoryVault();
  mem.add(entry);
  assert.equal(mem.list()[0].capabilityId, 'native-extraction', 'in-memory store works too');

  console.log('CAPABILITY_VAULT PASS · governed Vault: only graduated capabilities promote (STAGED, not auto-canon); customer data never enters; no price increase; Ronin+contributor watermarks; canon gated on JV ownership reconciliation (Company asset never silently canonized as Ronin-sole); durable across restart.');
}

main().catch((error) => { console.error(error); process.exit(1); });

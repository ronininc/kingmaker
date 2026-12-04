#!/usr/bin/env tsx
// CLOVER APPLY LANE UNIFICATION — proves the /clover/apply write connector now flows
// into the ONE shared governed browser-write runtime (the same runtime behind
// /api/connector-portal), instead of the old dead observation-only stub that could
// never write and never even reached the real runtime.
//
// This is a DETERMINISTIC sim proof: no live login session and no browser are
// required. Absent a signed-in session the unified lane must FAIL CLOSED honestly
// (session required / browser unavailable), NEVER fabricate an EXECUTED result, and
// NEVER report the retired CLOVER_WRITE_BROWSER_NOT_WRITE_CAPABLE stub status. The
// real runtime audits every attempt, so a temp governed DB root is provisioned.

import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

// Governed runtime root + DB (the real runtime audits every write attempt, including a
// fail-closed one). bootstrapMetaGovernanceStorage() also creates the 'primary' tenant.
initMetaGovernanceTestRuntime('clover-apply-unify');

// Minimal VALIDATED, DRY_RUN_READY diff — enough for isValidatedReadyDiff to pass and
// for the login-portal write path to read diffId/operation/merchantName.
const diff: any = {
  diffId: 'sim-unify-1',
  operation: 'UPDATE_MODIFIER_GROUP_MAX_SELECTIONS',
  merchantName: 'SimMerchant',
  diffStatus: 'DRY_RUN_READY',
  validationStatus: 'VALIDATED_AGAINST_FIXTURE_STATE',
  proposedState: { maxSelections: 3, customizableAnyOptions: true, optionLabels: ['a'] },
};

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  PASS ${name}`); };

async function main(): Promise<void> {
  await bootstrapMetaGovernanceStorage();
  const { applyValidatedCloverDiff } = await import('../../server/src/connectors/clover-write-connector.js');

  // 1. Confirmed apply with NO bound tenant fails closed at channel resolution.
  const noTenant = await applyValidatedCloverDiff({ validatedDiff: diff, operatorConfirmed: true });
  check('UNIFY-01 no tenant → fail-closed CONFIG_REQUIRED, nothing applied', () => {
    assert.equal(noTenant.applied, false);
    assert.equal(noTenant.status, 'CLOVER_WRITE_CONFIG_REQUIRED');
    assert.notEqual(noTenant.status, 'CLOVER_WRITE_BROWSER_NOT_WRITE_CAPABLE');
  });

  // 2. Confirmed apply WITH a bound tenant routes to the login-portal primary and
  //    reaches the shared governed runtime, which fails closed honestly.
  const withTenant = await applyValidatedCloverDiff({
    validatedDiff: diff, operatorConfirmed: true, tenantId: 'primary', account: 'sim-merchant',
  });
  check('UNIFY-02 bound tenant routes to LOGIN_PORTAL via the real runtime', () => {
    assert.equal(withTenant.channel, 'LOGIN_PORTAL');
    assert.equal(withTenant.applied, false);
    assert.ok(
      ['CLOVER_WRITE_CONFIG_REQUIRED', 'CLOVER_WRITE_BROWSER_UNAVAILABLE'].includes(withTenant.status),
      `expected an honest fail-closed status from the real runtime, got ${withTenant.status}`,
    );
  });

  // 3. The retired observation-only stub is gone: it can never appear, and its
  //    tell-tale reason text ("observation-only"/"writesEnabled=false") is absent.
  check('UNIFY-03 the dead observation-only stub is retired', () => {
    assert.notEqual(withTenant.status, 'CLOVER_WRITE_BROWSER_NOT_WRITE_CAPABLE');
    assert.doesNotMatch(withTenant.reason, /observation-only|writesEnabled/i);
  });

  // 4. Operator guidance is honest and actionable — sign in through the governed
  //    portal (or install the browser runtime), not "provision a write-capable stub".
  check('UNIFY-04 honest operator guidance points at the governed portal / runtime', () => {
    assert.ok(withTenant.operatorActionNeeded.length > 0);
    assert.match(withTenant.operatorActionNeeded.join(' '), /portal|sign in|browser runtime/i);
  });

  // 5. Truthfulness invariants hold: never a fabricated success.
  check('UNIFY-05 never fabricates success', () => {
    assert.equal(withTenant.applied, false);
    assert.notEqual(withTenant.status, 'EXECUTED');
    assert.equal(withTenant.noFakeReadiness, true);
    assert.equal(withTenant.isWriteConnector, true);
  });

  console.log(`\nCLOVER APPLY LANE UNIFICATION: ${passed}/5 PASSED`);
}

main().catch((error) => { console.error(error); process.exit(1); });

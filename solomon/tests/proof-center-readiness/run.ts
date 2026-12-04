import { strict as assert } from 'node:assert';
import {
  CODEGEN_RUNNABLE_PROOF,
  FABRICATION_BOUNDARY_PROOF,
  resolveProofCenterCapabilities,
  type ProofCenterProbes,
} from '../../server/src/runtime/proof-center-readiness.js';

// PROOF CENTER READINESS — the surface whose whole job is reporting what is proven.
//
// Every capability status here used to be a hardcoded string literal, so the Proof Center reported
// the same green regardless of runtime state: it could not say "not ready" about anything. These
// cases pin the inverse doctrine — a status is a RESULT, and a capability with nothing real behind
// it reports UNVERIFIED rather than borrowing a green label.

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

const NOTHING_AVAILABLE: ProofCenterProbes = {
  storageReady: false,
  tables: null,
  auditChain: null,
  ledgerRecords: null,
  proofArtifacts: {},
};

const FULLY_BACKED: ProofCenterProbes = {
  storageReady: true,
  tables: new Set([
    'decisions',
    'decision_records',
    'merchant_profile_state',
    'crm_customers',
    'crm_locations',
    'file_catalog',
    'ledger',
  ]),
  auditChain: { valid: true, checkedEvents: 12 },
  ledgerRecords: 4,
  proofArtifacts: {
    [FABRICATION_BOUNDARY_PROOF]: { present: true, status: 'FABRICATION_EXECUTION_BOUNDARY_PROOF_PASS' },
    [CODEGEN_RUNNABLE_PROOF]: { present: true, status: 'CODEGEN_RUNNABLE_PROOF_PASS' },
  },
};

// --- 1. The headline case: nothing real behind a capability ⇒ it is NOT reported as proven ------
check('with no storage and no proof artifacts, NO capability is reported as proven', () => {
  const capabilities = resolveProofCenterCapabilities(NOTHING_AVAILABLE);
  const entries = Object.entries(capabilities);
  assert.ok(entries.length > 0, 'the reporter must cover at least one capability');
  for (const [id, capability] of entries) {
    assert.equal(capability.proven, false, `${id} claimed proven with nothing behind it`);
    assert.equal(capability.status, 'UNVERIFIED', `${id} reported ${capability.status} with no signal`);
    assert.ok(capability.basis.length > 0, `${id} must say WHY it is unverified`);
  }
});

check('status is a result, not a literal: every entry changes when the probes change', () => {
  const dark = resolveProofCenterCapabilities(NOTHING_AVAILABLE);
  const backed = resolveProofCenterCapabilities(FULLY_BACKED);
  for (const id of Object.keys(dark) as Array<keyof typeof dark>) {
    assert.notEqual(
      dark[id].status,
      backed[id].status,
      `${String(id)} reports the same status regardless of runtime state — it is still a literal`,
    );
  }
});

// --- 2. Proof-artifact-backed entries ----------------------------------------------------------
check('a proof artifact that was never produced reports UNVERIFIED, not a governed-green label', () => {
  const capabilities = resolveProofCenterCapabilities({ ...FULLY_BACKED, proofArtifacts: {} });
  assert.equal(capabilities.fabricationCore.status, 'UNVERIFIED');
  assert.equal(capabilities.fabricationCore.proven, false);
  assert.match(capabilities.fabricationCore.basis, /never been produced/);
  assert.equal(capabilities.codegenCore.status, 'UNVERIFIED');
  assert.equal(capabilities.codegenCore.proven, false);
});

check('a proof artifact that recorded a FAILURE never reads as proven', () => {
  const capabilities = resolveProofCenterCapabilities({
    ...FULLY_BACKED,
    proofArtifacts: {
      [FABRICATION_BOUNDARY_PROOF]: { present: true, status: 'FABRICATION_EXECUTION_BOUNDARY_PROOF_FAILED' },
      [CODEGEN_RUNNABLE_PROOF]: { present: true, status: null },
    },
  });
  assert.equal(capabilities.fabricationCore.status, 'PROOF_FAILED');
  assert.equal(capabilities.fabricationCore.proven, false);
  // An unreadable artifact is present but carries no status — that is a failure, not a pass.
  assert.equal(capabilities.codegenCore.status, 'PROOF_FAILED');
  assert.equal(capabilities.codegenCore.proven, false);
});

check('a passing proof artifact still lets the reporter say yes', () => {
  const capabilities = resolveProofCenterCapabilities(FULLY_BACKED);
  assert.equal(capabilities.fabricationCore.status, 'GOVERNED_PLAN_ONLY_VALIDATED');
  assert.equal(capabilities.fabricationCore.proven, true);
  assert.equal(capabilities.codegenCore.status, 'GOVERNED_ARTIFACT_ONLY_TESTED');
  assert.match(capabilities.codegenCore.basis, /CODEGEN_RUNNABLE_PROOF_PASS/);
});

// --- 3. Live-schema-backed entries -------------------------------------------------------------
check('a capability whose tables are absent reports UNAVAILABLE and names the missing tables', () => {
  const tables = new Set(FULLY_BACKED.tables as ReadonlySet<string>);
  tables.delete('crm_customers');
  tables.delete('file_catalog');
  const capabilities = resolveProofCenterCapabilities({ ...FULLY_BACKED, tables });

  assert.equal(capabilities.crmGeneralIntake.status, 'UNAVAILABLE');
  assert.equal(capabilities.crmGeneralIntake.proven, false);
  assert.match(capabilities.crmGeneralIntake.basis, /crm_customers/);
  assert.equal(capabilities.uploadContext.status, 'UNAVAILABLE');
  assert.equal(capabilities.merchantRuntime.status, 'AVAILABLE', 'unrelated capabilities are unaffected');
});

// --- 4. Audit ledger and replay: verified over REAL records, or not at all ----------------------
check('a broken audit chain reports CHAIN_BROKEN instead of ENABLED', () => {
  const capabilities = resolveProofCenterCapabilities({
    ...FULLY_BACKED,
    auditChain: { valid: false, checkedEvents: 9 },
  });
  assert.equal(capabilities.auditLedger.status, 'CHAIN_BROKEN');
  assert.equal(capabilities.auditLedger.proven, false);
});

check('an empty audit chain verifies trivially and is therefore not proven', () => {
  const capabilities = resolveProofCenterCapabilities({
    ...FULLY_BACKED,
    auditChain: { valid: true, checkedEvents: 0 },
  });
  assert.equal(capabilities.auditLedger.status, 'ENABLED_NO_EVENTS_RECORDED');
  assert.equal(capabilities.auditLedger.proven, false);
});

check('replay is not AVAILABLE when there is nothing to replay', () => {
  const zero = resolveProofCenterCapabilities({ ...FULLY_BACKED, ledgerRecords: 0 });
  assert.equal(zero.replay.status, 'NO_REPLAYABLE_RECORDS');
  assert.equal(zero.replay.proven, false);

  const unknown = resolveProofCenterCapabilities({ ...FULLY_BACKED, ledgerRecords: null });
  assert.equal(unknown.replay.status, 'UNVERIFIED');
  assert.equal(unknown.replay.proven, false);
});

check('storage reported ready but unreadable schema still degrades truthfully', () => {
  const capabilities = resolveProofCenterCapabilities({ ...FULLY_BACKED, storageReady: true, tables: null });
  assert.equal(capabilities.decisionConsole.status, 'UNVERIFIED');
  assert.equal(capabilities.replay.status, 'UNVERIFIED');
});

console.log(`\nproof-center-readiness: ${passed} checks passed`);

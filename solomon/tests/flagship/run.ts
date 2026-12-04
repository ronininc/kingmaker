import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-flagship-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

function gateState(
  flow: Awaited<ReturnType<typeof import('../../server/src/flagship/orchestrator.js')['runFlagshipFlow']>>,
  id: string,
): string | undefined {
  return flow.readinessLedger.gates.find((gate) => gate.id === id)?.state;
}

async function main() {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { getFlagshipStatus, runFlagshipFlow } = await import('../../server/src/flagship/orchestrator.js');
  const { verifyFlagshipAuditFlow } = await import('../../server/src/flagship/audit-ledger.js');

  const appApiSource = readFileSync(new URL('../../app/src/lib/api.ts', import.meta.url), 'utf8');
  assert.match(appApiSource, /\/flagship\/demo\/\$\{scenarioId\}/);
  assert.doesNotMatch(appApiSource, /\/flagship\/deployment\/\$\{scenarioId\}/);

  initDb();
  createTenant('primary', 'Primary Flagship Tenant');

  const enclosure = await runFlagshipFlow({
    tenantId: 'primary',
    userId: 'flagship-test',
    runtimeVariant: 'consumer_mode',
    objectName: 'Test enclosure',
    objectClass: 'enclosures',
    intent: 'Create a protected enclosure for a controller board.',
    quantity: 1,
    authorityDecision: 'YES',
  });

  assert.equal(enclosure.mode, 'PLAN_MODE');
  assert.equal(enclosure.execution.allowed, false);
  assert.match(enclosure.modeReason, /plan mode/i);
  assert.equal(enclosure.readinessLedger.state, 'PLAN_ONLY_READY');
  assert.equal(enclosure.readinessLedger.autonomousExecutionAllowed, false);
  assert.equal(gateState(enclosure, 'operator_identity'), 'BLOCKED');
  assert.equal(gateState(enclosure, 'license_scope'), 'BLOCKED');
  assert.equal(gateState(enclosure, 'audit_chain'), 'PASS');
  assert.ok(enclosure.audit.eventCount >= 9);
  assert.equal(verifyFlagshipAuditFlow(enclosure.flowId).valid, true);

  const blocked = await runFlagshipFlow({
    tenantId: 'primary',
    userId: 'flagship-test',
    runtimeVariant: 'operator_mode',
    objectName: 'Oversize panel',
    objectClass: 'panels',
    intent: 'Create a very large governed panel.',
    quantity: 1,
    dimensionsMm: { length: 900, width: 900, height: 35 },
    authorityDecision: 'YES',
  });

  assert.equal(blocked.validation.state, 'BLOCKED');
  assert.equal(blocked.mode, 'RESTRICTED_MODE');
  assert.equal(blocked.execution.allowed, false);
  assert.equal(blocked.readinessLedger.state, 'RESTRICTED_BLOCKED');
  assert.equal(gateState(blocked, 'build_validation'), 'BLOCKED');

  process.env.SOLOMON_FABRICATION_EXECUTION_ADAPTER_ACTIVE = 'true';
  const operatorStatus = await getFlagshipStatus('operator_mode');
  assert.equal(operatorStatus.mode, 'PLAN_MODE');
  assert.equal(operatorStatus.executionAdapterStatus.active, true);
  assert.equal(operatorStatus.executionReady, false);
  assert.equal(operatorStatus.readinessLedger.state, 'PLAN_ONLY_READY');
  assert.equal(operatorStatus.readinessLedger.autonomousExecutionAllowed, false);
  assert.equal(operatorStatus.readinessLedger.gates.find((gate) => gate.id === 'execution_adapter')?.state, 'PASS');
  assert.equal(operatorStatus.readinessLedger.gates.find((gate) => gate.id === 'operator_identity')?.state, 'BLOCKED');
  assert.equal(operatorStatus.readinessLedger.gates.find((gate) => gate.id === 'license_scope')?.state, 'BLOCKED');

  const guardedOperator = await runFlagshipFlow({
    tenantId: 'primary',
    userId: 'flagship-test',
    runtimeVariant: 'operator_mode',
    objectName: 'Guarded fixture',
    objectClass: 'fixtures_assembly_aids',
    intent: 'Create a governed assembly fixture.',
    quantity: 1,
    authorityDecision: 'YES',
  });
  assert.equal(guardedOperator.fabricationExecutionAdapter.active, true);
  assert.equal(guardedOperator.mode, 'PLAN_MODE');
  assert.equal(guardedOperator.execution.allowed, false);
  assert.match(guardedOperator.execution.reason, /operator account authentication/i);
  assert.equal(guardedOperator.readinessLedger.state, 'PLAN_ONLY_READY');
  assert.equal(guardedOperator.readinessLedger.autonomousExecutionAllowed, false);
  assert.equal(gateState(guardedOperator, 'execution_adapter'), 'PASS');
  assert.equal(gateState(guardedOperator, 'operator_identity'), 'BLOCKED');
  delete process.env.SOLOMON_FABRICATION_EXECUTION_ADAPTER_ACTIVE;

  console.log('FG-01 consumer mode stays in plan mode even though fabrication is core when no governed execution adapter is active');
  console.log('FG-02 blocked validation forces restricted mode');
  console.log('FG-03 status never claims execution readiness without a concrete validated flow');
  console.log('FG-04 operator execution remains blocked when auth/license gates are unproven');
  console.log('FG-05 flagship client scenario route matches the server demo endpoint');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

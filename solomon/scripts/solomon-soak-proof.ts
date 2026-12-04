#!/usr/bin/env tsx
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildLongHorizonSoakPlan, runGovernedSoakCanary } from '../server/src/runtime/soak-stability-framework.js';

const root = process.cwd();
const report = {
  status: 'SOAK_PROOF_FAILED',
  startedAt: new Date().toISOString(),
  completedAt: null as string | null,
  checks: [] as Array<Record<string, unknown>>,
  blockers: [] as string[],
  canary: null as unknown,
};

function assertInsideWorkspace(targetPath: string): void {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(targetPath);
  if (!resolvedTarget.startsWith(`${resolvedRoot}\\`) && !resolvedTarget.startsWith(`${resolvedRoot}/`) && resolvedTarget !== resolvedRoot) {
    throw new Error(`Refusing to write outside workspace: ${resolvedTarget}`);
  }
}

function check(name: string, passed: boolean, detail: string): void {
  report.checks.push({ name, status: passed ? 'PASS' : 'FAIL', detail });
  if (!passed) report.blockers.push(`${name}: ${detail}`);
}

try {
  const plan = buildLongHorizonSoakPlan();
  const canary = runGovernedSoakCanary(180);
  report.canary = canary;

  check(
    '120 minute soak framework defined',
    plan.targetDurationMinutes === 120
      && plan.requiredSignals.includes('runtime_health')
      && plan.requiredSignals.includes('audit_persistence'),
    `duration=${plan.targetDurationMinutes} signals=${plan.requiredSignals.join(',')}`,
  );
  check(
    'canary memory stays within fail-closed threshold',
    canary.status === 'SOAK_CANARY_PASS'
      && canary.memory.growthBytes <= plan.failClosedThresholds.maxHeapGrowthBytes,
    `growth=${canary.memory.growthBytes} threshold=${plan.failClosedThresholds.maxHeapGrowthBytes}`,
  );
  check(
    'queue drains and audit persists every event',
    canary.queue.finalDepth === 0
      && canary.audit.persistedEvents === canary.audit.expectedEvents,
    `queue=${canary.queue.finalDepth} audit=${canary.audit.persistedEvents}/${canary.audit.expectedEvents}`,
  );
  check(
    'no silent degradation blocker emitted',
    canary.blockers.length === 0,
    canary.blockers.join(',') || 'no blockers',
  );
} catch (error) {
  report.blockers.push(error instanceof Error ? error.message : String(error));
}

report.completedAt = new Date().toISOString();
report.status = report.blockers.length === 0 ? 'SOAK_PROOF_PASS' : 'SOAK_PROOF_FAILED';
const proofPath = join(root, '.test-runtime', 'proofs', 'soak-proof.json');
assertInsideWorkspace(proofPath);
mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
if (report.status !== 'SOAK_PROOF_PASS') {
  console.error(`${report.status}: ${report.blockers.join('; ')}`);
  process.exitCode = 1;
} else {
  console.log(`SOAK_PROOF_PASS: report=${proofPath}`);
}

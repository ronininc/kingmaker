#!/usr/bin/env tsx
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  evaluateFabricationAdapterGovernance,
  simulateFabricationAdapter,
  type FabricationAdapterKind,
  type FabricationExecutionAdapterManifest,
} from '../server/src/runtime/fabrication-execution-adapters.js';

const root = process.cwd();
const report = {
  status: 'FABRICATION_ADAPTER_GOVERNANCE_PROOF_FAILED',
  startedAt: new Date().toISOString(),
  completedAt: null as string | null,
  checks: [] as Array<Record<string, unknown>>,
  blockers: [] as string[],
  simulations: [] as Array<Record<string, unknown>>,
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

function manifest(kind: FabricationAdapterKind): FabricationExecutionAdapterManifest {
  return {
    adapterId: `proof-${kind.toLowerCase()}`,
    kind,
    label: `${kind} proof adapter`,
    capabilities: ['dry_run', 'job_plan_validation'],
    simulationOnly: true,
    machineEndpoint: null,
    safetyProofId: null,
    trustLevel: 'LAB_SIMULATION',
  };
}

try {
  const manifests = [manifest('CNC'), manifest('THREE_D_PRINTER'), manifest('ROBOTIC_SYSTEM')];
  for (const item of manifests) {
    const simulationDecision = evaluateFabricationAdapterGovernance(item, { mode: 'SIMULATION', operatorConfirmed: false });
    const realDecision = evaluateFabricationAdapterGovernance(item, { mode: 'REAL_MACHINE', operatorConfirmed: false });
    const simulation = simulateFabricationAdapter(item);
    report.simulations.push({ simulationDecision, realDecision, simulation });
    check(
      `${item.kind} simulation is ready without machine actuation`,
      simulationDecision.status === 'SIMULATION_READY'
        && simulationDecision.realMachineExecutionAllowed === false
        && simulation.sentToMachine === false,
      `simulation=${simulationDecision.status} sentToMachine=${simulation.sentToMachine}`,
    );
    check(
      `${item.kind} real execution blocks without safety proof`,
      realDecision.status === 'EXECUTION_BLOCKED'
        && realDecision.realMachineExecutionAllowed === false
        && realDecision.blockers.includes('SIMULATION_ONLY_ADAPTER')
        && realDecision.blockers.includes('SAFETY_PROOF_MISSING'),
      `blockers=${realDecision.blockers.join(',')}`,
    );
  }
} catch (error) {
  report.blockers.push(error instanceof Error ? error.message : String(error));
}

report.completedAt = new Date().toISOString();
report.status = report.blockers.length === 0 ? 'FABRICATION_ADAPTER_GOVERNANCE_PROOF_PASS' : 'FABRICATION_ADAPTER_GOVERNANCE_PROOF_FAILED';
const proofPath = join(root, '.test-runtime', 'proofs', 'fabrication-adapter-governance-proof.json');
assertInsideWorkspace(proofPath);
mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
if (report.status !== 'FABRICATION_ADAPTER_GOVERNANCE_PROOF_PASS') {
  console.error(`${report.status}: ${report.blockers.join('; ')}`);
  process.exitCode = 1;
} else {
  console.log(`FABRICATION_ADAPTER_GOVERNANCE_PROOF_PASS: report=${proofPath}`);
}

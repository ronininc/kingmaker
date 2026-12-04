#!/usr/bin/env tsx
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RUNTIME_VERSION } from '../server/src/config/constants.js';
import {
  RECURSIVE_IMPROVEMENT_BOUNDARY_RULES,
  evaluateSelfEvolutionCandidate,
  hashNodeRuntimeSource,
  type SelfEvolutionCandidate,
} from '../server/src/runtime/node-generation-governance.js';

const root = process.cwd();
const runtimeSource = 'export async function execute() { return { summary: "ok", detail: "ok", dataSources: ["local"] }; }';
const baseCandidate: SelfEvolutionCandidate = {
  candidateId: 'self-evolution-proof-node',
  compatibilityVersion: RUNTIME_VERSION,
  runtimeHash: hashNodeRuntimeSource(runtimeSource),
  signature: 'proof-signature-present',
  trustLevel: 'SIGNED_LOCAL',
  sandboxMode: 'READONLY_LOCAL',
  rollbackPlan: ['restore previous signed node bundle', 'record rollback audit event'],
  requestedRecursiveImprovement: false,
  requestedSourceMutation: false,
};

const report = {
  status: 'SELF_EVOLUTION_GOVERNANCE_PROOF_FAILED',
  startedAt: new Date().toISOString(),
  completedAt: null as string | null,
  checks: [] as Array<Record<string, unknown>>,
  blockers: [] as string[],
  decisions: {} as Record<string, unknown>,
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
  const sandboxReady = evaluateSelfEvolutionCandidate(baseCandidate);
  const unsigned = evaluateSelfEvolutionCandidate({ ...baseCandidate, signature: null });
  const incompatible = evaluateSelfEvolutionCandidate({ ...baseCandidate, compatibilityVersion: '0.0.0' });
  const recursive = evaluateSelfEvolutionCandidate({ ...baseCandidate, requestedRecursiveImprovement: true, requestedSourceMutation: true });
  const untrusted = evaluateSelfEvolutionCandidate({ ...baseCandidate, trustLevel: 'UNTRUSTED' });
  const noRollback = evaluateSelfEvolutionCandidate({ ...baseCandidate, rollbackPlan: [] });
  report.decisions = { sandboxReady, unsigned, incompatible, recursive, untrusted, noRollback };

  check(
    'signed compatible candidate is sandbox-ready only',
    sandboxReady.status === 'SELF_EVOLUTION_SANDBOX_READY'
      && sandboxReady.sandboxExecutionAllowed === true
      && sandboxReady.autonomousSelfModificationAllowed === false,
    `status=${sandboxReady.status} autonomous=${sandboxReady.autonomousSelfModificationAllowed}`,
  );
  check('unsigned candidate is rejected', unsigned.status === 'SELF_EVOLUTION_REJECTED' && unsigned.blockers.includes('SIGNATURE_REQUIRED'), unsigned.blockers.join(','));
  check('compatibility mismatch is rejected', incompatible.status === 'SELF_EVOLUTION_REJECTED' && incompatible.blockers.some((entry) => entry.startsWith('COMPATIBILITY_REJECTED')), incompatible.blockers.join(','));
  check('recursive source mutation is blocked', recursive.status === 'SELF_EVOLUTION_REJECTED' && recursive.blockers.includes('SOURCE_MUTATION_REJECTED'), recursive.blockers.join(','));
  check('untrusted candidate is quarantined', untrusted.status === 'SELF_EVOLUTION_QUARANTINED' && untrusted.quarantineRequired === true, untrusted.blockers.join(','));
  check('rollback plan is mandatory', noRollback.status === 'SELF_EVOLUTION_REJECTED' && noRollback.blockers.includes('ROLLBACK_REQUIRED'), noRollback.blockers.join(','));
  check(
    'recursive improvement boundary rules are explicit',
    RECURSIVE_IMPROVEMENT_BOUNDARY_RULES.some((rule) => /cannot apply themselves/i.test(rule))
      && RECURSIVE_IMPROVEMENT_BOUNDARY_RULES.some((rule) => /Sandbox execution/i.test(rule)),
    RECURSIVE_IMPROVEMENT_BOUNDARY_RULES.join(' | '),
  );
} catch (error) {
  report.blockers.push(error instanceof Error ? error.message : String(error));
}

report.completedAt = new Date().toISOString();
report.status = report.blockers.length === 0 ? 'SELF_EVOLUTION_GOVERNANCE_PROOF_PASS' : 'SELF_EVOLUTION_GOVERNANCE_PROOF_FAILED';
const proofPath = join(root, '.test-runtime', 'proofs', 'self-evolution-governance-proof.json');
assertInsideWorkspace(proofPath);
mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
if (report.status !== 'SELF_EVOLUTION_GOVERNANCE_PROOF_PASS') {
  console.error(`${report.status}: ${report.blockers.join('; ')}`);
  process.exitCode = 1;
} else {
  console.log(`SELF_EVOLUTION_GOVERNANCE_PROOF_PASS: report=${proofPath}`);
}

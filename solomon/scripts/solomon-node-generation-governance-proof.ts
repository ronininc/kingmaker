#!/usr/bin/env tsx
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = process.cwd();
process.env.SOLOMON_RUNTIME_ROOT = join(root, '.test-runtime', 'node-generation-runtime');
process.env.SOLOMON_DATA_DIR = join(root, '.test-runtime', 'node-generation-runtime', 'data');
process.env.SOLOMON_SECURE_ROOT = join(root, '.test-runtime', 'node-generation-runtime', 'secure');
process.env.NODE_ENV = 'test';
rmSync(String(process.env.SOLOMON_RUNTIME_ROOT), { recursive: true, force: true });
mkdirSync(join(String(process.env.SOLOMON_DATA_DIR), 'sqlite'), { recursive: true });

function assertInsideWorkspace(targetPath: string): void {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(targetPath);
  if (!resolvedTarget.startsWith(`${resolvedRoot}\\`) && !resolvedTarget.startsWith(`${resolvedRoot}/`) && resolvedTarget !== resolvedRoot) {
    throw new Error(`Refusing to use path outside workspace: ${resolvedTarget}`);
  }
}

function writeProof(report: Record<string, unknown>): string {
  const proofPath = join(root, '.test-runtime', 'proofs', 'node-generation-governance-proof.json');
  assertInsideWorkspace(proofPath);
  mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return proofPath;
}

async function run(): Promise<void> {
  const report: Record<string, unknown> = {
    status: 'NODE_GENERATION_GOVERNANCE_PROOF_FAILED',
    startedAt: new Date().toISOString(),
    completedAt: null,
    checks: [],
    blockers: [],
  };
  function check(name: string, passed: boolean, detail: string): void {
    (report.checks as Array<Record<string, unknown>>).push({ name, status: passed ? 'PASS' : 'FAIL', detail });
    if (!passed) (report.blockers as string[]).push(`${name}: ${detail}`);
  }

  try {
    const [
      { initDb },
      { createTenant },
      { executeNodePack, installNodePack },
      {
        GOVERNED_NODE_MANIFEST_SCHEMA,
        NODE_GENERATION_BOUNDARY_RULES,
        NODE_GENERATION_COMPATIBILITY_RULES,
        NODE_GENERATION_PROOF_REQUIREMENTS,
        planGovernedNodeGeneration,
        validateGeneratedNodeManifestCandidate,
      },
    ] = await Promise.all([
      import('../server/src/storage/db.js'),
      import('../server/src/storage/tenants.js'),
      import('../server/src/runtime/node-packs.js'),
      import('../server/src/runtime/node-generation-governance.js'),
    ]);
    initDb();
    createTenant('primary', 'Primary Node Generation Proof Tenant');

    const runtimeSource = `export async function execute({ capability }) {
  return {
    summary: 'Generated governance proof node executed.',
    detail: 'Capability ' + capability + ' ran after manifest, hash, compatibility, and install governance passed.',
    dataSources: ['local_runtime'],
  };
}
`;
    const plan = planGovernedNodeGeneration({
      displayName: 'Generated Governance Proof Node',
      capability: 'governance-proof',
      runtimeSource,
    });

    check(
      'NODE_MANIFEST_SCHEMA_DEFINED_PASS',
      Array.isArray(GOVERNED_NODE_MANIFEST_SCHEMA.required)
        && GOVERNED_NODE_MANIFEST_SCHEMA.required.includes('runtimeHash')
        && GOVERNED_NODE_MANIFEST_SCHEMA.allowedExecutionKinds.includes('decision')
        && plan.manifestSchemaVersion === 'solomon-node-manifest-v1',
      `schema=${plan.manifestSchemaVersion}`,
    );
    check(
      'NODE_COMPATIBILITY_RULES_DEFINED_PASS',
      NODE_GENERATION_COMPATIBILITY_RULES.some((rule: string) => rule.includes('compatibilityVersion'))
        && plan.validation.valid === true,
      `validation=${plan.validation.status}`,
    );
    check(
      'NODE_GOVERNANCE_BOUNDARY_RULES_DEFINED_PASS',
      plan.autonomousSelfModification === false
        && NODE_GENERATION_BOUNDARY_RULES.some((rule: string) => /No autonomous self-modification/i.test(rule))
        && plan.safeInstallPath.some((step: string) => step.includes('installNodePack')),
      plan.disclosure,
    );
    check(
      'NODE_PROOF_REQUIREMENTS_DEFINED_PASS',
      NODE_GENERATION_PROOF_REQUIREMENTS.includes('post_install_execution_smoke_pass')
        && plan.proofRequirements.length >= 6,
      `requirements=${plan.proofRequirements.join(',')}`,
    );

    const badManifest = {
      ...plan.manifestTemplate,
      permissions: ['read_upload_context', 'network'],
    };
    const badValidation = validateGeneratedNodeManifestCandidate(badManifest, runtimeSource);
    check(
      'NODE_FORBIDDEN_PERMISSION_BLOCKED_PASS',
      badValidation.valid === false
        && badValidation.status === 'INSTALL_BLOCKED'
        && badValidation.blockers.some((blocker: string) => blocker.includes('FORBIDDEN_PERMISSION:network')),
      `blockers=${badValidation.blockers.join(',')}`,
    );

    const candidateDir = join(root, '.test-runtime', 'generated-node-candidate');
    assertInsideWorkspace(candidateDir);
    rmSync(candidateDir, { recursive: true, force: true });
    mkdirSync(candidateDir, { recursive: true });
    writeFileSync(join(candidateDir, 'index.mjs'), runtimeSource, 'utf8');
    writeFileSync(join(candidateDir, 'solomon-node-manifest.json'), `${JSON.stringify(plan.manifestTemplate, null, 2)}\n`, 'utf8');

    const installed = await installNodePack({
      manifestPath: join(candidateDir, 'solomon-node-manifest.json'),
      tenantId: 'primary',
      userId: 'node-generation-proof-root',
      role: 'ROOT',
    });
    const execution = await executeNodePack({
      tenantId: 'primary',
      userId: 'node-generation-proof-root',
      nodeId: plan.manifestTemplate.nodeId,
      capability: 'governance-proof',
      input: { proof: true },
      role: 'ROOT',
    });
    check(
      'NODE_SAFE_INSTALL_AND_EXECUTION_PATH_PASS',
      installed.verification.manifestValid === true
        && installed.verification.hashValid === true
        && installed.verification.compatibilityValid === true
        && execution.summary.includes('Generated governance proof node executed')
        && execution.inquiryPipeline.stages.some((stage) => stage.stage === 'GOVERNANCE_PASS'),
      `installed=${installed.node.nodeId} audit=${execution.auditHash}`,
    );

    report.plan = {
      status: plan.status,
      autonomousSelfModification: plan.autonomousSelfModification,
      manifestTemplate: plan.manifestTemplate,
      safeInstallPath: plan.safeInstallPath,
      proofRequirements: plan.proofRequirements,
    };
    report.status = (report.blockers as string[]).length === 0
      ? 'NODE_GENERATION_GOVERNANCE_PROOF_PASS'
      : 'NODE_GENERATION_GOVERNANCE_PROOF_FAILED';
  } catch (error) {
    (report.blockers as string[]).push(error instanceof Error ? error.message : String(error));
  } finally {
    report.completedAt = new Date().toISOString();
    const proofPath = writeProof(report);
    if (report.status !== 'NODE_GENERATION_GOVERNANCE_PROOF_PASS') {
      console.error(`${report.status}: ${(report.blockers as string[]).join('; ')}`);
      process.exitCode = 1;
    } else {
      console.log(`NODE_GENERATION_GOVERNANCE_PROOF_PASS: report=${proofPath}`);
    }
  }
}

void run();

#!/usr/bin/env tsx
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-runnable-proof-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

function assertInsideWorkspace(targetPath: string): void {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(targetPath);
  if (!resolvedTarget.startsWith(`${resolvedRoot}\\`) && !resolvedTarget.startsWith(`${resolvedRoot}/`) && resolvedTarget !== resolvedRoot) {
    throw new Error(`Refusing to write outside workspace: ${resolvedTarget}`);
  }
}

function writeProof(report: Record<string, unknown>): string {
  const proofPath = join(root, '.test-runtime', 'proofs', 'codegen-runnable-proof.json');
  assertInsideWorkspace(proofPath);
  mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return proofPath;
}

async function run(): Promise<void> {
  const report: Record<string, unknown> = {
    status: 'CODEGEN_RUNNABLE_PROOF_FAILED',
    startedAt: new Date().toISOString(),
    completedAt: null,
    checks: [],
    blockers: [],
  };

  function check(name: string, passed: boolean, detail: string): void {
    (report.checks as Array<Record<string, unknown>>).push({
      name,
      status: passed ? 'PASS' : 'FAIL',
      detail,
    });
    if (!passed) (report.blockers as string[]).push(`${name}: ${detail}`);
  }

  try {
    const [{ initDb }, { createTenant }, { runGovernedCodeGeneration }] = await Promise.all([
      import('../server/src/storage/db.js'),
      import('../server/src/storage/tenants.js'),
      import('../server/src/runtime/codegen-core.js'),
    ]);
    initDb();
    createTenant('primary', 'Primary Codegen Runnable Proof Tenant');

    const result = await runGovernedCodeGeneration({
      tenantId: 'primary',
      userId: 'codegen-proof',
      prompt: 'Build a complete full-stack web application called Runnable Operations with a browser UI, CRUD API, and persistent local data store.',
      projectName: 'Runnable Operations',
      promptOrigin: 'typed',
      surfaceOrigin: 'codegen',
    });

    const filePaths = result.project?.filePaths ?? [];
    const proofManifest = result.proofManifestPath && existsSync(result.proofManifestPath)
      ? JSON.parse(readFileSync(result.proofManifestPath, 'utf8')) as Record<string, unknown>
      : null;

    check(
      'CODEGEN_GENERATION_PASS',
      Boolean(
        result.project?.projectType === 'full_stack_app'
        && ['src/domain.js', 'src/store.js', 'src/app.js', 'src/server.js', 'public/index.html', 'public/app.js', 'test/domain.test.js', 'test/http.test.js']
          .every((filePath) => filePaths.includes(filePath))
        && proofManifest,
      ),
      `project=${result.project?.projectId ?? 'missing'} files=${filePaths.join(',')}`,
    );
    check(
      'CODEGEN_BUILD_PASS',
      result.outputTruth === 'TESTED'
        && result.validationChecks.every((entry) => entry.passed)
        && result.validationChecks.some((entry) => entry.name === 'full_stack_tests' && entry.passed),
      `truth=${result.outputTruth} checks=${result.validationChecks.map((entry) => `${entry.name}:${entry.passed ? 'PASS' : 'FAIL'}`).join(',')}`,
    );
    check(
      'CODEGEN_RUN_PASS',
      result.launcherProof?.launcherExecuted === true
        && result.launcherProof.launcherExecutionStatus === 'EXECUTED'
        && result.codegenStates?.includes('LAUNCH_EXECUTED') === true,
      result.launcherProof?.launcherExecutionDetail ?? 'launcher proof missing',
    );

    report.result = {
      project: result.project,
      outputTruth: result.outputTruth,
      proofManifestPath: result.proofManifestPath,
      launcherProof: result.launcherProof,
      codegenStates: result.codegenStates,
      validationPerformed: result.validationPerformed,
      validationNotPerformed: result.validationNotPerformed,
    };
    report.status = (report.blockers as string[]).length === 0
      ? 'CODEGEN_RUNNABLE_PROOF_PASS'
      : 'CODEGEN_RUNNABLE_PROOF_FAILED';
  } catch (error) {
    (report.blockers as string[]).push(error instanceof Error ? error.message : String(error));
  } finally {
    report.completedAt = new Date().toISOString();
    const proofPath = writeProof(report);
    if (report.status !== 'CODEGEN_RUNNABLE_PROOF_PASS') {
      console.error(`${report.status}: ${(report.blockers as string[]).join('; ')}`);
      process.exitCode = 1;
    } else {
      console.log(`CODEGEN_RUNNABLE_PROOF_PASS: report=${proofPath}`);
    }
  }
}

void run();

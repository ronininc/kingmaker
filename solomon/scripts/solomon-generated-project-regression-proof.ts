#!/usr/bin/env tsx
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = process.cwd();
const runtimeRoot = join(root, '.test-runtime', 'generated-project-regression-runtime');
rmSync(runtimeRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

const report = {
  status: 'GENERATED_PROJECT_REGRESSION_PROOF_FAILED',
  startedAt: new Date().toISOString(),
  completedAt: null as string | null,
  checks: [] as Array<Record<string, unknown>>,
  blockers: [] as string[],
  projects: [] as Array<Record<string, unknown>>,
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

async function main(): Promise<void> {
  try {
    const [{ initDb }, { createTenant }, { runGovernedCodeGeneration, resolveGovernedCodegenPreviewFile, listGovernedCodegenProjects }] = await Promise.all([
      import('../server/src/storage/db.js'),
      import('../server/src/storage/tenants.js'),
      import('../server/src/runtime/codegen-core.js'),
    ]);
  initDb();
  createTenant('primary', 'Primary Generated Project Proof Tenant');
  createTenant('secondary', 'Secondary Generated Project Proof Tenant');

  const staticProject = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Build a static informational website dashboard called Atlas Operations Portal. Include sections describing API, auth, migration, and UI readiness, but do not claim those production capabilities exist.',
    projectName: 'Atlas Operations Portal',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  const staticManifest = JSON.parse(readFileSync(staticProject.proofManifestPath, 'utf8')) as Record<string, any>;
  const staticHtml = readFileSync(join(staticProject.project!.rootPath, 'index.html'), 'utf8');
  check(
    'static generated project has consistent UI/API proof manifest',
    staticProject.project?.projectType === 'static_site'
      && staticProject.outputTruth === 'TESTED'
      && staticManifest.filePaths.includes('index.html')
      && staticManifest.filePaths.includes('styles.css')
      && staticManifest.filePaths.includes('script.js')
      && staticManifest.filePaths.includes('experience/walkthrough.json')
      && staticManifest.validationPerformed.some((entry: string) => entry.includes('html_shell: PASS'))
      && staticManifest.validationPerformed.some((entry: string) => entry.includes('premium_static_quality_test: PASS'))
      && staticManifest.validationPerformed.some((entry: string) => entry.includes('controlled_local_preview: PASS'))
      && /script\.js/.test(staticHtml),
    `truth=${staticProject.outputTruth} files=${staticManifest.filePaths.length}`,
  );
  check(
    'static project truthfully blocks production/backend claims',
    staticProject.validationNotPerformed.includes('production hosting/deployment test')
      && staticProject.validationNotPerformed.includes('cinematic media rendering or spatial reconstruction')
      && staticProject.summary.includes('Browser visual/accessibility QA, media rendering, spatial reconstruction, production deployment, and launcher execution were not performed.'),
    staticProject.summary,
  );
  const previewPath = resolveGovernedCodegenPreviewFile({
    tenantId: 'primary',
    userId: 'builder-a',
    projectId: staticProject.project!.projectId,
    requestedPath: 'index.html',
  });
  check(
    'preview resolution stays tenant/user scoped',
    previewPath === join(staticProject.project!.rootPath, 'index.html'),
    `preview=${previewPath}`,
  );

  const cliProject = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Create a node command line tool called Atlas Maintainer that prints a governed maintainability report.',
    promptOrigin: 'typed',
    surfaceOrigin: 'advanced_workspace',
  });
  const cliManifestBefore = JSON.parse(readFileSync(cliProject.proofManifestPath, 'utf8')) as Record<string, any>;
  check(
    'generic node CLI placeholder is detected while tests and launcher proof remain inspectable',
    cliProject.outputTruth === 'PARTIALLY_VALIDATED'
      && cliProject.validationChecks.some((entry) => entry.name === 'node_tests' && entry.passed)
      && cliProject.validationChecks.some((entry) => entry.name === 'request_not_prompt_echo' && !entry.passed)
      && cliProject.launcherProof?.launcherExecuted === true
      && cliProject.blockedReasonCodes?.includes('CODEGEN_REQUEST_IMPLEMENTATION_UNAVAILABLE')
      && cliProject.project?.filePaths.includes('test/basic.test.js'),
    `truth=${cliProject.outputTruth} launcher=${cliProject.launcherProof?.launcherExecutionStatus}`,
  );

  const upgraded = await runGovernedCodeGeneration({
    tenantId: 'primary',
    userId: 'builder-a',
    prompt: 'Update Atlas Maintainer to mention upgrade-safe generated project regression checks.',
    projectId: cliProject.project!.projectId,
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  const cliManifestAfter = JSON.parse(readFileSync(upgraded.proofManifestPath, 'utf8')) as Record<string, any>;
  check(
    'generated project upgrade remains the same project and preserves truthful partial validation',
    upgraded.requestMode === 'MODIFY'
      && upgraded.project?.projectId === cliProject.project?.projectId
      && upgraded.outputTruth === 'PARTIALLY_VALIDATED'
      && upgraded.validationChecks.some((entry) => entry.name === 'request_not_prompt_echo' && !entry.passed)
      && cliManifestBefore.contentHash !== cliManifestAfter.contentHash,
    `mode=${upgraded.requestMode} before=${cliManifestBefore.contentHash} after=${cliManifestAfter.contentHash}`,
  );

  let crossUserBlocked = false;
  try {
    await runGovernedCodeGeneration({
      tenantId: 'primary',
      userId: 'builder-b',
      prompt: 'Try to modify another user generated project.',
      projectId: cliProject.project!.projectId,
      promptOrigin: 'typed',
      surfaceOrigin: 'codegen',
    });
  } catch (error) {
    crossUserBlocked = error instanceof Error && /does not belong to user/i.test(error.message);
  }
  check('cross-user generated project modification is blocked', crossUserBlocked, `blocked=${crossUserBlocked}`);
  check(
    'project listings stay tenant/user scoped',
    listGovernedCodegenProjects('primary', 'builder-a').length >= 2
      && listGovernedCodegenProjects('primary', 'builder-b').length === 0
      && listGovernedCodegenProjects('secondary', 'builder-a').length === 0,
    'primary builder-a projects are visible; other user/tenant lists are empty',
  );

  report.projects = [
    { projectId: staticProject.project?.projectId, proofManifestPath: staticProject.proofManifestPath },
    { projectId: cliProject.project?.projectId, proofManifestPath: upgraded.proofManifestPath },
  ];
  for (const project of report.projects) {
    if (typeof project.proofManifestPath === 'string') assertInsideWorkspace(project.proofManifestPath);
    if (typeof project.proofManifestPath === 'string' && !existsSync(project.proofManifestPath)) {
      report.blockers.push(`proof manifest missing: ${project.proofManifestPath}`);
    }
  }
  } catch (error) {
    report.blockers.push(error instanceof Error ? error.message : String(error));
  }

  report.completedAt = new Date().toISOString();
  report.status = report.blockers.length === 0 ? 'GENERATED_PROJECT_REGRESSION_PROOF_PASS' : 'GENERATED_PROJECT_REGRESSION_PROOF_FAILED';
  const proofPath = join(root, '.test-runtime', 'proofs', 'generated-project-regression-proof.json');
  assertInsideWorkspace(proofPath);
  mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  if (report.status !== 'GENERATED_PROJECT_REGRESSION_PROOF_PASS') {
    console.error(`${report.status}: ${report.blockers.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log(`GENERATED_PROJECT_REGRESSION_PROOF_PASS: report=${proofPath}`);
  }
}

void main();

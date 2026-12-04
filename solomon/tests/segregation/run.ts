#!/usr/bin/env tsx
import { mkdtempSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-segregation-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON SEGREGATION VALIDATION');
  console.log('============================================================\n');

  const [{ initDb }, { createTenant }, { runGovernedCodeGeneration, listGovernedCodegenProjects }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/codegen-core.js'),
  ]);

  initDb();
  createTenant('tenant-a', 'Tenant A');
  createTenant('tenant-b', 'Tenant B');

  const project = await runGovernedCodeGeneration({
    tenantId: 'tenant-a',
    userId: 'user-a',
    prompt: 'Create a node command line tool called Tenant A Console for shift summaries.',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });

  const userAProjects = listGovernedCodegenProjects('tenant-a', 'user-a');
  const userBProjects = listGovernedCodegenProjects('tenant-a', 'user-b');
  const tenantBProjects = listGovernedCodegenProjects('tenant-b', 'user-a');
  check(
    'SEG-01 code generation artifacts stay scoped to the owning user and tenant',
    userAProjects.length === 1
      && userBProjects.length === 0
      && tenantBProjects.length === 0
      && userAProjects[0]?.projectId === project.project?.projectId,
    `userA=${userAProjects.length} userB=${userBProjects.length} tenantB=${tenantBProjects.length}`,
  );

  let otherUserBlocked = false;
  try {
    await runGovernedCodeGeneration({
      tenantId: 'tenant-a',
      userId: 'user-b',
      prompt: 'Modify the other user project.',
      projectId: project.project?.projectId,
      promptOrigin: 'typed',
      surfaceOrigin: 'advanced_workspace',
    });
  } catch (error) {
    otherUserBlocked = error instanceof Error && error.message.includes('does not belong to user');
  }
  check(
    'SEG-02 another user in the same tenant cannot modify someone else’s project artifact',
    otherUserBlocked,
    `blocked=${otherUserBlocked}`,
  );

  let otherTenantBlocked = false;
  try {
    await runGovernedCodeGeneration({
      tenantId: 'tenant-b',
      userId: 'user-a',
      prompt: 'Modify the project from the wrong tenant.',
      projectId: project.project?.projectId,
      promptOrigin: 'typed',
      surfaceOrigin: 'advanced_workspace',
    });
  } catch (error) {
    otherTenantBlocked = error instanceof Error && error.message.includes('was not found');
  }
  check(
    'SEG-03 another tenant cannot reach or modify a project outside its own storage root',
    otherTenantBlocked,
    `blocked=${otherTenantBlocked}`,
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  SEGREGATION: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});

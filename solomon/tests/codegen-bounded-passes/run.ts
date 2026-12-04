import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-bounded-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '100';
process.env.SOLOMON_CODEGEN_BOUNDED_RETRY_MS = '1000';
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_LOCAL_CODING_MODEL;

async function waitForState(
  read: () => { state: string },
  expected: string[],
  timeoutMs = 15_000,
): Promise<ReturnType<typeof read>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const current = read();
    if (expected.includes(current.state)) return current;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${expected.join(' or ')}; current=${read().state}`);
}

async function main(): Promise<void> {
  const [{ initDb }, { createTenant }, runtime, codegen] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/codegen-bounded-pass-runtime.js'),
    import('../../server/src/runtime/codegen-core.js'),
  ]);
  const noOverride = { ...process.env };
  delete noOverride.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS;
  assert.equal(codegen.modelGenerationTimeoutMs(noOverride, 8_000_000_000), 45_000);
  assert.equal(codegen.modelGenerationTimeoutMs(noOverride, 16_000_000_000), 45_000);
  assert.equal(codegen.modelGenerationTimeoutMs(noOverride, 32_000_000_000), 90_000);
  assert.equal(codegen.modelGenerationTimeoutMs({ ...noOverride, SOLOMON_CODEGEN_MODEL_TIMEOUT_MS: '777' }, 8_000_000_000), 777);
  console.log('PASS CodeGen model budget scales with host memory and preserves operator override');
  initDb();
  createTenant('bounded', 'Bounded CodeGen Tenant');

  const completedStart = runtime.startCodegenBoundedRun({
    tenantId: 'bounded',
    userId: 'builder-a',
    prompt: 'Create a cryptographically secure random number generator between 10 and 99.',
    projectName: 'Bounded Secure Random',
  });
  const completed = await waitForState(
    () => runtime.getCodegenBoundedRun('bounded', 'builder-a', completedStart.runId),
    ['COMPLETED'],
  );
  assert.equal(completed.passCount, 1, 'a passing specialist should finish in one bounded pass');
  assert.equal(completed.lastResult?.outputTruth, 'TESTED');
  assert(completed.lastResult?.validationChecks.some((check) => check.name === 'generated_execution_containment' && check.passed));
  assert.equal(completed.recentPasses.length, 1);
  console.log('PASS bounded run continues to a proved completion contract');

  const stoppable = runtime.startCodegenBoundedRun({
    tenantId: 'bounded',
    userId: 'builder-a',
    prompt: 'Create a novel Node command line program that performs an unspecified custom operation.',
    projectName: 'Stoppable Program',
  });
  runtime.stopCodegenBoundedRun('bounded', 'builder-a', stoppable.runId);
  const stopped = await waitForState(
    () => runtime.getCodegenBoundedRun('bounded', 'builder-a', stoppable.runId),
    ['STOPPED'],
  );
  assert.equal(stopped.stopRequested, true);
  assert.match(stopped.completionReason ?? '', /operator/i);
  console.log('PASS operator stop is durable and honored between passes');

  assert.throws(
    () => runtime.getCodegenBoundedRun('bounded', 'builder-b', completedStart.runId),
    /does not belong/,
  );
  assert(runtime.listCodegenBoundedRuns('bounded', 'builder-a').some((run) => run.runId === completedStart.runId));
  console.log('PASS bounded-run status and history remain tenant/user isolated and persistent');
  console.log('CODEGEN_BOUNDED_PASSES_PASS');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});

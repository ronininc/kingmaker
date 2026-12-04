import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

export function createResultsHarness(label: string) {
  const results: Result[] = [];
  return {
    results,
    start() {
      console.log('\n============================================================');
      console.log(`  ${label}`);
      console.log('============================================================\n');
    },
    check(test: string, condition: boolean, detail: string): void {
      results.push({ test, pass: condition, detail });
      console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
    },
    finish(): void {
      const failed = results.filter((result) => !result.pass).length;
      console.log('\n============================================================');
      console.log(`  ${label}: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
      console.log('============================================================\n');
      if (failed > 0) process.exit(1);
    },
  };
}

export function initMetaGovernanceTestRuntime(prefix: string): string {
  const runtimeRoot = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
  mkdirSync(join(runtimeRoot, 'secure'), { recursive: true });
  process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
  process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
  process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
  process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
  process.env.SOLOMON_MODE = 'local';
  process.env.SOLOMON_RUNTIME_EDITION = 'PAID_CORE';
  process.env.SOLOMON_UPDATE_PAYLOAD_ROOT = join(runtimeRoot, 'runtime-payload');
  mkdirSync(process.env.SOLOMON_UPDATE_PAYLOAD_ROOT, { recursive: true });
  writeFileSync(join(process.env.SOLOMON_UPDATE_PAYLOAD_ROOT, 'runtime-manifest.json'), JSON.stringify({ ok: true }, null, 2), 'utf8');
  writeFileSync(join(process.env.SOLOMON_UPDATE_PAYLOAD_ROOT, 'server.index'), 'runtime', 'utf8');
  return runtimeRoot;
}

export async function bootstrapMetaGovernanceStorage(): Promise<void> {
  const [{ initDb }, { createTenant }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
  ]);
  initDb();
  try {
    createTenant('primary', 'Primary Meta Governance Tenant');
  } catch {
    // Tenant may already exist inside a reused runtime.
  }
}

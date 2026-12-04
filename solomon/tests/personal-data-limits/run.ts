#!/usr/bin/env tsx
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-personal-data-limits-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.NODE_ENV = 'test';

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listPersonalDataRecords } = await import('../../server/src/storage/personal-data.js');
  initDb();
  createTenant('primary', 'Personal Data Limit Tenant');

  assert.deepEqual(listPersonalDataRecords('primary', undefined, Number.NaN), []);
  assert.deepEqual(listPersonalDataRecords('primary', undefined, Number.POSITIVE_INFINITY), []);
  assert.deepEqual(listPersonalDataRecords('primary', undefined, 1.9), []);
  console.log('personal data limit validation passed');
}

main().catch((error) => { console.error(error); process.exit(1); });

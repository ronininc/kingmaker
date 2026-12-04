#!/usr/bin/env tsx
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-session-history-limits-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.NODE_ENV = 'test';

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listSessionHistory } = await import('../../server/src/storage/session-history.js');
  initDb();
  createTenant('primary', 'Session History Limit Tenant');

  assert.deepEqual(listSessionHistory({ tenantId: 'primary', limit: Number.NaN }), []);
  assert.deepEqual(listSessionHistory({ tenantId: 'primary', limit: Number.POSITIVE_INFINITY }), []);
  assert.deepEqual(listSessionHistory({ tenantId: 'primary', limit: 1.9 }), []);
  console.log('session history limit validation passed');
}

main().catch((error) => { console.error(error); process.exit(1); });

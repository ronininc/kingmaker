#!/usr/bin/env tsx
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-memory-limits-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listGovernedMemory, recordGovernedMemory, retrieveRelevantMemories } = await import('../../server/src/storage/memory.js');

  initDb();
  createTenant('primary', 'Memory Limit Tenant');
  recordGovernedMemory({
    tenantId: 'primary', userId: 'tester', type: 'session_memory',
    content: { note: 'bounded memory lookup' }, source: 'memory_limit_test',
  });

  assert.equal(listGovernedMemory({ tenantId: 'primary', limit: Number.NaN }).length, 1);
  assert.equal(listGovernedMemory({ tenantId: 'primary', limit: Number.POSITIVE_INFINITY }).length, 1);
  assert.equal(retrieveRelevantMemories({ tenantId: 'primary', query: 'bounded memory', limit: Number.NaN }).length, 1);

  console.log('governed memory limit validation passed');
}

main().catch((error) => { console.error(error); process.exit(1); });

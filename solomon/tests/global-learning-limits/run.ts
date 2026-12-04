#!/usr/bin/env tsx
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-global-learning-limits-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.NODE_ENV = 'test';

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { listGlobalLearningRecords, listRuntimeMetrics } = await import('../../server/src/storage/global-learning.js');
  initDb();
  assert.deepEqual(listGlobalLearningRecords(Number.NaN), []);
  assert.deepEqual(listGlobalLearningRecords(Number.POSITIVE_INFINITY), []);
  assert.deepEqual(listRuntimeMetrics(1.9), []);
  console.log('global learning limit validation passed');
}

main().catch((error) => { console.error(error); process.exit(1); });

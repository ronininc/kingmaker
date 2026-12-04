#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { mkdirSync, mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-browser-boundary-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.PLAYWRIGHT_BROWSERS_PATH = join(runtimeRoot, 'managed-browser-not-installed');
process.env.NODE_ENV = 'test';

async function post(baseUrl: string, body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}/api/browser-runtime/observe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function main(): Promise<void> {
  const [
    { initDb },
    { createTenant },
    { browserRuntimeRouter },
    { getLedgerRecord },
  ] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/routes/browser-runtime.js'),
    import('../../server/src/storage/ledger.js'),
  ]);
  initDb();
  createTenant('primary', 'Primary Tenant');

  const app = express();
  app.use(express.json());
  app.use('/api/browser-runtime', browserRuntimeRouter);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const switched = await post(baseUrl, {
      url: 'https://example.com',
      tenantId: 'local',
      approved: true,
      operatorApproved: true,
    });
    assert.equal(switched.status, 403, 'guest caller must not select an arbitrary tenant');
    assert.equal(switched.body.error, 'TENANT_ACCESS_DENIED');

    const observed = await post(baseUrl, {
      url: 'https://example.com/report?access_token=secret-must-not-enter-ledger#private-fragment',
      approved: true,
      operatorApproved: true,
    });
    assert.equal(observed.status, 409, 'missing managed browser is a truthful configuration hold');
    assert.equal(observed.body.state, 'CONFIG_HOLD');
    assert.equal(observed.body.auditReceipt.tenantId, 'primary');
    assert.equal(observed.body.auditReceipt.userId, 'local-device-guest');
    assert.equal(observed.body.auditReceipt.action, 'browser.observe');
    const record = getLedgerRecord(observed.body.auditReceipt.ledgerRecordId, 'primary');
    assert.ok(record, 'browser observation attempt must have a tenant-scoped ledger record');
    assert.equal(record?.userId, 'local-device-guest');
    assert.equal(record?.hash, observed.body.auditReceipt.ledgerHash);
    assert.equal(JSON.parse(record?.requestPayload ?? '{}').action, 'browser.observe');
    assert.equal(record?.requestPayload.includes('secret-must-not-enter-ledger'), false, 'audit request must not persist URL query secrets');
    assert.equal(record?.requestPayload.includes('private-fragment'), false, 'audit request must not persist URL fragments');
    assert.equal(record?.responsePayload.includes('secret-must-not-enter-ledger'), false, 'audit response must not persist URL query secrets');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }

  console.log('browser runtime boundary PASS (guest binding + tenant audit receipt)');
}

main().catch((error) => { console.error(error); process.exit(1); });

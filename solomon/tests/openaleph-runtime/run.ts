#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createOpenAlephTitanAdapter, inspectOpenAleph, searchOpenAleph } from '../../server/src/runtime/openaleph-runtime.js';

async function main(): Promise<void> {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url?.startsWith('/api/2/metadata')) return res.end(JSON.stringify({ system: { version: 'test-openaleph' } }));
    if (req.url?.startsWith('/api/2/healthz')) return res.end(JSON.stringify({ status: 'ok' }));
    if (req.url?.startsWith('/api/2/search')) return res.end(JSON.stringify({ results: [{ id: 'entity-1', schema: 'Company' }] }));
    res.statusCode = 404; res.end('{}');
  }).listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  try {
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const config = { baseUrl: `http://127.0.0.1:${address.port}`, healthApiKey: 'proof', timeoutMs: 1000 };
    const status = await inspectOpenAleph(config);
    assert.equal(status.healthy, true);
    assert.ok(status.capabilities.includes('entity-resolution'));
    assert.equal(((await searchOpenAleph('company', config)).results as unknown[]).length, 1);
    const adapter = await createOpenAlephTitanAdapter(config);
    assert.equal(adapter.status().available, true);
    assert.equal(adapter.status().member, 'OPENALEPH');
    console.log('OPENALEPH_RUNTIME PASS · health, search, capability inventory, and Titan-consumer adapter proven');
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
}
main().catch((error) => { console.error(error); process.exit(1); });

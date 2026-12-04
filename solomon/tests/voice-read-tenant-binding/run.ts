#!/usr/bin/env tsx
// VOICE READ-ROUTE TENANT BINDING.
//
// Diagnosed LIVE on 2026-08-24: the UI polls the voice GET read routes (diagnostics/status/sessions)
// WITHOUT a tenantId. Those routes called requireTenantIdFromRequest({includeQuery:true}), which throws
// TENANT_ACCESS_DENIED when no tenantId is present — surfacing in Express as a 500 and showing in the UI
// as "voice needs attention".
//
// FIX: GET read routes bind the local owner to the guest tenant 'primary' via
// requireBoundTenantIdFromRequest, wrapped so a mismatched ?tenantId still returns 403. POST/mutation
// routes stay strict. This test reproduces the poll cleanly: no tenantId → 200; ?tenantId=rival → 403.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-voice-read-tenant-'));
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');

async function main(): Promise<void> {
  const [{ default: express }, { voiceRuntimeRouter }, tenantStorage, dbStorage] = await Promise.all([
    import('../../server/node_modules/express/index.js'),
    import('../../server/src/routes/voice-runtime.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/db.js'),
  ]);
  const { createTenant } = tenantStorage;
  const { initDb } = dbStorage;
  initDb();
  // The canonical local tenant ('primary') and a DIFFERENT tenant the guest must never be able to read.
  createTenant('primary', 'Local Operator');
  createTenant('rival', 'Rival Tenant');

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/voice-runtime', voiceRuntimeRouter);

  const server = app.listen(0);
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  // Every GET read route the UI polls. Each is checked for the no-tenant 200 and the mismatch 403.
  const readRoutes = [
    '/api/voice-runtime/proofs/diagnostics',
    '/api/voice-runtime/proofs',
    '/api/voice-runtime/sessions',
    '/api/voice-runtime/sessions/some-session',
    '/api/voice-runtime/sessions/some-session/events',
    '/api/voice-runtime/sessions/some-session/latest-evidence',
  ];

  let passed = 0;

  // (iii-a) NO tenantId — the UI's actual poll. Must be 200, resolved to the guest 'primary' tenant.
  for (const route of readRoutes) {
    const res = await fetch(`${baseUrl}${route}`);
    assert.equal(res.status, 200, `GET ${route} with no tenantId must be 200, got ${res.status}`);
    const body = await res.json();
    assert.equal(body.ok, true, `GET ${route} must return ok:true`);
  }
  console.log(`PASS (iii-a) all ${readRoutes.length} voice GET read routes return 200 (not 500) when polled with no tenantId`);
  passed += 1;

  // (iii-b) A mismatched ?tenantId must still be refused — you cannot read another tenant's runtime.
  for (const route of readRoutes) {
    const res = await fetch(`${baseUrl}${route}?tenantId=rival`);
    assert.equal(res.status, 403, `GET ${route}?tenantId=rival must be 403, got ${res.status}`);
    const body = await res.json();
    assert.equal(body.error, 'TENANT_ACCESS_DENIED', `GET ${route} mismatch must report TENANT_ACCESS_DENIED`);
  }
  console.log(`PASS (iii-b) all ${readRoutes.length} voice GET read routes return 403 for a mismatched ?tenantId=rival`);
  passed += 1;

  // (iii-c) The matching guest tenant is accepted (200) — the bound tenant is readable by name.
  const matched = await fetch(`${baseUrl}/api/voice-runtime/sessions?tenantId=primary`);
  assert.equal(matched.status, 200, 'GET /sessions?tenantId=primary (matching bound tenant) must be 200');
  console.log('PASS (iii-c) the matching guest tenant (?tenantId=primary) is accepted with 200');
  passed += 1;

  // (iii-d) POST/mutation routes stay STRICT — a malformed proof with no tenant is still rejected, and a
  // valid one under the in-body tenant persists. (The read-route relaxation must not leak into writes.)
  const strictNoTenant = await fetch(`${baseUrl}/api/voice-runtime/events`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: 's1', event: 'x' }),
  });
  assert.ok(strictNoTenant.status >= 400, `POST /events with no tenant must NOT be 200 (strict), got ${strictNoTenant.status}`);
  const strictWithTenant = await fetch(`${baseUrl}/api/voice-runtime/events`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: 'primary', session_id: 's1', event: 'VOICE_TEST' }),
  });
  assert.equal(strictWithTenant.status, 200, 'POST /events with an in-body tenant must persist (200)');
  console.log('PASS (iii-d) POST/mutation routes stay strict — no tenant rejected, in-body tenant accepted');
  passed += 1;

  server.close();
  console.log(`\nvoice-read-tenant-binding ${passed}/4`);
  if (passed !== 4) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });

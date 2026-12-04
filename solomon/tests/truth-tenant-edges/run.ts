#!/usr/bin/env tsx
// TRUTH TENANT EDGES (#127) — grounded-response, grounded-proposal, mission-action-ledger routes.
//
// Before: each of these routes resolved the tenant with a bespoke string fallback
//   grounded-response.ts:98   req.body.tenantId ? slice : 'primary'
//   grounded-proposal.ts       x-tenant-id ?? query ?? body ?? LOCAL_PRIMARY_TENANT
//   mission-action-ledger.ts   x-tenant-id ?? query ?? body ?? LOCAL_PRIMARY_TENANT
// so a request naming ANY foreign/unknown tenant was silently HONORED (a cross-tenant read/record/style
// under a tenant the caller has no authority over) — the #127 tenant edge.
//
// After: all three routes resolve through the hardened bound resolver requireBoundTenantIdFromRequest
// (guest 'primary' for the local owner) + sendTenantAccessDenied, matching conversation.ts:86 and the
// voice-runtime routes. A foreign/unknown tenant is now DENIED (403 TENANT_ACCESS_DENIED), never
// silently defaulted to primary. The local owner's own no-tenant call still resolves to guest 'primary'
// (200), and an explicit ?tenantId=primary / body primary still matches (200) — so legitimate local use
// is preserved; only the cross-tenant leak is closed.
//
// This test fails on origin/main (foreign tenant returns 200 / 201, silently honored) and passes after.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-truth-tenant-edges-'));
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');

async function main(): Promise<void> {
  const [
    { default: express },
    { groundedResponseRouter },
    { groundedProposalRouter },
    { missionActionLedgerRouter },
    tenantStorage,
    dbStorage,
  ] = await Promise.all([
    import('../../server/node_modules/express/index.js'),
    import('../../server/src/routes/grounded-response.js'),
    import('../../server/src/routes/grounded-proposal.js'),
    import('../../server/src/routes/mission-action-ledger.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/db.js'),
  ]);
  const { createTenant } = tenantStorage as { createTenant: (id: string, name: string) => unknown };
  const { initDb } = dbStorage as { initDb: () => void };
  initDb();
  // The canonical local tenant ('primary') and a DIFFERENT existing tenant the local owner must never be
  // able to touch by naming it. 'ghost' is never created — an unknown tenant must also be denied.
  createTenant('primary', 'LOCAL_OPERATOR');
  createTenant('rival', 'Rival Tenant');

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/grounded-response', groundedResponseRouter);
  app.use('/api/grounded-proposal', groundedProposalRouter);
  app.use('/api/mission-action-ledger', missionActionLedgerRouter);

  const server = app.listen(0);
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  let passed = 0;

  // ---- (a) grounded-response /styled-text -------------------------------------------------------
  // Foreign tenant in body → 403 (denied BEFORE styling), not silently styled under 'rival'.
  {
    const denied = await postJson('/api/grounded-response/styled-text', { text: 'hello', tenantId: 'rival' });
    assert.equal(denied.status, 403, `styled-text foreign tenant must be 403, got ${denied.status}`);
    assert.equal((await denied.json()).error, 'TENANT_ACCESS_DENIED', 'styled-text foreign must report TENANT_ACCESS_DENIED');
    // Unknown (never-created) tenant → also 403.
    const ghost = await postJson('/api/grounded-response/styled-text', { text: 'hello', tenantId: 'ghost' });
    assert.equal(ghost.status, 403, `styled-text unknown tenant must be 403, got ${ghost.status}`);
    // Local owner, no tenant → 200 (resolves to guest 'primary'); explicit primary → 200.
    const guest = await postJson('/api/grounded-response/styled-text', { text: 'hello' });
    assert.equal(guest.status, 200, `styled-text no-tenant (guest primary) must be 200, got ${guest.status}`);
    assert.equal((await guest.json()).ok, true, 'styled-text guest must be ok:true');
    const matched = await postJson('/api/grounded-response/styled-text', { text: 'hello', tenantId: 'primary' });
    assert.equal(matched.status, 200, `styled-text tenantId=primary must be 200, got ${matched.status}`);
    console.log('PASS (a) grounded-response /styled-text: foreign & unknown tenant 403; no-tenant & primary 200');
    passed += 1;
  }

  // ---- (b) grounded-proposal /propose -----------------------------------------------------------
  // Foreign tenant → 403 BEFORE any model call. (An unknown proposal kind under the guest tenant still
  // reaches the 400 kind-check — proving tenant resolution passed without touching the local model.)
  {
    const denied = await postJson('/api/grounded-proposal/propose', { kind: 'evidence_query', prompt: 'x', tenantId: 'rival' });
    assert.equal(denied.status, 403, `propose foreign tenant must be 403, got ${denied.status}`);
    assert.equal((await denied.json()).error, 'TENANT_ACCESS_DENIED', 'propose foreign must report TENANT_ACCESS_DENIED');
    const deniedHeader = await postJson('/api/grounded-proposal/propose', { kind: 'evidence_query', prompt: 'x' }, { 'x-tenant-id': 'rival' });
    assert.equal(deniedHeader.status, 403, `propose foreign x-tenant-id header must be 403, got ${deniedHeader.status}`);
    // No tenant + unknown kind → 400 (not 403): tenant resolved to guest 'primary', kind-check rejects.
    const guest = await postJson('/api/grounded-proposal/propose', { kind: '__nope__', prompt: 'x' });
    assert.equal(guest.status, 400, `propose no-tenant unknown-kind must be 400 (tenant passed), got ${guest.status}`);
    assert.notEqual((await guest.json()).error, 'TENANT_ACCESS_DENIED', 'propose no-tenant must NOT be tenant-denied');
    console.log('PASS (b) grounded-proposal /propose: foreign tenant (body & header) 403; no-tenant passes tenant gate');
    passed += 1;
  }

  // ---- (c) mission-action-ledger read + record --------------------------------------------------
  // GET foreign → 403; GET no-tenant → 200 (guest primary). POST foreign → 403 (no record); POST
  // no-tenant with a valid kind → 201 recorded under guest 'primary'.
  {
    const getForeign = await fetch(`${baseUrl}/api/mission-action-ledger/actions?tenantId=rival`);
    assert.equal(getForeign.status, 403, `GET /actions?tenantId=rival must be 403, got ${getForeign.status}`);
    assert.equal((await getForeign.json()).error, 'TENANT_ACCESS_DENIED', 'GET foreign must report TENANT_ACCESS_DENIED');
    const getGuest = await fetch(`${baseUrl}/api/mission-action-ledger/actions`);
    assert.equal(getGuest.status, 200, `GET /actions no-tenant (guest primary) must be 200, got ${getGuest.status}`);
    const summaryForeign = await fetch(`${baseUrl}/api/mission-action-ledger/summary?tenantId=ghost`);
    assert.equal(summaryForeign.status, 403, `GET /summary?tenantId=ghost must be 403, got ${summaryForeign.status}`);

    const postForeign = await postJson('/api/mission-action-ledger/actions', { kind: 'deploy', naturalLanguageRequest: 'ship', tenantId: 'rival' });
    assert.equal(postForeign.status, 403, `POST /actions foreign tenant must be 403, got ${postForeign.status}`);
    const postGuest = await postJson('/api/mission-action-ledger/actions', { kind: 'deploy', naturalLanguageRequest: 'ship' });
    assert.equal(postGuest.status, 201, `POST /actions no-tenant (guest primary) must record 201, got ${postGuest.status}`);
    assert.equal((await postGuest.json()).ok, true, 'POST /actions guest must be ok:true');
    console.log('PASS (c) mission-action-ledger: foreign GET/POST 403 (no cross-tenant read/record); no-tenant 200/201');
    passed += 1;
  }

  server.close();
  console.log(`\ntruth-tenant-edges ${passed}/3`);
  if (passed !== 3) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((error) => { console.error(error); process.exit(1); });

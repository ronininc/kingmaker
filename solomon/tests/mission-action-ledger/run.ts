import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
process.env.NODE_ENV = 'test';
process.env.SOLOMON_MISSION_ACTION_LEDGER_STORE = '.test-runtime/mission-action-ledger-test-store.json';
process.env.SOLOMON_DATA_DIR = process.env.SOLOMON_DATA_DIR ?? '.test-runtime/mission-action-ledger-db';
import { missionActionLedgerRouter } from '../../server/src/routes/mission-action-ledger.js';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
// The ledger routes bind to the local owner 'primary' (requireBoundTenantIdFromRequest), which
// verifies the bound tenant exists — so seed it for this bare-router harness.
initDb();
try { createTenant('primary', 'Local Owner'); } catch { /* already exists */ }
const app = express(); app.use('/api/mission-action-ledger', express.json(), missionActionLedgerRouter);
const server = app.listen(0); const base = `http://127.0.0.1:${(server.address() as any).port}/api/mission-action-ledger`;
// #127: the ledger routes bind to the local owner via requireBoundTenantIdFromRequest — a request
// cannot switch tenants with a header, so the owner path sends NO x-tenant-id (binds to the guest
// owner). A foreign header is refused (asserted below).
async function get(path: string) { const res = await fetch(`${base}${path}`); assert.equal(res.status, 200); return res.json() as Promise<any>; }
async function post(path: string, body: any, expect = 201) { const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); assert.equal(res.status, expect); return res.json() as Promise<any>; }
async function main() {
  // Start from a clean store so exact-count assertions are deterministic across
  // repeated runs (e.g. inside the deployment gate).
  await post('/test/reset', {}, 200);
  // Contract is truthful and fail-closed.
  const contract = (await get('/contract')).data;
  assert.equal(contract.recordingIsNotExecution, true);
  assert.equal(contract.noAutoExecution, true);
  assert.equal(contract.operatorConfirmationRequiredForExecution, true);
  assert.equal(contract.auditRequired, true);
  assert.equal(contract.noRawSecrets, true);

  // A PROPOSED action records cleanly and never carries a raw secret.
  const proposed = (await post('/actions', { kind: 'connector-send', adapterId: 'gmail', naturalLanguageRequest: 'send owner a status email', state: 'PROPOSED', result: 'EXECUTED_OK', secretReference: 'env:TEST_GMAIL_TOKEN' })).data.action;
  assert.equal(proposed.state, 'PROPOSED');
  assert.equal(proposed.secretStored, false);
  assert.equal(proposed.secretReference, 'env:TEST_GMAIL_TOKEN');
  assert.equal(proposed.result, null);
  assert.equal(proposed.auditRequired, true);
  assert.equal(proposed.noAutoExecution, true);

  // Fail closed: EXECUTED without operator confirmation downgrades to PROPOSED.
  const sneaky = (await post('/actions', { kind: 'terminal-command', naturalLanguageRequest: 'rm workspace', state: 'EXECUTED', operatorConfirmed: false, result: 'EXECUTED_OK' })).data.action;
  assert.equal(sneaky.state, 'PROPOSED');
  assert.equal(sneaky.result, null);
  assert.match(sneaky.reason, /fails closed/);

  // A confirmed executed action is allowed and audited.
  const executed = (await post('/actions', { kind: 'os-operate', naturalLanguageRequest: 'open workspace folder', state: 'EXECUTED', operatorConfirmed: true, result: 'EXECUTED_OK' })).data.action;
  assert.equal(executed.state, 'EXECUTED');
  assert.equal(executed.operatorConfirmed, true);
  assert.equal(executed.result, 'EXECUTED_OK');

  // Unknown kinds are rejected — no arbitrary action lands in the ledger.
  const bad = await post('/actions', { kind: 'wire-funds', naturalLanguageRequest: 'move money', state: 'EXECUTED', operatorConfirmed: true }, 400);
  assert.equal(bad.ok, false); assert.equal(bad.error, 'MISSION_ACTION_KIND_REQUIRED');

  // #127 tenant binding: the route binds to the local owner (primary); a request that tries to
  // switch tenants via a foreign x-tenant-id is REFUSED (403) — a strictly stronger guarantee
  // than the old honor-but-isolate behavior, which let a foreign tenant reach the store at all.
  const foreign = await fetch(`${base}/actions`, { headers: { 'x-tenant-id': 'tenant-b' } });
  assert.equal(foreign.status, 403);

  // Summary is truthful.
  const list = (await get('/actions')).data;
  assert.ok(list.actions.length >= 3);
  assert.equal(list.summary.noAutoExecution, true);
  assert.equal(list.summary.executed, 1);
  assert.equal(list.summary.auditComplete, true);
  console.log('mission action ledger runtime test passed');
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => server.close());

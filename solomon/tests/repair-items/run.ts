import assert from 'node:assert/strict';
import express from '../../server/node_modules/express/index.js';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage, upsertRepairItem, getRepairItem, type RepairItemRecord } from '../../server/src/storage/evidence-runtime.js';
import { repairItemsRouter } from '../../server/src/routes/repair-items.js';
import { createTenant } from '../../server/src/storage/tenants.js';

process.env.NODE_ENV = 'test';

const tenantId = 'primary';
// The routes resolve the tenant through requireTenantIdFromRequest, which fails closed on an unknown
// tenant, so the tenant row has to exist before any request is made. createTenant is INSERT OR IGNORE.
initDb(); initCommandRuntimeStorage(); createTenant(tenantId, 'Primary');

const app = express();
app.use('/api/repair-items', express.json(), repairItemsRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as any).port}/api/repair-items`;

async function send(method: string, path: string, body?: any) {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-tenant-id': tenantId }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
}

function seed(id: string, overrides: Partial<RepairItemRecord> = {}): RepairItemRecord {
  const stamp = new Date().toISOString();
  const item: RepairItemRecord = { repair_item_id: id, tenant_id: tenantId, problem_statement: 'seeded repair item', root_cause: ['seed'], affected_components: ['runtime workflow'], blockers: [], repair_sequence: ['step'], validation_steps: ['verify'], success_criteria: ['no silent failure'], rollback_plan: ['revert'], risk_level: 'medium', owner: 'operator', status: 'proposed', evidence_packet_id: null, capacity_decision_id: null, validation_notes: null, created_at: stamp, updated_at: stamp, ...overrides };
  upsertRepairItem(item);
  return item;
}

async function main() {
  // ── /complete fails closed without validation notes ──
  seed('repair_guard_complete');
  const noNotes = await send('POST', '/repair_guard_complete/complete', {});
  assert.equal(noNotes.status, 400);
  assert.equal(noNotes.body.ok, false);
  assert.equal(getRepairItem(tenantId, 'repair_guard_complete')?.status, 'proposed');

  // ── /complete succeeds once notes are supplied ──
  const withNotes = await send('POST', '/repair_guard_complete/complete', { validation_notes: 'validated against the regression case' });
  assert.equal(withNotes.status, 200);
  assert.equal(withNotes.body.data.status, 'completed');
  assert.equal(getRepairItem(tenantId, 'repair_guard_complete')?.status, 'completed');

  // ── PATCH cannot bypass the completion guard ──
  // Without this refusal, `{ status: 'completed' }` is spread straight onto the record and persisted,
  // marking the item complete with no validation notes at all.
  seed('repair_patch_bypass');
  const bypass = await send('PATCH', '/repair_patch_bypass', { status: 'completed' });
  assert.equal(bypass.status, 400);
  assert.equal(bypass.body.ok, false);
  assert.equal(bypass.body.data, undefined);
  assert.equal(getRepairItem(tenantId, 'repair_patch_bypass')?.status, 'proposed');

  // ── Supplying notes in the same PATCH does not buy the transition either ──
  const bypassWithNotes = await send('PATCH', '/repair_patch_bypass', { status: 'completed', validation_notes: 'looks fine to me' });
  assert.equal(bypassWithNotes.status, 400);
  assert.equal(getRepairItem(tenantId, 'repair_patch_bypass')?.status, 'proposed');

  // ── Every other status is refused too, not just 'completed' ──
  for (const status of ['validating', 'approved', 'in_progress', 'failed', 'deferred', 'blocked', 'not_a_real_status']) {
    const attempt = await send('PATCH', '/repair_patch_bypass', { status });
    assert.equal(attempt.status, 400, `PATCH should refuse status "${status}"`);
    assert.equal(getRepairItem(tenantId, 'repair_patch_bypass')?.status, 'proposed');
  }

  // ── Legitimate content edits still work ──
  const edit = await send('PATCH', '/repair_patch_bypass', { owner: 'ops-lead', risk_level: 'low', validation_notes: 'owner reassigned' });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.data.owner, 'ops-lead');
  assert.equal(edit.body.data.risk_level, 'low');
  assert.equal(edit.body.data.status, 'proposed');
  assert.equal(getRepairItem(tenantId, 'repair_patch_bypass')?.owner, 'ops-lead');

  // ── An unchanged status echo is accepted so a fetched record can be round-tripped ──
  const echo = await send('PATCH', '/repair_patch_bypass', { status: 'proposed', owner: 'ops-lead-2' });
  assert.equal(echo.status, 200);
  assert.equal(echo.body.data.status, 'proposed');
  assert.equal(echo.body.data.owner, 'ops-lead-2');

  // ── created_at is not rewritable through PATCH, so the audit timeline cannot be falsified ──
  const seeded = seed('repair_patch_created_at');
  const forged = await send('PATCH', '/repair_patch_created_at', { created_at: '1999-01-01T00:00:00.000Z' });
  assert.equal(forged.status, 200);
  assert.equal(forged.body.data.created_at, seeded.created_at);
  assert.equal(getRepairItem(tenantId, 'repair_patch_created_at')?.created_at, seeded.created_at);

  // ── The guarded /validate route still drives its own transition ──
  const validated = await send('POST', '/repair_patch_created_at/validate', { validation_notes: 'under validation' });
  assert.equal(validated.status, 200);
  assert.equal(validated.body.data.status, 'validating');

  // ── Unknown ids fail closed on every mutating route ──
  assert.equal((await send('PATCH', '/repair_missing', { owner: 'x' })).status, 404);
  assert.equal((await send('POST', '/repair_missing/complete', { validation_notes: 'x' })).status, 404);

  console.log('repair items state transition guard test passed');
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => server.close());

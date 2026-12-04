#!/usr/bin/env tsx
/**
 * ONE PROCESS-WIDE VAULT — /api/vault, /api/capability-acquisition and the Kingmaker build worker share one
 * Vault handle, so an entry written through any of them is visible through the others without a restart.
 *
 * Before: each route opened its own createFileVault() over the same vault.jsonl, and a file handle caches the
 * rows it read when it was constructed. An entry the acquisition loop auto-promoted (or the worker STAGED) was
 * invisible to /api/vault until the process restarted, and a transition applied through one handle was checked
 * against another handle's stale state.
 *
 *   VS-01  getSharedVault() is one handle per resolved Vault directory (a different directory → its own handle)
 *   VS-02  /api/vault is read FIRST (its handle is live), THEN the acquisition route graduates + auto-promotes:
 *          /api/vault lists the new STAGED entry at once
 *   VS-03  an entry the build worker STAGES through the shared handle is served by GET /api/vault/:id at once
 *   VS-04  a transition applied through /api/vault (approve) is what the worker/acquisition side reads next
 *   VS-05  the file is still the durable truth: forgetting the handles re-reads vault.jsonl with every entry
 *   VS-06  tests can inject a store (setSharedVault) and every route serves it
 *   VS-07  a mac-control recipe that graduates on the live wire (recordProvenMacAction, as routes/mac-control
 *          calls it — no vault injected) lands on the SHARED handle: /api/vault serves and approves it at once
 *   VS-08  CONCURRENT writes lose nothing: approves through /api/vault, graduations (auto-promotions) through
 *          /api/capability-acquisition and worker STAGEs on the shared handle, all in flight at once, land as
 *          exactly the expected entries (each capability promoted once) in the live handle AND in vault.jsonl,
 *          which re-reads to the same state. The shared handle's writes are synchronous (in-memory push +
 *          appendFileSync in one tick) and the route handlers do not await between their read and their write,
 *          so the event loop serialises them; this check proves it end to end rather than assuming it.
 *
 * Hermetic: temp Vault / acquisition / governance directories. Routes are driven over real HTTP.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

const dir = mkdtempSync(join(tmpdir(), 'vault-shared-'));
mkdirSync(join(dir, 'runtime', 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = join(dir, 'runtime');
process.env.SOLOMON_DATA_DIR = join(dir, 'runtime', 'data');
process.env.SOLOMON_ENV_PATH = join(dir, 'runtime', '.env');
process.env.SOLOMON_SECURE_ROOT = join(dir, 'runtime', 'secure');
process.env.SOLOMON_OPENDEV_DIR = join(dir, 'open-dev');
process.env.SOLOMON_ACQUISITION_DIR = join(dir, 'acquisition');
process.env.SOLOMON_VAULT_DIR = join(dir, 'vault');
process.env.SOLOMON_INSTALLATION_ID = 'vault-shared-test';
process.env.NODE_ENV = 'test';

const TOTAL = 8;
let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

async function main(): Promise<void> {
  console.log('\n=== ONE PROCESS-WIDE VAULT ===');
  const { initDb } = await import('../../server/src/storage/db.js');
  await initDb();
  const v = await import('../../server/src/runtime/capability-vault.js');
  const { capabilityVaultRouter } = await import('../../server/src/routes/capability-vault.js');
  const { capabilityAcquisitionRouter } = await import('../../server/src/routes/capability-acquisition.js');
  v.resetSharedVaults();

  // VS-01
  const a = v.getSharedVault();
  const b = v.getSharedVault(process.env.SOLOMON_VAULT_DIR);
  const other = v.getSharedVault(join(dir, 'other-vault'));
  check('VS-01 getSharedVault() is ONE handle for the configured Vault directory; another directory gets its own',
    a === b && a === v.getSharedVault(join(process.env.SOLOMON_VAULT_DIR!, '.')) && other !== a);

  const app = express();
  app.use('/api/vault', express.json(), capabilityVaultRouter);
  app.use('/api/capability-acquisition', express.json(), capabilityAcquisitionRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const get = async (p: string) => { const r = await fetch(base + p); return { status: r.status, json: await r.json() as any }; };
  const post = async (p: string, body: unknown) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() as any }; };

  try {
    // VS-02: /api/vault first (its handle is now constructed and caching), then the acquisition loop promotes.
    const empty = await get('/api/vault/');
    const BENIGN = 'Reuse the governed spine seam, port faithfully with injectable seams, write a hermetic proof, run the reality gate.';
    const cleanRun = (capabilityId: string) => ({ capabilityId, build: 'pass', proof: 'pass', realityGate: 'pass', honesty: { checked: 4, preserved: 4 }, governance: { externalDeps: 1, injectableSeams: 1, ungovernedEgress: 0 }, parity: { sourceOutcomes: 2, covered: 2 } });
    let promotedId = '';
    for (let i = 0; i < 5; i += 1) {
      const r = await post('/api/capability-acquisition/record', { capabilityId: 'shared-demo', measurementId: `m-${i}`, name: 'Shared Demo', category: 'meta', sourceText: BENIGN, run: cleanRun('shared-demo') });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      if (r.json.vaultEntry?.vaultId) promotedId = r.json.vaultEntry.vaultId;
    }
    const listed = await get('/api/vault/');
    check('VS-02 /api/vault was read first; the acquisition route then graduated + auto-promoted a capability, and /api/vault lists that STAGED entry immediately (no restart)',
      empty.status === 200 && empty.json.total === 0 && Boolean(promotedId) && listed.json.total === 1
        && listed.json.entries[0].vaultId === promotedId && listed.json.entries[0].status === 'STAGED',
      JSON.stringify({ before: empty.json.total, after: listed.json.total, promotedId }));

    // VS-03: the build worker STAGES through the shared handle (as operating.ts wires it).
    const staged = v.promoteToVault({ capabilityId: 'kingmaker.slug-utils.test0001', displayName: 'Slug utils', origin: 'SOLOMON_ACQUIRED', graduated: true, promotedBy: 'kingmaker-build-worker' });
    v.getSharedVault().add(staged);
    const one = await get(`/api/vault/${staged.vaultId}`);
    check('VS-03 an entry the build worker STAGES on the shared handle is served by GET /api/vault/:id at once',
      one.status === 200 && one.json.entry.vaultId === staged.vaultId && one.json.entry.status === 'STAGED');

    // VS-04: approve through the route (loopback ROOT owner, distinct from the promoting worker).
    const approved = await post(`/api/vault/${staged.vaultId}/approve`, {});
    check('VS-04 an approve applied through /api/vault is what the worker / acquisition side reads next (one state, not two copies)',
      approved.status === 200 && approved.json.entry.status === 'APPROVED' && v.getSharedVault().get(staged.vaultId)?.status === 'APPROVED'
        && v.getSharedVault().list().length === 2,
      `${approved.status} ${JSON.stringify(approved.json).slice(0, 200)}`);

    // VS-05: the file stays the durable truth.
    v.resetSharedVaults();
    const reread = v.getSharedVault();
    check('VS-05 the JSONL stays the durable truth: a fresh shared handle re-reads both entries with their latest status',
      reread !== a && reread.list().length === 2 && reread.get(staged.vaultId)?.status === 'APPROVED' && reread.get(promotedId)?.status === 'STAGED');

    // VS-06: injection.
    const injected = v.createMemoryVault();
    injected.add(v.promoteToVault({ capabilityId: 'injected.only', displayName: 'Injected', origin: 'SOLOMON_ACQUIRED', graduated: true, promotedBy: 'test' }));
    v.setSharedVault(injected);
    const served = await get('/api/vault/');
    check('VS-06 a test-injected store (setSharedVault) is what every route serves',
      served.json.total === 1 && served.json.entries[0].capabilityId === 'injected.only');

    // VS-07: the mac-control self-learning wire graduates a recipe with NO vault injected (exactly as
    // routes/mac-control.ts calls it) while /api/vault's handle is already live.
    v.resetSharedVaults();
    const beforeMac = await get('/api/vault/');
    const { recordProvenMacAction } = await import('../../server/src/runtime/mac-control-recipe.js');
    const { buildGhostControlAction } = await import('../../server/src/runtime/ghost-control-actuator.js');
    const macAction = buildGhostControlAction({ app: 'Notes', elementId: 'btn-new', intent: 'create a new note', describe: 'click New Note', stepKind: 'click', verifyText: 'SENT_OK' });
    const provenState = { phase: 'COMPLETED', pendingStep: null, liveEvidence: [], diff: [], narration: [], applied: true, appliedDetail: 'verified: SENT_OK', reason: 'done', ghostAvailable: true } as never;
    let macEntryId = '';
    for (let i = 0; i < 3; i += 1) {
      const r = recordProvenMacAction('Shared Vault New Note', macAction, provenState, { window: 3 });
      if (r.vaultEntry?.vaultId) macEntryId = r.vaultEntry.vaultId;
    }
    const macServed = macEntryId ? await get(`/api/vault/${macEntryId}`) : { status: 0, json: {} as any };
    const macApproved = macEntryId ? await post(`/api/vault/${macEntryId}/approve`, {}) : { status: 0, json: {} as any };
    check('VS-07 a mac-control recipe graduated on the live wire (no vault injected, as the route calls it) is on the SHARED handle: /api/vault serves it and approves it at once, no restart',
      beforeMac.status === 200 && Boolean(macEntryId) && macServed.status === 200 && macServed.json.entry?.capabilityId === 'mac-control:shared-vault-new-note'
        && macApproved.status === 200 && macApproved.json.entry?.status === 'APPROVED' && v.getSharedVault().get(macEntryId)?.status === 'APPROVED',
      JSON.stringify({ macEntryId, served: macServed.status, approved: macApproved.status, body: macApproved.json }).slice(0, 400));

    // VS-08: concurrent writers through both routes and the worker path, all in flight at once.
    v.resetSharedVaults();
    const jsonlPath = join(process.env.SOLOMON_VAULT_DIR!, 'vault.jsonl');
    const lines = () => readFileSync(jsonlPath, 'utf8').split('\n').filter(Boolean);
    const baseCount = v.getSharedVault().list().length;
    const baseLines = lines().length;
    const toApprove = Array.from({ length: 6 }, (_, i) => v.promoteToVault({ capabilityId: `kingmaker.concurrent-approve.${i}`, displayName: `Concurrent approve ${i}`, origin: 'SOLOMON_ACQUIRED', graduated: true, promotedBy: 'kingmaker-build-worker' }));
    for (const e of toApprove) v.getSharedVault().add(e);
    const workerAdds = Array.from({ length: 6 }, (_, i) => v.promoteToVault({ capabilityId: `kingmaker.concurrent-stage.${i}`, displayName: `Concurrent stage ${i}`, origin: 'SOLOMON_ACQUIRED', graduated: true, promotedBy: 'kingmaker-build-worker' }));
    const CAPS = ['conc-a', 'conc-b', 'conc-c', 'conc-d'];
    const writes: Array<Promise<unknown>> = [];
    for (const e of toApprove) writes.push(post(`/api/vault/${e.vaultId}/approve`, {}));
    for (const cap of CAPS) for (let i = 0; i < 5; i += 1) writes.push(post('/api/capability-acquisition/record', { capabilityId: cap, measurementId: `${cap}-m-${i}`, name: cap, category: 'meta', sourceText: BENIGN, run: cleanRun(cap) }));
    for (const e of workerAdds) writes.push(Promise.resolve().then(() => v.getSharedVault().add(e)));
    // One more round of approves racing the same entries: the second approve of an APPROVED entry must be refused, not double-applied.
    for (const e of toApprove) writes.push(post(`/api/vault/${e.vaultId}/approve`, {}));
    const results = await Promise.all(writes) as Array<{ status: number; json: any } | undefined>;
    const approveResults = [...results.slice(0, 6), ...results.slice(6 + CAPS.length * 5 + workerAdds.length)] as Array<{ status: number; json: any }>;
    const live = v.getSharedVault().list();
    const promotedByCap = CAPS.map((cap) => live.filter((e) => e.capabilityId === cap).length);
    const expectedNew = toApprove.length + workerAdds.length + CAPS.length;
    const liveOk = live.length === baseCount + expectedNew
      && toApprove.every((e) => v.getSharedVault().get(e.vaultId)?.status === 'APPROVED')
      && workerAdds.every((e) => v.getSharedVault().get(e.vaultId)?.status === 'STAGED')
      && promotedByCap.every((n) => n === 1);
    // Each entry was approved exactly once: 6 successes, 6 refusals, and exactly one APPROVED version per entry on disk.
    const approvedOk = approveResults.filter((r) => r.status === 200).length === 6 && approveResults.filter((r) => r.status !== 200).length === 6;
    const diskRows = lines().map((l) => JSON.parse(l) as { vaultId: string; status: string });
    const diskOk = diskRows.length === baseLines + toApprove.length /* adds */ + toApprove.length /* approves */ + workerAdds.length + CAPS.length
      && toApprove.every((e) => diskRows.filter((r) => r.vaultId === e.vaultId && r.status === 'APPROVED').length === 1);
    v.resetSharedVaults();
    const rereadAll = v.getSharedVault().list();
    const rereadOk = rereadAll.length === live.length && rereadAll.every((e) => live.some((l) => l.vaultId === e.vaultId && l.status === e.status));
    check('VS-08 CONCURRENT writes lose nothing: 6 approves (+6 racing duplicate approves) through /api/vault, 20 records graduating 4 capabilities through /api/capability-acquisition and 6 worker STAGEs, all in flight at once, land exactly — each capability promoted once, each entry approved once — in the live handle and in vault.jsonl, which re-reads to the same state',
      liveOk && approvedOk && diskOk && rereadOk,
      JSON.stringify({ live: live.length, expected: baseCount + expectedNew, promotedByCap, approve200: approveResults.filter((r) => r.status === 200).length, diskRows: diskRows.length, diskExpected: baseLines + 22, reread: rereadAll.length, liveOk, approvedOk, diskOk, rereadOk }));
  } finally {
    server.close();
    v.resetSharedVaults();
  }

  console.log(`\nvault-shared-instance ${passed}/${TOTAL}`);
  rmSync(dir, { recursive: true, force: true });
  if (passed !== TOTAL) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

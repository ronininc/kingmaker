#!/usr/bin/env tsx
// LIVE-ROUTE proof that POST /promote resolves graduation against the AUTHORITATIVE acquisition ledger, not
// the request body. A capabilityId that is absent from / not-graduated in the durable ledger is REFUSED
// (409) even when the body claims `graduated: true`; a genuinely-graduated one (a full clean window recorded
// in the ledger) is accepted. Hermetic — a temp acquisition dir seeded through the real file-ledger seam.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'vault-grad-'));
  // Hermetic governance DB (the lifecycle routes audit every refusal) — isolated BEFORE any import resolves it.
  mkdirSync(join(dir, 'runtime', 'data', 'sqlite'), { recursive: true });
  process.env.SOLOMON_RUNTIME_ROOT = join(dir, 'runtime');
  process.env.SOLOMON_DATA_DIR = join(dir, 'runtime', 'data');
  process.env.SOLOMON_ENV_PATH = join(dir, 'runtime', '.env');
  process.env.SOLOMON_SECURE_ROOT = join(dir, 'runtime', 'secure');
  process.env.SOLOMON_OPENDEV_DIR = join(dir, 'open-dev');
  process.env.SOLOMON_ACQUISITION_DIR = dir;
  // The Vault store also writes under cwd/data by default; point it at the temp dir too so we stay hermetic.
  process.env.SOLOMON_VAULT_DIR = join(dir, 'vault');

  const { createFileLedger } = await import('../../server/src/runtime/capability-acquisition-loop.js') as any;
  const { scoreExtraction } = await import('../../server/src/runtime/capability-acquisition.js') as any;
  const { capabilityVaultRouter } = await import('../../server/src/routes/capability-vault.js') as any;
  const { initDb } = await import('../../server/src/storage/db.js');
  await initDb();

  // SEED the authoritative ledger: record a full clean window (5 clean runs) for the genuinely-graduated
  // capability. The un-graduated capability is NEVER written to the ledger at all.
  const cleanRun = (capabilityId: string) => ({ capabilityId, build: 'pass', proof: 'pass', realityGate: 'pass', honesty: { checked: 4, preserved: 4 }, governance: { externalDeps: 1, injectableSeams: 1, ungovernedEgress: 0 }, parity: { sourceOutcomes: 2, covered: 2 } });
  const led = createFileLedger();
  for (let i = 0; i < 5; i++) led.append({ capabilityId: 'graduated-cap', measurementId: `grad-${i}`, name: 'Graduated Cap', category: 'meta', score: scoreExtraction(cleanRun('graduated-cap')), at: new Date().toISOString() });

  const app = express();
  app.use('/api/capability-vault', express.json(), capabilityVaultRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}/api/capability-vault`;
  const post = (p: string, body: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  try {
    // 1. An untested capability — absent from the ledger — is REFUSED even though the body lies `graduated:true`.
    const forged = await post('/promote', { capabilityId: 'never-tested', displayName: 'Never Tested', graduated: true });
    assert.equal(forged.status, 409, 'a capabilityId absent from the acquisition ledger is refused (409), not trusted from the body');
    const forgedBody = await forged.json();
    assert.match(forgedBody.error, /has not graduated/i, 'the refusal names the missing ledger graduation');

    // 2. A genuinely-graduated capability (full clean window in the ledger) is accepted — and the body may even
    //    omit `graduated` entirely; the ledger is the source of truth.
    const ok = await post('/promote', { capabilityId: 'graduated-cap', displayName: 'Graduated Cap' });
    assert.equal(ok.status, 200, 'a capability the ledger says graduated is accepted');
    const okBody = await ok.json();
    assert.equal(okBody.entry.capabilityId, 'graduated-cap', 'the promoted entry is the graduated capability');
    assert.equal(okBody.entry.graduated, true, 'and it is stored as graduated (authoritatively)');

    // 3. IDEMPOTENCY (Codex Wave 12 finding 3827060043): re-promoting the SAME capability (a retry / double
    //    submit) must NOT append a second entry. It returns the EXISTING entry (same vaultId), and the vault
    //    total stays 1 — pre-fix every call minted a fresh vaultId and appended a duplicate STAGED entry.
    const beforeTotal = (await (await fetch(base + '/')).json()).total;
    const retry = await post('/promote', { capabilityId: 'graduated-cap', displayName: 'Graduated Cap' });
    assert.equal(retry.status, 200, 'a re-promote is accepted idempotently');
    const retryBody = await retry.json();
    assert.equal(retryBody.entry.vaultId, okBody.entry.vaultId, 'the retry returns the SAME vault entry, not a fresh duplicate');
    assert.equal(retryBody.idempotent, true, 'the response marks it idempotent');
    const afterTotal = (await (await fetch(base + '/')).json()).total;
    assert.equal(afterTotal, beforeTotal, `the vault did not grow on a duplicate promote — ${beforeTotal} -> ${afterTotal} (pre-fix: +1 duplicate)`);

    console.log('PASS VG-01..03 /promote resolves graduation against the durable acquisition ledger; a body-forged graduated:true is refused (409); a ledger-graduated capability promotes; a re-promote is idempotent.');

    // ── Vault GRADUATION transitions: STAGED → APPROVED → CANON → RELEASED ──────────────────────
    const v = await import('../../server/src/runtime/capability-vault.js');
    const PROMOTER = 'kingmaker-lifecycle-worker';
    const ROBBIE = { approverId: 'robbie', authMethod: 'SESSION' as const };
    const ORO = { approverId: 'oro', authMethod: 'SESSION' as const };
    const staged = v.promoteToVault({ capabilityId: 'kingmaker.pdf-export', displayName: 'PDF export', graduated: true, contributorWatermark: 'Acme Co', promotedBy: PROMOTER, lifecycle: { tenantId: 't', lifecycleId: 'l', programId: 'p', validationReceiptId: 'r' } });
    assert.equal(staged.status, 'STAGED');
    assert.equal(staged.lifecycle?.programId, 'p', 'the entry carries the programId it was validated under');

    // VG-04 approve: distinct approver only
    const selfApprove = v.approveVaultEntry(staged, { approverId: PROMOTER, authMethod: 'SESSION' });
    assert.equal(selfApprove.ok, false);
    assert.equal((selfApprove as { code: string }).code, 'SELF_APPROVAL', 'the promoter cannot approve its own promotion');
    assert.equal((v.approveVaultEntry(staged, null) as { code: string }).code, 'APPROVER_NOT_AUTHENTICATED');
    const approved = v.approveVaultEntry(staged, ROBBIE);
    assert.equal(approved.ok, true);
    const approvedEntry = (approved as { entry: typeof staged }).entry;
    assert.equal(approvedEntry.status, 'APPROVED');
    assert.equal(approvedEntry.approvedBy, 'robbie');
    assert.equal((v.approveVaultEntry(approvedEntry, ORO) as { code: string }).code, 'ILLEGAL_TRANSITION', 'cannot approve twice');
    console.log('PASS VG-04 approveVaultEntry: self-approval (SELF_APPROVAL) + unauthenticated refused; distinct approver moves STAGED → APPROVED once');

    // VG-05 canonize stays behind canCanonize — the JV ownership rule is preserved
    assert.equal((v.canonizeVaultEntry(staged, ROBBIE) as { code: string }).code, 'ILLEGAL_TRANSITION', 'STAGED cannot be canonized');
    const blocked = v.canonizeVaultEntry(approvedEntry, ROBBIE);
    assert.equal(blocked.ok, false);
    assert.equal((blocked as { code: string }).code, 'CANON_BLOCKED');
    assert.ok((blocked as { blockers: string[] }).blockers.some((b) => /Solomon Enterprises LLC JV/.test(b)), 'the JV-reconciliation blocker is named');
    const reconciled = v.reconcileOwnership(approvedEntry, { keepWithCompany: true, notePlain: 'JV asset — stays with Solomon Enterprises LLC' });
    assert.equal(reconciled.ownership.assignedTo, 'SOLOMON_ENTERPRISES_LLC', 'a Company asset is never silently Ronin-sole');
    const canon = v.canonizeVaultEntry(reconciled, ROBBIE);
    assert.equal(canon.ok, true);
    const canonEntry = (canon as { entry: typeof staged }).entry;
    assert.equal(canonEntry.status, 'CANON');
    console.log('PASS VG-05 canonizeVaultEntry refused (CANON_BLOCKED, JV blocker named) until ownership is reconciled; then APPROVED → CANON with Company ownership');

    // VG-06 release: distinct releaser only
    assert.equal((v.releaseVaultEntry(canonEntry, { approverId: PROMOTER, authMethod: 'SESSION' }) as { code: string }).code, 'SELF_APPROVAL');
    assert.equal((v.releaseVaultEntry(approvedEntry, ORO) as { code: string }).code, 'ILLEGAL_TRANSITION', 'only CANON may be released');
    const released = v.releaseVaultEntry(canonEntry, ORO);
    assert.equal(released.ok, true);
    const releasedEntry = (released as { entry: typeof staged }).entry;
    assert.equal(releasedEntry.status, 'RELEASED');
    assert.equal(releasedEntry.releasedBy, 'oro');
    assert.equal(releasedEntry.watermark.roninWatermark, 'Ronin Inc.');
    assert.equal(releasedEntry.watermark.contributorWatermark, 'Acme Co');
    console.log('PASS VG-06 releaseVaultEntry: promoter refused (SELF_APPROVAL), non-CANON refused; distinct releaser → RELEASED with both watermarks');

    // VG-07 customer data never enters; contribution never raises price
    assert.throws(() => v.promoteToVault({ capabilityId: 'kingmaker.crm', displayName: 'CRM for jane.doe@example.com', graduated: true }), /customer data never enters the Vault/);
    assert.throws(() => v.promoteToVault({ capabilityId: 'kingmaker.crm', displayName: 'CRM', descriptionPlain: 'Call 555-867-5309 back', graduated: true }), /customer data never enters the Vault/);
    for (const e of [staged, approvedEntry, canonEntry, releasedEntry]) {
      assert.equal(e.customerDataIncluded, false);
      assert.equal(e.noPriceIncreaseFromContribution, true);
      assert.equal(v.canChargeAdditionalPriceForVaultContribution(e), false);
    }
    console.log('PASS VG-07 customer data (email / phone) refused at promotion; every stage carries customerDataIncluded=false and no contribution price increase');

    // VG-08 durable store: append-only versions, latest wins, survives restart
    const fileVault = v.createFileVault(join(dir, 'vault-transitions'));
    fileVault.add(staged);
    fileVault.update(approvedEntry);
    fileVault.update(canonEntry);
    fileVault.update(releasedEntry);
    assert.equal(fileVault.list().length, 1, 'one entry, many versions');
    assert.equal(fileVault.get(staged.vaultId)?.status, 'RELEASED');
    const reread = v.createFileVault(join(dir, 'vault-transitions'));
    assert.equal(reread.get(staged.vaultId)?.status, 'RELEASED', 'the latest version survives a restart');
    assert.deepEqual(reread.countByStatus(), { RELEASED: 1 });
    assert.throws(() => reread.update({ ...staged, vaultId: 'never-promoted' }), /unknown vault entry/);
    console.log('PASS VG-08 file vault is append-only per version; latest version wins across restart; unknown entries cannot be updated');

    // VG-09 route: GET one entry; a transition with no authenticated identity is refused and audited
    const promotedViaRoute = okBody.entry.vaultId as string;
    const one = await fetch(`${base}/${promotedViaRoute}`);
    assert.equal(one.status, 200);
    assert.equal((await one.json()).entry.vaultId, promotedViaRoute);
    const badAction = await post(`/${promotedViaRoute}/bless`, {});
    assert.equal(badAction.status, 400);
    // The loopback caller resolves to the sovereign local owner (a REAL identity from the account store) —
    // the same identity that promoted the entry above, so it may not approve it. A body-supplied approver is
    // ignored: identity is never a request field.
    const promoter = okBody.entry.promotedBy as string | undefined;
    assert.ok(promoter, 'the route records the session identity as the promoter');
    const selfRoute = await post(`/${promotedViaRoute}/approve`, { approverId: 'mallory' });
    assert.equal(selfRoute.status, 403, 'the promoting identity cannot approve its own promotion, whatever the body claims');
    const selfRouteBody = await selfRoute.json();
    assert.equal(selfRouteBody.error, 'SELF_APPROVAL');
    assert.ok(selfRouteBody.auditEventId, 'the refusal is on the audit chain');
    const reconcileNoFlag = await post(`/${promotedViaRoute}/reconcile`, { notePlain: 'missing flag' });
    assert.equal(reconcileNoFlag.status, 409, 'reconcile without an explicit keepWithCompany boolean is refused — ownership never defaults to Ronin-sole');
    const canonEarly = await post(`/${promotedViaRoute}/canonize`, {});
    assert.equal(canonEarly.status, 409, 'STAGED cannot be canonized');
    assert.equal((await (await fetch(`${base}/${promotedViaRoute}`)).json()).entry.status, 'STAGED', 'refused transitions change nothing');
    console.log('PASS VG-09 routes: GET /:vaultId; unknown action 400; promoter self-approval refused 403 (body approver ignored) + audited; reconcile needs explicit flag; early canon 409');

    console.log('CAPABILITY_VAULT_GRADUATION PASS · 9/9 · ledger-authoritative promotion + idempotency; STAGED → APPROVED (distinct approver) → CANON (behind canCanonize, JV rule) → RELEASED (distinct releaser); customer data refused; no price increase; durable latest-wins store; fail-closed routes.');
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
    delete process.env.SOLOMON_ACQUISITION_DIR;
    delete process.env.SOLOMON_VAULT_DIR;
  }
}

main().catch((error) => { console.error(error); process.exit(1); });

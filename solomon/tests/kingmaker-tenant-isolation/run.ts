#!/usr/bin/env tsx
/**
 * KINGMAKER TENANT MODEL — the Vault and the Hall of Fame are global (Company assets); a lifecycle is
 * tenant-scoped. The seam between them must carry the tenant from the AUTHENTICATED SESSION, never a header.
 *
 * Before: POST /api/hall-of-fame/idea/:id/kingmaker-draw took the lifecycle tenant from x-tenant-id, and the
 * Vault lifecycle routes took it from x-tenant-id / body — so any ROOT caller could plant an idea (and its later
 * build, Vault link and release) in another tenant's lifecycle, or promote / move another tenant's lifecycle
 * entry by naming that tenant.
 *
 *   TI-01  kingmaker-draw: the lifecycle lands in the drawing session's OWN tenant; a forged x-tenant-id is ignored
 *   TI-02  Vault promote from a session in another tenant (naming the owner in x-tenant-id) is refused; nothing
 *          enters the Vault
 *   TI-03  Vault promote from the owning tenant's session: STAGED, and the entry's lifecycle link records that
 *          tenant (+ lifecycle, program, receipt)
 *   TI-04  a Vault transition (approve) of that entry from ANOTHER tenant's session is 403 TENANT_MISMATCH — even
 *          by an otherwise-valid distinct approver; the entry stays STAGED; the attempt is audited on the caller's
 *          own chain, never written into the owner's
 *   TI-05  the owning tenant's distinct approver approves it (200 APPROVED) — the rule isolates, it does not jam
 *   TI-06  a lifecycle whose vaultId points at another tenant's entry cannot adopt it on promote (refused, audited)
 *   TI-07  the Vault stays a global Company asset: a ROOT in any tenant can READ the entry, and it carries no
 *          customer data — only the lifecycle link says whose lifecycle it continues
 *
 * Hermetic: temp governance DB, temp Vault / open-dev dirs, real accounts and bearer sessions, real middleware.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

const root = mkdtempSync(join(tmpdir(), 'kingmaker-tenant-'));
mkdirSync(join(root, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = root;
process.env.SOLOMON_DATA_DIR = join(root, 'data');
process.env.SOLOMON_ENV_PATH = join(root, '.env');
process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
process.env.SOLOMON_OPENDEV_DIR = join(root, 'open-dev');
process.env.SOLOMON_VAULT_DIR = join(root, 'vault');
process.env.SOLOMON_ACQUISITION_DIR = join(root, 'acquisition');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_PRIMARY_OWNER_EMAIL;

const TOTAL = 7;
let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

const TB = 'tenant-b';

async function main(): Promise<void> {
  console.log('\n=== KINGMAKER TENANT MODEL ===');
  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const auth = await import('../../server/src/storage/auth-accounts.js');
  const { authSessionMiddleware, optionalAuthSessionMiddleware, requireRoles } = await import('../../server/src/runtime/account-auth.js');
  const od = await import('../../server/src/runtime/open-dev-hall-of-fame.js');
  const lj = await import('../../server/src/runtime/kingmaker-lifecycle-join.js');
  const bp = await import('../../server/src/runtime/build-program-queue-runtime.js');
  const v = await import('../../server/src/runtime/capability-vault.js');
  const { hallOfFameRouter } = await import('../../server/src/routes/hall-of-fame.js');
  const { capabilityVaultRouter } = await import('../../server/src/routes/capability-vault.js');
  await initDb();
  createTenant('primary', 'primary', 'standard');
  createTenant(TB, TB, 'standard');
  v.resetSharedVaults();

  const owner = auth.createBootstrapRootAccount({ username: 'root-owner', email: 'root-owner@solomon.local', password: 'Root-Owner-9!x' });
  auth.createManagedAccount({ actorAccountId: owner.account.id, username: 'root-b', email: 'root-b@tenant-b.example', password: 'Root-Bravo-9!x', role: 'ROOT', defaultTenantId: TB });
  auth.createManagedAccount({ actorAccountId: owner.account.id, username: 'root-b2', email: 'root-b2@tenant-b.example', password: 'Root-Bravo2-9!x', role: 'ROOT', defaultTenantId: TB });
  const ownerToken = auth.loginWithCredentials('root-owner', 'Root-Owner-9!x').sessionToken;
  const bToken = auth.loginWithCredentials('root-b', 'Root-Bravo-9!x').sessionToken;
  const b2Token = auth.loginWithCredentials('root-b2', 'Root-Bravo2-9!x').sessionToken;
  const auditRows = (tenantId: string) => getGovernanceStorage().read('t', (db) => db.prepare(
    'SELECT mutationType, userId, entityId, payloadJson FROM governed_mutation_events WHERE tenantId = ? ORDER BY sequence ASC',
  ).all(tenantId) as Array<{ mutationType: string; userId: string; entityId: string; payloadJson: string }>);

  // An idea in the (global) Hall of Fame.
  const ledger = od.createFileOpenDev();
  const contributor = od.createContributor({ contributorId: 'acct:dock', displayName: 'Dock crew', contributorType: 'PERSON' });
  ledger.addContributor(contributor);
  ledger.addIdea(od.createOpenDevIdea({ ideaId: 'idea-slugs', contributorId: contributor.contributorId, displayName: 'Dock crew', title: 'Slug maker', descriptionPlain: 'Turn a title into a URL slug for the dock notes page.' }));

  const app = express();
  app.use('/api/hall-of-fame', optionalAuthSessionMiddleware, express.json(), hallOfFameRouter);
  app.use('/api/vault', authSessionMiddleware, requireRoles(['ROOT']), express.json(), capabilityVaultRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (method: 'GET' | 'POST', p: string, token: string, body: unknown = {}, headers: Record<string, string> = {}) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, json: await res.json() as any };
  };

  try {
    // TI-01
    const primaryBefore = lj.listKingmakerLifecycles('primary').length;
    const drawn = await call('POST', '/api/hall-of-fame/idea/idea-slugs/kingmaker-draw', bToken, {}, { 'x-tenant-id': 'primary' });
    const lifecycleId = drawn.json.lifecycle?.lifecycleId as string;
    check('TI-01 kingmaker-draw puts the lifecycle in the drawing session\'s OWN tenant; a forged x-tenant-id naming another tenant is ignored',
      drawn.status === 200 && drawn.json.tenantId === TB && Boolean(lj.getKingmakerLifecycle({ tenantId: TB, lifecycleId }))
        && lj.getKingmakerLifecycle({ tenantId: 'primary', lifecycleId }) === undefined && lj.listKingmakerLifecycles('primary').length === primaryBefore,
      JSON.stringify(drawn.json).slice(0, 300));

    // Build + validate tenant-b's lifecycle (the queue path, as the worker would).
    const life = lj.getKingmakerLifecycle({ tenantId: TB, lifecycleId })!;
    assert.equal(life.riskClass, 'GREEN');
    const claimed = bp.claimNextQueuedBuildProgram({ tenantId: TB, workerId: 'kingmaker-build-worker' });
    assert.equal(claimed?.program.programId, life.programId);
    assert.ok(bp.transitionBuildProgram({ tenantId: TB, programId: life.programId, toStatus: 'READY_FOR_REVIEW', actorId: 'kingmaker-build-worker' }).ok);
    const receipt = bp.recordBuildValidationReceipt({ tenantId: TB, programId: life.programId, validatorId: 'kingmaker-build-worker', proofs: [{ name: 'component:slug', passed: true, evidence: 'node --test → exit=0' }] });
    assert.ok(lj.completeLifecycleBuild({ tenantId: TB, lifecycleId, actorId: 'kingmaker-build-worker', validationReceiptId: receipt.receiptId }).ok);

    // TI-02
    const foreignPromote = await call('POST', `/api/vault/lifecycle/${lifecycleId}/promote`, ownerToken, {}, { 'x-tenant-id': TB });
    check('TI-02 promoting tenant-b\'s lifecycle from a session in another tenant (naming tenant-b in x-tenant-id) is refused; nothing enters the Vault',
      foreignPromote.status === 409 && /lifecycle not found/.test(foreignPromote.json.error) && v.getSharedVault().list().length === 0
        && lj.getKingmakerLifecycle({ tenantId: TB, lifecycleId })!.stage === 'VALIDATED',
      JSON.stringify(foreignPromote));

    // TI-03
    const promoted = await call('POST', `/api/vault/lifecycle/${lifecycleId}/promote`, bToken);
    const entry = promoted.json.entry;
    check('TI-03 promoting from the owning tenant\'s session → STAGED, and the entry\'s lifecycle link records tenant-b + lifecycle + program + receipt',
      promoted.status === 200 && entry.status === 'STAGED' && entry.promotedBy === 'root-b'
        && entry.lifecycle?.tenantId === TB && entry.lifecycle?.lifecycleId === lifecycleId && entry.lifecycle?.programId === life.programId
        && entry.lifecycle?.validationReceiptId === receipt.receiptId && lj.getKingmakerLifecycle({ tenantId: TB, lifecycleId })!.vaultId === entry.vaultId,
      JSON.stringify(promoted.json).slice(0, 300));

    // TI-04
    const tbAuditBefore = auditRows(TB).length;
    const crossApprove = await call('POST', `/api/vault/${entry.vaultId}/approve`, ownerToken, {}, { 'x-tenant-id': TB });
    const primaryRefusal = auditRows('primary').find((row) => row.mutationType === 'vault.transition_refused' && row.entityId === entry.vaultId);
    check('TI-04 approving tenant-b\'s entry from another tenant\'s session (a distinct, valid approver otherwise) is 403 TENANT_MISMATCH; it stays STAGED; the attempt is audited on the caller\'s chain, not the owner\'s',
      crossApprove.status === 403 && crossApprove.json.error === 'TENANT_MISMATCH' && v.getSharedVault().get(entry.vaultId)?.status === 'STAGED'
        && Boolean(primaryRefusal) && primaryRefusal!.userId === 'root-owner' && auditRows(TB).length === tbAuditBefore,
      JSON.stringify(crossApprove.json));

    // TI-05
    const selfApprove = await call('POST', `/api/vault/${entry.vaultId}/approve`, bToken);
    const approve = await call('POST', `/api/vault/${entry.vaultId}/approve`, b2Token);
    check('TI-05 inside the owning tenant the ordinary rules apply: the promoter cannot approve (SELF_APPROVAL), a distinct tenant-b approver can (APPROVED)',
      selfApprove.status === 403 && selfApprove.json.error === 'SELF_APPROVAL' && approve.status === 200 && approve.json.entry.status === 'APPROVED' && approve.json.entry.approvedBy === 'root-b2',
      JSON.stringify([selfApprove.json.error, approve.status, approve.json.entry?.status]));

    // TI-06 — a primary lifecycle forged to point at tenant-b's entry cannot adopt it.
    const own = lj.enterKingmakerLifecycle({ tenantId: 'primary', title: 'Primary slug maker', requestPlain: 'Turn a title into a URL slug for the notes page.', requesterUserId: 'root-owner' });
    const ownClaim = bp.claimNextQueuedBuildProgram({ tenantId: 'primary', workerId: 'kingmaker-build-worker' });
    assert.equal(ownClaim?.program.programId, own.program!.programId);
    bp.transitionBuildProgram({ tenantId: 'primary', programId: own.program!.programId, toStatus: 'READY_FOR_REVIEW', actorId: 'kingmaker-build-worker' });
    const ownReceipt = bp.recordBuildValidationReceipt({ tenantId: 'primary', programId: own.program!.programId, validatorId: 'kingmaker-build-worker', proofs: [{ name: 'component:slug', passed: true, evidence: 'exit=0' }] });
    assert.ok(lj.completeLifecycleBuild({ tenantId: 'primary', lifecycleId: own.lifecycle.lifecycleId, actorId: 'kingmaker-build-worker', validationReceiptId: ownReceipt.receiptId }).ok);
    getGovernanceStorage().write('forge', (db) => { db.prepare('UPDATE solomon_kingmaker_lifecycle SET vaultId = ? WHERE tenantId = ? AND lifecycleId = ?').run(entry.vaultId, 'primary', own.lifecycle.lifecycleId); });
    const adopt = lj.promoteLifecycleToVault({ tenantId: 'primary', lifecycleId: own.lifecycle.lifecycleId, vault: v.getSharedVault(), promotedBy: 'root-owner' });
    check('TI-06 a lifecycle whose vaultId points at ANOTHER tenant\'s entry cannot adopt it on promote (refused, audited); the foreign entry is untouched',
      !adopt.ok && /not linked to this tenant's lifecycle/.test(adopt.reason) && v.getSharedVault().get(entry.vaultId)?.lifecycle?.tenantId === TB
        && auditRows('primary').some((row) => row.mutationType === 'kingmaker_lifecycle.vault_promotion_refused'),
      JSON.stringify(adopt));

    // TI-07
    const read = await call('GET', `/api/vault/${entry.vaultId}`, ownerToken);
    check('TI-07 the Vault stays a global Company asset: a ROOT in another tenant can READ the entry; it carries no customer data, only the lifecycle link names whose lifecycle it continues',
      read.status === 200 && read.json.entry.vaultId === entry.vaultId && read.json.entry.customerDataIncluded === false && read.json.entry.lifecycle.tenantId === TB);
  } finally {
    server.close();
    v.resetSharedVaults();
  }

  console.log(`\nkingmaker-tenant-isolation ${passed}/${TOTAL}`);
  rmSync(root, { recursive: true, force: true });
  if (passed !== TOTAL) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

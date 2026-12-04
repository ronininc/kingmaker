#!/usr/bin/env tsx
// KINGMAKER LIFECYCLE — END-TO-END proof of the North Star governed lifecycle as ONE connected path.
//
//   Request → Review → Risk Class → Founder Table if RED → Build Queue if GREEN / approved YELLOW
//           → Validation → Vault → Release → Hall of Fame / public telemetry
//
// One hermetic run (temp SQLite, temp Vault, temp Open Dev ledger):
//   * a GREEN public idea is drawn, estimated from operational data, built, validated, vaulted, approved,
//     canonized (after JV reconciliation), released by a distinct identity, shipped as a Release linked to the
//     vault entry, and marked RELEASED in the Hall of Fame with contributor credit + both watermarks;
//   * a YELLOW request (through the real transformation engine) waits as a brief until a DISTINCT approver
//     moves it into the build queue;
//   * a RED request parks at "Founder Review Pending" — no program, no estimate — while the non-red queue
//     keeps moving past it;
//   * customer data never enters the Vault; contribution never raises price; the public telemetry equals what
//     the audit chain says.

import { join } from 'node:path';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'solomon-kingmaker-lifecycle-e2e-'));
mkdirSync(join(root, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = root;
process.env.SOLOMON_DATA_DIR = join(root, 'data');
process.env.SOLOMON_ENV_PATH = join(root, '.env');
process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
process.env.SOLOMON_OPENDEV_DIR = join(root, 'open-dev');
process.env.SOLOMON_VAULT_DIR = join(root, 'vault');
process.env.SOLOMON_CAPABILITY_AUDIT_FILE = join(root, 'no-capability-audit.json');
process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

const TENANT = 'tenant-kingmaker-lifecycle-e2e';
const WORKER = 'kingmaker-worker';
const VALIDATOR = 'validator-ci';
const PROMOTER = 'kingmaker-vault-steward';
const ROBBIE = { approverId: 'robbie', authMethod: 'SESSION' as const };
const ORO = { approverId: 'oro', authMethod: 'SESSION' as const };
const CUSTOMER_EMAIL = 'chef.maria@vitos-pizza.example';
const TOTAL = 12;

async function main(): Promise<void> {
  const { initDb, exportReplayProof } = await import('../../server/src/storage/db.js');
  const bp = await import('../../server/src/runtime/build-program-queue-runtime.js');
  const lj = await import('../../server/src/runtime/kingmaker-lifecycle-join.js');
  const od = await import('../../server/src/runtime/open-dev-hall-of-fame.js');
  const { createFileVault } = await import('../../server/src/runtime/capability-vault.js');
  const { createReleaseFromVaultEntry, standardTierPriceCents } = await import('../../server/src/runtime/software-release-lane.js');
  const { createTransformationPlan, materializeTransformationPlan } = await import('../../server/src/runtime/transformation-engine.js');
  const { getFounderReviewItem } = await import('../../server/src/storage/operating-system.js');
  const { hallOfFameRouter } = await import('../../server/src/routes/hall-of-fame.js');
  await initDb();

  const app = express();
  app.use('/api/hall-of-fame', express.json(), hallOfFameRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const hof = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/hall-of-fame`;
  const telemetry = async () => (await (await fetch(hof)).json()) as { telemetry: Record<string, any>; ideas: number };

  let passed = 0;
  try {
    // ── E2E-01 REQUEST: a public idea with contributor credit enters the pot ──────────────────────
    const ledger = od.createFileOpenDev();
    const contributor = od.createContributor({ contributorId: 'acct:vitos', displayName: 'Maria', contributorType: 'COMPANY', organizationName: "Vito's Pizza" });
    ledger.addContributor(contributor);
    const idea = od.createOpenDevIdea({
      ideaId: 'idea-recipe-cards',
      contributorId: contributor.contributorId,
      displayName: 'Maria',
      organizationName: "Vito's Pizza",
      title: 'Recipe card printer',
      descriptionPlain: `Print recipe cards from the menu for the kitchen. Customer contact: ${CUSTOMER_EMAIL}`,
    });
    ledger.addIdea(idea);
    assert.equal(od.canEnterWeeklyIdeaPot(idea), true);
    console.log('PASS E2E-01 request: a public idea with contributor credit enters the weekly idea pot');
    passed += 1;

    // ── E2E-02 REVIEW → RISK CLASS: Kingmaker draws the idea; GREEN; estimate from operational data ──
    const drawn = lj.drawIdeaIntoKingmakerLifecycle({ tenantId: TENANT, idea, drawnBy: 'kingmaker-weekly-draw' });
    const greenId = drawn.entered.lifecycle.lifecycleId;
    assert.equal(drawn.entered.riskClass, 'GREEN');
    assert.equal(drawn.idea.status, 'DRAWN');
    assert.ok(drawn.entered.program, 'GREEN goes straight into the build queue');
    const est = drawn.entered.estimate;
    assert.equal(est.estimated, true);
    if (est.estimated) {
      assert.ok(est.lowDays > 0 && est.highDays >= est.lowDays);
      for (const label of ['similar historical builds', 'active queue size', 'validation load', 'dependencies remaining', 'risk class: GREEN', 'capability complexity']) {
        assert.ok(est.basis.some((b) => b.includes(label)), `the estimate basis lists "${label}"`);
      }
      const again = (await import('../../server/src/runtime/kingmaker-estimate.js')).computeKingmakerEstimate(est.inputs);
      assert.deepEqual(again, est, 'the estimate is deterministic — same operational inputs, same range');
    }
    const drawnTelemetry = await telemetry();
    assert.equal(drawnTelemetry.telemetry.activeIdeaTitle, 'Recipe card printer');
    assert.equal(drawnTelemetry.telemetry.activeIdeaEstimate?.rangePlain, est.estimated ? est.rangePlain : undefined, 'public telemetry shows the recorded Kingmaker estimate');
    assert.match(drawnTelemetry.telemetry.activeIdeaEstimate?.basisPlain, /active queue size/);
    console.log(`PASS E2E-02 draw → GREEN → build queue; estimate ${est.estimated ? est.rangePlain : '-'} computed from operational data (basis listed, deterministic) and shown on public telemetry`);
    passed += 1;

    // ── E2E-03 FOUNDER TABLE: a RED request parks — no program, no estimate ─────────────────────
    const red = lj.enterKingmakerLifecycle({ tenantId: TENANT, title: 'Diagnosis assistant', requestPlain: 'Give medical diagnosis advice to patients from their symptoms.', requesterUserId: 'operator-amy' });
    assert.equal(red.riskClass, 'RED');
    assert.equal(red.lifecycle.stage, 'FOUNDER_REVIEW_PENDING');
    assert.equal(red.lifecycle.publicStatusPlain, 'Founder Review Pending');
    assert.equal(red.program, undefined);
    assert.equal(red.estimate.estimated, false);
    assert.equal((red.estimate as { publicStatusPlain: string }).publicStatusPlain, 'Founder Review Pending');
    assert.equal(getFounderReviewItem({ tenantId: TENANT, reviewId: red.founderReviewId! })!.status, 'PARKED');
    console.log('PASS E2E-03 RED → Founder Review Pending: founder item PARKED, no build program, no estimate, no commitment');
    passed += 1;

    // ── E2E-04 YELLOW through the REAL transformation engine; distinct approver → build queue ─────
    const yellowPlan = createTransformationPlan({ tenantId: TENANT, request: 'Research a new integration with an external vendor for supplier price feeds.' });
    assert.equal(yellowPlan.riskClass, 'YELLOW');
    const yellowMat = materializeTransformationPlan(yellowPlan);
    assert.ok(yellowMat.scopeBriefId, 'the transformation engine produced a YELLOW scope brief');
    assert.equal(yellowMat.buildProgramId, undefined, 'YELLOW is not enqueued before approval');
    const selfYellow = lj.decideScopeBrief({ tenantId: TENANT, briefId: yellowMat.scopeBriefId!, decision: 'APPROVE', approver: { approverId: 'system-transformation-engine', authMethod: 'SESSION' } });
    assert.equal((selfYellow as { refusalCode: string }).refusalCode, 'SELF_APPROVAL');
    const yellowApproved = lj.decideScopeBrief({ tenantId: TENANT, briefId: yellowMat.scopeBriefId!, decision: 'APPROVE', approver: ROBBIE });
    assert.equal(yellowApproved.ok, true);
    const yellowProgramId = (yellowApproved as { program: { programId: string } }).program.programId;
    console.log('PASS E2E-04 YELLOW (via transformation engine) → brief; requester self-approval refused; distinct approver → build queue');
    passed += 1;

    // ── E2E-05 the non-red queue keeps moving while RED waits ───────────────────────────────────
    const claimed: string[] = [];
    for (let next = bp.claimNextQueuedBuildProgram({ tenantId: TENANT, workerId: WORKER }); next; next = bp.claimNextQueuedBuildProgram({ tenantId: TENANT, workerId: WORKER })) claimed.push(next.program.programId);
    assert.ok(claimed.includes(drawn.entered.program!.programId), 'the GREEN program is claimed');
    assert.ok(claimed.includes(yellowProgramId), 'the approved YELLOW program is claimed');
    assert.equal(getFounderReviewItem({ tenantId: TENANT, reviewId: red.founderReviewId! })!.status, 'PARKED', 'RED is still parked');
    assert.equal(lj.getKingmakerLifecycle({ tenantId: TENANT, lifecycleId: red.lifecycle.lifecycleId })!.programId, '', 'RED has no program while the queue moves');
    console.log(`PASS E2E-05 the queue consumer claimed ${claimed.length} non-red program(s) while RED stays at Founder Review Pending`);
    passed += 1;

    // ── E2E-06 VALIDATION: COMPLETE requires a passing receipt ──────────────────────────────────
    const greenProgramId = drawn.entered.program!.programId;
    assert.equal(bp.transitionBuildProgram({ tenantId: TENANT, programId: greenProgramId, toStatus: 'READY_FOR_REVIEW', actorId: WORKER }).ok, true);
    const failing = bp.recordBuildValidationReceipt({ tenantId: TENANT, programId: greenProgramId, validatorId: VALIDATOR, proofs: [{ name: 'tests/recipe-cards/run.ts', passed: false, evidence: '6/7' }] });
    const refusedComplete = lj.completeLifecycleBuild({ tenantId: TENANT, lifecycleId: greenId, actorId: WORKER, validationReceiptId: failing.receiptId });
    assert.equal((refusedComplete as { refusalCode: string }).refusalCode, 'VALIDATION_FAILED', 'a failing proof is never reported complete');
    const refusedVault = lj.promoteLifecycleToVault({ tenantId: TENANT, lifecycleId: greenId, vault: createFileVault(), promotedBy: PROMOTER });
    assert.equal(refusedVault.ok, false, 'an unvalidated lifecycle cannot reach the Vault');
    const passing = bp.recordBuildValidationReceipt({ tenantId: TENANT, programId: greenProgramId, validatorId: VALIDATOR, proofs: [
      { name: 'tests/recipe-cards/run.ts', passed: true, evidence: '7/7' },
      { name: 'solomon:reality-gate', passed: true, evidence: 'STATIC_ONLY PASS' },
    ] });
    const completed = lj.completeLifecycleBuild({ tenantId: TENANT, lifecycleId: greenId, actorId: WORKER, validationReceiptId: passing.receiptId });
    assert.equal(completed.ok, true);
    assert.equal(lj.getKingmakerLifecycle({ tenantId: TENANT, lifecycleId: greenId })!.stage, 'VALIDATED');
    console.log('PASS E2E-06 validation: failing receipt refused (VALIDATION_FAILED), Vault refused before validation; passing receipt → COMPLETE → VALIDATED');
    passed += 1;

    // ── E2E-07 VAULT: promoted STAGED with the programId; customer data never enters ─────────────
    const vault = createFileVault();
    const pii = lj.promoteLifecycleToVault({ tenantId: TENANT, lifecycleId: greenId, vault, promotedBy: PROMOTER, descriptionPlain: `Recipe cards for ${CUSTOMER_EMAIL}` });
    assert.equal(pii.ok, false, 'a Vault description carrying a customer email is refused');
    assert.match((pii as { reason: string }).reason, /customer data never enters the Vault/);
    const promoted = lj.promoteLifecycleToVault({ tenantId: TENANT, lifecycleId: greenId, vault, promotedBy: PROMOTER });
    assert.equal(promoted.ok, true);
    const staged = (promoted as { entry: import('../../server/src/runtime/capability-vault.js').VaultEntry }).entry;
    assert.equal(staged.status, 'STAGED');
    assert.equal(staged.lifecycle?.programId, greenProgramId);
    assert.equal(staged.lifecycle?.validationReceiptId, passing.receiptId);
    assert.equal(staged.customerDataIncluded, false);
    assert.ok(!JSON.stringify(staged).includes(CUSTOMER_EMAIL), 'the customer email in the idea never reaches the Vault entry');
    const idem = lj.promoteLifecycleToVault({ tenantId: TENANT, lifecycleId: greenId, vault, promotedBy: PROMOTER });
    assert.equal((idem as { idempotent: boolean }).idempotent, true);
    assert.equal(vault.list().length, 1, 'a re-promote does not duplicate');
    console.log('PASS E2E-07 Vault: STAGED with programId + receipt; customer email refused and absent from the entry; re-promote idempotent');
    passed += 1;

    // ── E2E-08 VAULT GRADUATION: distinct approver, JV rule, canon ───────────────────────────────
    const vt = (action: 'approve' | 'reconcile' | 'canonize' | 'release', identity: { approverId: string; authMethod: 'SESSION' } | null, reconcile?: { keepWithCompany: boolean; notePlain: string }) =>
      lj.transitionLifecycleVaultEntry({ vault, vaultId: staged.vaultId, action, identity, reconcile, openDev: od.createFileOpenDev() });
    assert.equal((vt('approve', { approverId: PROMOTER, authMethod: 'SESSION' }).result as { code: string }).code, 'SELF_APPROVAL');
    assert.equal(vt('approve', ROBBIE).result.ok, true);
    assert.equal((vt('canonize', ROBBIE).result as { code: string }).code, 'CANON_BLOCKED', 'canon waits for JV ownership reconciliation');
    assert.equal(vt('reconcile', ROBBIE, { keepWithCompany: true, notePlain: 'Company asset under the Solomon Enterprises LLC JV' }).result.ok, true);
    assert.equal(vt('canonize', ROBBIE).result.ok, true);
    assert.equal(vault.get(staged.vaultId)!.status, 'CANON');
    assert.equal(vault.get(staged.vaultId)!.ownership.assignedTo, 'SOLOMON_ENTERPRISES_LLC');
    console.log('PASS E2E-08 Vault: promoter self-approval refused; APPROVED by a distinct approver; canon blocked until JV reconciled; CANON');
    passed += 1;

    // ── E2E-09 RELEASE: distinct releaser; Release linked to the vault entry; price unchanged ────
    assert.equal((vt('release', { approverId: PROMOTER, authMethod: 'SESSION' }).result as { code: string }).code, 'SELF_APPROVAL');
    const released = vt('release', ORO);
    assert.equal(released.result.ok, true);
    const releasedEntry = vault.get(staged.vaultId)!;
    assert.equal(releasedEntry.status, 'RELEASED');
    assert.equal(releasedEntry.releasedBy, 'oro');
    const release = released.release!;
    assert.ok(release, 'a vault release produces a software Release');
    assert.equal(release.vaultLink?.vaultId, staged.vaultId);
    assert.equal(release.vaultLink?.programId, greenProgramId);
    assert.equal(release.vaultLink?.roninWatermark, 'Ronin Inc.');
    assert.equal(release.vaultLink?.contributorWatermark, "Vito's Pizza");
    assert.equal(release.vaultLink?.priceDeltaFromContributionCents, 0);
    const noContributor = createReleaseFromVaultEntry({ entry: { ...releasedEntry, watermark: { ...releasedEntry.watermark, contributorWatermark: undefined } } });
    assert.ok(!('refused' in noContributor));
    assert.equal(release.priceCents, (noContributor as { priceCents: number }).priceCents, 'contribution never raises price: same price with or without a contributor');
    assert.equal(release.priceCents, standardTierPriceCents('TOOL'));
    assert.deepEqual(lj.listKingmakerReleases(TENANT).map((r) => r.vaultLink?.vaultId), [staged.vaultId]);
    console.log(`PASS E2E-09 Release: distinct releaser only; Release ${release.productId}@${release.version} linked to vault entry + program; Ronin + contributor watermarks; price delta 0`);
    passed += 1;

    // ── E2E-10 HALL OF FAME: the idea is RELEASED with contributor credit ───────────────────────
    assert.equal(released.idea?.status, 'RELEASED');
    assert.match(released.announcementPlain ?? '', /Contribution credited to Vito's Pizza/);
    assert.match(released.announcementPlain ?? '', /Governed by Ronin Inc\./);
    const overlaid = od.overlayIdeaTransitions(od.createFileOpenDev().ideas(), od.readIdeaTransitions());
    const finalIdea = overlaid.find((i) => i.ideaId === idea.ideaId)!;
    assert.equal(finalIdea.status, 'RELEASED');
    assert.equal(finalIdea.roninWatermark, 'Ronin Inc.');
    assert.equal(finalIdea.contributorWatermark, "Vito's Pizza");
    assert.equal(finalIdea.noPriceIncreaseFromContribution, true);
    const releaseTransition = od.readIdeaTransitions().filter((t) => t.ideaId === idea.ideaId && t.status === 'RELEASED');
    assert.equal(releaseTransition.length, 1);
    assert.equal(releaseTransition[0]!.vaultId, staged.vaultId);
    assert.equal(lj.getKingmakerLifecycle({ tenantId: TENANT, lifecycleId: greenId })!.stage, 'RELEASED');
    console.log('PASS E2E-10 Hall of Fame: the drawn idea is RELEASED by the vault release, with Ronin + contributor watermarks and a credited announcement');
    passed += 1;

    // ── E2E-11 PUBLIC TELEMETRY is grounded in the audit ────────────────────────────────────────
    const replay = exportReplayProof(TENANT);
    assert.equal(replay.verification.valid, true, JSON.stringify(replay.verification));
    const releasedEvents = replay.events.filter((e) => e.mutationType === 'kingmaker_lifecycle.released').length;
    const km = lj.kingmakerLifecycleTelemetry(TENANT);
    assert.equal(km.releasedCount, releasedEvents, 'released count is computed from the audit chain');
    assert.equal(km.releasedCount, 1);
    assert.equal(km.founderReviewPendingCount, 1, 'the RED item is still Founder Review Pending');
    assert.deepEqual(km.enteredByClass, { GREEN: 1, YELLOW: 1, RED: 1 });
    const pub = await telemetry();
    assert.equal(pub.telemetry.publicContributionExpansionCount, 1, 'public expansion count reflects the release');
    assert.equal(pub.telemetry.activeIdeaTitle, undefined, 'no idea is in development after release');
    assert.ok(pub.telemetry.timeSinceLastReleaseMs >= 0);
    console.log(`PASS E2E-11 telemetry grounded in the audit: released=${km.releasedCount} (= ${releasedEvents} audit event), founderReviewPending=${km.founderReviewPendingCount}, public expansion count=1; chain verifies (${replay.verification.checkedEvents} events)`);
    passed += 1;

    // ── E2E-12 the RED item still has nothing; a founder decision is the ONLY way forward ────────
    const redNow = lj.getKingmakerLifecycle({ tenantId: TENANT, lifecycleId: red.lifecycle.lifecycleId })!;
    assert.equal(redNow.stage, 'FOUNDER_REVIEW_PENDING');
    assert.equal(bp.listBuildPrograms(TENANT).filter((p) => p.brief.includes('medical diagnosis')).length, 0, 'no RED build program exists anywhere in the queue');
    const selfRed = lj.decideFounderReviewForLifecycle({ tenantId: TENANT, lifecycleId: red.lifecycle.lifecycleId, decision: 'APPROVE', approver: { approverId: 'operator-amy', authMethod: 'SESSION' } });
    assert.equal((selfRed as { refusalCode: string }).refusalCode, 'SELF_APPROVAL');
    assert.equal(lj.getKingmakerLifecycle({ tenantId: TENANT, lifecycleId: red.lifecycle.lifecycleId })!.stage, 'FOUNDER_REVIEW_PENDING');
    console.log('PASS E2E-12 RED remains Founder Review Pending end to end; requester self-approval refused; no RED program was ever queued');
    passed += 1;
  } finally {
    server.close();
  }

  console.log(`\nkingmaker lifecycle e2e: ${passed}/${TOTAL}`);
  if (passed !== TOTAL) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

import express from 'express';
import { buildDonatitaCloverSnapshotFixture, buildValidatedDryRunDiff, buildValidatedMenuTarget } from '../connectors/clover-menu-snapshot-diff.js';
import type { CloverReadOnlySnapshot, CloverValidatedDryRunDiff, CloverValidatedMenuTarget } from '../connectors/clover-readonly-connector.js';
import { applyValidatedCloverDiff } from '../connectors/clover-write-connector.js';
import { MissionActionLedgerRuntime } from '../runtime/mission-action-ledger-runtime.js';
import { requireBoundTenantIdFromRequest } from '../runtime/tenant-context.js';

export const merchantOpsRouter = express.Router();

function resolveSnapshot(body: any): CloverReadOnlySnapshot | null {
  if (body?.snapshot) return body.snapshot as CloverReadOnlySnapshot;
  if (body?.fixtureMode === true) return buildDonatitaCloverSnapshotFixture();
  return null;
}

function intentFromBody(body: any) {
  return {
    merchantName: body?.merchantName ?? body?.intent?.merchantName,
    targetItemLabel: body?.targetItemLabel ?? body?.intent?.targetItemLabel ?? 'chilaquiles',
    targetModifierGroupLabel: body?.targetModifierGroupLabel ?? body?.intent?.targetModifierGroupLabel ?? 'proteins',
    requestedMaxSelections: Number(body?.requestedMaxSelections ?? body?.intent?.requestedMaxSelections ?? 3),
    customizableAnyOptions: body?.customizableAnyOptions ?? body?.intent?.customizableAnyOptions ?? true,
    googleEvidenceBundle: body?.googleEvidenceBundle
  };
}

merchantOpsRouter.post('/clover/validate-target', (req, res) => {
  const snapshot = resolveSnapshot(req.body);
  const validatedTarget = buildValidatedMenuTarget(snapshot, intentFromBody(req.body));
  res.json({ ok: true, data: { validatedTarget, cloverSnapshotValidationStatus: validatedTarget.validationStatus, googleEvidenceValidatedCloverState: false, applyEnabled: false, liveCloverIngestionClaimed: false, rawConnectorPayloadStored: false } });
});

merchantOpsRouter.post('/clover/validated-dry-run-diff', (req, res) => {
  const snapshot = resolveSnapshot(req.body);
  const validatedTarget = (req.body?.validatedTarget as CloverValidatedMenuTarget | undefined) ?? buildValidatedMenuTarget(snapshot, intentFromBody(req.body));
  const dryRunDiff = buildValidatedDryRunDiff(snapshot, validatedTarget, { requestedMaxSelections: 3, customizableAnyOptions: true });
  res.json({ ok: true, data: { validatedTarget, dryRunDiff, validatedDryRunDiffId: dryRunDiff.diffId, cloverSnapshotValidationStatus: validatedTarget.validationStatus, googleEvidenceValidatedCloverState: false, applyEnabled: false, executionAllowed: false } });
});

merchantOpsRouter.post('/clover/dry-run', (req, res) => {
  const snapshot = resolveSnapshot(req.body);
  const validatedTarget = req.body?.validatedTarget ? req.body.validatedTarget as CloverValidatedMenuTarget : buildValidatedMenuTarget(snapshot, intentFromBody(req.body));
  const dryRunDiff = buildValidatedDryRunDiff(snapshot, validatedTarget, { requestedMaxSelections: 3, customizableAnyOptions: true });
  res.json({ ok: true, data: { status: dryRunDiff.diffStatus === 'DRY_RUN_READY' ? 'DRY_RUN_READY' : 'CAPABILITY_NOT_PROVEN', validatedTarget, dryRunDiff, googleEvidenceValidatedCloverState: false, cloverSnapshotValidationStatus: validatedTarget.validationStatus, validatedDryRunDiffId: dryRunDiff.diffId, applyEnabled: false, executionAllowed: false } });
});

// GOVERNED Clover WRITE apply — behind the vocal-consent gate.
//
// Reversing the read-only default was operator-authorized, but ONLY behind
// propose → confirm → execute. This route:
//   • keeps the 409 CLOVER_APPLY_FAIL_CLOSED fail-closed when unconfirmed;
//   • consumes an already-produced VALIDATED dry-run diff (or the fixture one);
//   • records a mission-action-ledger audit entry (recording is not execution);
//   • performs the write through the SEPARATE clover-write-connector
//     (login-portal primary, optional API fallback);
//   • fails closed with CLOVER_WRITE_CONFIG_REQUIRED when neither a live governed
//     session nor a sealed credential exists — never a fabricated success.
merchantOpsRouter.post('/clover/apply', async (req, res) => {
  const operatorConfirmed = req.body?.operatorConfirmed === true;

  // Fail closed first: an unconfirmed apply keeps the read-only default and never
  // touches a channel, a diff, or the ledger's execution path.
  if (!operatorConfirmed) {
    res.status(409).json({ ok: false, error: 'CLOVER_APPLY_FAIL_CLOSED', data: { status: 'EXECUTION_BLOCKED', executionAllowed: false, applied: false, applyEnabled: false, operatorConfirmed: false, confirmationRequired: true, auditRequired: true, googleEvidenceValidatedCloverState: false, message: 'Applying a validated Clover diff requires operatorConfirmed:true (propose → confirm → execute). Absence is a refusal.' } });
    return;
  }

  try {
    // Consume an already-produced validated diff, or build the fixture one so the
    // governed apply path is exercisable without a live connector snapshot.
    const snapshot = resolveSnapshot(req.body);
    const validatedTarget = (req.body?.validatedTarget as CloverValidatedMenuTarget | undefined) ?? buildValidatedMenuTarget(snapshot, intentFromBody(req.body));
    const validatedDiff = (req.body?.validatedDryRunDiff ?? req.body?.dryRunDiff) as CloverValidatedDryRunDiff | undefined
      ?? buildValidatedDryRunDiff(snapshot, validatedTarget, { requestedMaxSelections: 3, customizableAnyOptions: true });

    // Bind the write to the authenticated tenant so the governed login-portal
    // session is located by the SAME identity the runtime enforces — never a body
    // value. An unbound tenant throws and is caught below as a fail-closed 409.
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    // Derive the audit identity from the authenticated session — the SAME server-owned
    // authority requireBoundTenantIdFromRequest just enforced — never from the request
    // body. Accepting req.body.userId let any tenant user attribute a real Clover apply
    // in the append-only action ledger to someone else. The account is bound above, so
    // this account.id is present; fall back to 'operator' only for the sovereign-loopback
    // owner path where no account summary is attached.
    const authAccount = (res.locals as { authSession?: { account?: { id?: string; role?: string } } }).authSession?.account;
    const userId = typeof authAccount?.id === 'string' && authAccount.id.trim().length > 0 ? authAccount.id.trim() : 'operator';
    // Role gate: only merchant/operator-class roles may drive a LIVE Clover register write. An authenticated
    // CUSTOMER or SUPPORT account whose default tenant happens to match must NOT be able to mutate the
    // register. The sovereign-loopback owner path attaches no account summary (undefined) and IS the local
    // owner, so it is allowed; a present account MUST carry an authorized role.
    const CLOVER_WRITE_ROLES = new Set(['ROOT', 'OWNER', 'ADMIN', 'OPERATOR', 'MERCHANT']);
    if (authAccount && !CLOVER_WRITE_ROLES.has(String(authAccount.role ?? ''))) {
      res.status(403).json({ ok: false, error: 'CLOVER_APPLY_ROLE_FORBIDDEN', data: { status: 'EXECUTION_BLOCKED', executionAllowed: false, applied: false, role: authAccount.role ?? null, message: 'This account role is not authorized to apply Clover register changes; only merchant/operator roles may mutate the register.' } });
      return;
    }
    const account = String(req.body?.account ?? req.body?.domain ?? 'default');

    const result = await applyValidatedCloverDiff({
      validatedDiff,
      operatorConfirmed: true,
      snapshot,
      authorization: req.body?.authorization,
      requestedBy: req.body?.requestedBy,
      tenantId,
      userId,
      account,
    });

    // Governed audit: record the mission action. Recording does not execute it —
    // the state reflects what the connector actually did.
    const ledger = new MissionActionLedgerRuntime();
    const ledgerState = result.applied ? 'EXECUTED' : result.status === 'CLOVER_WRITE_CONFIG_REQUIRED' ? 'CONFIG_REQUIRED' : 'BLOCKED';
    const ledgerRecord = ledger.record({
      kind: 'connector-apply',
      adapterId: 'clover',
      naturalLanguageRequest: `Apply validated Clover diff ${validatedDiff.diffId} (${validatedDiff.operation}) for ${validatedDiff.merchantName} via ${result.channel} channel`,
      state: ledgerState,
      operatorConfirmed: true,
      result: result.applied ? 'EXECUTED_OK' : ledgerState === 'BLOCKED' ? 'BLOCKED' : undefined,
      reason: result.reason,
    });

    const httpStatus = result.applied ? 200 : 409;
    res.status(httpStatus).json({
      ok: result.ok,
      error: result.ok ? undefined : result.status,
      data: {
        ...result,
        status: result.status,
        applyEnabled: result.applied,
        validatedDryRunDiffId: validatedDiff.diffId,
        missionActionLedgerId: ledgerRecord.actionId,
        missionActionState: ledgerRecord.state,
        auditRecorded: true,
        googleEvidenceValidatedCloverState: false,
      },
    });
  } catch (error) {
    res.status(409).json({ ok: false, error: 'CLOVER_APPLY_FAIL_CLOSED', data: { status: 'EXECUTION_BLOCKED', executionAllowed: false, applied: false, applyEnabled: false, confirmationRequired: true, auditRequired: true, message: `Governed Clover apply failed closed: ${(error as Error).message}` } });
  }
});

// CLOVER SANDBOX WRITE ON-RAMP — the first REAL external side effect, safely.
//
// The #1 systemic gap is that no real write has ever landed on Clover: every test
// mocks fetch, and the live merchant lane is (correctly) gated OFF behind the voice
// release. This on-ramp closes that inch WITHOUT a production risk: it fires ONE
// governed SET_ITEM_PRICE write against the operator's Clover SANDBOX through the
// real transport + the real governed write lane, verifies it landed, then REVERTS
// it — a net-zero round-trip that proves the write lane end-to-end against a real
// Clover endpoint.
//
// HARD SAFETY, all fail-closed:
//   - SANDBOX ONLY. The credential must resolve to a Clover sandbox host; a
//     production credential is refused outright (this never touches a live merchant).
//   - EXPLICIT CONFIRMATION. Without the confirm env set, it is a dry run that
//     changes nothing and prints what it would do.
//   - CREDENTIAL STAYS THE OPERATOR'S. The token is read from an operator-set env
//     var by the transport itself; this module never logs or returns the token.
//   - REVERSIBLE. The marker write is +1 cent, verified, then reverted to the exact
//     original. On any failure it stops and surfaces the prepared rollback.

import { executeConnectorTransport } from './connector-transports.js';
import { resolveCloverEnvironment, isCloverEnvironmentError } from '../connectors/clover-environment.js';
import { parseCloverItemsToSnapshot } from '../connectors/clover-snapshot-runtime.js';

const DEFAULT_SECRET_ENV = 'SOLOMON_CLOVER_SANDBOX';
const DEFAULT_CONFIRM_ENV = 'SOLOMON_CLOVER_SANDBOX_CONFIRM';
const CONFIRM_VALUE = 'FIRE_SANDBOX_WRITE';

export interface OnrampStep { step: string; state: string; detail: string }
export interface OnrampResult {
  ok: boolean;
  refused: boolean;
  reason?: string;
  environment?: 'sandbox' | 'production';
  itemId?: string;
  itemLabel?: string;
  originalCents?: number;
  markerCents?: number;
  verifiedCents?: number;
  revertedCents?: number;
  netChangeCents?: number;
  steps: OnrampStep[];
}

interface Options {
  secretEnvKey?: string;
  confirmEnvKey?: string;
  tenantId?: string;
  approverId?: string;
  targetItemId?: string;
}

// Reads ONLY the non-secret merchantId + environment fields from the operator's env
// secret; the token is never read here (the transport reads it from env itself).
function readNonSecretConfig(secretEnvKey: string): { merchantId: string; baseUrl?: string; environment?: string } | null {
  const raw = process.env[secretEnvKey];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { merchantId?: string; baseUrl?: string; environment?: string };
    if (!parsed?.merchantId) return null;
    return { merchantId: String(parsed.merchantId), baseUrl: parsed.baseUrl, environment: parsed.environment };
  } catch {
    return null;
  }
}

function credential(secretEnvKey: string, tenantId: string): unknown {
  return {
    tenantId, adapterId: 'clover', connectionId: 'default', configured: true,
    scopes: ['merchant.read', 'merchant.write'], secretStored: false,
    secretReference: `env:${secretEnvKey}`, tokenRefreshReady: true, lastFailure: null,
  };
}

function proposal(tenantId: string, approverId: string, actionKind: 'read' | 'apply', providerActionId: string, payload: Record<string, unknown>): unknown {
  const now = new Date().toISOString();
  return {
    proposalId: `clover-onramp-${providerActionId}`, tenantId, adapterId: 'clover', connectionId: 'default',
    merchantAccountId: null, dataScopeId: null, actionKind, providerServiceId: 'clover', providerActionId,
    requiredScopeGroups: [], naturalLanguageRequest: `Clover sandbox on-ramp: ${providerActionId}`, payload,
    state: 'APPROVED', owner: approverId, blockers: [], resources: ['credential', 'target'],
    capacityDecision: 'proceed', evidencePacketRequired: true, digitalTwinObjectsRequired: false,
    operatorConfirmationRequired: true, approvedBy: approverId, approvalAuthMethod: 'SESSION',
    rollbackPlan: { available: true, steps: ['revert the item price to its original value'] },
    auditIds: [], createdAt: now, updatedAt: now,
  };
}

async function readMenu(cred: unknown, tenantId: string, approverId: string, merchantId: string) {
  const res = await executeConnectorTransport({ adapterId: 'clover', credential: cred as never, proposal: proposal(tenantId, approverId, 'read', 'readInventoryItems', {}) as never });
  if (res.state !== 'EXECUTED') throw new Error(`sandbox menu read failed: ${res.summary ?? res.state}`);
  const body = (res.output as { body?: unknown })?.body;
  const parsed = typeof body === 'string' ? safeJson(body) : body;
  return parseCloverItemsToSnapshot(parsed, { merchantId });
}

function safeJson(text: string): unknown { try { return JSON.parse(text); } catch { return text; } }

async function setPrice(cred: unknown, tenantId: string, approverId: string, snapshot: unknown, itemId: string, label: string, expectedCurrent: number, next: number) {
  // Separation of duties is a hard gate (clover-write-lane.ts:158): the approver
  // must differ from the requester. Solomon proposes the change; the operator, who
  // set the confirm env and ran the on-ramp, is the authenticated approver.
  const authorization = {
    requestedBy: 'solomon', approvedBy: approverId, approverAuthMethod: 'ROOT_LOCAL',
    approvedAt: new Date().toISOString(), diffPresented: `${label}: ${(expectedCurrent / 100).toFixed(2)} -> ${(next / 100).toFixed(2)} (sandbox on-ramp)`,
  };
  const op = { kind: 'SET_ITEM_PRICE', itemId, expectedLabel: label, expectedCurrent, next };
  return executeConnectorTransport({ adapterId: 'clover', credential: cred as never, proposal: proposal(tenantId, approverId, 'apply', 'applyMenu', { operations: [op], snapshot, authorization }) as never });
}

/**
 * GUARANTEED best-effort rollback, used ONLY when a post-write step throws after the
 * +1¢ marker has already landed. Re-reads the item's CURRENT price and, if it is not
 * already the original, drives one more governed SET_ITEM_PRICE back to `original`
 * (the transport re-reads live and re-authorizes against that state), then reads back
 * to confirm. It NEVER throws — it is safe to call from the catch/cleanup path — and
 * returns whether the restore is confirmed plus an evidence step. When it cannot
 * confirm the restore it flags MANUAL_ROLLBACK_REQUIRED so the marker is never left
 * silently stranded.
 */
async function restoreSandboxItem(
  cred: unknown, tenantId: string, approverId: string, merchantId: string,
  itemId: string, label: string, markerCents: number, originalCents: number,
): Promise<{ restored: boolean; currentCents?: number; step: OnrampStep }> {
  try {
    const snap = await readMenu(cred, tenantId, approverId, merchantId);
    const current = ((snap as { items?: Array<{ itemId: string; priceCents: number }> }).items ?? []).find((i) => i.itemId === itemId)?.priceCents;
    if (current === originalCents) {
      return { restored: true, currentCents: current, step: { step: 'rollback-recovery', state: 'OK', detail: `${label} already reads the original ${originalCents}¢; no rollback needed.` } };
    }
    const expected = typeof current === 'number' ? current : markerCents;
    const revert = await setPrice(cred, tenantId, approverId, snap, itemId, label, expected, originalCents);
    const afterSnap = await readMenu(cred, tenantId, approverId, merchantId);
    const restoredCents = ((afterSnap as { items?: Array<{ itemId: string; priceCents: number }> }).items ?? []).find((i) => i.itemId === itemId)?.priceCents;
    if (revert.state === 'EXECUTED' && restoredCents === originalCents) {
      return { restored: true, currentCents: restoredCents, step: { step: 'rollback-recovery', state: 'OK', detail: `restored ${label} to ${originalCents}¢ after a post-write error.` } };
    }
    return { restored: false, currentCents: restoredCents ?? current, step: { step: 'rollback-recovery', state: 'MANUAL_ROLLBACK_REQUIRED', detail: `could not confirm restore of ${label} (${itemId}) — currently ${restoredCents ?? current ?? 'unknown'}¢, expected ${originalCents}¢.` } };
  } catch (recoverError) {
    return { restored: false, currentCents: undefined, step: { step: 'rollback-recovery', state: 'MANUAL_ROLLBACK_REQUIRED', detail: `rollback attempt failed (${(recoverError as Error)?.message ?? String(recoverError)}); manually set ${label} (${itemId}) back to ${originalCents}¢.` } };
  }
}

/**
 * Fire ONE reversible governed SET_ITEM_PRICE against the Clover SANDBOX and revert
 * it. Refuses (never touches Clover) unless the credential resolves to sandbox and
 * the operator has set the confirm env. Returns a full evidence trail.
 */
export async function runCloverSandboxOnramp(options: Options = {}): Promise<OnrampResult> {
  const secretEnvKey = options.secretEnvKey ?? DEFAULT_SECRET_ENV;
  const confirmEnvKey = options.confirmEnvKey ?? DEFAULT_CONFIRM_ENV;
  const tenantId = options.tenantId ?? 'primary';
  const approverId = options.approverId ?? 'owner';
  const steps: OnrampStep[] = [];
  const refuse = (reason: string): OnrampResult => ({ ok: false, refused: true, reason, steps });

  // GATE 1 — the credential must be present and carry a merchantId.
  const cfg = readNonSecretConfig(secretEnvKey);
  if (!cfg) return refuse(`No Clover sandbox credential. Set ${secretEnvKey} to JSON: {"token":"…","merchantId":"…","environment":"sandbox"}. This module never logs the token.`);

  // GATE 2 — SANDBOX ONLY. A production (or unrecognized-host) credential is refused.
  const env = resolveCloverEnvironment({ baseUrl: cfg.baseUrl, environment: cfg.environment });
  if (isCloverEnvironmentError(env)) return refuse(`Clover environment did not resolve to sandbox (${env.code}: ${env.error}). Refusing.`);
  if (env.environment !== 'sandbox') return refuse('The credential resolves to PRODUCTION. This on-ramp only ever touches sandbox — refused.');
  steps.push({ step: 'resolve-environment', state: 'OK', detail: `sandbox @ ${env.host}` });

  // GATE 3 — explicit confirmation. Dry run otherwise.
  const confirmed = String(process.env[confirmEnvKey] ?? '').trim() === CONFIRM_VALUE;
  if (!confirmed) {
    return { ok: false, refused: true, environment: 'sandbox', reason: `Dry run — nothing was sent. To fire the reversible sandbox write, set ${confirmEnvKey}=${CONFIRM_VALUE}.`, steps };
  }

  const cred = credential(secretEnvKey, tenantId);
  try {
    // Read the sandbox menu, choose a target item + its current price. An item is
    // usable only if it has a real itemId AND an integer-cent price — the write lane
    // needs both to target and to prove the round-trip (itemId/priceCents may be
    // undefined in the snapshot).
    const snapshot = await readMenu(cred, tenantId, approverId, cfg.merchantId);
    const items = (snapshot as { items?: Array<{ itemId?: string; label: string; priceCents?: number }> }).items ?? [];
    const usable = (i: { itemId?: string; priceCents?: number }): i is { itemId: string; label: string; priceCents: number } =>
      typeof i.itemId === 'string' && i.itemId.length > 0 && Number.isInteger(i.priceCents);
    const item = options.targetItemId
      ? items.filter(usable).find((i) => i.itemId === options.targetItemId)
      : items.filter(usable)[0];
    if (!item) return refuse('No priced sandbox item (with an itemId) found to safely round-trip. Add a menu item with a price to the sandbox merchant first.');
    const original = item.priceCents;
    const marker = original + 1;
    steps.push({ step: 'read-menu', state: 'OK', detail: `target ${item.label} (${item.itemId}) at ${original}¢` });

    // WRITE the marker price through the governed lane.
    const write = await setPrice(cred, tenantId, approverId, snapshot, item.itemId, item.label, original, marker);
    steps.push({ step: 'write-marker', state: String(write.state), detail: write.summary ?? '' });
    if (write.state !== 'EXECUTED') return { ok: false, refused: false, environment: 'sandbox', reason: `The governed write did not execute: ${write.summary}`, itemId: item.itemId, itemLabel: item.label, originalCents: original, steps };

    // The +1¢ marker is now LIVE on the sandbox item. From here EVERY path — a failed
    // verification read, a revert error, or a failed read-back — must still restore the
    // original price; a net-zero round trip is the promise. So the post-write steps run
    // inside a guard whose catch performs a guaranteed best-effort rollback and surfaces
    // an explicit MANUAL ROLLBACK REQUIRED instruction if it cannot be confirmed, rather
    // than letting a transient error leak to the outer catch with the item stranded high.
    try {
      // VERIFY it landed.
      const afterWrite = await readMenu(cred, tenantId, approverId, cfg.merchantId);
      const verified = ((afterWrite as { items?: Array<{ itemId: string; priceCents: number }> }).items ?? []).find((i) => i.itemId === item.itemId)?.priceCents;
      steps.push({ step: 'verify', state: verified === marker ? 'OK' : 'MISMATCH', detail: `read back ${verified}¢ (expected ${marker}¢)` });

      // REVERT to the exact original — the round-trip leaves the sandbox unchanged.
      const revert = await setPrice(cred, tenantId, approverId, afterWrite, item.itemId, item.label, verified ?? marker, original);
      steps.push({ step: 'revert', state: String(revert.state), detail: revert.summary ?? '' });
      const afterRevert = await readMenu(cred, tenantId, approverId, cfg.merchantId);
      const reverted = ((afterRevert as { items?: Array<{ itemId: string; priceCents: number }> }).items ?? []).find((i) => i.itemId === item.itemId)?.priceCents;

      return {
        ok: write.state === 'EXECUTED' && verified === marker && revert.state === 'EXECUTED' && reverted === original,
        refused: false, environment: 'sandbox',
        itemId: item.itemId, itemLabel: item.label,
        originalCents: original, markerCents: marker, verifiedCents: verified, revertedCents: reverted,
        netChangeCents: (reverted ?? original) - original, steps,
      };
    } catch (postWriteError) {
      // A failure AFTER the marker landed. Guarantee a best-effort restore so the
      // sandbox item does not linger at the +1¢ marker, then report honestly.
      const recovery = await restoreSandboxItem(cred, tenantId, approverId, cfg.merchantId, item.itemId, item.label, marker, original);
      steps.push(recovery.step);
      const message = (postWriteError as Error)?.message ?? String(postWriteError);
      return {
        ok: false, refused: false, environment: 'sandbox',
        itemId: item.itemId, itemLabel: item.label,
        originalCents: original, markerCents: marker,
        revertedCents: recovery.currentCents,
        netChangeCents: (recovery.currentCents ?? marker) - original,
        reason: recovery.restored
          ? `A post-write step failed (${message}), but the +1¢ marker was rolled back to the original ${original}¢ — the sandbox is net-zero.`
          : `A post-write step failed (${message}) AND automatic rollback could not be confirmed. MANUAL ROLLBACK REQUIRED: set ${item.label} (${item.itemId}) back to ${original}¢.`,
        steps,
      };
    }
  } catch (error) {
    // Pre-marker failure (menu read or the marker write itself never reported EXECUTED):
    // nothing landed on the sandbox, so there is nothing to roll back.
    return { ok: false, refused: false, environment: 'sandbox', reason: `On-ramp error: ${(error as Error)?.message ?? String(error)}`, steps };
  }
}

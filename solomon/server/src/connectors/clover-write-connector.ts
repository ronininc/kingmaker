// CLOVER WRITE CONNECTOR — the governed lane that actually applies a validated
// diff to a live merchant, kept SEPARATE from the read-only connector.
//
// The read-only connector (clover-readonly-connector.ts) declares
// `writeEnabled: false` as a type-level literal: it can never write, by
// construction. That default was correct while nothing had authorized reversing
// it. The operator has now green-lit a write lane, but ONLY behind the
// propose → confirm → execute gate. This connector is that lane, and it is a
// distinct module so the read path can never silently gain write power.
//
// ── DIRECTION (operator requirement) ─────────────────────────────────────────
//
// The PRIMARY write mechanism is a governed LOGIN-PORTAL / browser session with
// full write access: the operator logs into Clover through a governed browser
// session, and I drive THAT session to apply the validated diff. A Clover
// API token is an OPTIONAL fallback kept "just in case" — it is never required
// and never the default. When neither a live governed session nor a sealed
// credential exists, this connector fails closed with CLOVER_WRITE_CONFIG_REQUIRED.
// It never invents a provider write and never reports a success it did not get.

import { existsSync } from 'node:fs';
import type { CloverReadOnlySnapshot, CloverValidatedDryRunDiff } from './clover-readonly-connector.js';
import type { WriteAuthorization } from './clover-write-lane.js';
import { playwrightBrowserStatus } from '../runtime/playwright-browser-runtime.js';
import { browserRuntimeInstallInstruction, driveGovernedWrite, loginPortalSessionState } from '../runtime/governed-browser-write-runtime.js';
import { getPortalAdapter } from './login-portal-registry.js';

export type CloverWriteChannelKind = 'LOGIN_PORTAL' | 'API_FALLBACK' | 'NONE';

export type CloverWriteApplyStatus =
  | 'EXECUTED'
  | 'CLOVER_APPLY_FAIL_CLOSED'
  | 'CLOVER_WRITE_DIFF_NOT_VALIDATED'
  | 'CLOVER_WRITE_CONFIG_REQUIRED'
  | 'CLOVER_WRITE_BROWSER_UNAVAILABLE'
  | 'CLOVER_WRITE_BROWSER_NOT_WRITE_CAPABLE'
  | 'CLOVER_WRITE_OPERATION_NOT_SUPPORTED';

export interface CloverWriteChannelResolution {
  channel: CloverWriteChannelKind;
  loginPortal: {
    /** True when the operator has established a governed Clover write session. */
    established: boolean;
    /** A reference to the governed session, never a raw secret. */
    sessionReference: string | null;
    /** State of the managed browser runtime that would DRIVE the session. */
    browserRuntime: string;
  };
  apiFallback: {
    /** The optional fallback is only usable when explicitly opted in AND sealed. */
    configured: boolean;
    optInEnabled: boolean;
    credentialSealed: boolean;
  };
  reason: string;
}

export interface CloverWriteApplyInput {
  validatedDiff: CloverValidatedDryRunDiff | null | undefined;
  operatorConfirmed: boolean;
  snapshot?: CloverReadOnlySnapshot | null;
  authorization?: WriteAuthorization;
  requestedBy?: string;
  env?: NodeJS.ProcessEnv;
  /**
   * Identity for the governed login-portal write. The session that actually
   * applies the diff is located by (provider, tenantId, account) in the shared
   * governed-browser-write runtime, so a real write needs a bound tenant.
   */
  tenantId?: string;
  userId?: string;
  account?: string;
  domain?: string;
}

export interface CloverWriteApplyResult {
  ok: boolean;
  status: CloverWriteApplyStatus;
  channel: CloverWriteChannelKind;
  /** Whether the governance gate would permit execution (confirmed + validated). */
  executionAllowed: boolean;
  /** TRUTHFUL: only ever true when a real provider write actually landed. */
  applied: boolean;
  operatorConfirmed: boolean;
  confirmationRequired: true;
  auditRequired: true;
  noAutoExecution: true;
  noFakeReadiness: true;
  /** This IS the write connector — separated from the read-only connector. */
  isWriteConnector: true;
  separatedFromReadOnlyConnector: true;
  rawConnectorPayloadStored: false;
  secretStored: false;
  liveCloverIngestionClaimed: false;
  reason: string;
  operatorActionNeeded: string[];
  channelResolution: CloverWriteChannelResolution;
  receipt?: { diffId: string; operation: string; merchantName: string; appliedAt: string };
}

function env(v: NodeJS.ProcessEnv | undefined, key: string): string {
  return String((v ?? process.env)[key] ?? '').trim();
}

/**
 * Resolve which write channel is available, WITHOUT performing any write.
 *
 * Login-portal is checked first because it is the primary mechanism; the API
 * fallback is only considered when it has been explicitly opted into AND a
 * credential is sealed, so an API key can never become the default write path.
 */
export function resolveCloverWriteChannel(
  procEnv?: NodeJS.ProcessEnv,
  session?: { tenantId?: string; account?: string },
): CloverWriteChannelResolution {
  const browser = playwrightBrowserStatus();

  // Primary: the governed login-portal write session, resolved through the SAME
  // shared runtime that actually drives the write (loginPortalSessionState), keyed
  // by (provider, tenantId, account). A legacy env handle
  // (SOLOMON_CLOVER_WRITE_PORTAL_SESSION) is still honoured as a hint. The runtime
  // is the AUTHORITY on whether a LIVE session exists — this pre-check only decides
  // which channel to attempt; a bound tenant routes to the portal (primary), and
  // the runtime fails closed honestly if the operator has not signed in yet.
  const portalRef = env(procEnv, 'SOLOMON_CLOVER_WRITE_PORTAL_SESSION');
  const envPortal = portalRef.length > 0 && (portalRef.startsWith('session:') || existsSync(portalRef));
  const tenantId = String(session?.tenantId ?? '').trim();
  const account = String(session?.account ?? 'default');
  let livePortal = false;
  if (tenantId) {
    try { livePortal = loginPortalSessionState('clover', tenantId, account).status === 'LIVE'; } catch { livePortal = false; }
  }
  const portalEstablished = livePortal || envPortal;

  // Optional fallback: an explicit opt-in gate PLUS a sealed/env credential.
  const optInEnabled = ['1', 'true', 'yes'].includes(env(procEnv, 'SOLOMON_CLOVER_WRITE_API_FALLBACK').toLowerCase());
  const token = env(procEnv, 'CLOVER_API_TOKEN') || env(procEnv, 'CLOVER_ACCESS_TOKEN');
  const merchantId = env(procEnv, 'CLOVER_MERCHANT_ID');
  const credentialSealed = token.length > 0 && merchantId.length > 0;
  const apiConfigured = optInEnabled && credentialSealed;

  // Channel precedence, in order:
  //   1. An established portal is the primary channel.
  //   2. Otherwise the OPTED-IN, sealed API fallback runs when configured — so a
  //      merchant who explicitly enabled it is not stranded just because they are
  //      tenant-bound and have not signed the portal in yet.
  //   3. Otherwise a bound tenant still routes to the portal, so the governed
  //      runtime — not this pre-check — returns an honest WRITE_SESSION_REQUIRED.
  //   4. Nothing usable → fail closed with NONE.
  // (Previously any bound tenant forced LOGIN_PORTAL, which made the advertised API
  // fallback unreachable for every authenticated apply.)
  const channel: CloverWriteChannelKind = portalEstablished
    ? 'LOGIN_PORTAL'
    : apiConfigured
      ? 'API_FALLBACK'
      : tenantId.length > 0
        ? 'LOGIN_PORTAL'
        : 'NONE';

  const reason = channel === 'LOGIN_PORTAL'
    ? (livePortal
        ? 'A LIVE governed Clover login-portal write session is established; it is the primary write channel.'
        : 'The governed Clover login-portal is the primary write channel; the runtime will require a signed-in session before applying.')
    : channel === 'API_FALLBACK'
      ? 'No login-portal session, but the optional Clover API fallback is opted in and a credential is sealed.'
      : 'No governed login-portal write session and no opted-in sealed Clover API credential — write fails closed.';

  return {
    channel,
    loginPortal: {
      established: portalEstablished,
      sessionReference: livePortal
        ? `session:clover:${tenantId}:${account}`
        : envPortal ? (portalRef.startsWith('session:') ? portalRef : `session:file:${portalRef.length}`) : null,
      browserRuntime: browser.state,
    },
    apiFallback: { configured: apiConfigured, optInEnabled, credentialSealed },
    reason,
  };
}

function isValidatedReadyDiff(diff: CloverValidatedDryRunDiff | null | undefined): diff is CloverValidatedDryRunDiff {
  return Boolean(
    diff &&
    diff.diffStatus === 'DRY_RUN_READY' &&
    (diff.validationStatus === 'VALIDATED_AGAINST_FIXTURE_STATE' || diff.validationStatus === 'VALIDATED_AGAINST_CONNECTOR_STATE'),
  );
}

function base(input: CloverWriteApplyInput, channel: CloverWriteChannelKind, channelResolution: CloverWriteChannelResolution): Omit<CloverWriteApplyResult, 'ok' | 'status' | 'executionAllowed' | 'applied' | 'reason' | 'operatorActionNeeded' | 'receipt'> {
  return {
    channel,
    operatorConfirmed: input.operatorConfirmed === true,
    confirmationRequired: true,
    auditRequired: true,
    noAutoExecution: true,
    noFakeReadiness: true,
    isWriteConnector: true,
    separatedFromReadOnlyConnector: true,
    rawConnectorPayloadStored: false,
    secretStored: false,
    liveCloverIngestionClaimed: false,
    channelResolution,
  };
}

/**
 * Apply a VALIDATED dry-run diff behind the vocal-consent gate.
 *
 * Order is deliberate and fail-closed at every step:
 *   1. operatorConfirmed must be true (propose → confirm → execute).
 *   2. the diff must be an already-produced, VALIDATED, DRY_RUN_READY diff.
 *   3. a write channel must exist, else CLOVER_WRITE_CONFIG_REQUIRED.
 *   4. only then is a write attempted, through the resolved channel — and the
 *      result reports what ACTUALLY happened, never a fabricated success.
 */
export async function applyValidatedCloverDiff(input: CloverWriteApplyInput): Promise<CloverWriteApplyResult> {
  const resolution = resolveCloverWriteChannel(input.env, {
    tenantId: input.tenantId,
    account: input.account ?? (input.validatedDiff ? String(input.validatedDiff.merchantName ?? '') || undefined : undefined),
  });

  // 1. Consent gate. Absence of confirmation is a refusal, never a default.
  if (input.operatorConfirmed !== true) {
    return {
      ...base(input, 'NONE', resolution),
      ok: false,
      status: 'CLOVER_APPLY_FAIL_CLOSED',
      executionAllowed: false,
      applied: false,
      reason: 'Applying a validated Clover diff requires operatorConfirmed:true (propose → confirm → execute). Absence is a refusal.',
      operatorActionNeeded: ['Re-issue the apply with operatorConfirmed:true after reviewing the presented diff.'],
    };
  }

  // 2. The diff must already be validated. A write connector never validates or
  //    invents targets; it only executes a diff another governed step proved.
  if (!isValidatedReadyDiff(input.validatedDiff)) {
    return {
      ...base(input, 'NONE', resolution),
      ok: false,
      status: 'CLOVER_WRITE_DIFF_NOT_VALIDATED',
      executionAllowed: false,
      applied: false,
      reason: 'No VALIDATED DRY_RUN_READY diff was supplied. A write is only ever applied from a diff a prior governed step validated against a real snapshot.',
      operatorActionNeeded: ['Produce a validated dry-run diff (POST /clover/validated-dry-run-diff) and pass it as validatedDryRunDiff before applying.'],
    };
  }
  const diff = input.validatedDiff;

  // 3. A write channel must exist, else fail closed with CONFIG_REQUIRED.
  if (resolution.channel === 'NONE') {
    return {
      ...base(input, 'NONE', resolution),
      ok: false,
      status: 'CLOVER_WRITE_CONFIG_REQUIRED',
      executionAllowed: false,
      applied: false,
      reason: 'The consent gate and the validated diff both passed, but there is no governed write channel: no live Clover login-portal session and no opted-in sealed API credential. Nothing was written.',
      operatorActionNeeded: [
        'PRIMARY: establish a governed Clover login-portal write session — log into Clover through a governed browser session with full write access, then expose its handle via SOLOMON_CLOVER_WRITE_PORTAL_SESSION so I can drive it.',
        'OPTIONAL FALLBACK: seal a Clover API credential (CLOVER_API_TOKEN + CLOVER_MERCHANT_ID) and explicitly opt in with SOLOMON_CLOVER_WRITE_API_FALLBACK=1. The API path is never required and never primary.',
      ],
    };
  }

  // 4. A channel exists — attempt the write through it, truthfully.
  if (resolution.channel === 'LOGIN_PORTAL') {
    return driveLoginPortalWrite(input, diff, resolution);
  }
  return applyViaApiFallback(input, diff, resolution);
}

/** Map a governed-browser write status onto honest, actionable operator guidance. */
function operatorActionForWriteStatus(status: string): string[] {
  switch (status) {
    case 'WRITE_SESSION_REQUIRED':
      return ['Open the governed Clover login portal (POST /api/connector-portal/clover/open with operatorConfirmed:true) and sign in ONCE; the validated diff then applies through that session. I never handle the password.'];
    case 'WRITE_BROWSER_UNAVAILABLE':
      return [`Install the managed browser runtime so I can drive the governed session — ${browserRuntimeInstallInstruction()}.`];
    case 'WRITE_NOT_SUPPORTED':
      return ['This operation has no scripted Clover login-portal write op yet. Add a verified op (with a saved-state confirmation signal) to the Clover adapter in login-portal-registry.ts.'];
    default:
      return ['The governed Clover write did not land. Review the reason, re-open the portal if the session went stale, and retry after confirming the change.'];
  }
}

/**
 * PRIMARY path: apply the validated diff through the operator's governed Clover
 * login-portal session — via the ONE shared governed browser-write runtime that
 * also backs /api/connector-portal, rather than a private stub.
 *
 * The runtime resolves the LIVE login session (keyed by provider/tenant/account),
 * drives the Clover adapter's verified write op headlessly, and reports
 * applied=true ONLY when the provider's own verifier confirms the change landed —
 * never a fabricated success. Absent a signed-in session it fails closed with an
 * honest WRITE_SESSION_REQUIRED, mapped here to CLOVER_WRITE_CONFIG_REQUIRED.
 */
async function driveLoginPortalWrite(
  input: CloverWriteApplyInput,
  diff: CloverValidatedDryRunDiff,
  resolution: CloverWriteChannelResolution,
): Promise<CloverWriteApplyResult> {
  const b = base(input, 'LOGIN_PORTAL', resolution);

  // A bound tenant is required: the governed session that applies the diff is
  // located by (provider, tenantId, account). Without it there is nothing to drive.
  const tenantId = String(input.tenantId ?? '').trim();
  if (!tenantId) {
    return {
      ...b, ok: false, status: 'CLOVER_WRITE_CONFIG_REQUIRED', executionAllowed: false, applied: false,
      reason: 'A bound tenant is required to locate the governed Clover login-portal session; none was supplied, so nothing was written.',
      operatorActionNeeded: ['Issue the apply from an authenticated tenant session so the governed login-portal session can be resolved.'],
    };
  }

  const adapter = getPortalAdapter('clover');
  if (!adapter) {
    return {
      ...b, ok: false, status: 'CLOVER_WRITE_CONFIG_REQUIRED', executionAllowed: false, applied: false,
      reason: 'No Clover adapter is registered in the login-portal registry, so the governed write runtime cannot be driven.',
      operatorActionNeeded: ['Register a Clover PortalProviderAdapter in login-portal-registry.ts.'],
    };
  }

  const account = String(input.account ?? diff.merchantName ?? 'default');
  const domain = String(input.domain ?? 'clover.com');
  const write = await driveGovernedWrite({
    provider: 'clover',
    adapter,
    action: 'apply-validated-diff',
    params: { diff: diff as unknown as Record<string, unknown> },
    domain,
    account,
    tenantId,
    userId: String(input.userId ?? 'operator'),
    operatorConfirmed: true,
  });

  const applied = write.applied === true;
  const status: CloverWriteApplyStatus =
    write.status === 'WRITE_APPLIED' ? 'EXECUTED'
      : write.status === 'WRITE_BROWSER_UNAVAILABLE' ? 'CLOVER_WRITE_BROWSER_UNAVAILABLE'
      : write.status === 'WRITE_SESSION_REQUIRED' ? 'CLOVER_WRITE_CONFIG_REQUIRED'
      : write.status === 'WRITE_NOT_SUPPORTED' ? 'CLOVER_WRITE_OPERATION_NOT_SUPPORTED'
      : 'CLOVER_APPLY_FAIL_CLOSED';

  return {
    ...b,
    ok: applied,
    status,
    executionAllowed: true,
    applied,
    reason: write.reason,
    operatorActionNeeded: applied ? [] : operatorActionForWriteStatus(write.status),
    ...(applied
      ? { receipt: { diffId: diff.diffId, operation: String(diff.operation), merchantName: String(diff.merchantName), appliedAt: new Date().toISOString() } }
      : {}),
  };
}

/**
 * OPTIONAL fallback: apply through a sealed Clover API credential.
 *
 * The vetted typed write lane (clover-write-lane.ts) covers item price/name/
 * availability writes. The current validated diff operation
 * (UPDATE_MODIFIER_GROUP_MAX_SELECTIONS) has no proven API write primitive, so
 * this refuses rather than invent a provider endpoint — the same doctrine the
 * generic transport enforces ("will not invent provider operations").
 */
async function applyViaApiFallback(
  input: CloverWriteApplyInput,
  diff: CloverValidatedDryRunDiff,
  resolution: CloverWriteChannelResolution,
): Promise<CloverWriteApplyResult> {
  return {
    ...base(input, 'API_FALLBACK', resolution),
    ok: false,
    status: 'CLOVER_WRITE_OPERATION_NOT_SUPPORTED',
    executionAllowed: true,
    applied: false,
    reason: `The optional Clover API fallback only executes typed item writes vetted by the write lane (price/name/availability). The operation "${diff.operation}" has no proven API write primitive, so nothing was sent to Clover.`,
    operatorActionNeeded: ['Use the primary governed login-portal write session for modifier-group changes, or add a snapshot-verified typed write primitive to clover-write-lane.ts before enabling an API path for this operation.'],
  };
}

export const CLOVER_WRITE_CONNECTOR_CONTRACT = {
  purpose: 'Governed apply of a validated Clover diff behind propose → confirm → execute, separated from the read-only connector.',
  primaryChannel: 'LOGIN_PORTAL',
  optionalFallbackChannel: 'API_FALLBACK',
  apiKeyNeverRequired: true,
  operatorConfirmationRequired: true,
  auditRequired: true,
  noAutoExecution: true,
  noFakeReadiness: true,
  failsClosedWithoutChannel: 'CLOVER_WRITE_CONFIG_REQUIRED',
} as const;

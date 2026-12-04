
// SOLOMON_EXTERNAL_PROVIDER_READINESS_PATCH_V1
function solomonExternalProviderReadinessPatch() {
  return getExternalProviderReadiness();
}

import { getExternalProviderReadiness } from '../runtime/external-provider-readiness.js';
import { Router, Request, Response } from 'express';
import { checkConnectorStatus, getCachedConnectorStatus, getProviderName } from '../providers/index.js';
import { getConfiguredConnectors } from '../providers/provider-registry.js';
import { getTenantLedgerCount } from '../storage/ledger.js';
import { listTenants } from '../storage/tenants.js';
import { getLicenseMode } from '../runtime/entitlement-engine.js';
import { getVersionVector } from '../runtime/update-engine.js';
import { RUNTIME_VERSION } from '../config/constants.js';
import type { NativeInternetHealthStatus, SystemStatus } from '../../../contracts/types.js';
import { resolveRuntimeSystemState } from '../runtime/system-state.js';
import { resolveExecutionMode } from '../runtime/action-authority.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { verifyGovernanceIntegrity } from '../runtime/integrity-verifier.js';
import { resolveRuntimeSurface } from '../runtime/runtime-surface.js';
import { getRuntimeEditionProfile } from '../runtime/edition-profile.js';
import { getBuildIdentity } from '../utils/build-identity.js';
import { buildReleaseReadinessStatus } from '../runtime/release-readiness.js';
import { buildOnlineRuntimeValidationStatus } from '../runtime/online-runtime-validation.js';
import { getConnectivityStatus, type SolomonConnectivityStatus } from '../runtime/internet-governance.js';
import type { OnlineRuntimeValidationStatus } from '../runtime/online-runtime-validation.js';
import { buildSelfAssessment, type DesktopHealthSnapshot } from '../runtime/self-assessment-engine.js';
// The route keeps its own short-TTL layer cache (below); every posted snapshot ALSO feeds the shared
// desktop-health cache so readers that never post one (a voice "what's broken" turn, feature readiness)
// see the same desktop truth.
import { cacheDesktopLayers as cacheSharedDesktopLayers } from '../runtime/desktop-health-cache.js';
import { getFeatureReadiness } from '../runtime/feature-readiness.js';
import { boundViewerTenantIdOrNull } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { authSessionMiddleware, getAuthenticatedSession, getRequestAuthenticatedSession } from '../runtime/account-auth.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { resolveAuthenticatedSession } from '../storage/auth-accounts.js';
import { acquireRuntimeHealth } from '../runtime/runtime-health-source.js';
import { streamSnapshots } from '../runtime/snapshot-event-stream.js';
import { onRuntimeStatusChanged } from '../runtime/status-changes.js';

export const healthRouter = Router();

// Protected observed status is separate from cheap, public startup liveness.
healthRouter.get('/events', authSessionMiddleware, async (req: Request, res: Response) => {
  let release = () => {};
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let stopAuthority = () => {};
  const cleanup = () => { release(); stopAuthority(); if (expiry) clearTimeout(expiry); };
  res.on('close', cleanup);
  res.on('finish', cleanup);
  res.on('error', cleanup);
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    const session = getAuthenticatedSession(res);
    const acquired = acquireRuntimeHealth(tenantId);
    release = acquired.release;
    const validSession = () => {
      const current = resolveAuthenticatedSession(session.sessionToken);
      return current?.account.defaultTenantId === tenantId && current.account.accountStatus === 'ACTIVE';
    };
    await acquired.source.ready;
    if (res.destroyed || res.writableEnded) { cleanup(); return; }
    if (!validSession()) { cleanup(); return res.status(401).json({ ok: false, error: 'auth_required' }); }
    stopAuthority = onRuntimeStatusChanged(() => { if (!validSession()) res.end(); });
    const scheduleExpiry = () => {
      const remaining = Date.parse(session.expiresAt) - Date.now();
      if (remaining <= 0) { res.end(); return; }
      expiry = setTimeout(scheduleExpiry, Math.min(2_147_483_647, remaining));
      expiry.unref?.();
    };
    scheduleExpiry();
    if (res.writableEnded) { cleanup(); return; }
    streamSnapshots(res, { event: 'health.snapshot',
      snapshot: () => {
        if (!validSession()) throw new Error('Health session is no longer authorized.');
        return acquired.source.snapshot();
      },
      subscribe: (changed) => acquired.source.subscribe(changed, () => res.end()),
    });
  } catch (error) {
    cleanup();
    if (res.headersSent) { res.end(); return; }
    if (sendTenantAccessDenied(res, error)) return;
    return res.status(503).json({ ok: false, error: 'HEALTH_SNAPSHOT_UNAVAILABLE' });
  }
});

function statusSummaryPlain(params: {
  systemMode: 'SAFE_MODE' | 'ACTIVE_MODE';
  operatorAuthMessage?: string;
  licenseSummaryPlain?: string;
  diagnosticSummaryPlain?: string;
  safeModeReason?: string | null;
  readinessPlain?: string;
  nativeInternetSummaryPlain?: string;
  executionMode: 'standard' | 'high-risk';
}): string {
  const modeLine = params.systemMode === 'SAFE_MODE'
    ? 'I am in safe mode.'
    : 'I am ready to use healthy external connectors.';
  const actionLine = params.executionMode === 'high-risk'
    ? 'High-risk action mode is on.'
    : 'Actions stay in plan-only mode.';
  return [
    modeLine,
    params.safeModeReason,
    params.nativeInternetSummaryPlain,
    params.readinessPlain,
    params.licenseSummaryPlain,
    params.diagnosticSummaryPlain,
    params.operatorAuthMessage,
    actionLine,
  ].filter(Boolean).join(' ');
}

export function buildNativeInternetHealthStatus(
  connectivity: SolomonConnectivityStatus,
  validation: OnlineRuntimeValidationStatus,
): NativeInternetHealthStatus {
  const validationConnectivity = validation.connectivity;
  const truthConsistent = Boolean(
    validationConnectivity
      && validationConnectivity.internetAccessEnabled === connectivity.internetAccessEnabled
      && validationConnectivity.internetActuallyUsed === connectivity.internetActuallyUsed
      && validationConnectivity.onlineConnectorValidated === connectivity.onlineConnectorValidated
      && validationConnectivity.runtimeMode === connectivity.runtimeMode
      && validationConnectivity.connectorStatus === connectivity.connectorStatus
      && validationConnectivity.internetAcquisitionState === connectivity.internetAcquisitionState
      && validation.internetValidated === connectivity.internetValidated
      && validation.gatewayValidated === connectivity.gatewayValidated
      && validation.gatewayProofId === connectivity.gatewayProofId,
  );
  const statusSummary = connectivity.runtimeMode === 'GOVERNED_ONLINE'
    ? `Native internet is GOVERNED_ONLINE with source proof ${connectivity.gatewayProofId ?? 'unavailable'}.`
    : connectivity.internetAccessEnabled
      ? 'Native internet permission is ON, but Solomon remains LOCAL_ONLY until governed source proof succeeds.'
      : 'Native internet permission is OFF; I am LOCAL_ONLY.';

  return {
    internetAccessEnabled: connectivity.internetAccessEnabled,
    internetValidated: connectivity.internetValidated,
    internetActuallyUsed: connectivity.internetActuallyUsed,
    onlineConnectorValidated: connectivity.onlineConnectorValidated,
    runtimeMode: connectivity.runtimeMode,
    onlinePermission: connectivity.internetAccessEnabled ? 'ON' : 'OFF',
    connectorStatus: connectivity.connectorStatus,
    internetAcquisitionState: connectivity.internetAcquisitionState,
    gatewayValidated: connectivity.gatewayValidated,
    gatewayProofId: connectivity.gatewayProofId,
    proofState: validation.proofState,
    truthConsistent,
    lastSuccessfulSourceAt: connectivity.lastSourceRecord?.timestamp ?? null,
    statusSummaryPlain: truthConsistent
      ? statusSummary
      : `${statusSummary} Health truth reconciliation failed; treat native internet readiness as BLOCKED.`,
  };
}

async function buildNativeInternetTruth(tenantId: string) {
  const connectivity = getConnectivityStatus(tenantId);
  const validation = await buildOnlineRuntimeValidationStatus(tenantId, { connectivity });
  return {
    validation,
    status: buildNativeInternetHealthStatus(connectivity, validation),
  };
}

function summarizeProviderState(connectors: Awaited<ReturnType<typeof getConfiguredConnectors>>) {
  const enabled = connectors.filter((connector) => connector.enabled);
  const nonLocal = enabled.filter((connector) => connector.type !== 'local');
  const executionMode: 'LOCAL' | 'PROVIDER' | 'MULTI' =
    nonLocal.length >= 2 ? 'MULTI' :
    nonLocal.length === 1 ? 'PROVIDER' : 'LOCAL';
  const providerLabel =
    executionMode === 'LOCAL'
      ? 'Solomon Core (local)'
      : executionMode === 'PROVIDER'
        ? enabled[0]?.label ?? enabled[0]?.type ?? 'provider'
        : `Multi-Model (${enabled.map((connector) => connector.label).join(', ')})`;
  const apiKeyPresent = enabled.some((connector) =>
    connector.type !== 'local' && Object.values(connector.auth).some((value) => value.trim().length > 0),
  );

  return {
    executionMode,
    providerLabel,
    apiKeyPresent,
    providerConfigured: connectors.length > 0,
    enabledCount: enabled.length,
  };
}

async function totalLedgerEvents(): Promise<number> {
  const tenants = listTenants();
  let total = 0;
  for (const tenant of tenants) {
    total += getTenantLedgerCount(tenant.id);
  }
  return total;
}

export async function buildHealthPayload() {
  const connectorActive = await checkConnectorStatus();
  const totalLedger = await totalLedgerEvents();
  const isProduction = process.env.SOLOMON_MODE === 'production';
  const runtimeState = await resolveRuntimeSystemState();
  const hasActiveBoundedLocal = runtimeState.enabledConnectors.some((connector) =>
    connector.type === 'localhost-llm' && runtimeState.activeConnectors.includes(connector.id),
  );
  const providerName = hasActiveBoundedLocal
    ? 'localhost-llm'
    : runtimeState.connectorSummary.externalConnectorReady
    ? await getProviderName()
    : 'local';
  const executionMode = resolveExecutionMode(process.env.SOLOMON_EXECUTION_MODE);
  const releaseReadiness = buildReleaseReadinessStatus({
    operatorAuth: runtimeState.operatorAuth,
    licenseActivation: runtimeState.licenseActivation,
    connectorSummary: runtimeState.connectorSummary,
  });
  const nativeInternetTruth = await buildNativeInternetTruth('primary');
  const onlineRuntimeValidation = nativeInternetTruth.validation;
  const nativeInternet = nativeInternetTruth.status;

  const status: SystemStatus = {
    connector: connectorActive ? 'ACTIVE' : 'OFFLINE',
    audit: totalLedger > 0 ? 'LIVE' : 'NO_EVENTS',
    auditEventCount: totalLedger,
    mode: isProduction ? 'PRODUCTION' : 'LOCAL',
    replay: totalLedger > 0 ? 'AVAILABLE' : 'UNAVAILABLE',
    runtimeSurface: resolveRuntimeSurface(),
    license: isProduction ? 'PRODUCTION' : 'LOCAL_DEPLOYMENT',
    providerName,
    lastChecked: new Date().toISOString(),
    executionMode,
    internetMode: nativeInternet.runtimeMode,
    internetPolicyMode: runtimeState.internetMode,
    nativeInternetMode: nativeInternet.runtimeMode,
    onlinePermission: nativeInternet.onlinePermission,
    connectorStatus: nativeInternet.connectorStatus,
    nativeInternet,
    runtimeEdition: runtimeState.runtimeEdition,
    systemMode: runtimeState.systemMode,
    warningFlags: runtimeState.warningFlags,
    safeModeReason: runtimeState.safeModeReason,
    operatorAuth: runtimeState.operatorAuth,
    licenseActivation: runtimeState.licenseActivation,
    diagnosticStatus: runtimeState.diagnosticStatus,
    licenseState: runtimeState.licenseActivation.activationState,
    diagnosticMode: runtimeState.diagnosticStatus.diagnosticMode,
    diagnosticExpiresAt: runtimeState.diagnosticStatus.diagnosticExpiresAt,
    externalConnectorReady: runtimeState.connectorSummary.externalConnectorReady,
    externalValidationPending: runtimeState.connectorSummary.externalValidationPending,
    pendingExternalValidationReason: runtimeState.connectorSummary.pendingExternalValidationReason,
    localCustomerReleaseReady: releaseReadiness.localCustomerReleaseReady,
    signedReleaseReady: releaseReadiness.signedReleaseReady,
    publicSaasReady: releaseReadiness.publicSaasReady,
    releaseReadiness,
    onlineRuntimeValidation,
    statusSummaryPlain: statusSummaryPlain({
      systemMode: runtimeState.systemMode,
      operatorAuthMessage: runtimeState.operatorAuth.message,
      licenseSummaryPlain: runtimeState.licenseActivation.summaryPlain,
      diagnosticSummaryPlain: runtimeState.diagnosticStatus.active ? runtimeState.diagnosticStatus.summaryPlain : '',
      safeModeReason: runtimeState.safeModeReason,
      nativeInternetSummaryPlain: nativeInternet.statusSummaryPlain,
      readinessPlain: runtimeState.connectorSummary.readinessPlain,
      executionMode,
    }),
    connectorSummary: runtimeState.connectorSummary,
    metaGovernance: runtimeState.metaGovernance,
  };

  return {
    ...status,
    licenseMode: getLicenseMode(),
  };
}

export async function buildIntegrityPayload() {
  const connectorState = getCachedConnectorStatus();
  const connectorActive = connectorState === true;
  const totalLedger = await totalLedgerEvents();
  const connectors = await getConfiguredConnectors();
  const providerState = summarizeProviderState(connectors);
  const runtimeState = await resolveRuntimeSystemState();
  const executionMode = resolveExecutionMode(process.env.SOLOMON_EXECUTION_MODE);
  const releaseReadiness = buildReleaseReadinessStatus({
    operatorAuth: runtimeState.operatorAuth,
    licenseActivation: runtimeState.licenseActivation,
    connectorSummary: runtimeState.connectorSummary,
  });
  const nativeInternetTruth = await buildNativeInternetTruth('primary');
  const onlineRuntimeValidation = nativeInternetTruth.validation;
  const nativeInternet = nativeInternetTruth.status;
  const ledgerAvailable = totalLedger >= 0;
  const integrity: 'OK' | 'DEGRADED' | 'OFFLINE' =
    connectorActive && ledgerAvailable ? 'OK' :
    connectorState === false ? 'DEGRADED' :
    'OFFLINE';
  const verification = verifyGovernanceIntegrity();

  return {
    version: RUNTIME_VERSION,
    buildIdentity: getBuildIdentity(),
    buildDate: getBuildIdentity().builtAt,
    runtimeMode: process.env.SOLOMON_MODE ?? 'local',
    configState: {
      envLoaded: true,
      providerConfigured: providerState.providerConfigured,
      apiKeyPresent: providerState.apiKeyPresent,
    },
    subsystems: {
      ledger: { available: ledgerAvailable, eventCount: totalLedger },
      certificates: { available: true },
      replay: { available: totalLedger > 0 },
      review: { available: true },
      connector: {
        available: connectorActive,
        state: connectorActive ? 'ACTIVE' : connectorState === false ? 'OFFLINE' : 'UNKNOWN',
        note: `${providerState.enabledCount} enabled connector(s)`,
      },
      divergenceEngine: { available: true, note: 'Deterministic synthesis rules active' },
      escalationEngine: { available: true, note: 'Rule-based PASS/REVIEW/HOLD posture engine active' },
      updateEngine: { available: true, versionVector: getVersionVector(), note: 'Signed upgrade lifecycle engine active' },
    },
    providerReadiness: {
      executionMode: providerState.executionMode,
      providerLabel: providerState.providerLabel,
      apiKeyPresent: providerState.apiKeyPresent,
    },
    actionAuthority: {
      executionMode,
      highRiskEnabled: executionMode === 'high-risk',
    },
    internetMode: nativeInternet.runtimeMode,
    internetPolicyMode: runtimeState.internetMode,
    nativeInternetMode: nativeInternet.runtimeMode,
    onlinePermission: nativeInternet.onlinePermission,
    connectorStatus: nativeInternet.connectorStatus,
    nativeInternet,
    operatorAuth: runtimeState.operatorAuth,
    licenseActivation: runtimeState.licenseActivation,
    diagnosticStatus: runtimeState.diagnosticStatus,
    licenseState: runtimeState.licenseActivation.activationState,
    diagnosticMode: runtimeState.diagnosticStatus.diagnosticMode,
    diagnosticExpiresAt: runtimeState.diagnosticStatus.diagnosticExpiresAt,
    connectorSummary: runtimeState.connectorSummary,
    localCustomerReleaseReady: releaseReadiness.localCustomerReleaseReady,
    signedReleaseReady: releaseReadiness.signedReleaseReady,
    publicSaasReady: releaseReadiness.publicSaasReady,
    releaseReadiness,
    onlineRuntimeValidation,
    metaGovernance: runtimeState.metaGovernance,
    systemMode: runtimeState.systemMode,
    warningFlags: runtimeState.warningFlags,
    safeModeReason: runtimeState.safeModeReason,
    externalValidationPending: runtimeState.connectorSummary.externalValidationPending,
    pendingExternalValidationReason: runtimeState.connectorSummary.pendingExternalValidationReason,
    statusSummaryPlain: statusSummaryPlain({
      systemMode: runtimeState.systemMode,
      operatorAuthMessage: runtimeState.operatorAuth.message,
      licenseSummaryPlain: runtimeState.licenseActivation.summaryPlain,
      diagnosticSummaryPlain: runtimeState.diagnosticStatus.active ? runtimeState.diagnosticStatus.summaryPlain : '',
      safeModeReason: runtimeState.safeModeReason,
      nativeInternetSummaryPlain: nativeInternet.statusSummaryPlain,
      readinessPlain: runtimeState.connectorSummary.readinessPlain,
      executionMode,
    }),
    integrity,
    tamperVerification: verification,
    licenseMode: getLicenseMode(),
    checkedAt: new Date().toISOString(),
  };
}

export async function buildHealthStatusPayload() {
  const connectorActive = getCachedConnectorStatus() ?? await checkConnectorStatus();
  const runtimeState = await resolveRuntimeSystemState().catch(() => null);
  const hasActiveBoundedLocal = runtimeState?.enabledConnectors?.some((connector) =>
    connector.type === 'localhost-llm' && runtimeState.activeConnectors.includes(connector.id),
  ) ?? false;
  const provider = hasActiveBoundedLocal
    ? 'localhost-llm'
    : runtimeState?.connectorSummary?.externalConnectorReady
    ? await getProviderName()
    : 'local';
  const executionMode = resolveExecutionMode(process.env.SOLOMON_EXECUTION_MODE);
  const releaseReadiness = runtimeState ? buildReleaseReadinessStatus({
    operatorAuth: runtimeState.operatorAuth,
    licenseActivation: runtimeState.licenseActivation,
    connectorSummary: runtimeState.connectorSummary,
  }) : null;
  const nativeInternetTruth = await buildNativeInternetTruth('primary');
  const onlineRuntimeValidation = nativeInternetTruth.validation;
  const nativeInternet = nativeInternetTruth.status;
  return {
    connector: connectorActive === true ? 'ACTIVE' : connectorActive === false ? 'OFFLINE' : 'UNKNOWN',
    provider,
    executionMode,
    runtimeSurface: resolveRuntimeSurface(),
    internetMode: nativeInternet.runtimeMode,
    internetPolicyMode: runtimeState?.internetMode ?? 'LOCAL_ONLY',
    nativeInternetMode: nativeInternet.runtimeMode,
    onlinePermission: nativeInternet.onlinePermission,
    connectorStatus: nativeInternet.connectorStatus,
    nativeInternet,
    runtimeEdition: runtimeState?.runtimeEdition ?? 'PAID_CORE',
    systemMode: runtimeState?.systemMode ?? 'SAFE_MODE',
    warningFlags: runtimeState?.warningFlags ?? [],
    safeModeReason: runtimeState?.safeModeReason ?? 'Runtime state unavailable',
    operatorAuth: runtimeState?.operatorAuth,
    licenseActivation: runtimeState?.licenseActivation,
    diagnosticStatus: runtimeState?.diagnosticStatus,
    licenseState: runtimeState?.licenseActivation?.activationState,
    diagnosticMode: runtimeState?.diagnosticStatus?.diagnosticMode ?? 'OFF',
    diagnosticExpiresAt: runtimeState?.diagnosticStatus?.diagnosticExpiresAt ?? null,
    externalConnectorReady: runtimeState?.connectorSummary?.externalConnectorReady ?? false,
    externalValidationPending: runtimeState?.connectorSummary?.externalValidationPending ?? true,
    pendingExternalValidationReason: runtimeState?.connectorSummary?.pendingExternalValidationReason ?? 'Runtime state unavailable',
    localCustomerReleaseReady: releaseReadiness?.localCustomerReleaseReady ?? false,
    signedReleaseReady: releaseReadiness?.signedReleaseReady ?? false,
    publicSaasReady: releaseReadiness?.publicSaasReady ?? false,
    releaseReadiness: releaseReadiness ?? undefined,
    onlineRuntimeValidation,
    statusSummaryPlain: statusSummaryPlain({
      systemMode: runtimeState?.systemMode ?? 'SAFE_MODE',
      operatorAuthMessage: runtimeState?.operatorAuth?.message,
      licenseSummaryPlain: runtimeState?.licenseActivation?.summaryPlain,
      diagnosticSummaryPlain: runtimeState?.diagnosticStatus?.active ? runtimeState.diagnosticStatus.summaryPlain : '',
      safeModeReason: runtimeState?.safeModeReason ?? 'Runtime state unavailable',
      nativeInternetSummaryPlain: nativeInternet.statusSummaryPlain,
      readinessPlain: runtimeState?.connectorSummary?.readinessPlain ?? 'Connector readiness is unknown right now.',
      executionMode,
    }),
    connectorSummary: runtimeState?.connectorSummary,
    metaGovernance: runtimeState?.metaGovernance,
    timestamp: new Date().toISOString(),
  };
}

healthRouter.get('/', (_req: Request, res: Response) => {
  // Liveness must never launch connector probes, internet validation or a full
  // ledger walk. The desktop polls this route while loading; the old deep check
  // caused overlapping synchronous audits that froze voice and rendering.
  return res.status(200).json({
    ok: true,
    data: {
      mode: process.env.SOLOMON_MODE === 'production' ? 'PRODUCTION' : 'LOCAL',
      runtimeSurface: resolveRuntimeSurface(),
      // Edition identity is environment-derived and has no I/O cost. Keep it on
      // the cheap liveness surface so a packaged Fabrication runtime cannot be
      // mistaken for paid core while deeper connector diagnostics are deferred.
      runtimeEdition: getRuntimeEditionProfile().editionId,
      lastChecked: new Date().toISOString(),
      statusSummaryPlain: 'Solomon runtime is accepting work. Deep diagnostics run only when requested.',
    },
    validator: 'liveness',
    runtime: 'patched',
  });
});

healthRouter.get('/integrity', async (req: Request, res: Response) => {
  if (req.query.full !== '1') {
    return res.status(200).json({
      ok: true,
      data: { integrity: 'DEFERRED', checkedAt: null, message: 'Deep integrity verification is available with ?full=1 and is not part of UI startup.' },
    });
  }
  try {
    return res.status(200).json({
      ok: true,
      data: await buildIntegrityPayload(),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

healthRouter.get('/status', async (_req: Request, res: Response) => {
  return res.status(200).json({
    ok: true,
    data: await buildHealthStatusPayload(),
  });
});

// A recently-POSTed desktop snapshot is cached briefly per tenant so a LATER self-assessment
// (e.g. `solomon gaps`, or the CLI, neither of which can read the Electron main process) still
// reports the voice/permissions/foundation layers from real desktop evidence — but ONLY while
// FRESH. Past the TTL it is dropped and those layers go back to UNREPORTED, so a closed desktop
// app can never leave a stale "microphone granted" claim standing. The desktop producer re-posts
// on a shorter interval than the TTL to keep the live state current: it re-reads locally every 45 s,
// POSTs on any change, and re-POSTs an unchanged snapshot every 60 s (desktop/desktop-snapshot-schedule.mjs
// SNAPSHOT_HEARTBEAT_MS). Those refresh posts say `report: false`, so they are cheap and the TTL stays
// short: a closed app's "microphone granted" claim is gone within 90 s.
export const DESKTOP_SNAPSHOT_TTL_MS = 90_000;

// The built self-assessment is cached per tenant + effective desktop snapshot for a short TTL (and a
// concurrent identical request shares the in-flight build), so a burst of readers — the CLI, a panel
// re-render, the desktop producer — costs one build, not one each. Any change of the posted layers is a
// different key, so a fresh snapshot is never answered from a stale report.
export const SELF_ASSESSMENT_CACHE_TTL_MS = 15_000;
const selfAssessmentCache = new Map<string, { at: number; value: Promise<unknown> }>();
let selfAssessmentBuilder: typeof buildSelfAssessment = buildSelfAssessment;
/** Test hooks: count/replace the (expensive) builder and clear the cache. */
export function __setSelfAssessmentBuilderForTest(builder: typeof buildSelfAssessment | null): void {
  selfAssessmentBuilder = builder ?? buildSelfAssessment;
  selfAssessmentCache.clear();
  desktopSnapshotCache.clear();
}
function cachedSelfAssessment(tenantId: string, desktop: DesktopHealthSnapshot | undefined, now: number): Promise<unknown> {
  const key = `${tenantId}|${JSON.stringify(desktop ?? null)}`;
  for (const [k, v] of selfAssessmentCache) if (now - v.at > SELF_ASSESSMENT_CACHE_TTL_MS) selfAssessmentCache.delete(k);
  const hit = selfAssessmentCache.get(key);
  if (hit) return hit.value;
  // The route already resolved the effective desktop against its own TTL: the engine must not fall back to
  // the shared desktop-health cache behind it (useDesktopCache: false).
  const value = selfAssessmentBuilder({ tenantId, desktop, useDesktopCache: false });
  selfAssessmentCache.set(key, { at: now, value });
  value.catch(() => selfAssessmentCache.delete(key)); // a failed build is never served from cache
  return value;
}
// Cached PER LAYER with its own timestamp, so a headless post (voice + foundation only, e.g. the CLI)
// and a live post (which also carries the macOS mic/screen TCC grant, e.g. the Electron app) COMPOSE
// instead of clobbering each other, and each layer expires on its own — a closed desktop app's
// permissions grant drops after the TTL while a still-fresh voice probe keeps reporting.
type CachedDesktopLayer = { value: unknown; at: number };
const desktopSnapshotCache = new Map<string, { voice?: CachedDesktopLayer; permissions?: CachedDesktopLayer; foundation?: CachedDesktopLayer }>();

function cacheDesktopLayers(tenantId: string, desktop: DesktopHealthSnapshot, now: number): void {
  const entry = desktopSnapshotCache.get(tenantId) ?? {};
  if (desktop.voice) entry.voice = { value: desktop.voice, at: now };
  if (desktop.permissions) entry.permissions = { value: desktop.permissions, at: now };
  if (desktop.foundation) entry.foundation = { value: desktop.foundation, at: now };
  desktopSnapshotCache.set(tenantId, entry);
}
function freshCachedDesktop(tenantId: string, now: number): DesktopHealthSnapshot | undefined {
  const entry = desktopSnapshotCache.get(tenantId);
  if (!entry) return undefined;
  const snap: Record<string, unknown> = {};
  for (const layer of ['voice', 'permissions', 'foundation'] as const) {
    const cached = entry[layer];
    if (cached && now - cached.at <= DESKTOP_SNAPSHOT_TTL_MS) snap[layer] = cached.value;
  }
  return Object.keys(snap).length ? (snap as DesktopHealthSnapshot) : undefined;
}

// Solomon's live cross-layer self-assessment (read-only). The Electron surface may POST/GET a
// desktop snapshot (voice + permissions + foundation) so those main-process layers are reported;
// with none, buildSelfAssessment marks them UNREPORTED (never assumed healthy).
async function respondSelfAssessment(req: Request, res: Response): Promise<Response> {
  try {
    // The self-assessment enumerates a tenant's connectors, unavailable capabilities,
    // provider/model posture and failure rationales — it is tenant-scoped diagnostic
    // disclosure. Never trust a caller-supplied tenantId: derive the tenant from an
    // authenticated session and fail closed. Public, non-tenant liveness lives on
    // '/api/health' and '/api/health/status'.
    const session = getRequestAuthenticatedSession(req);
    const suppliedTenantId =
      (typeof req.query.tenantId === 'string' && req.query.tenantId.trim().length > 0
        ? req.query.tenantId.trim()
        : (req.body && typeof req.body === 'object' && typeof (req.body as { tenantId?: unknown }).tenantId === 'string'
            ? ((req.body as { tenantId?: string }).tenantId ?? '').trim()
            : ''));
    if (!session) {
      return res.status(401).json({
        ok: false,
        error: 'auth_required',
        message: 'Tenant self-assessment requires an authenticated session. Public liveness is at /api/health and /api/health/status.',
      });
    }
    const sessionTenantId = session.account.defaultTenantId;
    if (suppliedTenantId && suppliedTenantId !== sessionTenantId) {
      return res.status(403).json({
        ok: false,
        error: 'TENANT_ACCESS_DENIED',
        message: 'The requested tenant does not match your authenticated tenant authority.',
      });
    }
    const bodyDesktop = (req.body && typeof req.body === 'object' ? (req.body as { desktop?: unknown }).desktop : undefined);
    const desktop = bodyDesktop && typeof bodyDesktop === 'object' ? (bodyDesktop as DesktopHealthSnapshot) : undefined;
    // Cache a freshly-posted snapshot; when none is posted, fall back to a still-FRESH cached one so a
    // later reader reports the same live desktop state (a stale one is dropped → UNREPORTED, not assumed).
    const now = Date.now();
    if (desktop) {
      cacheDesktopLayers(sessionTenantId, desktop, now);
      cacheSharedDesktopLayers(sessionTenantId, desktop, now);
    }
    // The desktop producer only refreshes the cached layers (`report: false`, or `reportOnly: true`):
    // answer at once, build nothing — building the full cross-layer assessment for a caller that discards
    // it was the most expensive part of the desktop's background load.
    const refreshOnly = (req.body as { report?: unknown; reportOnly?: unknown } | undefined);
    if (req.method === 'POST' && (refreshOnly?.report === false || refreshOnly?.reportOnly === true)) {
      return res.status(202).json({ ok: true, data: { cached: Boolean(desktop), layers: desktop ? Object.keys(desktop) : [], ttlMs: DESKTOP_SNAPSHOT_TTL_MS } });
    }
    // This caller sees its own posted layers MERGED OVER the still-fresh cached ones — so a headless
    // CLI post (voice + foundation) also reports a live Electron permissions grant that is still fresh,
    // and vice versa. Posted layers win; stale cached layers are simply absent → UNREPORTED (never assumed).
    const cachedFresh = freshCachedDesktop(sessionTenantId, now);
    const effectiveDesktop = (desktop || cachedFresh) ? { ...(cachedFresh ?? {}), ...(desktop ?? {}) } : undefined;
    return res.status(200).json({ ok: true, data: await cachedSelfAssessment(sessionTenantId, effectiveDesktop, now) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
}
healthRouter.get('/self-assessment', (req: Request, res: Response) => { void respondSelfAssessment(req, res); });

// FEATURE READINESS — read ONLY at the moment the operator tries to use a feature (the premature-use
// pop-up), never to narrate status. Cached; `?refresh=1` (sent when a use hit a not-ready feature) is
// the event that recomputes it. Carries no secrets: states, stable codes, one-line causes and fixes.
healthRouter.get('/feature-readiness', (req: Request, res: Response) => {
  void (async () => {
    try {
      // The tenant that receives readiness-change events is the one the SERVER binds to this request (an
      // authenticated account's tenant, or the local owner for a local guest), never a bare ?tenantId: a
      // caller naming a tenant it is not bound to still gets the (tenant-agnostic) snapshot, but no feed.
      const tenantId = boundViewerTenantIdOrNull(req, res, { includeQuery: true, guestTenantId: LOCAL_PRIMARY_TENANT });
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const data = await getFeatureReadiness({ refresh, tenantId: tenantId ?? undefined });
      res.status(200).json({ ok: true, data });
    } catch (error) {
      const normalized = normalizeDeterministicError(error);
      res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
    }
  })();
});
healthRouter.post('/self-assessment', (req: Request, res: Response) => { void respondSelfAssessment(req, res); });

healthRouter.get('/tamper', (_req: Request, res: Response) => {
  try {
    return res.status(200).json({
      ok: true,
      data: verifyGovernanceIntegrity(),
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

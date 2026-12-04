import { getConfiguredConnectors, getObservedConnectorHealth } from '../providers/provider-registry.js';
import { getTenantLedgerCount } from '../storage/ledger.js';
import { buildRuntimeSystemState } from './system-state.js';
import { resolveRuntimeSurface } from './runtime-surface.js';
import { resolveExecutionMode } from './action-authority.js';
import { getLicenseMode } from './entitlement-engine.js';
import { getConnectivityStatus } from './internet-governance.js';
import { onRuntimeStatusChanged } from './status-changes.js';
import { observeStatus } from './observed-status-source.js';

/** Observed facts only: no connector probe, integrity scan, raw record or secret. */
export async function buildObservedRuntimeHealth(tenantId: string) {
  const connectors = await getConfiguredConnectors();
  const observed = getObservedConnectorHealth();
  const state = buildRuntimeSystemState(connectors, observed);
  const count = getTenantLedgerCount(tenantId);
  const connectivity = getConnectivityStatus(tenantId);
  const boundedLocal = state.enabledConnectors.some((connector) => connector.type === 'localhost-llm' && state.activeConnectors.includes(connector.id));
  const activeTypes = state.enabledConnectors.filter((connector) => state.activeConnectors.includes(connector.id)).map((connector) => connector.type);
  const providerName = boundedLocal ? 'localhost-llm' : state.connectorSummary.externalConnectorReady
    ? activeTypes.filter((type) => type !== 'local').join(', ') : 'local';
  const production = process.env.SOLOMON_MODE === 'production';
  return {
    tenantId,
    connector: state.activeConnectors.length ? 'ACTIVE' as const : 'OFFLINE' as const,
    audit: count > 0 ? 'LIVE' as const : 'NO_EVENTS' as const,
    auditEventCount: count,
    replay: count > 0 ? 'AVAILABLE' as const : 'UNAVAILABLE' as const,
    mode: production ? 'PRODUCTION' as const : 'LOCAL' as const,
    license: production ? 'PRODUCTION' as const : 'LOCAL_DEPLOYMENT' as const,
    runtimeSurface: resolveRuntimeSurface(),
    runtimeEdition: state.runtimeEdition,
    providerName,
    systemMode: state.systemMode,
    safeModeReason: state.safeModeReason,
    operatorAuth: state.operatorAuth,
    executionMode: resolveExecutionMode(process.env.SOLOMON_EXECUTION_MODE),
    licenseMode: getLicenseMode(),
    licenseState: state.licenseActivation.activationState,
    licenseExpiresAt: state.licenseActivation.expiresAt,
    diagnosticMode: state.diagnosticStatus.diagnosticMode,
    diagnosticExpiresAt: state.diagnosticStatus.diagnosticExpiresAt,
    internetMode: connectivity.runtimeMode,
    internetPolicyMode: state.internetMode,
    onlinePermission: connectivity.internetAccessEnabled ? 'ON' as const : 'OFF' as const,
    connectorStatus: connectivity.connectorStatus,
    externalConnectorReady: state.connectorSummary.externalConnectorReady,
    // Unknown/failed external probes are never promoted to healthy by a view read.
    observation: 'COMPLETED_SOURCE_CHECKS' as const,
    lastChecked: new Date().toISOString(),
  };
}

type HealthSource = ReturnType<typeof createSource>;
const sources = new Map<string, { source: HealthSource; refs: number }>();
function createSource(tenantId: string) {
  return observeStatus({ build: () => buildObservedRuntimeHealth(tenantId),
    subscribe: (changed) => onRuntimeStatusChanged((tenant) => { if (!tenant || tenant === tenantId) changed(); }),
    signature: ({ lastChecked: _clock, ...status }) => JSON.stringify(status),
    deadline: (status) => {
      const dates = [status.licenseExpiresAt, status.diagnosticExpiresAt].map((date) => date ? Date.parse(date) : NaN).filter((date) => date > Date.now());
      return dates.length ? Math.min(...dates) : null;
    },
  });
}
export function acquireRuntimeHealth(tenantId: string) {
  let entry = sources.get(tenantId);
  if (!entry) { entry = { source: createSource(tenantId), refs: 0 }; sources.set(tenantId, entry); }
  entry.refs++;
  let released = false;
  return { source: entry.source, release() {
    if (released) return;
    released = true;
    if (--entry.refs === 0) { entry.source.close(); sources.delete(tenantId); }
  } };
}

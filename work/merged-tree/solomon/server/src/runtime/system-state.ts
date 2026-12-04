
// SOLOMON_EXTERNAL_PROVIDER_READINESS_PATCH_V1
function solomonExternalProviderReadinessPatch() {
  return getExternalProviderReadiness();
}

import { getExternalProviderReadiness } from './external-provider-readiness.js';
import type {
  DiagnosticModeStatus,
  InternetModeToggle,
  OperatorAuthState,
  ProductLicenseStatus,
  SystemMode,
} from '../../../contracts/types.js';
import { buildActivationGuide } from '../providers/activation-guide.js';
import type { ProviderConnectorConfig, ProviderHealthResult } from '../providers/contracts.js';
import { getConfiguredConnectors, getConnectorHealthById, getProviderCatalog } from '../providers/provider-registry.js';
import { resolveDiagnosticModeStatus } from './diagnostic-mode.js';
import { getRuntimeEditionProfile } from './edition-profile.js';
import { getRuntimePreferences } from './runtime-preferences.js';
import { resolveOperatorAuthState } from './operator-auth.js';
import { resolveProductLicenseStatus } from './product-license.js';
import { getNetworkPolicyMode } from './network-policy.js';
import { buildMetaGovernanceStatus } from './control-plane/overview.js';
import type { MetaGovernanceStatus, RuntimeEditionId } from '../../../contracts/types.js';

export interface RuntimeSystemState {
  runtimeEdition: RuntimeEditionId;
  systemMode: SystemMode;
  internetMode: InternetModeToggle;
  safeModeReason: string | null;
  warningFlags: string[];
  totalConfigured: number;
  totalEnabled: number;
  enabledConnectors: ProviderConnectorConfig[];
  activeConnectors: string[];
  degradedConnectors: string[];
  failedConnectors: string[];
  offlineConnectors: string[];
  disabledConnectors: string[];
  activeExternalConnectors: string[];
  connectorReadiness: 'NO_ENABLED_CONNECTORS' | 'LOCAL_ONLY' | 'EXTERNAL_READY' | 'EXTERNAL_DEGRADED';
  connectorSummary: {
    totalConfigured: number;
    totalEnabled: number;
    draft: number;
    incomplete: number;
    readyForValidation: number;
    validated: number;
    activeLifecycle: number;
    failedLifecycle: number;
    disabledLifecycle: number;
    active: number;
    degraded: number;
    failed: number;
    offline: number;
    disabled: number;
    readiness: 'NO_ENABLED_CONNECTORS' | 'LOCAL_ONLY' | 'EXTERNAL_READY' | 'EXTERNAL_DEGRADED';
    activeExternal: number;
    externalValidationPending: boolean;
    pendingExternalValidationReason: string | null;
    externalConnectorReady: boolean;
    readinessPlain: string;
  };
  operatorAuth: OperatorAuthState;
  licenseActivation: ProductLicenseStatus;
  diagnosticStatus: DiagnosticModeStatus;
  metaGovernance: MetaGovernanceStatus;
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function connectorHealth(
  connector: ProviderConnectorConfig,
  healthById: Map<string, ProviderHealthResult>,
): ProviderHealthResult | undefined {
  return healthById.get(connector.id);
}

function readinessPlain(
  readiness: RuntimeSystemState['connectorReadiness'],
  activeExternalCount: number,
  boundedLocalCount: number,
  policyMode: ReturnType<typeof getNetworkPolicyMode>,
): string {
  if (policyMode === 'OFFLINE') {
    return 'Offline mode is on. I am using deterministic local reasoning only, with no network calls.';
  }
  if (policyMode === 'SAFE_LOCAL') {
    return boundedLocalCount > 0
      ? 'Safe local mode is on. I can use the bounded localhost LLM while cloud connectors stay blocked.'
      : 'Self-hosted local model is ready. I am using the configured local LLM provider for local reasoning.';
  }
  if (readiness === 'NO_ENABLED_CONNECTORS') {
    return 'No connectors are turned on. I will stay in safe local mode.';
  }
  if (readiness === 'LOCAL_ONLY') {
    return 'I am usable in safe local mode right now. External connectors activate only when provider keys are present and connector health passes.';
  }
  if (readiness === 'EXTERNAL_DEGRADED') {
    return 'External connectors need attention right now, but I can still operate using healthy local reasoning paths.';
  }
  return activeExternalCount === 1
    ? '1 external connector is healthy and ready.'
    : `${activeExternalCount} external connectors are healthy and ready.`;
}

export function buildRuntimeSystemState(
  connectors: ProviderConnectorConfig[],
  healthById: Map<string, ProviderHealthResult>,
  lifecycleGuides: Map<string, ReturnType<typeof buildActivationGuide>> = new Map(),
): RuntimeSystemState {
  const networkPolicyMode = getNetworkPolicyMode();
  const runtimePreferences = getRuntimePreferences();
  const editionProfile = getRuntimeEditionProfile();
  const operatorAuth = resolveOperatorAuthState();
  const licenseActivation = resolveProductLicenseStatus();
  const diagnosticStatus = resolveDiagnosticModeStatus();
  const enabledConnectors = connectors.filter((connector) => connector.enabled);
  const activeConnectors: string[] = [];
  const degradedConnectors: string[] = [];
  const failedConnectors: string[] = [];
  const offlineConnectors: string[] = [];
  const disabledConnectors = connectors.filter((connector) => !connector.enabled).map((connector) => connector.id);
  const warningFlags: string[] = [
    ...operatorAuth.warningFlags,
    ...licenseActivation.warningFlags,
    ...diagnosticStatus.warningFlags,
  ];

  for (const connector of enabledConnectors) {
    const health = connectorHealth(connector, healthById);
    if (connector.connectorType === 'internal_service' && connector.type === 'local') {
      activeConnectors.push(connector.id);
      continue;
    }

    if (!health) {
      offlineConnectors.push(connector.id);
      warningFlags.push(`CONNECTOR_OFFLINE:${connector.id}`);
      continue;
    }

    if (health.state === 'ACTIVE') {
      activeConnectors.push(connector.id);
      continue;
    }

    if (health.state === 'DEGRADED') {
      degradedConnectors.push(connector.id);
      warningFlags.push(`CONNECTOR_DEGRADED:${connector.id}`);
      continue;
    }

    if (health.state === 'FAILED') {
      failedConnectors.push(connector.id);
      warningFlags.push(`CONNECTOR_FAILED:${connector.id}`);
      continue;
    }

    offlineConnectors.push(connector.id);
    warningFlags.push(`CONNECTOR_OFFLINE:${connector.id}`);
  }

  const enabledExternal = enabledConnectors.filter((connector) => connector.connectorType !== 'internal_service');
  const enabledBoundedLocal = enabledConnectors.filter((connector) => connector.type === 'localhost-llm');
  const activeExternalConnectors = activeConnectors.filter((connectorId) =>
    enabledExternal.some((connector) => connector.id === connectorId),
  );
  const activeBoundedLocalConnectors = activeConnectors.filter((connectorId) =>
    enabledBoundedLocal.some((connector) => connector.id === connectorId),
  );
  const lifecycleCounts = {
    draft: 0,
    incomplete: 0,
    readyForValidation: 0,
    validated: 0,
    activeLifecycle: 0,
    failedLifecycle: 0,
    disabledLifecycle: 0,
  };

  for (const connector of connectors) {
    const guide = lifecycleGuides.get(connector.id);
    switch (guide?.connectorState) {
      case 'draft':
        lifecycleCounts.draft += 1;
        break;
      case 'incomplete':
        lifecycleCounts.incomplete += 1;
        break;
      case 'ready_for_validation':
        lifecycleCounts.readyForValidation += 1;
        break;
      case 'validated':
        lifecycleCounts.validated += 1;
        break;
      case 'active':
        lifecycleCounts.activeLifecycle += 1;
        break;
      case 'failed':
        lifecycleCounts.failedLifecycle += 1;
        break;
      case 'disabled':
        lifecycleCounts.disabledLifecycle += 1;
        break;
      default:
        break;
    }
  }

  let safeModeReason: string | null = null;
  let connectorReadiness: RuntimeSystemState['connectorReadiness'] = 'EXTERNAL_READY';
  if (networkPolicyMode === 'OFFLINE') {
    safeModeReason = 'Offline mode is on. Solomon Core is the only allowed reasoning path.';
    warningFlags.push('OFFLINE_MODE_ACTIVE');
    connectorReadiness = 'LOCAL_ONLY';
  } else if (networkPolicyMode === 'SAFE_LOCAL') {
    safeModeReason = activeBoundedLocalConnectors.length > 0
      ? 'Safe local mode is on. Only Solomon Core and localhost-only bounded LLM connectors are allowed.'
      : 'Self-hosted local model is ready. I am using the configured local LLM provider for local reasoning.';
    warningFlags.push('SELF_HOSTED_LOCAL_READY');
    connectorReadiness = 'LOCAL_ONLY';
  } else if (enabledConnectors.length === 0) {
    safeModeReason = 'No connectors are enabled. I am operating in deterministic local SAFE MODE.';
    warningFlags.push('NO_ENABLED_CONNECTORS');
    connectorReadiness = 'NO_ENABLED_CONNECTORS';
  } else if (enabledExternal.length === 0) {
    safeModeReason = 'External provider status is key-gated. If Anthropic/OpenAI keys are present, External connectors remain locked unless explicitly activated.';
    warningFlags.push('SAFE_MODE_LOCAL_ONLY');
    connectorReadiness = 'LOCAL_ONLY';
  } else if (activeExternalConnectors.length === 0) {
    safeModeReason = 'External connectors are unavailable or degraded. I am operating in deterministic local SAFE MODE.';
    warningFlags.push('SAFE_MODE_EXTERNAL_UNAVAILABLE');
    connectorReadiness = 'EXTERNAL_DEGRADED';
  }
  const externalValidationPending = unique(activeExternalConnectors).length === 0;
  const pendingExternalValidationReason =
    enabledExternal.length === 0
      ? 'No external connectors are enabled yet. External partner validation is still pending.'
      : unique(activeExternalConnectors).length === 0
        ? 'External connectors are configured but not yet healthy and active. External partner validation is still pending.'
        : null;

  return {
    runtimeEdition: editionProfile.editionId,
    systemMode: safeModeReason ? 'SAFE_MODE' : 'ACTIVE_MODE',
    internetMode: runtimePreferences.internetMode,
    safeModeReason,
    warningFlags: unique(warningFlags),
    totalConfigured: connectors.length,
    totalEnabled: enabledConnectors.length,
    enabledConnectors,
    activeConnectors: unique(activeConnectors),
    degradedConnectors: unique(degradedConnectors),
    failedConnectors: unique(failedConnectors),
    offlineConnectors: unique(offlineConnectors),
    disabledConnectors: unique(disabledConnectors),
    activeExternalConnectors: unique(activeExternalConnectors),
    connectorReadiness,
    connectorSummary: {
      totalConfigured: connectors.length,
      totalEnabled: enabledConnectors.length,
      draft: lifecycleCounts.draft,
      incomplete: lifecycleCounts.incomplete,
      readyForValidation: lifecycleCounts.readyForValidation,
      validated: lifecycleCounts.validated,
      activeLifecycle: lifecycleCounts.activeLifecycle,
      failedLifecycle: lifecycleCounts.failedLifecycle,
      disabledLifecycle: lifecycleCounts.disabledLifecycle,
      active: unique(activeConnectors).length,
      degraded: unique(degradedConnectors).length,
      failed: unique(failedConnectors).length,
      offline: unique(offlineConnectors).length,
      disabled: unique(disabledConnectors).length,
      readiness: connectorReadiness,
      activeExternal: unique(activeExternalConnectors).length,
      externalValidationPending,
      pendingExternalValidationReason,
      externalConnectorReady: unique(activeExternalConnectors).length > 0,
      readinessPlain: readinessPlain(
        connectorReadiness,
        unique(activeExternalConnectors).length,
        unique(activeBoundedLocalConnectors).length,
        networkPolicyMode,
      ),
    },
    operatorAuth,
    licenseActivation,
    diagnosticStatus,
    metaGovernance: buildMetaGovernanceStatus(),
  };
}

export async function resolveRuntimeSystemState(options: { skipConnectorProbes?: boolean } = {}): Promise<RuntimeSystemState> {
  const connectors = await getConfiguredConnectors();
  const healthById = options.skipConnectorProbes ? new Map<string, ProviderHealthResult>() : await getConnectorHealthById(connectors);
  const catalog = await getProviderCatalog();
  const lifecycleGuides = new Map(
    connectors.map((connector) => {
      const descriptor = catalog.find((entry) => entry.type === connector.type);
      const guide = descriptor
        ? buildActivationGuide({
            connector,
            descriptor,
            health: healthById.get(connector.id),
          })
        : buildActivationGuide({
            connector,
            descriptor: {
              type: connector.type,
              connectorType: connector.connectorType,
              label: connector.label,
              description: '',
              defaultModel: connector.model,
              supportsModel: Boolean(connector.model),
              supportsEndpoint: Boolean(connector.baseUrl),
              supportsBaseUrl: Boolean(connector.baseUrl),
              defaultAuthType: connector.authType,
              allowedAuthTypes: [connector.authType],
              capabilities: {
                declared: connector.capabilities,
                textGeneration: connector.capabilities.includes('text_generation'),
                structuredJson: connector.capabilities.includes('structured_json'),
                toolCalling: connector.capabilities.includes('tool_calling'),
                imageInput: connector.capabilities.includes('image_input'),
                streaming: connector.capabilities.includes('streaming'),
                contextWindow: null,
              },
              defaultCapabilities: connector.capabilities,
              supportedCapabilities: connector.capabilities,
              authFields: [],
              authFieldMap: { [connector.authType]: [] },
              configFields: [],
              routeFields: [],
              metadataFields: [],
              healthCheckDescription: '',
            },
            health: healthById.get(connector.id),
          });
      return [connector.id, guide] as const;
    }),
  );
  return buildRuntimeSystemState(connectors, healthById, lifecycleGuides);
}









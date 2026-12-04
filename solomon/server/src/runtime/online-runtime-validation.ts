import type { ExternalProviderReadiness } from './external-provider-readiness.js';
import { getExternalProviderReadiness } from './external-provider-readiness.js';
import { getConnectivityStatus, type SolomonConnectivityStatus } from './internet-governance.js';
import { getOllamaLocalProviderStatus, type OllamaLocalProviderStatus } from './ollama-local-provider.js';
import { NATIVE_INTERNET_BOUNDARY_CONTRACT, externalProviderConfigHoldDisclosure } from './native-internet-policy.js';

export type OnlineProofState = 'PROVED' | 'BLOCKED';
export type ProofLaneState = 'PASS' | 'FAIL' | 'CONFIG_HOLD';

export interface ProofLaneStatus {
  state: ProofLaneState;
  summary: string;
  blocker: string | null;
}

export interface OnlineRuntimeValidationStatus {
  internetValidated: boolean;
  connectorReady: boolean;
  providerReady: boolean;
  ollamaReady: boolean;
  gatewayValidated: boolean;
  gatewayProofId: string | null;
  gatewayExtractionState: string | null;
  proofState: OnlineProofState;
  proofLanes: {
    nativeInternetRetrieval: ProofLaneStatus;
    localGovernedReasoning: ProofLaneStatus;
    externalProviderReasoning: ProofLaneStatus;
  };
  releaseBlockingBlockers: string[];
  configurationHolds: string[];
  statusFlags: {
    internet: 'INTERNET_VALIDATED' | 'INTERNET_UNPROVEN';
    connector: 'CONNECTOR_READY' | 'CONNECTOR_BLOCKED';
    provider: 'PROVIDER_READY' | 'PROVIDER_KEY_MISSING_OR_DISABLED';
    ollama: 'OLLAMA_READY' | 'OLLAMA_BLOCKED';
  };
  blockers: string[];
  connectivity: Pick<
    SolomonConnectivityStatus,
    | 'internetAccessEnabled'
    | 'internetActuallyUsed'
    | 'onlineConnectorValidated'
    | 'runtimeMode'
    | 'connectorStatus'
    | 'internetAcquisitionState'
  >;
  providerReadiness: ExternalProviderReadiness;
  ollamaStatus: OllamaLocalProviderStatus;
  nativeInternetBoundary: typeof NATIVE_INTERNET_BOUNDARY_CONTRACT;
  checkedAt: string;
}

function proofBackedInternetReady(connectivity: SolomonConnectivityStatus): boolean {
  const source = connectivity.lastSourceRecord;
  return Boolean(
    connectivity.internetValidated === true
      && source
      && source.extractionStatus === 'SOURCE_EXTRACTED'
      && Number(source.statusCode) >= 200
      && Number(source.statusCode) < 400
      && Number(source.contentLength) > 0
      && typeof source.auditHash === 'string'
      && source.auditHash.length > 0
      && connectivity.gatewayProofId
  );
}

export async function buildOnlineRuntimeValidationStatus(
  tenantId: string,
  options: { ollamaTimeoutMs?: number; connectivity?: SolomonConnectivityStatus } = {},
): Promise<OnlineRuntimeValidationStatus> {
  if (!tenantId.trim()) throw new Error('FAIL_CLOSED: tenantId is required for online runtime validation.');
  const connectivity = options.connectivity ?? getConnectivityStatus(tenantId);
  const providerReadiness = getExternalProviderReadiness();
  const ollamaStatus = await getOllamaLocalProviderStatus({ timeoutMs: options.ollamaTimeoutMs ?? 1200 });
  const internetValidated = proofBackedInternetReady(connectivity);
  const connectorReady = Boolean(
    internetValidated
      && connectivity.internetAccessEnabled
      && connectivity.internetActuallyUsed
      && connectivity.onlineConnectorValidated
      && connectivity.gatewayValidated
      && connectivity.connectorStatus === 'ONLINE_READY',
  );
  const providerReady = providerReadiness.externalProviderUnlocked === true;
  const ollamaReady = ollamaStatus.ok === true && ollamaStatus.modelCount > 0;
  const releaseBlockingBlockers = [
    internetValidated ? null : 'INTERNET_UNPROVEN: no governed SOURCE_EXTRACTED acquisition proof is present.',
    connectorReady ? null : 'CONNECTOR_BLOCKED: online connector is not ready without enabled runtime permission and gateway proof.',
  ].filter(Boolean) as string[];
  const configurationHolds = [
    providerReady ? null : `EXTERNAL_PROVIDER_CONFIG_HOLD: ${providerReadiness.externalProviderReason}`,
    ollamaReady ? null : `OLLAMA_CONFIG_HOLD: ${ollamaStatus.error ?? 'no local model proof available.'}`,
  ].filter(Boolean) as string[];

  return {
    internetValidated,
    connectorReady,
    providerReady,
    ollamaReady,
    gatewayValidated: connectivity.gatewayValidated,
    gatewayProofId: connectivity.gatewayProofId,
    gatewayExtractionState: connectivity.gatewayExtractionState,
    proofState: internetValidated && connectorReady ? 'PROVED' : 'BLOCKED',
    proofLanes: {
      nativeInternetRetrieval: {
        state: internetValidated && connectorReady ? 'PASS' : 'FAIL',
        summary: internetValidated && connectorReady
          ? 'Native public web retrieval produced governed SOURCE_EXTRACTED evidence from this device runtime.'
          : 'Native internet retrieval is not proven until a governed SOURCE_EXTRACTED acquisition exists.',
        blocker: internetValidated && connectorReady ? null : releaseBlockingBlockers.join('; '),
      },
      localGovernedReasoning: {
        state: 'PASS',
        summary: 'Local governed reasoning remains available with no external LLM provider tokens required.',
        blocker: null,
      },
      externalProviderReasoning: {
        state: providerReady ? 'PASS' : 'CONFIG_HOLD',
        summary: providerReady
          ? 'External provider reasoning is unlocked only for explicit configured provider checks.'
          : externalProviderConfigHoldDisclosure(),
        blocker: providerReady ? null : providerReadiness.externalProviderReason,
      },
    },
    releaseBlockingBlockers,
    configurationHolds,
    statusFlags: {
      internet: internetValidated ? 'INTERNET_VALIDATED' : 'INTERNET_UNPROVEN',
      connector: connectorReady ? 'CONNECTOR_READY' : 'CONNECTOR_BLOCKED',
      provider: providerReady ? 'PROVIDER_READY' : 'PROVIDER_KEY_MISSING_OR_DISABLED',
      ollama: ollamaReady ? 'OLLAMA_READY' : 'OLLAMA_BLOCKED',
    },
    blockers: releaseBlockingBlockers,
    connectivity: {
      internetAccessEnabled: connectivity.internetAccessEnabled,
      internetActuallyUsed: connectivity.internetActuallyUsed,
      onlineConnectorValidated: connectivity.onlineConnectorValidated,
      runtimeMode: connectivity.runtimeMode,
      connectorStatus: connectivity.connectorStatus,
      internetAcquisitionState: connectivity.internetAcquisitionState,
    },
    providerReadiness,
    ollamaStatus,
    nativeInternetBoundary: NATIVE_INTERNET_BOUNDARY_CONTRACT,
    checkedAt: new Date().toISOString(),
  };
}

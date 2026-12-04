// SOLOMON_EXTERNAL_PROVIDER_READINESS_PATCH_V1
function solomonExternalProviderReadinessPatch() {
  return getExternalProviderReadiness();
}

import { getExternalProviderReadiness } from '../runtime/external-provider-readiness.js';
import { Router, Request, Response } from 'express';
import { buildActivationGuide } from '../providers/activation-guide.js';
import { buildConnectorStatusSummary } from '../providers/status-summary.js';
import { resetProvider } from '../providers/index.js';
import {
  assertValidConnectorCollection,
  buildConnectorViews,
  readCurrentConnectorCollection,
  readEnvFile,
  readRuntimeConnectorConfig,
  saveConnectorCollection,
  validateConnectorCollection,
  writeEnvFile,
} from '../providers/config-store.js';
import { getConnectorHealthById, getProviderCatalog, testConnectorDefinition } from '../providers/provider-registry.js';
import type {
  ProviderActivationGuide,
  ProviderCatalogEntry,
  ProviderConnectorConfig,
  ProviderConnectorInput,
  ProviderServiceRecognitionResult,
  ProviderServiceRecognitionInput,
} from '../providers/contracts.js';
import { getKnownServiceCatalog, recognizeServiceInput } from '../providers/service-intelligence.js';
import { normalizeConnectorHealthResult } from '../providers/health-classification.js';
import { requireLicensedCapability } from '../runtime/product-license.js';
import { discoverLocalApiKeys, useDiscoveredApiKey } from '../runtime/local-key-discovery.js';
import { getRuntimePreferences, setInternetMode } from '../runtime/runtime-preferences.js';
import { resolveRuntimeSystemState } from '../runtime/system-state.js';
import { resolveRuntimeSurface } from '../runtime/runtime-surface.js';
import { getRuntimeEditionProfile, listCoreSubsystems } from '../runtime/edition-profile.js';
import { recordFirstConnectorActivation } from '../storage/first-run.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import {
  activateServiceConnection,
  listServiceActionContracts,
  listServiceConnections,
  testServiceConnection,
} from '../runtime/service-connections.js';
import { invokeServiceAction } from '../runtime/service-action-executor.js';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import {
  POE_CONNECTOR_TYPE,
  POE_PRIMARY_CONNECTOR_ID,
  assessPoeEgress,
  poeChatCompletion,
  poeDefaultModel,
  poeListModels,
  poeStatus,
  resolvePoeCredentials,
} from '../runtime/inference/poe-provider.js';

export const configRouter = Router();
const SUPPORT_URL = 'https://www.ronininc.org';
const SUPPORT_MESSAGE = 'Need help with Solomon? Go to www.ronininc.org.';

function runtimeStatusSummaryPlain(params: {
  systemMode: 'SAFE_MODE' | 'ACTIVE_MODE';
  readinessPlain: string;
  operatorAuthMessage: string;
  licenseSummaryPlain: string;
  diagnosticSummaryPlain?: string;
  safeModeReason: string | null;
  executionMode: string;
}): string {
  const actionLine = params.executionMode === 'high-risk'
    ? 'High-risk action mode is on.'
    : 'Actions stay in plan-only mode.';
  return [
    params.systemMode === 'SAFE_MODE'
      ? 'I am in safe mode.'
      : 'I can use healthy external connectors.',
    params.safeModeReason,
    params.readinessPlain,
    params.licenseSummaryPlain,
    params.diagnosticSummaryPlain,
    params.operatorAuthMessage,
    actionLine,
  ].filter(Boolean).join(' ');
}

function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 4) return '********';
  return `********${key.slice(-4)}`;
}

function parseTypes(raw: string): string[] {
  return raw
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

function byType(connectors: ProviderConnectorConfig[], type: string): ProviderConnectorConfig | undefined {
  return [...connectors]
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .find((connector) => connector.type === type);
}

function defaultConnectorId(type: string, index: number): string {
  if (type === 'local') return 'local-core';
  return `${type}-${index + 1}`;
}

function catalogMap(catalog: ProviderCatalogEntry[]): Map<string, ProviderCatalogEntry> {
  return new Map(catalog.map((entry) => [entry.type, entry]));
}

function hasRecognitionSignal(input: ProviderServiceRecognitionInput): boolean {
  return [
    input.serviceName,
    input.endpoint,
    input.label,
    input.model,
    input.serviceDescription,
    input.storageDescription,
    ...(input.authHints ?? []),
  ].some((value) => typeof value === 'string' && value.trim().length > 0);
}

function byId(connectors: ProviderConnectorConfig[], id: string): ProviderConnectorConfig | undefined {
  return connectors.find((connector) => connector.id === id);
}

function mergeConnector(connectors: ProviderConnectorConfig[], next: ProviderConnectorConfig): ProviderConnectorConfig[] {
  const existingIndex = connectors.findIndex((connector) => connector.id === next.id);
  if (existingIndex === -1) return [...connectors, next];
  const updated = [...connectors];
  updated[existingIndex] = next;
  return updated;
}

function dedupe(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function firstEnabledExternalConnector(connectors: ProviderConnectorConfig[]): ProviderConnectorConfig | undefined {
  return [...connectors]
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .find((connector) => connector.enabled && connector.type !== 'local' && connector.connectorType !== 'internal_service');
}

function isExternalConnector(connector: ProviderConnectorConfig | ProviderConnectorInput): boolean {
  return connector.type !== 'local' && connector.connectorType !== 'internal_service';
}

function assertLicensedExternalConnector(connector: ProviderConnectorConfig | ProviderConnectorInput): void {
  if (isExternalConnector(connector)) {
    requireLicensedCapability('external_connectors');
  }
}

function assertLicensedExecutionMode(mode: string | undefined): void {
  if ((mode ?? '').trim().toLowerCase() === 'high-risk') {
    requireLicensedCapability('high_risk');
  }
}

function failedHealth(
  connector: ProviderConnectorConfig,
  state: 'DEGRADED' | 'FAILED',
  message: string,
) {
  return normalizeConnectorHealthResult({
    connectorId: connector.id,
    adapterType: connector.type,
    connectorType: connector.connectorType,
    connectorLabel: connector.label,
    providerId: connector.id,
    providerType: connector.type,
    providerLabel: connector.label,
    state,
    checkedAt: new Date().toISOString(),
    message,
  });
}

function recognizeConnector(
  connector: ProviderConnectorConfig,
  catalog: ProviderCatalogEntry[],
  existing: ProviderConnectorConfig[],
): ProviderServiceRecognitionResult {
  return recognizeServiceInput({
    serviceName: connector.type,
    label: connector.label,
    endpoint: connector.baseUrl ?? connector.endpoint,
    model: connector.model,
    authHints: Object.keys(connector.auth ?? {}),
    serviceDescription: [
      connector.connectorType ?? '',
      ...(connector.capabilities ?? []),
    ].join(' '),
  }, catalog, existing);
}

function mergeRecognitionGuide(
  recognition: ProviderServiceRecognitionResult,
  activationGuide: ProviderActivationGuide,
  warnings: string[],
): ProviderServiceRecognitionResult {
  const nextWarnings = dedupe([
    ...recognition.validationWarnings,
    ...recognition.warnings,
    ...activationGuide.warnings,
    ...warnings,
  ]);
  const nextSteps = dedupe([
    ...recognition.nextSteps,
    ...activationGuide.nextSteps,
  ]);

  return {
    ...recognition,
    activationAllowed: activationGuide.activationAllowed,
    connectorState: activationGuide.connectorState,
    missingFields: activationGuide.missingFields,
    validationStatus: activationGuide.validationStatus,
    nextSteps,
    warnings: nextWarnings,
    validationWarnings: nextWarnings,
    activationGuide: {
      ...activationGuide,
      warnings: nextWarnings,
      nextSteps,
    },
    ...(recognition.draft ? {
      draft: {
        ...recognition.draft,
        activationGuide: {
          ...activationGuide,
          warnings: nextWarnings,
          nextSteps,
        },
      },
    } : {}),
  };
}

function buildLegacyConnectorInputs(
  body: {
    provider?: string;
    providers?: string;
    anthropicKey?: string;
    openAiKey?: string;
    anthropicModel?: string;
    openAiModel?: string;
  },
  existing: ProviderConnectorConfig[],
  catalog: ProviderCatalogEntry[],
): ProviderConnectorInput[] {
  const desiredTypes = body.providers
    ? parseTypes(body.providers)
    : body.provider
      ? [body.provider.trim().toLowerCase()]
      : existing.filter((connector) => connector.enabled).map((connector) => connector.type);

  const selectedTypes = desiredTypes.length > 0 ? desiredTypes : ['local'];
  const catalogMap = new Map(catalog.map((entry) => [entry.type, entry]));

  return selectedTypes.map((type, index) => {
    const descriptor = catalogMap.get(type);
    if (!descriptor) {
      throw new Error(`FAIL_CLOSED: Unsupported legacy provider "${type}"`);
    }

    const current = byType(existing, type);
    const auth: Record<string, string> = { ...(current?.auth ?? {}) };
    let model = current?.model ?? descriptor.defaultModel;

    if (type === 'anthropic') {
      if (body.anthropicKey?.trim()) auth.apiKey = body.anthropicKey.trim();
      if (body.anthropicModel?.trim()) model = body.anthropicModel.trim();
    }
    if (type === 'openai') {
      if (body.openAiKey?.trim()) auth.apiKey = body.openAiKey.trim();
      if (body.openAiModel?.trim()) model = body.openAiModel.trim();
    }

    return {
      id: current?.id ?? defaultConnectorId(type, index),
      type,
      label: current?.label ?? descriptor.label,
      enabled: true,
      order: index,
      authType: current?.authType ?? descriptor.defaultAuthType,
      model,
      baseUrl: current?.baseUrl ?? current?.endpoint ?? '',
      endpoint: current?.baseUrl ?? current?.endpoint ?? '',
      capabilities: current?.capabilities ?? [...descriptor.defaultCapabilities],
      endpointTemplates: current?.endpointTemplates ?? {},
      auth,
      config: current?.config ?? {},
      metadata: current?.metadata ?? {},
      timeoutMs: current?.timeoutMs,
      retryPolicy: current?.retryPolicy,
    };
  });
}

export async function buildConfigResponse() {
  const catalog = await getProviderCatalog();
  const runtimeConfig = readRuntimeConnectorConfig(catalog);
  const env = readEnvFile();
  const healthById = await getConnectorHealthById(runtimeConfig.connectors);
  const connectors = buildConnectorViews(runtimeConfig.connectors, catalog, healthById);
  const runtimeState = await resolveRuntimeSystemState();
  const editionProfile = getRuntimeEditionProfile();
  const enabled = runtimeConfig.connectors.filter((connector) => connector.enabled);
  const anthropicConnector = byType(runtimeConfig.connectors, 'anthropic');
  const openAiConnector = byType(runtimeConfig.connectors, 'openai');

    return {
      provider: enabled[0]?.type ?? 'local',
      providers: enabled.map((connector) => connector.type).join(','),
      runtimeSurface: resolveRuntimeSurface(),
      webSearch: env.SOLOMON_WEB_SEARCH_ENABLED === 'true',
    searchProvider: env.SEARCH_API_PROVIDER ?? 'tavily',
    hasAnthropicKey: !!anthropicConnector?.auth.apiKey,
    hasOpenAiKey: !!openAiConnector?.auth.apiKey,
    hasSearchKey: !!env.SEARCH_API_KEY,
    anthropicKeyMasked: maskKey(anthropicConnector?.auth.apiKey ?? ''),
    openAiKeyMasked: maskKey(openAiConnector?.auth.apiKey ?? ''),
    searchKeyMasked: maskKey(env.SEARCH_API_KEY ?? ''),
    anthropicModel: anthropicConnector?.model ?? 'claude-haiku-4-5-20251001',
    openAiModel: openAiConnector?.model ?? 'gpt-5.6-sol',
    mode: env.SOLOMON_MODE ?? 'local',
    internetMode: getRuntimePreferences().internetMode,
    runtimeEdition: editionProfile.editionId,
    coreSubsystems: listCoreSubsystems(),
    connectors,
    connectorCatalog: catalog,
    providerCatalog: catalog,
    knownServiceCatalog: getKnownServiceCatalog(),
    configSource: runtimeConfig.source,
    migratedFromLegacy: runtimeConfig.migratedFromLegacy,
    operatorAuth: runtimeState.operatorAuth,
    licenseActivation: runtimeState.licenseActivation,
    diagnosticStatus: runtimeState.diagnosticStatus,
    licenseState: runtimeState.licenseActivation.activationState,
    diagnosticMode: runtimeState.diagnosticStatus.diagnosticMode,
    diagnosticExpiresAt: runtimeState.diagnosticStatus.diagnosticExpiresAt,
    externalValidationPending: runtimeState.connectorSummary.externalValidationPending,
    pendingExternalValidationReason: runtimeState.connectorSummary.pendingExternalValidationReason,
    connectorSummary: runtimeState.connectorSummary,
    executionMode: runtimeConfig.executionMode,
    systemMode: runtimeState.systemMode,
    warningFlags: runtimeState.warningFlags,
    safeModeReason: runtimeState.safeModeReason,
    readinessPlain: runtimeState.connectorSummary.readinessPlain,
    supportUrl: SUPPORT_URL,
    supportMessagePlain: SUPPORT_MESSAGE,
    statusSummaryPlain: runtimeStatusSummaryPlain({
      systemMode: runtimeState.systemMode,
      readinessPlain: runtimeState.connectorSummary.readinessPlain,
      licenseSummaryPlain: runtimeState.licenseActivation.summaryPlain,
      diagnosticSummaryPlain: runtimeState.diagnosticStatus.active ? runtimeState.diagnosticStatus.summaryPlain : '',
      operatorAuthMessage: runtimeState.operatorAuth.message,
      safeModeReason: runtimeState.safeModeReason,
      executionMode: runtimeConfig.executionMode,
    }),
  };
}

configRouter.get('/', async (_req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: await buildConfigResponse() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

configRouter.get('/service-connections', async (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    return res.json({
      ok: true,
      data: {
        services: await listServiceConnections(tenantId),
        actionContracts: listServiceActionContracts(),
        lifecycle: [
          'Disconnected',
          'Configure',
          'Test',
          'Activate',
          'Governed Read',
          'Governed Proposed Write',
          'Operator Approval',
          'Governed Execute',
          'Audit',
        ],
        disclosure: 'Service actions run inside Solomon core. Provider reads require an explicit reviewed connector grant and audit; writes use proposal/approval orchestration, and unsupported operations stay unavailable.',
      },
    });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

configRouter.post('/service-connections/:serviceId/test', async (req: Request, res: Response) => {
  try {
    const session = getAuthenticatedSession(res);
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const userId = session.account.id;
    return res.json({
      ok: true,
      data: await testServiceConnection({
        serviceId: req.params.serviceId,
        tenantId,
        userId,
      }),
    });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

configRouter.post('/service-connections/:serviceId/activate', async (req: Request, res: Response) => {
  try {
    const session = getAuthenticatedSession(res);
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const userId = session.account.id;
    const service = await activateServiceConnection({
      serviceId: req.params.serviceId,
      tenantId,
      userId,
    });
    return res.status(service.active ? 200 : 409).json({
      ok: service.active,
      data: service,
      message: service.active
        ? `${service.displayName} activated after a passing governed service test.`
        : `${service.displayName} was not activated: ${service.lastError ?? service.status}`,
    });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

configRouter.post('/service-connections/:serviceId/actions/:actionId/invoke', async (req: Request, res: Response) => {
  try {
    const session = getAuthenticatedSession(res);
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const result = await invokeServiceAction({
      serviceId: req.params.serviceId,
      actionId: req.params.actionId,
      tenantId,
      userId: session.account.id,
      input: req.body?.input && typeof req.body.input === 'object' ? req.body.input : {},
      operatorApproved: req.body?.operatorApproved === true,
      highRiskMode: req.body?.highRiskMode === true,
    });
    return res.status(result.status === 'COMPLETED' ? 200 : 409).json({
      ok: result.status === 'COMPLETED',
      data: result,
      ownership: {
        implementationOwner: 'SOLOMON_CORE',
        providerBoundary: 'External services retain their data plane; Solomon owns admission, execution routing, permission enforcement, and audit.',
      },
    });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

configRouter.post('/discover-local-keys', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as { consent?: boolean; scope?: 'quick' | 'extended' };
    if (body.consent !== true) {
      return res.status(400).json({
        ok: false,
        error: 'FAIL_CLOSED_DISCOVERY_CONSENT_REQUIRED',
        message: 'Local key search is blocked until you clearly allow it.',
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
      });
    }

    const scope = body.scope === 'extended' ? 'extended' : 'quick';
    return res.json({
      ok: true,
      data: {
        ...discoverLocalApiKeys(scope),
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      supportUrl: SUPPORT_URL,
      supportMessagePlain: SUPPORT_MESSAGE,
    });
  }
});

configRouter.post('/use-discovered-key', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as { candidateId?: string };
    if (!body.candidateId?.trim()) {
      return res.status(400).json({
        ok: false,
        error: 'FAIL_CLOSED_DISCOVERY_SELECTION_REQUIRED',
        message: 'Choose a discovered key before you try to use it.',
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
      });
    }

    return res.json({
      ok: true,
      data: {
        ...useDiscoveredApiKey(body.candidateId.trim()),
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      supportUrl: SUPPORT_URL,
      supportMessagePlain: SUPPORT_MESSAGE,
    });
  }
});

configRouter.post('/test-connector', async (req: Request, res: Response) => {
  try {
    const body = req.body as { connector?: ProviderConnectorInput };
    if (!body.connector) {
      return res.status(400).json({ ok: false, message: 'connector payload is required' });
    }

    const catalog = await getProviderCatalog();
    const existing = readCurrentConnectorCollection(catalog);
    const { connectors, issues } = validateConnectorCollection([body.connector], catalog, existing);
    const normalized = connectors[0];
    const descriptor = catalogMap(catalog).get(normalized.type);
    if (!descriptor) {
      throw new Error(`FAIL_CLOSED: Unknown connector adapter "${normalized.type}"`);
    }

    const issueMessages = issues.map((issue) => `${issue.field}: ${issue.message}`);
    const baseGuide = buildActivationGuide({
      connector: normalized,
      descriptor,
      warnings: issueMessages,
    });
    const runtimeState = await resolveRuntimeSystemState();
    const recognition = mergeRecognitionGuide(
      recognizeConnector(normalized, catalog, existing),
      baseGuide,
      issueMessages,
    );

    if (baseGuide.missingFields.length > 0 || issueMessages.length > 0) {
      const health = failedHealth(
        normalized,
        issueMessages.length > 0 ? 'FAILED' : 'DEGRADED',
        issueMessages[0] ?? `Missing required fields: ${baseGuide.missingFields.join(', ')}`,
      );
      const guidedRecognition = mergeRecognitionGuide(recognition, buildActivationGuide({
        connector: normalized,
        descriptor,
        health,
        warnings: issueMessages,
        requiresManualReview: recognition.requiresManualReview,
      }), issueMessages);

      return res.json({
        ok: true,
        data: {
          ...health,
          operatorAuth: runtimeState.operatorAuth,
          licenseActivation: runtimeState.licenseActivation,
          systemMode: runtimeState.systemMode,
          warningFlags: runtimeState.warningFlags,
          externalValidationPending: runtimeState.connectorSummary.externalValidationPending,
          pendingExternalValidationReason: runtimeState.connectorSummary.pendingExternalValidationReason,
          connectorReadiness: runtimeState.connectorSummary.readiness,
          statusSummary: buildConnectorStatusSummary(normalized, guidedRecognition.activationGuide, health),
          recognition: guidedRecognition,
          connectorState: guidedRecognition.connectorState,
          missingFields: guidedRecognition.missingFields,
          validationStatus: guidedRecognition.validationStatus,
          activationAllowed: guidedRecognition.activationAllowed,
          activationReason: guidedRecognition.activationGuide.activationReason,
          validationSummary: guidedRecognition.activationGuide.validationSummary,
          nextSteps: guidedRecognition.nextSteps,
          warnings: guidedRecognition.warnings,
          readinessPlain: runtimeState.connectorSummary.readinessPlain,
          recognitionSummaryPlain: guidedRecognition.recognitionSummaryPlain,
          supportUrl: SUPPORT_URL,
          supportMessagePlain: SUPPORT_MESSAGE,
        },
      });
    }

    assertLicensedExternalConnector(normalized);
    const health = await testConnectorDefinition({ ...normalized, enabled: true }, existing);
    const guidedRecognition = mergeRecognitionGuide(recognition, buildActivationGuide({
      connector: normalized,
      descriptor,
      health,
      warnings: issueMessages,
      requiresManualReview: recognition.requiresManualReview,
    }), issueMessages);

    return res.json({
      ok: true,
      data: {
        ...health,
        operatorAuth: runtimeState.operatorAuth,
        licenseActivation: runtimeState.licenseActivation,
        systemMode: runtimeState.systemMode,
        warningFlags: runtimeState.warningFlags,
        externalValidationPending: runtimeState.connectorSummary.externalValidationPending,
        pendingExternalValidationReason: runtimeState.connectorSummary.pendingExternalValidationReason,
        connectorReadiness: runtimeState.connectorSummary.readiness,
        statusSummary: buildConnectorStatusSummary(normalized, guidedRecognition.activationGuide, health),
        recognition: guidedRecognition,
        connectorState: guidedRecognition.connectorState,
        missingFields: guidedRecognition.missingFields,
        validationStatus: guidedRecognition.validationStatus,
        activationAllowed: guidedRecognition.activationAllowed,
        activationReason: guidedRecognition.activationGuide.activationReason,
        validationSummary: guidedRecognition.activationGuide.validationSummary,
        nextSteps: guidedRecognition.nextSteps,
        warnings: guidedRecognition.warnings,
        readinessPlain: runtimeState.connectorSummary.readinessPlain,
        recognitionSummaryPlain: guidedRecognition.recognitionSummaryPlain,
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

configRouter.post('/recognize-service', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as ProviderServiceRecognitionInput;
    if (!hasRecognitionSignal(body)) {
      return res.status(400).json({
        ok: false,
        error: 'FAIL_CLOSED_RECOGNITION_INPUT_REQUIRED',
        message: 'Recognition requires a service name, endpoint, model, label, description, or auth hint.',
      });
    }
    const catalog = await getProviderCatalog();
    const existing = readCurrentConnectorCollection(catalog);
    const recognition = recognizeServiceInput(body, catalog, existing);

    const validationWarnings = [...recognition.validationWarnings];
    if (recognition.draft?.connectorInput) {
      try {
        assertValidConnectorCollection([recognition.draft.connectorInput], catalog, existing);
      } catch (error) {
        validationWarnings.push((error as Error).message);
      }
    }

    return res.json({
      ok: true,
      data: {
        ...recognition,
        validationWarnings: [...new Set(validationWarnings)],
        ...(await (async () => {
          const runtimeState = await resolveRuntimeSystemState();
          return {
            operatorAuth: runtimeState.operatorAuth,
            licenseActivation: runtimeState.licenseActivation,
            externalValidationPending: runtimeState.connectorSummary.externalValidationPending,
            pendingExternalValidationReason: runtimeState.connectorSummary.pendingExternalValidationReason,
            connectorReadiness: runtimeState.connectorSummary.readiness,
            readinessPlain: runtimeState.connectorSummary.readinessPlain,
          };
        })()),
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

configRouter.post('/activate-connector', async (req: Request, res: Response) => {
  try {
    const body = req.body as { connector?: ProviderConnectorInput };
    if (!body.connector) {
      return res.status(400).json({ ok: false, message: 'connector payload is required' });
    }

    const catalog = await getProviderCatalog();
    const existing = readCurrentConnectorCollection(catalog);
    const current = body.connector.id ? byId(existing, body.connector.id) : undefined;
    const activationInput: ProviderConnectorInput = {
      ...(current ?? {}),
      ...body.connector,
      enabled: true,
    };

    const { connectors, issues } = validateConnectorCollection([activationInput], catalog, existing);
    const normalized = connectors[0];
    const descriptor = catalogMap(catalog).get(normalized.type);
    if (!descriptor) {
      throw new Error(`FAIL_CLOSED: Unknown connector adapter "${normalized.type}"`);
    }

    const issueMessages = issues.map((issue) => `${issue.field}: ${issue.message}`);
    const preHealthGuide = buildActivationGuide({
      connector: normalized,
      descriptor,
      warnings: issueMessages,
    });
    const runtimeState = await resolveRuntimeSystemState();

    if (preHealthGuide.missingFields.length > 0 || issueMessages.length > 0) {
      return res.status(400).json({
        ok: false,
        error: 'FAIL_CLOSED_CONNECTOR_INCOMPLETE',
        message: issueMessages[0] ?? `Missing required fields: ${preHealthGuide.missingFields.join(', ')}`,
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
        data: {
          statusSummary: buildConnectorStatusSummary(normalized, preHealthGuide),
          connectorState: preHealthGuide.connectorState,
          missingFields: preHealthGuide.missingFields,
          validationStatus: preHealthGuide.validationStatus,
          activationAllowed: false,
          activationReason: preHealthGuide.activationReason,
          validationSummary: preHealthGuide.validationSummary,
          nextSteps: preHealthGuide.nextSteps,
          warnings: dedupe([...preHealthGuide.warnings, ...issueMessages]),
          readinessPlain: runtimeState.connectorSummary.readinessPlain,
          operatorAuth: runtimeState.operatorAuth,
          licenseActivation: runtimeState.licenseActivation,
          externalValidationPending: runtimeState.connectorSummary.externalValidationPending,
          pendingExternalValidationReason: runtimeState.connectorSummary.pendingExternalValidationReason,
          connectorReadiness: runtimeState.connectorSummary.readiness,
        },
      });
    }

    assertLicensedExternalConnector(normalized);
    const health = await testConnectorDefinition(normalized, existing);
    const guide = buildActivationGuide({
      connector: normalized,
      descriptor,
      health,
    });

    if (health.state !== 'ACTIVE') {
      return res.status(400).json({
        ok: false,
        error: 'FAIL_CLOSED_CONNECTOR_HEALTH',
        message: `Connector activation failed health validation: ${health.message}`,
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
        data: {
          ...health,
          statusSummary: buildConnectorStatusSummary(normalized, guide, health),
          connectorState: guide.connectorState,
          missingFields: guide.missingFields,
          validationStatus: guide.validationStatus,
          activationAllowed: false,
          activationReason: guide.activationReason,
          validationSummary: guide.validationSummary,
          nextSteps: guide.nextSteps,
          warnings: guide.warnings,
          readinessPlain: runtimeState.connectorSummary.readinessPlain,
          operatorAuth: runtimeState.operatorAuth,
          licenseActivation: runtimeState.licenseActivation,
          externalValidationPending: runtimeState.connectorSummary.externalValidationPending,
          pendingExternalValidationReason: runtimeState.connectorSummary.pendingExternalValidationReason,
          connectorReadiness: runtimeState.connectorSummary.readiness,
        },
      });
    }

    saveConnectorCollection(mergeConnector(existing.filter((connector) => connector.id !== normalized.id), {
      ...normalized,
      enabled: true,
    }));
    if (normalized.type !== 'local' && normalized.connectorType !== 'internal_service') {
      recordFirstConnectorActivation(normalized.id);
    }
    resetProvider();

    return res.json({
      ok: true,
      data: {
        ...(await buildConfigResponse()),
        message: `Connector "${normalized.label}" validated and activated.`,
        activatedConnectorId: normalized.id,
        supportUrl: SUPPORT_URL,
        supportMessagePlain: SUPPORT_MESSAGE,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// ── POE (free external AI) — dedicated owner-only card routes ───────────────────────────────────
// Mounted under /api/config, which index.ts guards with authSessionMiddleware + requireRoles(['ROOT']).
// The key goes IN (sealed on save by saveConnectorCollection, exactly like every connector key) and
// NEVER comes back out: every response is poeStatus() — keySet: boolean, no masked tail, no key.
const POE_MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:+\- ]{0,79}$/;

function poeTenant(req: Request): string | undefined {
  const raw = (req.body?.tenantId ?? req.query?.tenantId) as unknown;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

configRouter.get('/poe', (req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: poeStatus(poeTenant(req)) });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

configRouter.post('/poe', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as { apiKey?: unknown; model?: unknown; enabled?: unknown };
    const pastedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (model && !POE_MODEL_NAME.test(model)) {
      return res.status(400).json({ ok: false, error: 'POE_BAD_MODEL_NAME', message: 'That does not look like a Poe bot name (letters, digits, dot, dash, underscore).' });
    }
    if (pastedKey && (pastedKey.length < 8 || /\s/.test(pastedKey))) {
      return res.status(400).json({ ok: false, error: 'POE_BAD_KEY_SHAPE', message: 'That does not look like a Poe API key. Copy it from poe.com/api_key.' });
    }
    const catalog = await getProviderCatalog();
    const existing = readCurrentConnectorCollection(catalog);
    const current = existing.find((c) => c.type === POE_CONNECTOR_TYPE);
    const creds = resolvePoeCredentials();
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : (current?.enabled ?? false);
    // Key sources, in order: the key pasted now → the already-sealed key → POE_API_KEY from the runtime
    // .env (bootstrap; sealed on this save). The key is never echoed back.
    const apiKey = pastedKey || current?.auth.apiKey || creds.apiKey || '';
    const poeInput: ProviderConnectorInput = {
      id: current?.id ?? POE_PRIMARY_CONNECTOR_ID,
      type: POE_CONNECTOR_TYPE,
      label: current?.label ?? 'Poe (external AI)',
      enabled: enabled && !!apiKey,
      order: current?.order ?? existing.length,
      authType: 'api_key',
      model: model || current?.model || poeDefaultModel(),
      ...(current?.baseUrl ? { baseUrl: current.baseUrl } : {}),
      capabilities: ['text_generation', 'structured_json'],
      auth: { apiKey },
      timeoutMs: current?.timeoutMs ?? 45_000,
    };
    if (enabled && !apiKey) {
      return res.status(400).json({ ok: false, error: 'POE_KEY_MISSING', message: 'Paste your Poe API key (poe.com/api_key) before turning Poe on.' });
    }
    const others = existing.filter((c) => c.type !== POE_CONNECTOR_TYPE);
    const connectors = assertValidConnectorCollection([...others, poeInput], catalog, existing);
    const savedPoe = connectors.find((c) => c.type === POE_CONNECTOR_TYPE);
    if (savedPoe?.enabled) assertLicensedExternalConnector(savedPoe);
    saveConnectorCollection(connectors);
    resetProvider();
    return res.json({ ok: true, data: { ...poeStatus(poeTenant(req)), message: savedPoe?.enabled ? 'Poe saved and turned on.' : 'Poe saved (off).' } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// Test connection — ONE tiny request (a few tokens of Poe points). Same network + consent gate as real
// use: OFFLINE / SAFE_LOCAL / unapproved channel / no consent → refused with the plain reason, no request.
configRouter.post('/poe/test', async (req: Request, res: Response) => {
  try {
    const creds = resolvePoeCredentials();
    const pastedKey = typeof req.body?.apiKey === 'string' ? String(req.body.apiKey).trim() : '';
    const apiKey = pastedKey || creds.apiKey;
    const model = typeof req.body?.model === 'string' && POE_MODEL_NAME.test(String(req.body.model).trim()) ? String(req.body.model).trim() : creds.model;
    if (!apiKey) return res.json({ ok: true, data: { reachable: false, code: 'POE_KEY_MISSING', message: 'No Poe API key yet — paste it from poe.com/api_key.' } });
    const gate = assessPoeEgress({ baseUrl: creds.baseUrl, tenantId: poeTenant(req) });
    if (!gate.allowed) return res.json({ ok: true, data: { reachable: false, code: gate.code, message: gate.reason } });
    const result = await poeChatCompletion({ baseUrl: creds.baseUrl, apiKey, model, messages: [{ role: 'user', content: 'Reply with the single word OK.' }], maxTokens: 5, timeoutMs: 20_000 });
    return res.json({ ok: true, data: result.ok
      ? { reachable: true, code: 'POE_OK', model, latencyMs: result.latencyMs, message: `Poe answered using "${model}".` }
      : { reachable: false, code: result.code, status: result.status, model, message: result.error } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

// List models — only when the operator presses the button. Same network gate (no consent needed: no
// prompt leaves, only the key authenticates a catalog read) — but never in OFFLINE / SAFE_LOCAL.
configRouter.post('/poe/models', async (req: Request, res: Response) => {
  try {
    const creds = resolvePoeCredentials();
    const pastedKey = typeof req.body?.apiKey === 'string' ? String(req.body.apiKey).trim() : '';
    const apiKey = pastedKey || creds.apiKey;
    if (!apiKey) return res.json({ ok: true, data: { ok: false, models: [], code: 'POE_KEY_MISSING', message: 'No Poe API key yet — paste it from poe.com/api_key.' } });
    const gate = assessPoeEgress({ baseUrl: creds.baseUrl, tenantId: poeTenant(req) });
    if (!gate.allowed && gate.code !== 'POE_CONSENT_REQUIRED') {
      return res.json({ ok: true, data: { ok: false, models: [], code: gate.code, message: gate.reason } });
    }
    const listed = await poeListModels({ baseUrl: creds.baseUrl, apiKey });
    return res.json({ ok: true, data: { ok: listed.ok, models: listed.models, ...(listed.ok ? {} : { code: listed.code, message: listed.error }) } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

configRouter.post('/', async (req: Request, res: Response) => {
  try {
    const body = req.body as {
      connectors?: ProviderConnectorInput[];
      provider?: string;
      providers?: string;
      anthropicKey?: string;
      openAiKey?: string;
      searchKey?: string;
      searchProvider?: string;
      webSearch?: boolean;
      anthropicModel?: string;
      openAiModel?: string;
      mode?: string;
      internetMode?: 'OFFLINE_LOCAL_ONLY' | 'LOCAL_ONLY';
      executionMode?: string;
    };

    const catalog = await getProviderCatalog();
    const existing = readCurrentConnectorCollection(catalog);
    const hasConnectorPayload = Array.isArray(body.connectors);
    const hasLegacyProviderPayload =
      body.provider !== undefined ||
      body.providers !== undefined ||
      body.anthropicKey !== undefined ||
      body.openAiKey !== undefined ||
      body.anthropicModel !== undefined ||
      body.openAiModel !== undefined;

    if (hasConnectorPayload) {
      const connectors = assertValidConnectorCollection(body.connectors ?? [], catalog, existing);
      for (const connector of connectors.filter((entry) => entry.enabled)) {
        assertLicensedExternalConnector(connector);
        const descriptor = catalogMap(catalog).get(connector.type);
        if (!descriptor) {
          throw new Error(`FAIL_CLOSED: Unknown connector adapter "${connector.type}"`);
        }

        const guide = buildActivationGuide({ connector, descriptor });
        // Installation/voice registration and provider authentication are
        // different states. Persist the adapter now so I can explain and
        // complete setup by voice; only probe transport when its required
        // fields exist. External actions still enforce credential, scope,
        // authenticated-owner, rollback, and audit checks at execution time.
        if (guide.missingFields.length === 0 && guide.validationStatus !== 'failed') {
          await testConnectorDefinition(connector, existing);
        }
      }
      saveConnectorCollection(connectors);
      const firstExternal = firstEnabledExternalConnector(connectors);
      if (firstExternal) {
        recordFirstConnectorActivation(firstExternal.id);
      }
    } else if (hasLegacyProviderPayload) {
      const connectors = assertValidConnectorCollection(
        buildLegacyConnectorInputs(body, existing, catalog),
        catalog,
        existing,
      );
      for (const connector of connectors.filter((entry) => entry.enabled)) {
        assertLicensedExternalConnector(connector);
      }
      saveConnectorCollection(connectors);
      const firstExternal = firstEnabledExternalConnector(connectors);
      if (firstExternal) {
        recordFirstConnectorActivation(firstExternal.id);
      }
    }

    const envUpdates: Record<string, string> = {};
    if (body.webSearch !== undefined) envUpdates.SOLOMON_WEB_SEARCH_ENABLED = body.webSearch ? 'true' : 'false';
    if (body.searchProvider !== undefined) envUpdates.SEARCH_API_PROVIDER = body.searchProvider;
    if (body.searchKey !== undefined && body.searchKey.trim()) envUpdates.SEARCH_API_KEY = body.searchKey.trim();
    if (body.mode !== undefined) envUpdates.SOLOMON_MODE = body.mode;
    if (body.internetMode !== undefined) {
      setInternetMode(body.internetMode === 'OFFLINE_LOCAL_ONLY' ? 'OFFLINE_LOCAL_ONLY' : 'LOCAL_ONLY', 'root-config');
    }
    if (body.executionMode !== undefined) {
      assertLicensedExecutionMode(body.executionMode);
      envUpdates.SOLOMON_EXECUTION_MODE = body.executionMode === 'high-risk' ? 'high-risk' : 'standard';
    }
    if (Object.keys(envUpdates).length > 0) {
      writeEnvFile(envUpdates);
    }

    resetProvider();
    return res.json({
      ok: true,
      data: {
        ...(await buildConfigResponse()),
        message: 'Configuration saved. Connector registry reloaded.',
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

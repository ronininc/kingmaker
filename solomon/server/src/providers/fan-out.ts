import type {
  DecisionRequest,
  EnrichedContext,
  ProviderExecutionReport,
  ProviderReasoningResult,
  SystemMode,
} from '../../../contracts/types.js';
import { logger } from '../utils/logging.js';
import { getLocalFallbackProvider } from './index.js';
import { selectConnectors } from './connector-router.js';
import { getConfiguredConnectors } from './provider-registry.js';
import { synthesize } from './synthesis-engine.js';
import { normalizeHealthState } from './fan-out-shared.js';
import { inspectExternalProviderResult } from './frontier-inbound-inspection.js';
import { recordFrontierReconciliation, type LedgerContributor } from './frontier-learning-ledger.js';
import type { ConnectorAdapter, ProviderExecutionEntry, ProviderRunContext, ProviderRunResult, ProviderHealthState } from './contracts.js';

export interface FanOutResult {
  aiResult: ProviderReasoningResult;
  providerExecution: ProviderExecutionReport;
  executionType: 'LOCAL' | 'PROVIDER' | 'MULTI';
  systemMode: SystemMode;
  warningFlags: string[];
  /** External brains inspected on this run, with drift verdicts — feeds the perception firewall. */
  ensembleContributors: Array<{ label: string; inspected: boolean; clean: boolean }>;
}

const DEFAULT_PROVIDER_TIMEOUT_MS = 20_000;

function resolveTimeoutMs(connector: ConnectorAdapter): number {
  const configured = connector.connector.timeoutMs;
  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }

  const envTimeout = Number(process.env.SOLOMON_PROVIDER_TIMEOUT_MS ?? DEFAULT_PROVIDER_TIMEOUT_MS);
  return Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_PROVIDER_TIMEOUT_MS;
}

async function runWithTimeout(
  connector: ConnectorAdapter,
  runContext: ProviderRunContext,
): Promise<ProviderRunResult> {
  const timeoutMs = resolveTimeoutMs(connector);
  return new Promise<ProviderRunResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`FAIL_CLOSED: Connector ${connector.connector.id} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    connector.execute(runContext)
      .then((result) => {
        clearTimeout(timer);
        resolve(result);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });
}

function entryForConnector(
  connector: {
    id: string;
    type: string;
    connectorType: string;
    label: string;
    model: string;
  },
  status: ProviderExecutionEntry['status'],
  reason?: string,
  usage?: ProviderExecutionEntry['usage'],
  healthState?: ProviderExecutionEntry['healthState'],
  capabilityUsed?: ProviderExecutionEntry['capabilityUsed'],
): ProviderExecutionEntry {
  return {
    connectorId: connector.id,
    connectorType: connector.type,
    connectorRuntimeType: connector.connectorType as ProviderExecutionEntry['connectorRuntimeType'],
    connectorLabel: connector.label,
    providerId: connector.id,
    providerType: connector.type,
    providerLabel: connector.label,
    model: connector.model,
    status,
    ...(healthState ? { healthState } : {}),
    ...(reason ? { reason } : {}),
    ...(usage ? { usage } : {}),
    ...(capabilityUsed ? { capabilityUsed } : {}),
  };
}

function localOnlyDivergence(result: ProviderReasoningResult): ProviderReasoningResult {
  if (result.divergenceInfo) return result;
  return {
    ...result,
    divergenceInfo: {
      outcome: 'NOT_APPLICABLE',
      providerCount: 1,
      alignmentLabel: 'LOCAL',
      escalationTriggered: false,
      summary: 'Single local connector - no multi-connector divergence analysis applicable.',
    },
  };
}

export async function runFanOut(
  request: DecisionRequest,
  enrichedContext: EnrichedContext,
  options: {
    requireToolCalling: boolean;
    forceSafeMode?: boolean;
  },
): Promise<FanOutResult> {
  const configuredConnectors = await getConfiguredConnectors();
  const fallbackProvider = await getLocalFallbackProvider();
  const routeSelection = await selectConnectors({ capability: 'text_generation' });

  const report: ProviderExecutionReport = {
    totalConfigured: configuredConnectors.length,
    totalEnabled: configuredConnectors.filter((connector) => connector.enabled).length,
    invoked: [],
    succeeded: [],
    failed: [],
    skipped: configuredConnectors
      .filter((connector) => !connector.enabled)
      .map((connector) => entryForConnector(connector, 'skipped', 'Connector disabled')),
  };

  for (const skipped of routeSelection.skipped) {
      report.skipped.push(entryForConnector(
        skipped.adapter.connector,
        'skipped',
        skipped.reason,
        skipped.health?.latencyMs !== undefined ? { latencyMs: skipped.health.latencyMs } : undefined,
        normalizeHealthState(skipped.health?.state),
        'text_generation',
      ));
  }

  const eligibleConnectors = routeSelection.matched;
  const activeExternalConnectors = eligibleConnectors.filter((connector) => connector.connector.connectorType !== 'internal_service');
  const boundedLocalConnectors = eligibleConnectors.filter((connector) => connector.connector.type === 'localhost-llm');
  const warningFlags = [
    ...(options.forceSafeMode ? ['SAFE_MODE_FORCED'] : []),
    ...(eligibleConnectors.length === 0 ? ['NO_REASONING_CONNECTORS'] : []),
    ...(activeExternalConnectors.length === 0 ? ['SAFE_MODE_LOCAL_ONLY'] : []),
  ];
  const systemMode: SystemMode = activeExternalConnectors.length > 0 ? 'ACTIVE_MODE' : 'SAFE_MODE';

  const executionType: 'LOCAL' | 'PROVIDER' | 'MULTI' = eligibleConnectors.length >= 2
    ? 'MULTI'
    : eligibleConnectors.length === 1 && eligibleConnectors[0].connector.type !== 'local'
      ? 'PROVIDER'
      : 'LOCAL';

  const fallbackContext: ProviderRunContext = {
    intent: 'evaluate',
    capability: 'text_generation',
    request,
    enrichedContext,
    requireStructuredJson: true,
    requireToolCalling: false,
    allowImageInput: false,
    allowStreaming: false,
  };

  const runnableConnectors = eligibleConnectors.filter((connector) => {
    if (options.forceSafeMode && connector.connector.type !== 'local') return false;
    return routeSelection.healthById.get(connector.connector.id)?.state === 'ACTIVE';
  });

  for (const connector of eligibleConnectors) {
    const health = routeSelection.healthById.get(connector.connector.id);
    if (options.forceSafeMode && connector.connector.type !== 'local') {
      report.skipped.push(entryForConnector(
        connector.connector,
        'skipped',
        'SAFE MODE forced - external connector execution disabled',
        undefined,
        normalizeHealthState(health?.state),
        'text_generation',
      ));
      continue;
    }
    if (!health || health.state === 'ACTIVE') continue;
    report.skipped.push(entryForConnector(
      connector.connector,
      'skipped',
      `Preflight ${health.state.toLowerCase()}: ${health.message}`,
      health.latencyMs !== undefined ? { latencyMs: health.latencyMs } : undefined,
      normalizeHealthState(health.state),
      'text_generation',
    ));
  }

  if (eligibleConnectors.length === 0) {
    const fallback = await fallbackProvider.execute(fallbackContext);
    if (!fallback.result) {
      throw new Error('FAIL_CLOSED: Local fallback did not return a reasoning result');
    }
    report.fallback = entryForConnector(fallbackProvider.connector, 'fallback', 'No reasoning-capable connectors configured', fallback.usage, 'ACTIVE', 'text_generation');
    report.succeeded.push(report.fallback);
    return {
      aiResult: localOnlyDivergence(fallback.result),
      providerExecution: report,
      executionType: 'LOCAL',
      systemMode: 'SAFE_MODE',
      warningFlags,
      ensembleContributors: [],
    };
  }

  if (runnableConnectors.length === 1 && runnableConnectors[0].connector.type === 'local') {
    const connector = runnableConnectors[0];
    report.invoked.push(entryForConnector(connector.connector, 'invoked', undefined, undefined, 'ACTIVE', 'text_generation'));
    const single = await connector.execute(fallbackContext);
    if (!single.result) {
      throw new Error(`FAIL_CLOSED: Connector ${connector.connector.id} returned no reasoning result`);
    }
    report.succeeded.push(entryForConnector(connector.connector, 'succeeded', undefined, single.usage, 'ACTIVE', 'text_generation'));
    return {
      aiResult: localOnlyDivergence(single.result),
      providerExecution: report,
      executionType: 'LOCAL',
      systemMode,
      warningFlags,
      ensembleContributors: [],
    };
  }

  const runContext: ProviderRunContext = {
    intent: 'evaluate',
    capability: 'text_generation',
    request,
    enrichedContext,
    requireStructuredJson: true,
    requireToolCalling: options.requireToolCalling,
    allowImageInput: false,
    allowStreaming: false,
  };

  if (runnableConnectors.length === 0) {
    const fallback = await fallbackProvider.execute(fallbackContext);
    if (!fallback.result) {
      throw new Error('FAIL_CLOSED: Local fallback did not return a reasoning result');
    }
    report.fallback = entryForConnector(
      fallbackProvider.connector,
      'fallback',
      'No healthy reasoning connectors passed preflight - local deterministic fallback executed',
      fallback.usage,
      'ACTIVE',
      'text_generation',
    );
    report.succeeded.push(report.fallback);
    return {
      aiResult: localOnlyDivergence(fallback.result),
      providerExecution: report,
      executionType: 'LOCAL',
      systemMode,
      warningFlags,
      ensembleContributors: [],
    };
  }

  logger.info('fan-out', `Running ${runnableConnectors.length} healthy reasoning connector(s)`);
  report.invoked = runnableConnectors.map((connector) => entryForConnector(connector.connector, 'invoked', undefined, undefined, 'ACTIVE', 'text_generation'));

  const settled = await Promise.allSettled(
    runnableConnectors.map(async (connector) => {
      const runResult = await runWithTimeout(connector, runContext);
      return { connector, runResult };
    }),
  );

  const successfulResults: ReasoningRunResult[] = [];
  // Hostile-oracle track: every EXTERNAL provider's output is drift/exfil/secret/bypass-scanned on
  // the way back in (Boundary 4). A hit fires the Kingmaker alert + immune capture inside
  // inspectExternalProviderResult; here we only collect a warning flag (observe, never suppress).
  const externalDriftFlags: string[] = [];
  // Governed distillation loop: the external brains that contributed, with their drift verdicts,
  // so the reconciled interaction can be recorded to the learning ledger after synthesis.
  const externalContributors: LedgerContributor[] = [];
  for (let index = 0; index < settled.length; index++) {
    const connector = runnableConnectors[index];
    const settledResult = settled[index];
    if (settledResult.status === 'fulfilled') {
      if (!settledResult.value.runResult.result) {
        throw new Error(`FAIL_CLOSED: Connector ${connector.connector.id} returned no reasoning result`);
      }
      successfulResults.push(settledResult.value.runResult as ReasoningRunResult);
      report.succeeded.push(entryForConnector(
        connector.connector,
        'succeeded',
        undefined,
        settledResult.value.runResult.usage,
        'ACTIVE',
        settledResult.value.runResult.capabilityUsed,
      ));
      const inboundVerdict = inspectExternalProviderResult({
        tenantId: request.tenantId,
        connectorId: connector.connector.id,
        connectorLabel: connector.connector.label,
        connectorType: connector.connector.type,
        connectorRuntimeType: connector.connector.connectorType,
        model: connector.connector.model,
        result: settledResult.value.runResult.result,
      });
      if (inboundVerdict.inspected) {
        externalContributors.push({
          label: connector.connector.label,
          inspected: true,
          clean: inboundVerdict.clean,
          signals: inboundVerdict.signals,
        });
      }
      if (inboundVerdict.warningFlag) externalDriftFlags.push(inboundVerdict.warningFlag);
      continue;
    }

    const message = settledResult.reason instanceof Error ? settledResult.reason.message : String(settledResult.reason);
    logger.warn('fan-out', `Connector ${connector.connector.id} failed`, { message });
    report.failed.push(entryForConnector(connector.connector, 'failed', message, undefined, 'ACTIVE', 'text_generation'));
  }

  if (successfulResults.length === 0) {
    const fallback = await fallbackProvider.execute(fallbackContext);
    if (!fallback.result) {
      throw new Error('FAIL_CLOSED: Local fallback did not return a reasoning result');
    }
    report.fallback = entryForConnector(
      fallbackProvider.connector,
      'fallback',
      'All reasoning connectors failed - local deterministic fallback executed',
      fallback.usage,
      'ACTIVE',
      'text_generation',
    );
    return {
      aiResult: synthesize([], fallback as ReasoningRunResult),
      providerExecution: report,
      executionType,
      systemMode,
      warningFlags: [...warningFlags, 'LOCAL_FALLBACK_TRIGGERED'],
      ensembleContributors: [],
    };
  }

  const fallback = await fallbackProvider.execute(fallbackContext);
  if (!fallback.result) {
    throw new Error('FAIL_CLOSED: Local fallback did not return a reasoning result');
  }
  const includeBoundedAuthorityPass = boundedLocalConnectors.length > 0;
  if (includeBoundedAuthorityPass) {
    report.fallback = entryForConnector(
      fallbackProvider.connector,
      'fallback',
      'Bounded local mode executed Solomon Core as the final authority pass',
      fallback.usage,
      'ACTIVE',
      'text_generation',
    );
    report.succeeded.push(report.fallback);
  }

  const aiResult = synthesize(
    includeBoundedAuthorityPass
      ? [...successfulResults, fallback as ReasoningRunResult]
      : successfulResults,
    fallback as ReasoningRunResult,
  );
  // Governed distillation loop: record this external interaction through the filter (graduates only
  // if clean + grounded + not operator-rejected). Fail-soft — learning never blocks an answer.
  if (externalContributors.length > 0) {
    recordFrontierReconciliation({
      tenantId: request.tenantId,
      query: request.query,
      result: aiResult,
      contributors: externalContributors,
    });
  }
  return {
    aiResult,
    providerExecution: report,
    executionType,
    systemMode,
    warningFlags: [...warningFlags, ...externalDriftFlags],
    ensembleContributors: externalContributors.map(({ label, inspected, clean }) => ({ label, inspected, clean })),
  };
}
type ReasoningRunResult = ProviderRunResult & { result: ProviderReasoningResult };


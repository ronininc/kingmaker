import type { FlagshipBuildIntent, FlagshipDemoScenario, FlagshipFlowResult, FlagshipStatusSummary } from '../../../contracts/flagship.js';
import { FLAGSHIP_DEMOS } from './catalog.js';
import { normalizeFlagshipIntent } from './request-engine.js';
import { createBuildPackage } from './design-engine.js';
import { validateBuildPackage } from './validation-engine.js';
import { buildSourcingPlan } from './sourcing-engine.js';
import { calculateGovernedCost } from './cost-engine.js';
import { buildAuthorityGate } from './authority-gate.js';
import { resolveFabricationExecutionAdapterStatus } from './fabrication-engine.js';
import { createQaPlan } from './qa-engine.js';
import { resolveFlagshipMode } from './mode-controller.js';
import { monitorExecutionReadiness } from './execution-monitor.js';
import { appendFlagshipAuditEvent, getFlagshipAuditTrail, verifyFlagshipAuditFlow } from './audit-ledger.js';
import { buildFlagshipReadinessLedger } from './readiness-ledger.js';
import { resolveProductLicenseStatus } from '../runtime/product-license.js';
import { resolveOperatorAuthState } from '../runtime/operator-auth.js';
import { generateId } from '../utils/ids.js';

export async function getFlagshipStatus(runtimeVariant: FlagshipBuildIntent['runtimeVariant'] = 'consumer_mode'): Promise<FlagshipStatusSummary> {
  const executionAdapterStatus = await resolveFabricationExecutionAdapterStatus();
  const license = resolveProductLicenseStatus();
  const operatorAuth = resolveOperatorAuthState();
  const mode = 'PLAN_MODE';
  const readinessLedger = buildFlagshipReadinessLedger({
    runtimeVariant,
    executionAdapter: executionAdapterStatus,
    license,
    operatorAuth,
  });

  return {
    runtimeVariant,
    mode,
    executionAdapterStatus,
    executionReady: false,
    systemSummaryPlain: readinessLedger.truthSummaryPlain,
    readinessLedger,
    demos: FLAGSHIP_DEMOS,
  };
}

export async function runFlagshipFlow(input: Partial<FlagshipBuildIntent>): Promise<FlagshipFlowResult> {
  const intent = normalizeFlagshipIntent(input);
  const flowId = generateId('fg_flow');

  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'request_intake',
    payload: {
      objectName: intent.objectName,
      objectClass: intent.objectClass,
      runtimeVariant: intent.runtimeVariant,
      quantity: intent.quantity,
    },
  });

  const buildPackage = createBuildPackage(intent);
  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'design_engine',
    payload: {
      version: buildPackage.version,
      source: buildPackage.geometry_metadata.source,
      preferredProcess: buildPackage.process_rules.preferred_process,
    },
  });

  const validation = validateBuildPackage(buildPackage);
  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'validation_engine',
    payload: {
      state: validation.state,
      warnings: validation.warnings,
      blockedReasons: validation.blockedReasons,
    },
  });

  const sourcing = buildSourcingPlan(intent, buildPackage);
  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'sourcing_engine',
    payload: {
      extractedComponents: sourcing.extractedComponents,
      supplierCount: sourcing.supplierOptions.length,
      donorCount: sourcing.donorOptions.length,
    },
  });

  const cost = calculateGovernedCost(intent, buildPackage, sourcing);
  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'cost_engine',
    payload: {
      totalUsd: cost.totalUsd,
      contingencyUsd: cost.contingencyUsd,
      varianceTrigger: cost.varianceTrigger,
    },
  });

  const authorityGate = buildAuthorityGate(intent, validation, cost);
  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'authority_gate',
    payload: {
      approved: authorityGate.approved,
      approvalReason: authorityGate.approvalReason,
      optionChosen: intent.authorityDecision ?? 'NONE',
    },
  });

  const executionAdapter = await resolveFabricationExecutionAdapterStatus();
  const license = resolveProductLicenseStatus();
  const operatorAuth = resolveOperatorAuthState();
  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'distribution_control',
    payload: {
      runtimeVariant: intent.runtimeVariant,
      licenseState: license.activationState,
      operatorAuthStatus: operatorAuth.status,
      fabricationCoreAvailable: true,
      fabricationExecutionAdapterActive: executionAdapter.active,
    },
  });

  const { mode, modeReason } = resolveFlagshipMode({
    runtimeVariant: intent.runtimeVariant,
    executionAdapter,
    validation,
    authority: authorityGate,
    operatorAuthEnforced: operatorAuth.enforced,
    externalConnectorLicensed: license.features.externalConnectorActivationAllowed,
  });
  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'mode_controller',
    payload: { mode, modeReason },
  });

  const execution = monitorExecutionReadiness({
    mode,
    authority: authorityGate,
    executionAdapter,
    operatorAuthEnforced: operatorAuth.enforced,
    externalConnectorLicensed: license.features.externalConnectorActivationAllowed,
  });
  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'execution_monitor',
    payload: {
      state: execution.state,
      allowed: execution.allowed,
      reason: execution.reason,
    },
  });

  const qa = createQaPlan(buildPackage, execution);
  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'qa_engine',
    payload: {
      state: qa.state,
      note: qa.note,
    },
  });

  const auditVerification = verifyFlagshipAuditFlow(flowId);
  const readinessLedger = buildFlagshipReadinessLedger({
    runtimeVariant: intent.runtimeVariant,
    validation,
    authority: authorityGate,
    executionAdapter,
    license,
    operatorAuth,
    mode,
    execution,
    auditVerified: auditVerification.valid,
  });
  appendFlagshipAuditEvent({
    flowId,
    tenantId: intent.tenantId,
    eventType: 'readiness_ledger',
    payload: {
      state: readinessLedger.state,
      autonomousExecutionAllowed: readinessLedger.autonomousExecutionAllowed,
      blockerCount: readinessLedger.blockers.length,
      gates: readinessLedger.gates.map((gate) => ({
        id: gate.id,
        state: gate.state,
        blocksExecution: gate.blocksExecution,
      })),
    },
  });

  const events = getFlagshipAuditTrail(flowId);

  return {
    flowId,
    runtimeVariant: intent.runtimeVariant,
    mode,
    modeReason,
    buildPackage,
    validation,
    sourcing,
    cost,
    authorityGate,
    fabricationExecutionAdapter: executionAdapter,
    execution,
    qa,
    readinessLedger,
    audit: {
      eventCount: events.length,
      latestHash: events.at(-1)?.hash ?? '',
      events,
    },
  };
}

export function getFlagshipDemoScenario(id: string): FlagshipDemoScenario | null {
  return FLAGSHIP_DEMOS.find((scenario) => scenario.id === id) ?? null;
}


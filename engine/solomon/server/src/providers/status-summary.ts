import type {
  ConnectorActivationGuide,
  ConnectorConfig,
  ConnectorHealthResult,
  ConnectorObservedHealthState,
  ConnectorStatusSummary,
} from './contracts.js';
import { classifyConnectorHealth } from './health-classification.js';

function deriveHealthState(
  connector: ConnectorConfig,
  guide: ConnectorActivationGuide,
  health?: ConnectorHealthResult,
): ConnectorObservedHealthState {
  if (!connector.enabled) {
    if (guide.connectorState === 'failed') return 'FAILED';
    if (guide.connectorState === 'disabled') return 'DISABLED';
    return 'DISABLED';
  }

  if (health?.state) return health.state as ConnectorObservedHealthState;
  if (guide.validationStatus === 'failed' || guide.connectorState === 'failed') return 'FAILED';
  return 'NOT_TESTED';
}

function deriveHealthSummary(
  connector: ConnectorConfig,
  guide: ConnectorActivationGuide,
  healthState: ConnectorObservedHealthState,
  health?: ConnectorHealthResult,
): string {
  if (health) return classifyConnectorHealth(health).healthSummary;
  if (healthState === 'DISABLED') return 'Connector is disabled and excluded from runtime execution.';
  if (healthState === 'FAILED') return 'The latest connector validation failed and activation remains blocked.';
  if (healthState === 'NOT_TESTED') {
    if (guide.validationStatus === 'incomplete') {
      return `Validation cannot run until ${guide.missingFields.length} missing required field${guide.missingFields.length === 1 ? '' : 's'} are completed.`;
    }
    return connector.enabled
      ? 'Validation has not run yet for this enabled connector.'
      : 'Validation has not run yet for this disabled connector.';
  }
  if (healthState === 'OFFLINE') return 'Connector health could not be confirmed and I am treating it as offline.';
  if (healthState === 'DEGRADED') return 'Connector health is degraded and should be reviewed before proof or production use.';
  return 'Connector health is active and ready for governed use.';
}

function deriveStatusSummaryPlain(
  connector: ConnectorConfig,
  guide: ConnectorActivationGuide,
  healthState: ConnectorObservedHealthState,
  health?: ConnectorHealthResult,
): string {
  const classified = health ? classifyConnectorHealth(health) : null;
  if (!connector.enabled) {
    return 'This connector is turned off.';
  }
  if (guide.connectorState === 'incomplete') {
    return guide.missingFieldsPlain ?? 'This connector is missing information.';
  }
  if (guide.connectorState === 'ready_for_validation') {
    return 'This connector looks complete. Test it before you turn it on.';
  }
  if (guide.connectorState === 'validated') {
    return 'This connector passed its test and is ready to turn on.';
  }
  if (guide.connectorState === 'active' && healthState === 'ACTIVE') {
    return 'This connector is on and healthy.';
  }
  if (classified?.issueKind === 'temporary_unavailable') {
    return 'This connector is temporarily unavailable and remains blocked until a clean retry succeeds.';
  }
  if (classified?.issueKind === 'credentials') {
    return 'This connector needs corrected credentials before it can be turned on.';
  }
  if (classified?.issueKind === 'invalid_configuration') {
    return 'This connector configuration needs correction before it can be turned on.';
  }
  if (classified?.issueKind === 'policy_blocked') {
    return 'This connector is blocked by current policy or activation rules.';
  }
  if (healthState === 'DEGRADED') {
    return 'This connector answered, but something still needs attention.';
  }
  if (healthState === 'FAILED' || guide.connectorState === 'failed') {
    return 'This connector failed its last test and is staying blocked.';
  }
  return 'This connector is saved, but I am still waiting for a clear test result.';
}

export function buildConnectorStatusSummary(
  connector: ConnectorConfig,
  guide: ConnectorActivationGuide,
  health?: ConnectorHealthResult,
): ConnectorStatusSummary {
  const healthState = deriveHealthState(connector, guide, health);
  const classified = health ? classifyConnectorHealth(health) : null;

  return {
    lifecycleState: guide.connectorState,
    validationStatus: guide.validationStatus,
    healthState,
    enabled: connector.enabled,
    activationAllowed: guide.activationAllowed,
    activationReason: guide.activationReason,
    validationSummary: guide.validationSummary,
    healthSummary: deriveHealthSummary(connector, guide, healthState, health),
    statusSummaryPlain: deriveStatusSummaryPlain(connector, guide, healthState, health),
    issueKind: classified?.issueKind,
    displayTone: classified?.displayTone,
    displayLabel: classified?.displayLabel,
    nextActionPlain: classified?.nextActionPlain,
  };
}


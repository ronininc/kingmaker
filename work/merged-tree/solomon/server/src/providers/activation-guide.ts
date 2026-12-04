import type {
  ConnectorActivationGuide,
  ConnectorAuthType,
  ConnectorCapability,
  ConnectorCompletionRequirement,
  ConnectorConfig,
  ConnectorHealthResult,
  ConnectorInput,
  ConnectorTypeDescriptor,
} from './contracts.js';
import { classifyConnectorHealth } from './health-classification.js';
import { postgresTlsVerificationWarning } from './adapters/postgres.js';

type PartialConnector = ConnectorInput | ConnectorConfig;

interface BuildActivationGuideOptions {
  connector: PartialConnector;
  descriptor: ConnectorTypeDescriptor;
  health?: ConnectorHealthResult;
  draftMode?: boolean;
  warnings?: string[];
  requiresManualReview?: boolean;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isConfigured(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  return false;
}

function authFieldsForType(
  descriptor: ConnectorTypeDescriptor,
  authType: ConnectorAuthType,
) {
  return descriptor.authFieldMap[authType] ?? [];
}

function configuredCapabilities(connector: PartialConnector, descriptor: ConnectorTypeDescriptor): ConnectorCapability[] {
  const requested = Array.isArray(connector.capabilities)
    ? connector.capabilities.filter((value): value is ConnectorCapability => typeof value === 'string' && value.trim().length > 0)
    : [];
  return requested.length > 0 ? requested : [...descriptor.defaultCapabilities];
}

function pushRequirement(
  target: ConnectorCompletionRequirement[],
  field: string,
  label: string,
  section: ConnectorCompletionRequirement['section'],
  required: boolean,
  configured: boolean,
  description?: string,
): void {
  target.push({ field, label, section, required, configured, ...(description ? { description } : {}) });
}

function conditionalRequirements(
  connector: PartialConnector,
  descriptor: ConnectorTypeDescriptor,
  capabilities: ConnectorCapability[],
): ConnectorCompletionRequirement[] {
  const requirements: ConnectorCompletionRequirement[] = [];
  const endpointTemplates = typeof connector.endpointTemplates === 'object' && connector.endpointTemplates !== null
    ? connector.endpointTemplates as Record<string, unknown>
    : {};
  const config = typeof connector.config === 'object' && connector.config !== null
    ? connector.config as Record<string, unknown>
    : {};

  if (descriptor.type === 'generic-rest') {
    const requestNeeded = capabilities.some((capability) =>
      ['record_lookup', 'record_write', 'analytics_query', 'retrieval', 'custom_action'].includes(capability),
    );
    if (requestNeeded) {
      pushRequirement(
        requirements,
        'endpointTemplates.requestPath',
        'Request Path',
        'route',
        true,
        isConfigured(endpointTemplates.requestPath),
        'Primary REST path used when this connector executes.',
      );
    }
  }

  if (descriptor.type === 'generic-webhook') {
    const deliveryNeeded = capabilities.some((capability) => ['record_write', 'custom_action'].includes(capability));
    if (deliveryNeeded) {
      pushRequirement(
        requirements,
        'endpointTemplates.deliveryPath',
        'Delivery Path',
        'route',
        true,
        isConfigured(endpointTemplates.deliveryPath),
        'Webhook route used for governed deliveries.',
      );
    }
  }

  if (descriptor.type === 'postgres') {
    const analyticsConfigured = isConfigured(endpointTemplates.analyticsQuery);
    const lookupConfigured = isConfigured(endpointTemplates.lookupQuery) || analyticsConfigured;
    const writeConfigured = isConfigured(endpointTemplates.writeQuery);

    pushRequirement(
      requirements,
      'config.host',
      'Host',
      'config',
      true,
      isConfigured(config.host),
      'PostgreSQL server host name.',
    );
    pushRequirement(
      requirements,
      'config.database',
      'Database',
      'config',
      true,
      isConfigured(config.database),
      'Database name used for governed reads and writes.',
    );

    if (capabilities.includes('analytics_query')) {
      pushRequirement(
        requirements,
        'endpointTemplates.analyticsQuery',
        'Analytics Query',
        'route',
        true,
        analyticsConfigured,
        'Parameterized SQL used to fetch governed analytics context.',
      );
    }
    if (capabilities.includes('record_lookup') || capabilities.includes('retrieval')) {
      pushRequirement(
        requirements,
        'endpointTemplates.lookupQuery',
        'Lookup Query',
        'route',
        true,
        lookupConfigured,
        'Parameterized SQL used to fetch governed records.',
      );
    }
    if (capabilities.includes('record_write')) {
      pushRequirement(
        requirements,
        'endpointTemplates.writeQuery',
        'Write Query',
        'route',
        true,
        writeConfigured,
        'Parameterized SQL used for explicit governed writes.',
      );
    }
  }

  return requirements;
}

function validationSummaryForStatus(
  validationStatus: ConnectorActivationGuide['validationStatus'],
  missingFields: string[],
  health?: ConnectorHealthResult,
): string {
  if (validationStatus === 'failed') {
    const classified = classifyConnectorHealth(health);
    if (classified.issueKind === 'temporary_unavailable') {
      return 'The connector test could not complete right now. I am keeping this connector blocked until a clean retry succeeds.';
    }
    return classified.healthSummary || 'Validation failed and I am keeping this connector blocked.';
  }
  if (validationStatus === 'validated') {
    return 'Validation passed. Required fields, auth, and the connector health check succeeded.';
  }
  if (validationStatus === 'ready_for_validation') {
    return 'Required fields are complete. Run validation to confirm health before activation.';
  }
  if (validationStatus === 'incomplete') {
    return `Validation is blocked until ${missingFields.length} missing required field${missingFields.length === 1 ? '' : 's'} are completed.`;
  }
  return 'This connector is still a draft and must be reviewed before validation.';
}

function missingFieldsPlain(missingFields: string[]): string {
  if (missingFields.length === 0) {
    return 'Nothing important is missing right now.';
  }
  if (missingFields.length === 1) {
    return `This connector is still missing 1 required item: ${missingFields[0]}.`;
  }
  return `This connector is still missing ${missingFields.length} required items.`;
}

function nextStepPlain(nextSteps: string[]): string {
  return nextSteps[0] ?? 'No more steps are needed right now.';
}

function warningPlain(warnings: string[]): string {
  return warnings[0] ?? 'No extra warnings right now.';
}

export function buildActivationGuide(options: BuildActivationGuideOptions): ConnectorActivationGuide {
  const { connector, descriptor, health, draftMode = false, warnings = [], requiresManualReview = false } = options;
  const requirements: ConnectorCompletionRequirement[] = [];
  const authType = (asText((connector as { authType?: string }).authType) || descriptor.defaultAuthType) as ConnectorAuthType;
  const auth = typeof connector.auth === 'object' && connector.auth !== null ? connector.auth as Record<string, unknown> : {};
  const config = typeof connector.config === 'object' && connector.config !== null ? connector.config as Record<string, unknown> : {};
  const metadata = typeof connector.metadata === 'object' && connector.metadata !== null ? connector.metadata as Record<string, unknown> : {};
  const endpointTemplates = typeof connector.endpointTemplates === 'object' && connector.endpointTemplates !== null
    ? connector.endpointTemplates as Record<string, unknown>
    : {};
  const capabilities = configuredCapabilities(connector, descriptor);
  const enabled = connector.enabled === true;
  const baseUrl = asText(connector.baseUrl ?? connector.endpoint);

  pushRequirement(requirements, 'label', 'Label', 'core', true, isConfigured(connector.label), 'User-facing connector name.');
  if (descriptor.supportsModel) {
    pushRequirement(requirements, 'model', 'Model', 'core', true, isConfigured(connector.model), 'Model identifier used by this connector.');
  }
  if (descriptor.supportsBaseUrl) {
    pushRequirement(requirements, 'baseUrl', 'Base URL', 'core', true, isConfigured(baseUrl), 'Base endpoint used for connector health and execution.');
  }

  for (const field of authFieldsForType(descriptor, authType)) {
    pushRequirement(
      requirements,
      `auth.${field.key}`,
      field.label,
      'auth',
      field.required,
      isConfigured(auth[field.key]),
      field.description,
    );
  }

  for (const field of descriptor.configFields) {
    pushRequirement(
      requirements,
      `config.${field.key}`,
      field.label,
      'config',
      field.required === true,
      isConfigured(config[field.key]),
      field.description,
    );
  }

  for (const field of descriptor.routeFields) {
    pushRequirement(
      requirements,
      `endpointTemplates.${field.key}`,
      field.label,
      'route',
      field.required === true,
      isConfigured(endpointTemplates[field.key]),
      field.description,
    );
  }

  for (const field of descriptor.metadataFields) {
    pushRequirement(
      requirements,
      `metadata.${field.key}`,
      field.label,
      'metadata',
      field.required === true,
      isConfigured(metadata[field.key]),
      field.description,
    );
  }

  requirements.push(...conditionalRequirements(connector, descriptor, capabilities));

  const deduped = requirements.filter((requirement, index, current) =>
    current.findIndex((entry) => entry.field === requirement.field) === index,
  );
  const missingFields = deduped.filter((requirement) => requirement.required && !requirement.configured).map((requirement) => requirement.field);

  let connectorState: ConnectorActivationGuide['connectorState'];
  let validationStatus: ConnectorActivationGuide['validationStatus'];
  const nextSteps: string[] = [];
  const mergedWarnings = [...new Set(warnings)];
  // Security warnings lead so warningPlain surfaces them first.
  const tlsWarning = descriptor.type === 'postgres' ? postgresTlsVerificationWarning(config) : null;
  if (tlsWarning) mergedWarnings.unshift(tlsWarning);
  let activationReason = '';

  if (health && health.state !== 'ACTIVE') {
    const classified = classifyConnectorHealth(health);
    connectorState = 'failed';
    validationStatus = 'failed';
    mergedWarnings.push(classified.healthSummary);
    activationReason =
      classified.issueKind === 'temporary_unavailable'
        ? 'Activation is blocked until Solomon gets one clean connector test.'
        : classified.issueKind === 'credentials'
          ? 'Activation is blocked until the connector credentials are corrected.'
          : classified.issueKind === 'invalid_configuration'
            ? 'Activation is blocked until the connector configuration is corrected.'
            : classified.issueKind === 'policy_blocked'
              ? 'Activation is blocked by current governance or activation policy.'
              : classified.issueKind === 'missing_configuration'
                ? 'Activation is blocked until the connector setup is completed.'
                : 'Activation is blocked until I can validate this connector safely.';
    nextSteps.push(classified.nextActionPlain);
  } else if (missingFields.length > 0) {
    connectorState = 'incomplete';
    validationStatus = 'incomplete';
    activationReason = 'Activation is blocked until every missing required field is completed.';
    nextSteps.push('Complete every missing required field before validation can proceed.');
  } else if (health?.state === 'ACTIVE') {
    connectorState = enabled ? 'active' : 'disabled';
    validationStatus = 'validated';
    activationReason = enabled
      ? 'Connector is active and already available to Solomon.'
      : 'Connector passed validation and can be activated safely when you are ready.';
    nextSteps.push(enabled
      ? 'Connector is active and available to Solomon.'
      : 'Validation passed. Activate the connector when you want Solomon to use it.');
  } else if (draftMode) {
    connectorState = 'draft';
    validationStatus = 'draft';
    activationReason = 'Activation is blocked until this draft is inserted, reviewed, and validated.';
    nextSteps.push('Insert the draft into the connector workspace and review the recognized settings.');
    nextSteps.push('Run validation after the draft fields are confirmed.');
  } else {
    connectorState = 'ready_for_validation';
    validationStatus = 'ready_for_validation';
    activationReason = 'Activation is blocked until Solomon runs a successful validation and health test.';
    nextSteps.push('Run connector validation to test auth, connectivity, and health.');
  }

  if (requiresManualReview) {
    mergedWarnings.push('Manual review is required before activation because recognition confidence is not fully decisive.');
    nextSteps.push('Review the recognized connector details before activation.');
  }

  if (connectorState === 'active') {
    nextSteps.unshift('Connector is active and available to Solomon.');
  }

  if (nextSteps.length === 0) {
    nextSteps.push('No further action is required.');
  }

  return {
    connectorState,
    validationStatus,
    missingFields,
    requirements: deduped,
    activationAllowed: validationStatus === 'validated' && !enabled,
    activationReason,
    validationSummary: validationSummaryForStatus(validationStatus, missingFields, health),
    nextSteps: [...new Set(nextSteps)],
    warnings: [...new Set(mergedWarnings)],
    missingFieldsPlain: missingFieldsPlain(missingFields),
    nextStepPlain: nextStepPlain(nextSteps),
    warningPlain: warningPlain(mergedWarnings),
  };
}


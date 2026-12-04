import type {
  ConnectorDisplayTone,
  ConnectorHealthIssueKind,
  ConnectorHealthResult,
  ConnectorHealthState,
} from './contracts.js';

interface ClassifiedConnectorHealth {
  issueKind: ConnectorHealthIssueKind;
  displayTone: ConnectorDisplayTone;
  displayLabel: string;
  healthSummary: string;
  nextActionPlain: string;
  temporary: boolean;
  normalizedState: ConnectorHealthState;
}

function redactSecrets(message: string): string {
  return message
    .replace(/\bsk-ant-[A-Za-z0-9._-]+\b/g, 'sk-ant-********')
    .replace(/\bpplx-[A-Za-z0-9._-]{8,}\b/g, 'pplx-********')
    .replace(/\bsk-(?!ant-)(?:proj-|live-|test-)?[A-Za-z0-9._-]{8,}\b/g, 'sk-********')
    .replace(/(bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1********')
    .replace(/(api[_ -]?key['":= ]+)[A-Za-z0-9._-]{8,}/gi, '$1********');
}

function messageIncludes(message: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(message));
}

export function classifyConnectorHealth(health?: Pick<ConnectorHealthResult, 'state' | 'message'> | null): ClassifiedConnectorHealth {
  if (!health) {
    return {
      issueKind: 'unknown',
      displayTone: 'notice',
      displayLabel: 'Waiting for test',
      healthSummary: 'I am still waiting for a clear connector test result.',
      nextActionPlain: 'Run a connector test when you are ready.',
      temporary: false,
      normalizedState: 'DEGRADED',
    };
  }

  const rawMessage = redactSecrets((health.message ?? '').trim());
  const message = rawMessage.toLowerCase();
  if (health.state === 'ACTIVE') {
    return {
      issueKind: 'healthy',
      displayTone: 'healthy',
      displayLabel: 'Healthy',
      healthSummary: rawMessage || 'This connector is healthy and ready for governed use.',
      nextActionPlain: 'No connector changes are needed right now.',
      temporary: false,
      normalizedState: 'ACTIVE',
    };
  }

  if (messageIncludes(message, [
    /fail_closed/i,
    /blocked by policy/i,
    /governance/i,
    /locked until/i,
    /requires activation/i,
    /license/i,
    /not authorized for this runtime/i,
  ])) {
    return {
      issueKind: 'policy_blocked',
      displayTone: 'blocked',
      displayLabel: 'Blocked by policy',
      healthSummary: 'This connector path is blocked by current policy or activation rules.',
      nextActionPlain: 'Resolve the policy or activation requirement, then test again.',
      temporary: false,
      normalizedState: 'FAILED',
    };
  }

  if (messageIncludes(message, [
    /not configured/i,
    /missing an api key/i,
    /missing required fields?/i,
    /missing required item/i,
    /still needs/i,
  ])) {
    return {
      issueKind: 'missing_configuration',
      displayTone: 'warning',
      displayLabel: 'Needs setup',
      healthSummary: 'This connector still needs required setup details before I can use it.',
      nextActionPlain: 'Fill in the missing fields, then run the test again.',
      temporary: false,
      normalizedState: 'FAILED',
    };
  }

  if (messageIncludes(message, [
    /invalid api key/i,
    /incorrect api key/i,
    /authentication failed/i,
    /unauthorized/i,
    /\b401\b/,
    /\b403\b/,
    /forbidden/i,
    /password authentication failed/i,
    /access denied/i,
  ])) {
    return {
      issueKind: 'credentials',
      displayTone: 'blocked',
      displayLabel: 'Needs credential update',
      healthSummary: 'This connector needs corrected credentials before I can use it.',
      nextActionPlain: 'Update the credential, then run the test again.',
      temporary: false,
      normalizedState: 'FAILED',
    };
  }

  if (messageIncludes(message, [
    /format is invalid/i,
    /not a valid url/i,
    /must use http/i,
    /unsupported/i,
    /malformed/i,
    /invalid endpoint/i,
    /invalid configuration/i,
  ])) {
    return {
      issueKind: 'invalid_configuration',
      displayTone: 'blocked',
      displayLabel: 'Invalid configuration',
      healthSummary: 'This connector configuration needs correction before I can use it.',
      nextActionPlain: 'Correct the connector settings, then run the test again.',
      temporary: false,
      normalizedState: 'FAILED',
    };
  }

  if (messageIncludes(message, [
    /\b429\b/,
    /rate limit/i,
    /too many requests/i,
    /quota/i,
    /capacity/i,
    /overloaded/i,
    /temporarily unavailable/i,
    /timeout/i,
    /timed out/i,
    /econnreset/i,
    /econnrefused/i,
    /enotfound/i,
    /network/i,
    /socket/i,
    /\b502\b/,
    /\b503\b/,
    /\b504\b/,
    /bad gateway/i,
    /gateway timeout/i,
    /service unavailable/i,
  ])) {
    return {
      issueKind: 'temporary_unavailable',
      displayTone: 'notice',
      displayLabel: 'Temporarily unavailable',
      healthSummary: 'This connector could not complete its test right now. I can still operate using available local reasoning paths.',
      nextActionPlain: 'Retry the test later or adjust provider limits and network conditions.',
      temporary: true,
      normalizedState: 'DEGRADED',
    };
  }

  if (health.state === 'OFFLINE') {
    return {
      issueKind: 'offline',
      displayTone: 'warning',
      displayLabel: 'Unavailable',
      healthSummary: 'Solomon could not reach this connector right now. Local reasoning remains available when healthy.',
      nextActionPlain: 'Check the endpoint or network path, then retry the test.',
      temporary: true,
      normalizedState: 'OFFLINE',
    };
  }

  return {
    issueKind: 'unknown',
    displayTone: health.state === 'FAILED' ? 'blocked' : 'warning',
    displayLabel: 'Needs attention',
    healthSummary: rawMessage || 'This connector needs attention before I can use it safely.',
    nextActionPlain: 'Review the connector settings and run the test again.',
    temporary: false,
    normalizedState: health.state === 'FAILED' ? 'FAILED' : 'DEGRADED',
  };
}

export function normalizeConnectorHealthResult<T extends ConnectorHealthResult>(health: T): T {
  const classified = classifyConnectorHealth(health);
  return {
    ...health,
    state: classified.normalizedState,
    message: redactSecrets(health.message ?? ''),
    issueKind: classified.issueKind,
    displayLabel: classified.displayLabel,
    temporary: classified.temporary,
    nextActionPlain: classified.nextActionPlain,
  };
}


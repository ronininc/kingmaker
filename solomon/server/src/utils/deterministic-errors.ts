import type { EvaluationIntegrityFlags, SystemMode } from '../../../contracts/types.js';

export interface DeterministicErrorDescriptor {
  httpStatus: number;
  code: string;
  message: string;
}

export function normalizeDeterministicError(error: unknown): DeterministicErrorDescriptor {
  const message = error instanceof Error ? error.message : String(error);

  if (message.includes('Malformed JSON body')) {
    return { httpStatus: 400, code: 'invalid_json', message };
  }
  if (message.includes('Input validation failed')) {
    return { httpStatus: 422, code: 'insufficient_data', message };
  }
  if (message.includes('Invalid connector configuration')) {
    return { httpStatus: 422, code: 'invalid_provider_config', message };
  }
  if (message.includes('provider type') || message.includes('Unsupported provider') || message.includes('Unsupported connector')) {
    return { httpStatus: 422, code: 'invalid_provider', message };
  }
  if (message.includes('Provider failed') || message.includes('Connector failed')) {
    return { httpStatus: 502, code: 'provider_failure', message };
  }
  if (message.includes('timed out')) {
    return { httpStatus: 504, code: 'provider_timeout', message };
  }
  if (message.includes('POLICY_VIOLATION') || message.includes('policy')) {
    return { httpStatus: 422, code: 'policy_violation', message };
  }
  if (message.includes('TENANT_ACCESS_DENIED')) {
    return { httpStatus: 403, code: 'TENANT_ACCESS_DENIED', message };
  }
  if (message.includes('Unknown tenant') || message.includes('FAIL_CLOSED')) {
    return { httpStatus: 422, code: 'fail_closed', message };
  }
  if (message.includes('Unauthorized')) {
    return { httpStatus: 401, code: 'unauthorized', message };
  }
  return { httpStatus: 500, code: 'internal_error', message };
}

export function buildDeterministicIntegrityFlags(
  systemMode: SystemMode,
  warnings: string[] = [],
): EvaluationIntegrityFlags {
  return {
    failClosed: true,
    governanceApplied: false,
    validatorApplied: false,
    auditChainWritten: false,
    replayAvailable: false,
    fallbackTriggered: systemMode === 'SAFE_MODE',
    safeMode: systemMode === 'SAFE_MODE',
    warnings,
  };
}


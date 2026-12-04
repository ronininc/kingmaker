import { createHash } from 'node:crypto';
import os from 'node:os';
import type {
  ConnectorCapability,
  DiagnosticModeState,
  DiagnosticModeStatus,
} from '../../../contracts/types.js';
import { getStoredLicenseActivation } from '../storage/license-state.js';
import { logger } from '../utils/logging.js';
import { noteRuntimeStatusChanged } from './status-changes.js';
import { verifyGovernedPayload } from './key-hierarchy.js';

const MAX_DIAGNOSTIC_WINDOW_MS = 12 * 60 * 60 * 1000;
const PROCESS_STARTED_AT = new Date().toISOString();

interface DiagnosticTokenPayload {
  version: 1;
  keyId?: string;
  diagnosticId: string;
  deploymentId?: string;
  requestCode?: string;
  productId?: string;
  customerId?: string;
  machineFingerprint?: string | null;
  issuedBy?: string;
  issuedAt: string;
  expiresAt: string;
}

interface ActiveDiagnosticSession {
  diagnosticMode: Exclude<DiagnosticModeState, 'OFF'>;
  source: 'token' | 'dev_override';
  diagnosticId: string | null;
  issuedBy: string | null;
  activatedAt: string;
  diagnosticExpiresAt: string | null;
}

let activeSession: ActiveDiagnosticSession | null = null;
let exitHooksRegistered = false;

function nowIso(): string {
  return new Date().toISOString();
}

function machineFingerprint(): string {
  return createHash('sha256')
    .update([os.hostname(), os.platform(), os.arch()].join('|'), 'utf8')
    .digest('hex');
}

function buildRequestCode(deploymentId: string, fingerprint: string): string {
  return createHash('sha256')
    .update(`${deploymentId}:${fingerprint}`, 'utf8')
    .digest('hex')
    .slice(0, 24)
    .toUpperCase();
}

function base64UrlToBuffer(value: string): Buffer {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = `${normalized}${'='.repeat((4 - (normalized.length % 4 || 4)) % 4)}`;
  return Buffer.from(padded, 'base64');
}

function decodeTokenPayload(segment: string): DiagnosticTokenPayload {
  const payload = JSON.parse(base64UrlToBuffer(segment).toString('utf8')) as DiagnosticTokenPayload;
  if (payload.version !== 1) {
    throw new Error('FAIL_CLOSED: Unsupported diagnostic token version.');
  }
  return payload;
}

function verifyDiagnosticToken(token: string): DiagnosticTokenPayload {
  const [payloadSegment, signatureSegment] = token.trim().split('.');
  if (!payloadSegment || !signatureSegment) {
    throw new Error('FAIL_CLOSED: Diagnostic token format is invalid.');
  }

  const payload = decodeTokenPayload(payloadSegment);
  if (!payload.keyId) {
    throw new Error('FAIL_CLOSED: Diagnostic token is missing governed key metadata.');
  }
  const valid = verifyGovernedPayload('operator_master_class/diagnostic', payloadSegment, signatureSegment, payload.keyId);
  if (!valid) {
    throw new Error('FAIL_CLOSED: Diagnostic token signature check failed.');
  }

  return payload;
}

function diagnosticSummary(params: {
  diagnosticMode: DiagnosticModeState;
  diagnosticExpiresAt: string | null;
}): Pick<DiagnosticModeStatus, 'summaryPlain' | 'nextStepPlain' | 'warningFlags'> {
  if (params.diagnosticMode === 'TOKEN_ACTIVE') {
    return {
      summaryPlain: 'DIAGNOSTIC MODE ACTIVE. Support access is temporarily unlocking full runtime features.',
      nextStepPlain: params.diagnosticExpiresAt
        ? `This support session ends at ${params.diagnosticExpiresAt}. Close Solomon or wait for it to expire to turn it off.`
        : 'Close Solomon to turn this support session off.',
      warningFlags: ['DIAGNOSTIC_MODE_ACTIVE'],
    };
  }

  if (params.diagnosticMode === 'DEV_OVERRIDE_ACTIVE') {
    return {
      summaryPlain: 'DIAGNOSTIC MODE ACTIVE. Local development override is unlocking full runtime features.',
      nextStepPlain: 'Turn off the local diagnostic override flag before you test production-like behavior.',
      warningFlags: ['DIAGNOSTIC_MODE_ACTIVE', 'DIAGNOSTIC_DEV_OVERRIDE_ACTIVE'],
    };
  }

  return {
    summaryPlain: 'Diagnostic mode is off.',
    nextStepPlain: 'Use a signed support token if Ronin needs to open temporary diagnostics on this device.',
    warningFlags: [],
  };
}

function clearInMemorySession(reason: string): void {
  if (!activeSession) return;
  logger.audit('diagnostic-mode', 'Diagnostic mode deactivated', {
    reason,
    diagnosticMode: activeSession.diagnosticMode,
    diagnosticId: activeSession.diagnosticId,
    expiresAt: activeSession.diagnosticExpiresAt,
  });
  activeSession = null;
  noteRuntimeStatusChanged();
}

function ensureExitHooks(): void {
  if (exitHooksRegistered) return;
  exitHooksRegistered = true;

  process.once('exit', () => clearInMemorySession('process_exit'));
  process.once('SIGINT', () => {
    clearInMemorySession('sigint');
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    clearInMemorySession('sigterm');
    process.exit(0);
  });
}

function devOverrideAllowed(): boolean {
  return (process.env.SOLOMON_DEV_DIAGNOSTIC_OVERRIDE ?? '').trim().toLowerCase() === 'true'
    && process.env.SOLOMON_PACKAGED_RUNTIME !== '1'
    && (process.env.SOLOMON_MODE ?? 'local').trim().toLowerCase() !== 'production';
}

function currentSession(): ActiveDiagnosticSession | null {
  if (activeSession?.diagnosticExpiresAt) {
    const expiresAt = new Date(activeSession.diagnosticExpiresAt).getTime();
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      clearInMemorySession('expired');
    }
  }

  if (activeSession) {
    return activeSession;
  }

  if (devOverrideAllowed()) {
    return {
      diagnosticMode: 'DEV_OVERRIDE_ACTIVE',
      source: 'dev_override',
      diagnosticId: 'local-dev-override',
      issuedBy: 'Local Development Override',
      activatedAt: PROCESS_STARTED_AT,
      diagnosticExpiresAt: null,
    };
  }

  return null;
}

export function resolveDiagnosticModeStatus(): DiagnosticModeStatus {
  const session = currentSession();
  const diagnosticMode = session?.diagnosticMode ?? 'OFF';
  const summary = diagnosticSummary({
    diagnosticMode,
    diagnosticExpiresAt: session?.diagnosticExpiresAt ?? null,
  });

  return {
    diagnosticMode,
    active: Boolean(session),
    source: session?.source ?? 'none',
    diagnosticExpiresAt: session?.diagnosticExpiresAt ?? null,
    activatedAt: session?.activatedAt ?? null,
    diagnosticId: session?.diagnosticId ?? null,
    issuedBy: session?.issuedBy ?? null,
    summaryPlain: summary.summaryPlain,
    nextStepPlain: summary.nextStepPlain,
    warningFlags: summary.warningFlags,
  };
}

export function activateDiagnosticModeToken(token: string): DiagnosticModeStatus {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new Error('FAIL_CLOSED: Add the diagnostic token before you continue.');
  }

  const payload = verifyDiagnosticToken(trimmed);
  const deploymentId = getStoredLicenseActivation().deploymentId;
  const currentFingerprint = machineFingerprint();
  const expectedRequestCode = buildRequestCode(deploymentId, currentFingerprint);

  if (payload.productId && payload.productId !== 'solomon') {
    throw new Error('FAIL_CLOSED: This diagnostic token was not issued for Solomon.');
  }
  if (payload.requestCode) {
    if (payload.requestCode !== expectedRequestCode) {
      throw new Error('FAIL_CLOSED: This diagnostic token does not match this device request code.');
    }
  } else if (payload.deploymentId !== deploymentId) {
    throw new Error('FAIL_CLOSED: This diagnostic token was issued for a different Solomon install.');
  }
  if (payload.machineFingerprint && payload.machineFingerprint !== currentFingerprint) {
    throw new Error('FAIL_CLOSED: This diagnostic token does not match this device.');
  }

  const issuedAtMs = new Date(payload.issuedAt).getTime();
  const expiresAtMs = new Date(payload.expiresAt).getTime();
  if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    throw new Error('FAIL_CLOSED: This diagnostic token has expired.');
  }
  if (expiresAtMs <= issuedAtMs || (expiresAtMs - issuedAtMs) > MAX_DIAGNOSTIC_WINDOW_MS) {
    throw new Error('FAIL_CLOSED: Diagnostic token window is not allowed.');
  }

  activeSession = {
    diagnosticMode: 'TOKEN_ACTIVE',
    source: 'token',
    diagnosticId: payload.diagnosticId,
    issuedBy: payload.issuedBy ?? 'Ronin Inc.',
    activatedAt: nowIso(),
    diagnosticExpiresAt: payload.expiresAt,
  };
  ensureExitHooks();
  noteRuntimeStatusChanged();

  logger.audit('diagnostic-mode', 'Diagnostic mode activated', {
    diagnosticId: payload.diagnosticId,
    expiresAt: payload.expiresAt,
    issuedBy: payload.issuedBy ?? 'Ronin Inc.',
  });

  return resolveDiagnosticModeStatus();
}

export function clearDiagnosticMode(reason = 'manual_clear'): DiagnosticModeStatus {
  clearInMemorySession(reason);
  return resolveDiagnosticModeStatus();
}

export function diagnosticCapabilityAllowed(_capability: 'external_connectors' | 'high_risk'): boolean {
  return resolveDiagnosticModeStatus().active;
}

export function diagnosticModeWarningLine(): string | null {
  const status = resolveDiagnosticModeStatus();
  return status.active ? status.summaryPlain : null;
}

export function diagnosticOverrideSupportsCapability(_capability: ConnectorCapability): boolean {
  return resolveDiagnosticModeStatus().active;
}

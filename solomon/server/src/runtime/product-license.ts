
// SOLOMON_EXTERNAL_PROVIDER_READINESS_PATCH_V1
function solomonExternalProviderReadinessPatch() {
  return getExternalProviderReadiness();
}

import { getExternalProviderReadiness } from './external-provider-readiness.js';
import { createHash } from 'node:crypto';
import os from 'node:os';
import type {
  LicenseActivationTier,
  ProductLicenseFeatures,
  ProductLicenseStatus,
  ProductLicenseType,
} from '../../../contracts/types.js';
import { clearLicenseActivation, getStoredLicenseActivation, saveLicenseActivation } from '../storage/license-state.js';
import { verifyGovernedPayload } from './key-hierarchy.js';
import { diagnosticCapabilityAllowed } from './diagnostic-mode.js';
import { sovereignLocalRuntimeActive } from './sovereign-local-session.js';

interface LicenseTokenPayload {
  version: 1;
  keyId?: string;
  licenseId: string;
  licensee: string;
  tier?: LicenseActivationTier;
  licenseType?: ProductLicenseType | null;
  issuedBy?: string;
  issuedAt: string;
  expiresAt?: string | null;
  deploymentId?: string;
  machineFingerprint?: string;
  requestCode?: string;
  customerId?: string;
  productId?: string;
  features?: Partial<ProductLicenseFeatures>;
}

function base64UrlToBuffer(value: string): Buffer {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = `${normalized}${'='.repeat((4 - (normalized.length % 4 || 4)) % 4)}`;
  return Buffer.from(padded, 'base64');
}

function decodePayload(segment: string): LicenseTokenPayload {
  const payload = JSON.parse(base64UrlToBuffer(segment).toString('utf8')) as LicenseTokenPayload;
  if (payload.version !== 1) {
    throw new Error('FAIL_CLOSED: Unsupported license token version.');
  }
  return payload;
}

function verifyToken(token: string): LicenseTokenPayload {
  const [payloadSegment, signatureSegment] = token.trim().split('.');
  if (!payloadSegment || !signatureSegment) {
    throw new Error('FAIL_CLOSED: License token format is invalid.');
  }

  const payload = decodePayload(payloadSegment);
  if (!payload.keyId) {
    throw new Error('FAIL_CLOSED: License token is missing governed key metadata.');
  }
  const valid = verifyGovernedPayload('merchant_license/solomon', payloadSegment, signatureSegment, payload.keyId);
  if (!valid) {
    throw new Error('FAIL_CLOSED: License token signature check failed.');
  }

  return payload;
}

function normalizeLicenseType(value: string | null | undefined): ProductLicenseType | null {
  if (!value) return null;
  const normalized = value.trim().toUpperCase();
  if (normalized === 'MASTER' || normalized === 'STANDARD' || normalized === 'DEV') {
    return normalized;
  }
  return null;
}

function validateTokenTimes(payload: LicenseTokenPayload): { expiresAt: string | null; expired: boolean } {
  const issuedAtMs = Date.parse(payload.issuedAt);
  if (!Number.isFinite(issuedAtMs)) {
    throw new Error('FAIL_CLOSED: License token issue time is invalid.');
  }

  const expiresAt = payload.expiresAt ?? null;
  if (expiresAt === null) return { expiresAt, expired: false };

  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs)) {
    throw new Error('FAIL_CLOSED: License token expiry is invalid.');
  }
  if (expiresAtMs <= Date.now()) return { expiresAt, expired: true };
  if (expiresAtMs <= issuedAtMs) {
    throw new Error('FAIL_CLOSED: License token expiry is invalid.');
  }
  return { expiresAt, expired: false };
}

function defaultFeatures(): ProductLicenseFeatures {
  return {
    localSafeModeAllowed: true,
    externalConnectorActivationAllowed: false,
    highRiskModeAllowed: false,
  };
}

/**
 * The private, owner-operated desktop runtime is the product authority. It is
 * not a customer trial and must never ask its owner to license their own local
 * engines or connectors. Hosted/public deployments retain signed licensing.
 * Action governance remains downstream and evaluates every consequential
 * operation independently of this product-access decision.
 */
function privateOwnerRuntime(): boolean {
  return sovereignLocalRuntimeActive();
}

function mergeFeatures(features?: Partial<ProductLicenseFeatures>): ProductLicenseFeatures {
  return {
    ...defaultFeatures(),
    ...(features ?? {}),
    localSafeModeAllowed: true,
  };
}

function policyForLicenseType(licenseType: ProductLicenseType | null): {
  tier: LicenseActivationTier;
  features: ProductLicenseFeatures;
} {
  if (licenseType === 'DEV') {
    return {
      tier: 'VALIDATION',
      features: {
        localSafeModeAllowed: true,
        externalConnectorActivationAllowed: true,
        highRiskModeAllowed: false,
      },
    };
  }

  if (licenseType === 'MASTER' || licenseType === 'STANDARD') {
    return {
      tier: 'FULL',
      features: {
        localSafeModeAllowed: true,
        externalConnectorActivationAllowed: true,
        highRiskModeAllowed: true,
      },
    };
  }

  return {
    tier: 'LOCAL_ONLY',
    features: defaultFeatures(),
  };
}

export function machineFingerprint(): string {
  return createHash('sha256')
    .update([os.hostname(), os.platform(), os.arch()].join('|'), 'utf8')
    .digest('hex');
}

function fingerprintShort(fingerprint: string): string {
  return `${fingerprint.slice(0, 12)}...${fingerprint.slice(-6)}`;
}

function buildRequestCode(deploymentId: string, fingerprint: string): string {
  return createHash('sha256')
    .update(`${deploymentId}:${fingerprint}`, 'utf8')
    .digest('hex')
    .slice(0, 24)
    .toUpperCase();
}

function plainSummary(params: {
  state: ProductLicenseStatus['activationState'];
  features: ProductLicenseFeatures;
  expiresAt: string | null;
}): { summaryPlain: string; nextStepPlain: string; warningFlags: string[] } {
  if (params.state === 'ACTIVE') {
    return {
      summaryPlain: params.features.externalConnectorActivationAllowed
        ? 'I am activated for outside connector use on this device.'
        : 'I am activated, but outside connectors are still blocked for this license.',
      nextStepPlain: params.features.highRiskModeAllowed
        ? 'You can connect outside services safely and request high-risk mode if governance allows it.'
        : 'You can connect outside services safely. High-risk execution is still blocked for this license.',
      warningFlags: params.expiresAt ? ['LICENSE_ACTIVE_WITH_EXPIRY'] : ['LICENSE_ACTIVE'],
    };
  }

  if (params.state === 'EXPIRED') {
    return {
      summaryPlain: 'The saved Solomon activation has expired. Solomon stays in safe local mode.',
      nextStepPlain: 'Request a new activation token, then add it before you turn on outside connectors.',
      warningFlags: ['LICENSE_EXPIRED', 'EXTERNAL_CONNECTORS_LOCKED'],
    };
  }

  if (params.state === 'INVALID') {
    return {
      summaryPlain: 'The saved Solomon activation does not match this device. Solomon stays in safe local mode.',
      nextStepPlain: 'Request a new activation token for this install, then add it before you turn on outside connectors.',
      warningFlags: ['LICENSE_INVALID', 'EXTERNAL_CONNECTORS_LOCKED'],
    };
  }

  return {
    summaryPlain: 'External connectors are locked. Local mode is active.',
    nextStepPlain: 'Use the request code to get an activation token, then add it before you turn on outside connectors.',
    warningFlags: ['LICENSE_UNLICENSED', 'EXTERNAL_CONNECTORS_LOCKED'],
  };
}

export function resolveProductLicenseStatus(): ProductLicenseStatus {
  const stored = getStoredLicenseActivation();
  const currentFingerprint = machineFingerprint();
  const request = {
    deploymentId: stored.deploymentId,
    machineFingerprint: currentFingerprint,
    fingerprintShort: fingerprintShort(currentFingerprint),
    requestCode: buildRequestCode(stored.deploymentId, currentFingerprint),
    instructionsPlain: 'Send this request code to Ronin so they can issue an activation token for this install.',
  };

  if (privateOwnerRuntime()) {
    return {
      activationState: 'ACTIVE',
      tier: 'FULL',
      licenseType: 'MASTER',
      licenseId: 'sovereign-local-owner',
      licensee: os.userInfo().username,
      issuedBy: 'Local owner authority',
      issuedAt: null,
      expiresAt: null,
      activatedAt: null,
      activationTokenPresent: false,
      requiresActivation: false,
      validationPending: false,
      features: {
        localSafeModeAllowed: true,
        externalConnectorActivationAllowed: true,
        highRiskModeAllowed: true,
      },
      request,
      summaryPlain: 'Sovereign local-owner mode is active. All installed capabilities and connectors are available.',
      nextStepPlain: 'Ask Solomon to perform the work. Its action policy will reject unsafe or unverifiable operations at execution time.',
      warningFlags: ['SOVEREIGN_LOCAL_OWNER'],
    };
  }

  if (!stored.activationToken) {
    const features = defaultFeatures();
    const summary = plainSummary({ state: 'UNLICENSED', features, expiresAt: null });
    return {
      activationState: 'UNLICENSED',
      tier: 'LOCAL_ONLY',
      licenseType: null,
      licenseId: null,
      licensee: null,
      issuedBy: null,
      issuedAt: null,
      expiresAt: null,
      activatedAt: null,
      activationTokenPresent: false,
      requiresActivation: true,
      validationPending: true,
      features,
      request,
      summaryPlain: summary.summaryPlain,
      nextStepPlain: summary.nextStepPlain,
      warningFlags: summary.warningFlags,
    };
  }

  try {
    const payload = verifyToken(stored.activationToken);
    if (payload.productId && payload.productId !== 'solomon') {
      throw new Error('FAIL_CLOSED: License token does not target Solomon.');
    }
    if (payload.requestCode) {
      if (payload.requestCode !== request.requestCode) {
        throw new Error('FAIL_CLOSED: License token does not belong to this request code.');
      }
    } else if (payload.deploymentId !== stored.deploymentId) {
      throw new Error('FAIL_CLOSED: License token does not belong to this deployment.');
    }
    if (payload.machineFingerprint && payload.machineFingerprint !== currentFingerprint) {
      throw new Error('FAIL_CLOSED: License token does not match this machine fingerprint.');
    }

    const { expiresAt, expired } = validateTokenTimes(payload);
    const activationState = expired ? 'EXPIRED' : 'ACTIVE';
    const licenseType = normalizeLicenseType(payload.licenseType);
    if (payload.requestCode && !licenseType) {
      throw new Error('FAIL_CLOSED: License type is invalid for this activation token.');
    }
    const typedPolicy = policyForLicenseType(licenseType);
    const features = expired
      ? defaultFeatures()
      : (licenseType ? typedPolicy.features : mergeFeatures(payload.features));
    const tier = licenseType ? typedPolicy.tier : (payload.tier ?? 'FULL');
    const summary = plainSummary({ state: activationState, features, expiresAt });

    return {
      activationState,
      tier,
      licenseType,
      licenseId: payload.licenseId,
      licensee: payload.licensee,
      issuedBy: payload.issuedBy ?? 'Ronin Inc.',
      issuedAt: payload.issuedAt,
      expiresAt,
      activatedAt: stored.activatedAt,
      activationTokenPresent: true,
      requiresActivation: activationState !== 'ACTIVE',
      validationPending: activationState !== 'ACTIVE',
      features,
      request,
      summaryPlain: summary.summaryPlain,
      nextStepPlain: summary.nextStepPlain,
      warningFlags: summary.warningFlags,
    };
  } catch {
    const features = defaultFeatures();
    const summary = plainSummary({
      state: 'INVALID',
      features,
      expiresAt: stored.expiresAt,
    });
    return {
      activationState: 'INVALID',
      tier: stored.tier ?? 'LOCAL_ONLY',
      licenseType: null,
      licenseId: stored.licenseId,
      licensee: stored.licensee,
      issuedBy: stored.issuedBy,
      issuedAt: stored.issuedAt,
      expiresAt: stored.expiresAt,
      activatedAt: stored.activatedAt,
      activationTokenPresent: true,
      requiresActivation: true,
      validationPending: true,
      features,
      request,
      summaryPlain: summary.summaryPlain,
      nextStepPlain: summary.nextStepPlain,
      warningFlags: summary.warningFlags,
    };
  }
}

export function activateProductLicenseToken(token: string): ProductLicenseStatus {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new Error('FAIL_CLOSED: Add the activation token before you continue.');
  }

  const stored = getStoredLicenseActivation();
  const currentFingerprint = machineFingerprint();
  const expectedRequestCode = buildRequestCode(stored.deploymentId, currentFingerprint);
  const payload = verifyToken(trimmed);

  if (payload.productId && payload.productId !== 'solomon') {
    throw new Error('FAIL_CLOSED: This activation token was not issued for Solomon.');
  }
  if (payload.requestCode) {
    if (payload.requestCode !== expectedRequestCode) {
      throw new Error('FAIL_CLOSED: This activation token does not match this device request code.');
    }
  } else if (payload.deploymentId !== stored.deploymentId) {
    throw new Error('FAIL_CLOSED: This activation token was issued for a different Solomon install.');
  }
  if (payload.machineFingerprint && payload.machineFingerprint !== currentFingerprint) {
    throw new Error('FAIL_CLOSED: This activation token does not match this device.');
  }
  const { expired } = validateTokenTimes(payload);
  if (expired) {
    throw new Error('FAIL_CLOSED: This activation token has expired.');
  }

  const licenseType = normalizeLicenseType(payload.licenseType);
  if (payload.requestCode && !licenseType) {
    throw new Error('FAIL_CLOSED: This activation token does not include a valid license type.');
  }
  const typedPolicy = policyForLicenseType(licenseType);
  const tier = licenseType ? typedPolicy.tier : (payload.tier ?? 'FULL');

  saveLicenseActivation({
    activationToken: trimmed,
    licenseId: payload.licenseId,
    licensee: payload.licensee,
    tier,
    issuedBy: payload.issuedBy ?? 'Ronin Inc.',
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt ?? null,
    boundFingerprint: payload.machineFingerprint ?? currentFingerprint,
  });

  return resolveProductLicenseStatus();
}

export function resetProductLicenseToken(): ProductLicenseStatus {
  clearLicenseActivation();
  return resolveProductLicenseStatus();
}

export function requireLicensedCapability(capability: 'external_connectors' | 'high_risk'): ProductLicenseStatus {
  const status = resolveProductLicenseStatus();

  if (capability === 'external_connectors'
    && (status.features.externalConnectorActivationAllowed || diagnosticCapabilityAllowed(capability))) {
    return status;
  }
  if (capability === 'high_risk'
    && (status.features.highRiskModeAllowed || diagnosticCapabilityAllowed(capability))) {
    return status;
  }

  const reason = capability === 'high_risk'
    ? 'High-risk mode is locked until I am activated for it on this device.'
    : 'Outside connectors are locked until I am activated on this device.';
  throw new Error(`FAIL_CLOSED: ${reason}`);
}

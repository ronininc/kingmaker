import { getGovernanceKeyRecord, signGovernedPayload } from './key-hierarchy.js';
import type { ProductLicenseType } from '../../../contracts/types.js';

type IssuableLicenseType = ProductLicenseType | 'DIAGNOSTIC';

interface IssueTokenParams {
  customerId: string;
  licensee: string;
  requestCode: string;
  licenseType: IssuableLicenseType;
  expiryOverride: string | null;
  issuerAuthorityPath?: 'root_authority/system' | 'operator_master_class/diagnostic' | 'merchant_license/solomon';
  issuedByName?: string;
}

function encodePayload(payload: object): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function defaultExpiry(licenseType: IssuableLicenseType): string | null {
  const now = Date.now();
  if (licenseType === 'STANDARD') return new Date(now + 365 * 24 * 60 * 60 * 1000).toISOString();
  if (licenseType === 'DEV') return new Date(now + 90 * 24 * 60 * 60 * 1000).toISOString();
  if (licenseType === 'DIAGNOSTIC') return new Date(now + 60 * 60 * 1000).toISOString();
  return null;
}

export function issueSolomonToken(params: IssueTokenParams): { token: string; payload: Record<string, unknown> } {
  const issuedAt = new Date().toISOString();
  const expiresAt = params.expiryOverride ?? defaultExpiry(params.licenseType);
  const issuerAuthorityPath = params.issuerAuthorityPath
    ?? (params.licenseType === 'DIAGNOSTIC' ? 'operator_master_class/diagnostic' : 'merchant_license/solomon');
  const issuedByName = params.issuedByName ?? 'Ronin Inc.';
  const keyPath = params.licenseType === 'DIAGNOSTIC'
    ? 'operator_master_class/diagnostic'
    : 'merchant_license/solomon';
  const keyId = getGovernanceKeyRecord(keyPath).id;
  const payload = params.licenseType === 'DIAGNOSTIC'
    ? {
        version: 1,
        keyId,
        diagnosticId: `diag-${Date.now()}`,
        productId: 'solomon',
        customerId: params.customerId,
        issuedBy: issuedByName,
        issuerAuthorityPath,
        issuedAt,
        expiresAt: expiresAt ?? new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        requestCode: params.requestCode,
      }
    : {
        version: 1,
        keyId,
        licenseId: `lic-${params.customerId}-${Date.now()}`,
        licensee: params.licensee,
        licenseType: params.licenseType,
        tier: params.licenseType === 'DEV' ? 'VALIDATION' : 'FULL',
        issuedBy: issuedByName,
        issuerAuthorityPath,
        issuedAt,
        expiresAt,
        requestCode: params.requestCode,
        customerId: params.customerId,
        productId: 'solomon',
        features: {
          localSafeModeAllowed: true,
          externalConnectorActivationAllowed: true,
          highRiskModeAllowed: params.licenseType !== 'DEV',
        },
      };

  const signedPayload = payload;
  const signedSegment = encodePayload(signedPayload);
  const signature = signGovernedPayload(keyPath, signedSegment).signature;

  return {
    token: `${signedSegment}.${signature}`,
    payload: signedPayload,
  };
}


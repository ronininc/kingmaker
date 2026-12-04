#!/usr/bin/env tsx
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { saveConnectorCollection } from '../../server/src/providers/config-store.js';
import { resetProvider } from '../../server/src/providers/index.js';
import { buildConfigResponse } from '../../server/src/routes/config.js';
import { buildHealthPayload } from '../../server/src/routes/health.js';
import { activateDiagnosticModeToken, clearDiagnosticMode, resolveDiagnosticModeStatus } from '../../server/src/runtime/diagnostic-mode.js';
import { activateProductLicenseToken, requireLicensedCapability, resetProductLicenseToken, resolveProductLicenseStatus } from '../../server/src/runtime/product-license.js';
import {
  bootstrapGovernanceKeyHierarchy,
  getGovernanceKeyRecord,
  getMerchantLicenseVerificationKeys,
  getOperatorVerificationKeys,
  listGovernanceKeys,
  revokeGovernanceKey,
  rotateGovernanceKey,
} from '../../server/src/runtime/key-hierarchy.js';
import { issueSolomonToken } from '../../server/src/runtime/license-issuer.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function localConnector() {
  return {
    id: 'local-core',
    type: 'local',
    label: 'Solomon Core',
    enabled: true,
    order: 0,
    model: 'solomon-core-v1',
    auth: {},
    config: {},
  };
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON LICENSING HARDENING SUITE');
  console.log('============================================================\n');

  initDb();
  bootstrapGovernanceKeyHierarchy();
  createTenant('primary', 'Primary Tenant', 'standard');
  createTenant(`license-tenant-${Date.now()}`, 'License Tenant', 'standard');
  saveConnectorCollection([localConnector()]);
  resetProvider();
  resetProductLicenseToken();
  clearDiagnosticMode('test_reset');

  try {
    const initial = resolveProductLicenseStatus();
    check(
      'LIC-01 Clean runtime starts unlicensed but safe for local-only use',
      initial.activationState === 'UNLICENSED'
      && initial.features.localSafeModeAllowed
      && !initial.features.externalConnectorActivationAllowed
      && !initial.features.highRiskModeAllowed,
      `state=${initial.activationState} request=${initial.request.requestCode}`,
    );

    const rootKey = getGovernanceKeyRecord('root_authority/system');
    const operatorKey = getOperatorVerificationKeys()[0];
    const merchantKey = getMerchantLicenseVerificationKeys()[0];
    check(
      'LIC-01B Root, operator, and merchant key paths stay separated',
      Boolean(rootKey && operatorKey && merchantKey)
      && rootKey.id !== operatorKey.id
      && rootKey.id !== merchantKey.id
      && operatorKey.id !== merchantKey.id,
      `root=${rootKey.id} operator=${operatorKey?.id} merchant=${merchantKey?.id}`,
    );

    let externalBlocked = false;
    try {
      requireLicensedCapability('external_connectors');
    } catch (error) {
      externalBlocked = (error as Error).message.includes('Outside connectors are locked');
    }
    check(
      'LIC-02 Outside connector use fails closed before activation',
      externalBlocked,
      'outside connector gate remained closed',
    );

    let highRiskBlocked = false;
    try {
      requireLicensedCapability('high_risk');
    } catch (error) {
      highRiskBlocked = (error as Error).message.includes('High-risk mode is locked');
    }
    check(
      'LIC-03 High-risk mode fails closed before activation',
      highRiskBlocked,
      'high-risk gate remained closed',
    );

    const standard = issueSolomonToken({
      customerId: 'customer-standard',
      licensee: 'Controlled Validation Partner',
      requestCode: initial.request.requestCode,
      licenseType: 'STANDARD',
      expiryOverride: null,
    });
    const activated = activateProductLicenseToken(standard.token);
    check(
      'LIC-04 Standard token unlocks outside connectors and high-risk mode',
      activated.activationState === 'ACTIVE'
      && activated.features.externalConnectorActivationAllowed
      && activated.features.highRiskModeAllowed
      && activated.licenseType === 'STANDARD',
      `state=${activated.activationState} type=${activated.licenseType}`,
    );

    const rotatedMerchant = rotateGovernanceKey('merchant_license/solomon', 'test-suite', 'rotation-proof');
    const rotatedMerchantActive = getGovernanceKeyRecord('merchant_license/solomon');
    const postRotationUsingOldToken = activateProductLicenseToken(standard.token);
    check(
      'LIC-04A Merchant key rotation is callable and old signed tokens remain verifiable',
      rotatedMerchant.id === rotatedMerchantActive.id
      && rotatedMerchantActive.rotatedFrom !== null
      && postRotationUsingOldToken.activationState === 'ACTIVE',
      `active=${rotatedMerchantActive.id} rotatedFrom=${rotatedMerchantActive.rotatedFrom}`,
    );

    resetProductLicenseToken();
    const dev = issueSolomonToken({
      customerId: 'customer-dev',
      licensee: 'Controlled Validation Partner',
      requestCode: initial.request.requestCode,
      licenseType: 'DEV',
      expiryOverride: null,
    });
    const devActivated = activateProductLicenseToken(dev.token);
    check(
      'LIC-04B Dev token unlocks connectors but keeps high-risk blocked',
      devActivated.activationState === 'ACTIVE'
      && devActivated.tier === 'VALIDATION'
      && devActivated.features.externalConnectorActivationAllowed
      && !devActivated.features.highRiskModeAllowed
      && devActivated.licenseType === 'DEV',
      `state=${devActivated.activationState} type=${devActivated.licenseType}`,
    );

    resetProductLicenseToken();
    const master = issueSolomonToken({
      customerId: 'customer-master',
      licensee: 'Controlled Validation Partner',
      requestCode: initial.request.requestCode,
      licenseType: 'MASTER',
      expiryOverride: null,
    });
    const masterActivated = activateProductLicenseToken(master.token);
    check(
      'LIC-04C Master token activates without expiry',
      masterActivated.activationState === 'ACTIVE'
      && masterActivated.licenseType === 'MASTER'
      && masterActivated.expiresAt === null,
      `state=${masterActivated.activationState} type=${masterActivated.licenseType}`,
    );

    let mismatchBlocked = false;
    try {
      const wrong = issueSolomonToken({
        customerId: 'customer-standard',
        licensee: 'Controlled Validation Partner',
        requestCode: 'WRONGREQUESTCODE1234567890',
        licenseType: 'STANDARD',
        expiryOverride: null,
      });
      activateProductLicenseToken(wrong.token);
    } catch (error) {
      mismatchBlocked = (error as Error).message.includes('request code');
    }
    check(
      'LIC-05 Mismatched token fails closed',
      mismatchBlocked,
      'mismatched token was rejected',
    );

    let tamperedBlocked = false;
    try {
      const [payload, signature] = standard.token.split('.');
      const rawPayload = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      const parsed = JSON.parse(rawPayload) as Record<string, unknown>;
      parsed.licenseType = 'MASTER';
      const tamperedPayload = Buffer.from(JSON.stringify(parsed), 'utf8')
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
      activateProductLicenseToken(`${tamperedPayload}.${signature}`);
    } catch (error) {
      tamperedBlocked = (error as Error).message.includes('signature check failed');
    }
    check(
      'LIC-05B Tampered token fails closed',
      tamperedBlocked,
      'tampered token was rejected',
    );

    let missingKeyIdBlocked = false;
    try {
      const [payload, signature] = standard.token.split('.');
      const rawPayload = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      const parsed = JSON.parse(rawPayload) as Record<string, unknown>;
      delete parsed.keyId;
      const unsignedPayload = Buffer.from(JSON.stringify(parsed), 'utf8')
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
      activateProductLicenseToken(`${unsignedPayload}.${signature}`);
    } catch (error) {
      missingKeyIdBlocked = (error as Error).message.includes('governed key metadata');
    }
    check(
      'LIC-05D Tokens without governed key metadata fail closed',
      missingKeyIdBlocked,
      'missing keyId token was rejected',
    );

    let expiredBlocked = false;
    try {
      const expired = issueSolomonToken({
        customerId: 'customer-standard',
        licensee: 'Controlled Validation Partner',
        requestCode: initial.request.requestCode,
        licenseType: 'STANDARD',
        expiryOverride: '2026-01-01T00:00:00.000Z',
      });
      activateProductLicenseToken(expired.token);
    } catch (error) {
      expiredBlocked = (error as Error).message.includes('expired');
    }
    check(
      'LIC-05C Expired token fails closed',
      expiredBlocked,
      'expired token was rejected',
    );

    let malformedExpiryBlocked = false;
    try {
      const malformedExpiry = issueSolomonToken({
        customerId: 'customer-standard',
        licensee: 'Controlled Validation Partner',
        requestCode: initial.request.requestCode,
        licenseType: 'STANDARD',
        expiryOverride: 'not-a-date',
      });
      activateProductLicenseToken(malformedExpiry.token);
    } catch (error) {
      malformedExpiryBlocked = (error as Error).message.includes('expiry is invalid');
    }
    check(
      'LIC-05E Malformed expiry fails closed',
      malformedExpiryBlocked,
      'malformed expiry token was rejected',
    );

    const config = await buildConfigResponse();
    const health = await buildHealthPayload();
    check(
      'LIC-06 Health and config surfaces expose the active license state',
      config.licenseActivation?.activationState === 'ACTIVE'
      && health.licenseActivation?.activationState === 'ACTIVE'
      && config.licenseActivation?.licenseType === 'MASTER'
      && typeof config.licenseActivation?.summaryPlain === 'string'
      && typeof health.licenseActivation?.summaryPlain === 'string',
      `config=${config.licenseActivation?.activationState}/${config.licenseActivation?.licenseType}`,
    );

    resetProductLicenseToken();
    const originalRenewalExpiry = new Date(Date.now() + (24 * 60 * 60 * 1000)).toISOString();
    const extendedRenewalExpiry = new Date(Date.now() + (365 * 24 * 60 * 60 * 1000)).toISOString();
    const originalStandard = issueSolomonToken({
      customerId: 'customer-renew',
      licensee: 'Controlled Validation Partner',
      requestCode: initial.request.requestCode,
      licenseType: 'STANDARD',
      expiryOverride: originalRenewalExpiry,
    });
    activateProductLicenseToken(originalStandard.token);
    const renewal = issueSolomonToken({
      customerId: 'customer-renew',
      licensee: 'Controlled Validation Partner',
      requestCode: initial.request.requestCode,
      licenseType: 'STANDARD',
      expiryOverride: extendedRenewalExpiry,
    });
    const renewed = activateProductLicenseToken(renewal.token);
    check(
      'LIC-06B Renewal token replaces the old expiry cleanly',
      renewed.activationState === 'ACTIVE'
      && renewed.expiresAt === extendedRenewalExpiry,
      `expiry=${renewed.expiresAt}`,
    );

    resetProductLicenseToken();
    clearDiagnosticMode('test_reset');
    const futureDiagnosticExpiry = new Date(Date.now() + (60 * 60 * 1000)).toISOString();
    const diagnosticToken = issueSolomonToken({
      customerId: 'customer-support',
      licensee: 'Controlled Validation Partner',
      requestCode: initial.request.requestCode,
      licenseType: 'DIAGNOSTIC',
      expiryOverride: futureDiagnosticExpiry,
    });
    revokeGovernanceKey('operator_master_class/diagnostic', 'test-suite', 'revocation-proof');
    bootstrapGovernanceKeyHierarchy();
    const operatorKeys = listGovernanceKeys().filter((record) => record.keyPath === 'operator_master_class/diagnostic');
    let revokedDiagnosticRejected = false;
    try {
      activateDiagnosticModeToken(diagnosticToken.token);
    } catch (error) {
      revokedDiagnosticRejected = `${error}`.includes('signature');
    }
    const replacementDiagnosticToken = issueSolomonToken({
      customerId: 'customer-support',
      licensee: 'Controlled Validation Partner',
      requestCode: initial.request.requestCode,
      licenseType: 'DIAGNOSTIC',
      expiryOverride: futureDiagnosticExpiry,
    });
    const diagnostic = activateDiagnosticModeToken(replacementDiagnosticToken.token);
    check(
      'LIC-07 Diagnostic token opens a visible temporary support window',
      revokedDiagnosticRejected
      && diagnostic.active
      && diagnostic.diagnosticMode === 'TOKEN_ACTIVE'
      && diagnostic.diagnosticExpiresAt === futureDiagnosticExpiry,
      `revokedRejected=${revokedDiagnosticRejected} mode=${diagnostic.diagnosticMode} expires=${diagnostic.diagnosticExpiresAt}`,
    );
    check(
      'LIC-07B Operator key revocation and re-bootstrap are callable',
      operatorKeys.some((record) => record.status === 'REVOKED')
      && operatorKeys.some((record) => record.status === 'ACTIVE'),
      `operatorKeys=${operatorKeys.map((record) => `${record.status}:${record.id}`).join(',')}`,
    );

    const diagnosticConfig = await buildConfigResponse();
    const diagnosticHealth = await buildHealthPayload();
    check(
      'LIC-08 Health and config surfaces expose diagnostic mode separately from license state',
      diagnosticConfig.licenseState === 'UNLICENSED'
      && diagnosticConfig.diagnosticMode === 'TOKEN_ACTIVE'
      && diagnosticHealth.licenseState === 'UNLICENSED'
      && diagnosticHealth.diagnosticMode === 'TOKEN_ACTIVE',
      `config=${diagnosticConfig.licenseState}/${diagnosticConfig.diagnosticMode} health=${diagnosticHealth.licenseState}/${diagnosticHealth.diagnosticMode}`,
    );

    clearDiagnosticMode('test_clear');
    const cleared = resolveDiagnosticModeStatus();
    check(
      'LIC-09 Diagnostic mode clears cleanly and does not persist in memory',
      !cleared.active && cleared.diagnosticMode === 'OFF',
      `mode=${cleared.diagnosticMode}`,
    );
  } finally {
    clearDiagnosticMode('test_cleanup');
    resetProductLicenseToken();
    resetProvider();
  }

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  LICENSING: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});

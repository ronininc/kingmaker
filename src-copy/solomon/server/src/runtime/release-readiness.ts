import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OperatorAuthState, ProductLicenseStatus, ReleaseReadinessStatus } from '../../../contracts/types.js';
import { resolveRuntimeExposurePosture } from './runtime-exposure.js';

interface ConnectorSummaryForReadiness {
  externalConnectorReady: boolean;
  externalValidationPending: boolean;
  pendingExternalValidationReason: string | null;
}

interface ProofRead {
  present: boolean;
  status: string;
  path: string;
  pass: boolean;
  parsed: Record<string, unknown> | null;
  blocker: string | null;
}

function proofPath(fileName: string): string {
  return join(process.cwd(), '.test-runtime', 'proofs', fileName);
}

function readProof(fileName: string, passStatus: string): ProofRead {
  const path = proofPath(fileName);
  if (!existsSync(path)) {
    return { present: false, status: 'MISSING', path, pass: false, parsed: null, blocker: 'proof file missing' };
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    const status = typeof parsed.status === 'string' ? parsed.status : 'UNKNOWN';
    const blocker = typeof parsed.blocker === 'string'
      ? parsed.blocker
      : Array.isArray(parsed.blockers)
        ? parsed.blockers.join('; ')
        : null;
    return { present: true, status, path, pass: status === passStatus, parsed, blocker };
  } catch (error) {
    return {
      present: true,
      status: 'UNREADABLE',
      path,
      pass: false,
      parsed: null,
      blocker: error instanceof Error ? error.message : String(error),
    };
  }
}

function bool(value: unknown): boolean {
  return value === true;
}

export function buildReleaseReadinessStatus(params: {
  operatorAuth: OperatorAuthState;
  licenseActivation: ProductLicenseStatus;
  connectorSummary?: ConnectorSummaryForReadiness | null;
}): ReleaseReadinessStatus {
  const cleanInstall = readProof('clean-install-report.json', 'CLEAN_INSTALL_PASS');
  const deploymentRuntime = readProof('deployment-runtime-proof.json', 'DEPLOYMENT_RUNTIME_PROOF_PASS');
  const dataLeakage = readProof('data-leakage-proof.json', 'DATA_LEAKAGE_PROOF_PASS');
  const primaryConstantAudit = readProof('primary-constant-audit.json', 'PRIMARY_CONSTANT_AUDIT_PASS');
  const signing = readProof('signing-readiness-proof.json', 'SIGNED_RELEASE_READY');
  const publicSaas = readProof('public-saas-readiness-proof.json', 'PUBLIC_SAAS_READY');
  const loopback = readProof('loopback-exposure-proof.json', 'LOOPBACK_EXPOSURE_PASS');
  const localFlagshipPilot = readProof('local-flagship-pilot-proof.json', 'LOCAL_FLAGSHIP_PILOT_PROOF_PASS');
  const recovery = readProof('recovery-qualification-proof.json', 'RECOVERY_QUALIFICATION_PROOF_PASS');
  const paymentDataBoundary = readProof('pci-card-data-boundary-proof.json', 'PCI_CARD_DATA_BOUNDARY_PROOF_PASS');
  const exposure = resolveRuntimeExposurePosture();

  const localCustomerReleaseReady = [
    cleanInstall,
    deploymentRuntime,
    dataLeakage,
    primaryConstantAudit,
  ].every((proof) => proof.pass) && (loopback.pass || exposure.loopbackOnly);

  const signedReleaseReady = signing.pass
    && bool(signing.parsed?.signedReleaseReady)
    && bool(signing.parsed?.windowsSignatureVerified)
    && bool(signing.parsed?.macSignatureVerified)
    && bool(signing.parsed?.macNotarizationVerified);

  const productionRecoveryQualified = recovery.pass
    && bool(recovery.parsed?.productionRecoveryObjectivesApproved)
    && bool(recovery.parsed?.productionRecoveryQualified);

  const paymentDataBoundaryVerified = paymentDataBoundary.pass
    && bool(paymentDataBoundary.parsed?.technicalTokenOnlyBoundaryVerified)
    && paymentDataBoundary.parsed?.rawOperationalPaymentPersistenceObserved === false
    && paymentDataBoundary.parsed?.rawValueDigestStored === false;

  const pciExternalValidationComplete = paymentDataBoundaryVerified
    && bool(paymentDataBoundary.parsed?.pciScopeApproved)
    && bool(paymentDataBoundary.parsed?.qsaAssessmentComplete);

  const publicSaasGateBlockers = [
    params.operatorAuth.enforced ? null : 'PUBLIC_SAAS_AUTH_RBAC_UNPROVEN',
    params.licenseActivation.activationState === 'ACTIVE' ? null : 'PUBLIC_SAAS_LICENSE_ACTIVATION_UNPROVEN',
    params.licenseActivation.features.externalConnectorActivationAllowed ? null : 'PUBLIC_SAAS_PAYMENT_ENTITLEMENT_GATE_UNPROVEN',
    params.connectorSummary?.externalConnectorReady ? null : 'PUBLIC_SAAS_CONNECTOR_PERMISSION_GATE_UNPROVEN',
    signedReleaseReady ? null : 'PUBLIC_SAAS_SIGNED_RELEASE_UNPROVEN',
    productionRecoveryQualified ? null : 'PUBLIC_SAAS_PRODUCTION_RECOVERY_UNPROVEN',
    paymentDataBoundaryVerified ? null : 'PAYMENT_DATA_BOUNDARY_UNPROVEN',
    pciExternalValidationComplete ? null : 'PCI_EXTERNAL_VALIDATION_UNPROVEN',
    'PUBLIC_SAAS_DEPLOYMENT_BOUNDARY_UNPROVEN',
  ].filter((value): value is string => Boolean(value));

  const publicSaasReady = publicSaas.pass
    && bool(publicSaas.parsed?.publicSaasReady)
    && publicSaasGateBlockers.length === 0;

  const productionFinancialLoadReady = publicSaasReady
    && paymentDataBoundaryVerified
    && pciExternalValidationComplete
    && signedReleaseReady
    && productionRecoveryQualified;

  const blockers = [
    localCustomerReleaseReady ? null : 'LOCAL_CUSTOMER_RELEASE_PROOFS_INCOMPLETE',
    signedReleaseReady ? null : 'SIGNED_RELEASE_READY_FALSE',
    publicSaasReady ? null : 'PUBLIC_SAAS_READY_FALSE',
    ...exposure.blockers,
    ...publicSaasGateBlockers,
  ].filter((value): value is string => Boolean(value));

  return {
    localCustomerReleaseReady,
    signedReleaseReady,
    publicSaasReady,
    paymentDataBoundaryVerified,
    pciExternalValidationComplete,
    productionFinancialLoadReady,
    localCustomerStatus: localCustomerReleaseReady ? 'LOCAL_CUSTOMER_RELEASE_READY' : 'LOCAL_CUSTOMER_RELEASE_BLOCKED',
    signingStatus: signedReleaseReady ? 'SIGNED_RELEASE_READY' : (signing.status === 'MISSING' ? 'SIGNING_READINESS_PROOF_MISSING' : 'UNSIGNED_LOCAL_TEST'),
    publicSaasStatus: publicSaasReady ? 'PUBLIC_SAAS_READY' : 'PUBLIC_SAAS_BLOCKED',
    loopbackOnly: exposure.loopbackOnly,
    bindHost: exposure.bindHost,
    blockers,
    operatorInstructions: [
      'Unsigned local builds are local test artifacts only.',
      'Customer flagship signed releases require verified Windows signature, verified macOS signature, and verified macOS notarization proof.',
      'Production operation requires a current ROOT-signed RPO/RTO policy and an integrity-verified restore drill that meets both objectives.',
      'Payment-company production operation additionally requires the token-only boundary proof plus external PCI scope confirmation and assessor acceptance.',
      'Public SaaS remains blocked until auth/RBAC, tenant provisioning, payment entitlement, connector permission, signing, and deployment boundary gates all pass.',
      ...exposure.operatorInstructions,
    ],
    proofStatuses: {
      cleanInstall: cleanInstall.status,
      deploymentRuntime: deploymentRuntime.status,
      dataLeakage: dataLeakage.status,
      primaryConstantAudit: primaryConstantAudit.status,
      signing: signing.status,
      publicSaas: publicSaas.status,
      loopback: loopback.status,
      localFlagshipPilot: localFlagshipPilot.status,
      recovery: recovery.status,
      paymentDataBoundary: paymentDataBoundary.status,
    },
  };
}

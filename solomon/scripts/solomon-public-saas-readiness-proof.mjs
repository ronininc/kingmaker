import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const reportPath = path.join(proofDir, 'public-saas-readiness-proof.json');
const requirePublicSaas = process.argv.includes('--require-public-saas');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function proof(relativeName) {
  const filePath = path.join(proofDir, relativeName);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

const authRoute = read('server/src/routes/auth.ts');
const accountAuth = read('server/src/runtime/account-auth.ts');
const configRoute = read('server/src/routes/config.ts');
const productLicense = read('server/src/runtime/product-license.ts');
const entitlementEngine = read('server/src/runtime/entitlement-engine.ts');
const paymentEntitlementRuntime = read('server/src/runtime/payment-entitlement-runtime.ts');
const publicSaasDeploymentBoundarySource = read('server/src/runtime/public-saas-deployment-boundary.ts');
const tenantContext = read('server/src/runtime/tenant-context.ts');
const tenantsRoute = read('server/src/routes/tenants.ts');
const serverIndex = read('server/src/index.ts');
const operatorStatus = read('server/src/routes/operator-status.ts');
const healthRoute = read('server/src/routes/health.ts');
const exposure = proof('loopback-exposure-proof.json');
const signing = proof('signing-readiness-proof.json');
const paymentEntitlementAutomationProof = proof('payment-entitlement-automation-proof.json');
const publicSaasDeploymentBoundaryProof = proof('public-saas-deployment-boundary-proof.json');
const publicSaasLiveIngressProof = proof('public-saas-live-ingress-proof.json');

const authRbacImplemented = accountAuth.includes('authSessionMiddleware')
  && accountAuth.includes('requireRoles')
  && authRoute.includes('/bootstrap')
  && authRoute.includes('/login');
const tenantRouteRequiresRoot = serverIndex.includes("app.use('/api/tenants', authSessionMiddleware, requireRoles(['ROOT']), tenantsRouter)");
const tenantIsolationImplemented = tenantContext.includes('Solomon does not fall back to a shared tenant')
  && tenantContext.includes('assertTenantExists')
  && tenantsRoute.includes('verifyTenantChain')
  && tenantRouteRequiresRoot;
const activationGateImplemented = productLicense.includes('requireLicensedCapability')
  && productLicense.includes('externalConnectorActivationAllowed')
  && configRoute.includes('assertLicensedExternalConnector');
const connectorPermissionGateImplemented = configRoute.includes('testConnectorDefinition')
  && configRoute.includes('FAIL_CLOSED_CONNECTOR_HEALTH');
const operatorReportsFalse = operatorStatus.includes('publicSaasReady')
  && healthRoute.includes('publicSaasReady');
const loopbackOnly = exposure?.loopbackOnly === true;
const signedReleaseReady = signing?.signedReleaseReady === true && signing?.status === 'SIGNED_RELEASE_READY';
const paymentProviderEntitlementAutomation = paymentEntitlementAutomationProof?.status === 'PAYMENT_ENTITLEMENT_AUTOMATION_PASS'
  && paymentEntitlementAutomationProof?.paymentProviderEntitlementAutomation === true
  && paymentEntitlementAutomationProof?.verifiedProviderEventsRequired === true
  && paymentEntitlementRuntime.includes('PAYMENT_ENTITLEMENT_SIGNATURE_INVALID')
  && entitlementEngine.includes('SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS')
  && serverIndex.includes("app.use('/api/payment-entitlement-webhooks', paymentEntitlementInboundRouter)")
  && serverIndex.includes("app.use('/api/payment-entitlements', authSessionMiddleware, requireRoles(['ROOT'])");
const publicSaasDeploymentBoundaryImplemented = publicSaasDeploymentBoundaryProof?.status === 'PUBLIC_SAAS_DEPLOYMENT_BOUNDARY_IMPLEMENTATION_PASS'
  && publicSaasDeploymentBoundaryProof?.publicDeploymentBoundaryImplemented === true
  && publicSaasDeploymentBoundaryProof?.loopbackOriginBehindTrustedProxy === true
  && publicSaasDeploymentBoundaryProof?.globalApiAuthentication === true
  && publicSaasDeploymentBoundaryProof?.authenticatedTenantPinning === true
  && publicSaasDeploymentBoundaryProof?.providerWebhookExemptionNarrow === true
  && publicSaasDeploymentBoundaryProof?.boundedJson === true
  && publicSaasDeploymentBoundarySource.includes("=== 'public-saas'")
  && serverIndex.includes('publicSaasIngressBoundary(PUBLIC_SAAS_BOUNDARY)')
  && serverIndex.includes('publicSaasApiAuthBoundary(PUBLIC_SAAS_BOUNDARY)');
const publicSaasDeploymentBoundary = publicSaasDeploymentBoundaryImplemented
  && publicSaasLiveIngressProof?.status === 'PUBLIC_SAAS_LIVE_INGRESS_PASS'
  && publicSaasLiveIngressProof?.publicHttpsReachable === true
  && publicSaasLiveIngressProof?.tlsCertificateVerified === true
  && publicSaasLiveIngressProof?.edgeHeaderOverwriteVerified === true
  && publicSaasLiveIngressProof?.distributedRateLimitVerified === true;

const blockers = [
  authRbacImplemented ? null : 'AUTH_RBAC_IMPLEMENTATION_MISSING',
  tenantIsolationImplemented ? null : 'TENANT_ISOLATION_IMPLEMENTATION_MISSING',
  activationGateImplemented ? null : 'ACTIVATION_LICENSE_GATE_MISSING',
  connectorPermissionGateImplemented ? null : 'CONNECTOR_PERMISSION_GATE_MISSING',
  operatorReportsFalse ? null : 'STATUS_PUBLIC_SAAS_FIELD_MISSING',
  loopbackOnly ? null : 'LOCAL_RUNTIME_LOOPBACK_PROOF_MISSING',
  signedReleaseReady ? null : 'SIGNED_RELEASE_READY_FALSE',
  paymentProviderEntitlementAutomation ? null : 'PAYMENT_PROVIDER_ENTITLEMENT_AUTOMATION_UNPROVEN',
  publicSaasDeploymentBoundaryImplemented ? null : 'PUBLIC_SAAS_DEPLOYMENT_BOUNDARY_IMPLEMENTATION_UNPROVEN',
  publicSaasDeploymentBoundary ? null : 'LIVE_PUBLIC_SAAS_INGRESS_UNPROVEN',
].filter(Boolean);

const publicSaasReady = blockers.length === 0;
const report = {
  status: publicSaasReady ? 'PUBLIC_SAAS_READY' : 'PUBLIC_SAAS_BLOCKED',
  ok: true,
  publicSaasReady,
  localCustomerRuntimeReady: loopbackOnly,
  signedReleaseReady,
  reportPath,
  blockers,
  gates: {
    authRbacImplemented,
    tenantIsolationImplemented,
    activationGateImplemented,
    connectorPermissionGateImplemented,
    operatorReportsFalse,
    loopbackOnly,
    signedReleaseReady,
    paymentProviderEntitlementAutomation,
    publicSaasDeploymentBoundaryImplemented,
    livePublicIngressVerified: publicSaasDeploymentBoundary,
    publicSaasDeploymentBoundary,
  },
  operatorInstructions: [
    'Keep PUBLIC_SAAS_READY false for this local customer runtime.',
    'The public-SaaS server boundary implementation proof is separate from live edge proof and must remain so.',
    'Before public SaaS, produce a signed-release proof plus public-saas-live-ingress-proof.json from the deployed HTTPS edge proving certificate validation, header overwrite, and distributed rate limiting.',
    'Do not expose optional-auth local runtime routes to the public internet.',
  ],
};

fs.mkdirSync(proofDir, { recursive: true });
fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

if (requirePublicSaas && !publicSaasReady) {
  console.log(`PUBLIC_SAAS_BLOCKED: ${blockers.join('; ')}`);
  process.exit(1);
}

console.log(`${report.status}: ${reportPath}`);

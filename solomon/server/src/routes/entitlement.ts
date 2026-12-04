import { Router, Request, Response } from 'express';
import { getLicenseMode, getUsageState } from '../runtime/entitlement-engine.js';
import { getRuntimeTier, capabilityMatrix } from '../runtime/runtime-tier.js';
import {
  activateDiagnosticModeToken,
  clearDiagnosticMode,
  resolveDiagnosticModeStatus,
} from '../runtime/diagnostic-mode.js';
import { activateProductLicenseToken, resolveProductLicenseStatus } from '../runtime/product-license.js';
import { resolveRuntimeSurface } from '../runtime/runtime-surface.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const entitlementRouter = Router();
const SUPPORT_URL = 'https://www.ronininc.org';

function featureMatrixFor(mode: ReturnType<typeof getLicenseMode>) {
  return {
    fullReasoningTrace: mode === 'FULL_MODE',
    replayVerification: mode !== 'DEMO_MODE',
    fullCertificateChain: mode === 'FULL_MODE',
    divergenceAnalysis: mode === 'FULL_MODE',
    auditHashChain: mode !== 'DEMO_MODE',
    integrityValidation: mode !== 'DEMO_MODE',
    unlimitedDecisions: mode === 'FULL_MODE',
    fullEscalationDetail: mode === 'FULL_MODE',
    crmEnrichment: mode === 'FULL_MODE',
    multiProviderSynthesis: mode === 'FULL_MODE',
  };
}

// GET /api/entitlement — current license mode, usage state, feature matrix
entitlementRouter.get('/', (req: Request, res: Response) => {
  const tenantId = (req.headers['x-tenant-id'] as string) || req.query.tenantId as string;

  const mode = getLicenseMode();
  const usageState = tenantId ? getUsageState(tenantId) : undefined;
  const featureMatrix = featureMatrixFor(mode);
  const licenseActivation = resolveProductLicenseStatus();
  const diagnosticStatus = resolveDiagnosticModeStatus();

  return res.status(200).json({
    ok: true,
    data: {
      mode,
      runtimeSurface: resolveRuntimeSurface(),
      usageState,
      licenseActivation,
      diagnosticStatus,
      licenseState: licenseActivation.activationState,
      diagnosticMode: diagnosticStatus.diagnosticMode,
      diagnosticExpiresAt: diagnosticStatus.diagnosticExpiresAt,
      featureMatrix,
      // Capability tier (free public runtime vs full paid runtime). The free mobile app
      // uses this to show what's live (reasoning/internet/voice/orchestration/connectors)
      // and to gate + upsell the paid BUILDING engines (codegen/fabrication/titan).
      runtimeTier: getRuntimeTier(),
      capabilityMatrix: capabilityMatrix(),
      upgradeContact: SUPPORT_URL,
      supportUrl: SUPPORT_URL,
      supportMessagePlain: 'Need help with Solomon? Go to www.ronininc.org.',
      checkedAt: new Date().toISOString(),
    },
  });
});

entitlementRouter.post('/activate', (req: Request, res: Response) => {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    const mode = getLicenseMode();
    const licenseActivation = activateProductLicenseToken(token);
    const diagnosticStatus = resolveDiagnosticModeStatus();
    return res.status(200).json({
      ok: true,
      data: {
        mode,
        runtimeSurface: resolveRuntimeSurface(),
        licenseActivation,
        diagnosticStatus,
        licenseState: licenseActivation.activationState,
        diagnosticMode: diagnosticStatus.diagnosticMode,
        diagnosticExpiresAt: diagnosticStatus.diagnosticExpiresAt,
        featureMatrix: featureMatrixFor(mode),
        message: 'Solomon activation saved for this device.',
        supportUrl: SUPPORT_URL,
        supportMessagePlain: 'Need help with Solomon? Go to www.ronininc.org.',
        checkedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

entitlementRouter.post('/diagnostic/activate', (req: Request, res: Response) => {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    const mode = getLicenseMode();
    const diagnosticStatus = activateDiagnosticModeToken(token);
    const licenseActivation = resolveProductLicenseStatus();
    return res.status(200).json({
      ok: true,
      data: {
        mode,
        runtimeSurface: resolveRuntimeSurface(),
        licenseActivation,
        diagnosticStatus,
        licenseState: licenseActivation.activationState,
        diagnosticMode: diagnosticStatus.diagnosticMode,
        diagnosticExpiresAt: diagnosticStatus.diagnosticExpiresAt,
        featureMatrix: featureMatrixFor(mode),
        message: 'Diagnostic mode is active for this session.',
        supportUrl: SUPPORT_URL,
        supportMessagePlain: 'Need help with Solomon? Go to www.ronininc.org.',
        checkedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

entitlementRouter.post('/diagnostic/clear', (_req: Request, res: Response) => {
  const mode = getLicenseMode();
  const diagnosticStatus = clearDiagnosticMode('support_clear');
  const licenseActivation = resolveProductLicenseStatus();
  return res.status(200).json({
    ok: true,
    data: {
      mode,
      runtimeSurface: resolveRuntimeSurface(),
      licenseActivation,
      diagnosticStatus,
      licenseState: licenseActivation.activationState,
      diagnosticMode: diagnosticStatus.diagnosticMode,
      diagnosticExpiresAt: diagnosticStatus.diagnosticExpiresAt,
      featureMatrix: featureMatrixFor(mode),
      message: 'Diagnostic mode is off.',
      supportUrl: SUPPORT_URL,
      supportMessagePlain: 'Need help with Solomon? Go to www.ronininc.org.',
      checkedAt: new Date().toISOString(),
    },
  });
});


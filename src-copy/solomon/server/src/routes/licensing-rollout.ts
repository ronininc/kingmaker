import { Router, type Request, type Response } from 'express';
import type { ProductLicenseType } from '../../../contracts/types.js';
import { getGovernanceKeyRecord, revokeGovernanceKey, rotateGovernanceKey } from '../runtime/key-hierarchy.js';
import { issueSolomonToken } from '../runtime/license-issuer.js';
import { resolveRuntimeSurface } from '../runtime/runtime-surface.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const licensingRolloutRouter = Router();
const SUPPORT_URL = 'https://www.ronininc.org';

function requireInternalSurface(): void {
  if (resolveRuntimeSurface() === 'merchant') {
    throw new Error('FAIL_CLOSED: Licensing rollout controls are not available on the merchant runtime surface.');
  }
}

function requireRootSurface(): void {
  if (resolveRuntimeSurface() !== 'root') {
    throw new Error('FAIL_CLOSED: This licensing control is restricted to the root authority surface.');
  }
}

function summary() {
  const rootAuthority = getGovernanceKeyRecord('root_authority/system');
  const diagnosticAuthority = getGovernanceKeyRecord('operator_master_class/diagnostic');
  const merchantAuthority = getGovernanceKeyRecord('merchant_license/solomon');
  return {
    runtimeSurface: resolveRuntimeSurface(),
    rootAuthority: {
      keyPath: rootAuthority.keyPath,
      role: rootAuthority.role,
      keyId: rootAuthority.id,
      status: rootAuthority.status,
      activatedAt: rootAuthority.activatedAt,
      rotatedFrom: rootAuthority.rotatedFrom,
    },
    diagnosticAuthority: {
      keyPath: diagnosticAuthority.keyPath,
      role: diagnosticAuthority.role,
      keyId: diagnosticAuthority.id,
      status: diagnosticAuthority.status,
      activatedAt: diagnosticAuthority.activatedAt,
      rotatedFrom: diagnosticAuthority.rotatedFrom,
    },
    merchantAuthority: {
      keyPath: merchantAuthority.keyPath,
      role: merchantAuthority.role,
      keyId: merchantAuthority.id,
      status: merchantAuthority.status,
      activatedAt: merchantAuthority.activatedAt,
      rotatedFrom: merchantAuthority.rotatedFrom,
    },
    supportUrl: SUPPORT_URL,
  };
}

licensingRolloutRouter.get('/summary', (_req: Request, res: Response) => {
  try {
    requireInternalSurface();
    return res.json({ ok: true, data: summary() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

licensingRolloutRouter.post('/issue', (req: Request, res: Response) => {
  try {
    requireInternalSurface();
    const authority = req.body?.authority === 'root' ? 'root' : req.body?.authority === 'diagnostic' ? 'diagnostic' : 'merchant';
    const requestCode = String(req.body?.requestCode ?? '').trim();
    const customerId = String(req.body?.customerId ?? 'merchant').trim();
    const licensee = String(req.body?.licensee ?? customerId).trim();
    const expiryOverride = typeof req.body?.expiryOverride === 'string' && req.body.expiryOverride.trim()
      ? req.body.expiryOverride.trim()
      : null;
    const licenseType = String(req.body?.licenseType ?? 'STANDARD').trim().toUpperCase() as ProductLicenseType | 'DIAGNOSTIC';

    if (!requestCode) {
      throw new Error('FAIL_CLOSED: requestCode is required.');
    }
    if (authority === 'diagnostic' && licenseType !== 'DIAGNOSTIC') {
      throw new Error('FAIL_CLOSED: Diagnostic authority may issue diagnostic tokens only.');
    }
    if (authority !== 'diagnostic' && licenseType === 'DIAGNOSTIC') {
      throw new Error('FAIL_CLOSED: Diagnostic tokens must be issued through the diagnostic authority path.');
    }

    const issued = issueSolomonToken({
      customerId,
      licensee,
      requestCode,
      licenseType,
      expiryOverride,
      issuerAuthorityPath: authority === 'root'
        ? 'root_authority/system'
        : authority === 'diagnostic'
          ? 'operator_master_class/diagnostic'
          : 'merchant_license/solomon',
      issuedByName: authority === 'root' ? 'Root Authority' : authority === 'diagnostic' ? 'Diagnostic Authority' : 'Ronin Merchant Licensing',
    });

    return res.json({
      ok: true,
      data: {
        ...summary(),
        authority,
        token: issued.token,
        payload: issued.payload,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

licensingRolloutRouter.post('/renew', (req: Request, res: Response) => {
  try {
    requireInternalSurface();
    const issued = issueSolomonToken({
      customerId: String(req.body?.customerId ?? 'merchant').trim(),
      licensee: String(req.body?.licensee ?? req.body?.customerId ?? 'merchant').trim(),
      requestCode: String(req.body?.requestCode ?? '').trim(),
      licenseType: String(req.body?.licenseType ?? 'STANDARD').trim().toUpperCase() as ProductLicenseType,
      expiryOverride: typeof req.body?.expiryOverride === 'string' && req.body.expiryOverride.trim()
        ? req.body.expiryOverride.trim()
        : null,
      issuerAuthorityPath: 'merchant_license/solomon',
      issuedByName: 'Ronin Merchant Licensing Renewal',
    });
    if (!String(req.body?.requestCode ?? '').trim()) {
      throw new Error('FAIL_CLOSED: requestCode is required for renewal.');
    }
    return res.json({
      ok: true,
      data: {
        ...summary(),
        renewed: true,
        token: issued.token,
        payload: issued.payload,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

licensingRolloutRouter.post('/rotate', (req: Request, res: Response) => {
  try {
    requireRootSurface();
    const keyPath = String(req.body?.keyPath ?? '').trim() as
      | 'root_authority/system'
      | 'operator_master_class/diagnostic'
      | 'merchant_license/solomon'
      | 'update_signing/runtime';
    const actor = String(req.body?.actor ?? 'root-admin').trim();
    const rationale = String(req.body?.rationale ?? 'rotation requested').trim();
    if (!keyPath) {
      throw new Error('FAIL_CLOSED: keyPath is required for rotation.');
    }
    const rotated = rotateGovernanceKey(keyPath, actor, rationale);
    return res.json({ ok: true, data: { ...summary(), rotated } });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});

licensingRolloutRouter.post('/revoke', (req: Request, res: Response) => {
  try {
    requireRootSurface();
    const keyPath = String(req.body?.keyPath ?? '').trim() as
      | 'root_authority/system'
      | 'operator_master_class/diagnostic'
      | 'merchant_license/solomon'
      | 'update_signing/runtime';
    const actor = String(req.body?.actor ?? 'root-admin').trim();
    const rationale = String(req.body?.rationale ?? 'revocation requested').trim();
    if (!keyPath) {
      throw new Error('FAIL_CLOSED: keyPath is required for revocation.');
    }
    revokeGovernanceKey(keyPath, actor, rationale);
    return res.json({ ok: true, data: summary() });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
  }
});


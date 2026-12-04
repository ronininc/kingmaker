import { Router, type Request, type Response } from 'express';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import {
  approveDeviceEnrollment,
  DEVICE_ENROLLMENT_TRUTH_BOUNDARY,
  discoverDeviceCandidate,
  listDeviceEnrollments,
  revokeDeviceEnrollment,
} from '../runtime/device-capability-enrollment.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import type { SolomonDeviceType } from '../runtime/device-ecosystem.js';

export const deviceCapabilityEnrollmentRouter = Router();

function authority(res: Response): { tenantId: string; userId: string } {
  const session = getAuthenticatedSession(res);
  return {
    tenantId: normalizeTenantId(session.account.defaultTenantId, 'defaultTenantId'),
    userId: session.account.id,
  };
}

function fail(res: Response, error: unknown): Response {
  const normalized = normalizeDeterministicError(error);
  return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message, ...DEVICE_ENROLLMENT_TRUTH_BOUNDARY });
}

deviceCapabilityEnrollmentRouter.get('/contract', (_req: Request, res: Response) => {
  res.json({ ok: true, ...DEVICE_ENROLLMENT_TRUTH_BOUNDARY });
});

deviceCapabilityEnrollmentRouter.get('/', (_req: Request, res: Response) => {
  try {
    const auth = authority(res);
    return res.json({ ok: true, data: listDeviceEnrollments(auth.tenantId), ...DEVICE_ENROLLMENT_TRUTH_BOUNDARY });
  } catch (error) {
    return fail(res, error);
  }
});

// OS/connector discovery posts only a candidate. It cannot register or control the device.
deviceCapabilityEnrollmentRouter.post('/discover', (req: Request, res: Response) => {
  try {
    const auth = authority(res);
    const body = req.body ?? {};
    return res.status(201).json({
      ok: true,
      data: discoverDeviceCandidate({
        ...auth,
        deviceType: String(body.deviceType ?? '') as SolomonDeviceType,
        displayName: String(body.displayName ?? ''),
        transport: String(body.transport ?? ''),
        hardwareFingerprint: String(body.hardwareFingerprint ?? ''),
        discoveredCapabilities: Array.isArray(body.discoveredCapabilities) ? body.discoveredCapabilities.map(String) : [],
      }),
      ...DEVICE_ENROLLMENT_TRUTH_BOUNDARY,
    });
  } catch (error) {
    return fail(res, error);
  }
});

deviceCapabilityEnrollmentRouter.post('/:enrollmentId/approve', (req: Request, res: Response) => {
  try {
    const auth = authority(res);
    return res.json({
      ok: true,
      data: approveDeviceEnrollment({
        ...auth,
        enrollmentId: req.params.enrollmentId,
        operatorConfirmed: req.body?.operatorConfirmed === true,
        approvedCapabilities: Array.isArray(req.body?.approvedCapabilities) ? req.body.approvedCapabilities.map(String) : undefined,
      }),
      ...DEVICE_ENROLLMENT_TRUTH_BOUNDARY,
    });
  } catch (error) {
    return fail(res, error);
  }
});

deviceCapabilityEnrollmentRouter.post('/:enrollmentId/revoke', (req: Request, res: Response) => {
  try {
    const auth = authority(res);
    return res.json({
      ok: true,
      data: revokeDeviceEnrollment({ ...auth, enrollmentId: req.params.enrollmentId, reason: String(req.body?.reason ?? '') }),
      ...DEVICE_ENROLLMENT_TRUTH_BOUNDARY,
    });
  } catch (error) {
    return fail(res, error);
  }
});

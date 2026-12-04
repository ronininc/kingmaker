import { Router, Request, Response } from 'express';
import type { DecisionResponse } from '../../../contracts/types.js';
import { renderDecisionPresentation, type PersonaProfile } from '../runtime/persona-router.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { buildDeterministicIntegrityFlags, normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { traceId } from '../utils/ids.js';

export const presentationRouter = Router();

function personaProfile(value: unknown): PersonaProfile {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/[_\s-]+/g, '_');
  return normalized === 'rogue' || normalized === 'rogue_operator' ? 'rogue' : 'professional';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

presentationRouter.post('/render', (req: Request, res: Response) => {
  const currentTraceId = traceId();
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const body = asRecord(req.body) ?? {};
    const decision = asRecord(body.decision ?? body.response ?? body.canonicalResponse);
    if (!decision) {
      return res.status(400).json({
        ok: false,
        error: 'PRESENTATION_PACKET_REQUIRED',
        message: 'Presentation rendering requires an existing governed decision packet. It will not perform retrieval or evaluation.',
        traceId: currentTraceId,
        systemMode: 'SAFE_MODE',
        integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['PRESENTATION_PACKET_REQUIRED']),
      });
    }

    const packetTenant = String(decision.tenantId ?? tenantId);
    if (packetTenant !== tenantId) {
      return res.status(403).json({
        ok: false,
        error: 'TENANT_ACCESS_DENIED',
        message: 'Presentation rendering cannot cross tenant boundaries.',
        traceId: currentTraceId,
        systemMode: 'SAFE_MODE',
        integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['TENANT_ACCESS_DENIED']),
      });
    }

    const rendered = renderDecisionPresentation({
      response: decision as DecisionResponse & Record<string, unknown>,
      personaProfile: personaProfile(body.personaProfile ?? body.persona ?? body.presentationProfile),
      allowProfanity: body.allowProfanity === true,
    });

    return res.status(200).json({
      ok: true,
      data: {
        ...rendered,
        presentationOnly: true,
        retrievalPerformed: false,
        governanceRecomputed: false,
        evidenceMutated: false,
        auditMutated: false,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      traceId: currentTraceId,
      systemMode: 'SAFE_MODE',
      integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['PRESENTATION_RENDER_FAILED']),
    });
  }
});

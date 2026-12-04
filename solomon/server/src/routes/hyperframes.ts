// Governed HTTP surface for the HyperFrames video render adapter.
// Contract validation and a truthful toolchain doctor are exposed; render is
// governed and BLOCKED unless a real executor is wired and the produced artifact
// verifies independently. The router never fabricates a render.
import { Router, type Request, type Response } from 'express';
import {
  validateHyperframesRequest,
  hyperframesDoctor,
  renderHyperframesVideo,
  HYPERFRAMES_ADAPTER_ID,
  HYPERFRAMES_CONTRACT_SCHEMA_VERSION,
  HYPERFRAMES_TRUTH_BOUNDARY,
} from '../runtime/hyperframes/hyperframes-adapter.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const hyperframesRouter = Router();

function fail(res: Response, error: unknown): Response {
  const normalized = normalizeDeterministicError(error);
  return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
}

hyperframesRouter.get('/contract', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    data: {
      adapterId: HYPERFRAMES_ADAPTER_ID,
      schemaVersion: HYPERFRAMES_CONTRACT_SCHEMA_VERSION,
      truthBoundary: HYPERFRAMES_TRUTH_BOUNDARY,
    },
  });
});

// Truthful toolchain status (chromium/ffmpeg presence) — never claims readiness it lacks.
hyperframesRouter.get('/doctor', (_req: Request, res: Response) => {
  res.json({ ok: true, data: hyperframesDoctor() });
});

// Contract validation without side effects.
hyperframesRouter.post('/validate', (req: Request, res: Response) => {
  const validation = validateHyperframesRequest(req.body);
  return res.status(validation.ok ? 200 : 422).json({ ok: validation.ok, data: validation });
});

// Governed render. Fails closed (status BLOCKED) unless an executor is wired and
// the output verifies; the governed response is returned with HTTP 200 because a
// truthful BLOCKED verdict is a valid governed outcome, not a server error.
hyperframesRouter.post('/render', async (req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: await renderHyperframesVideo(req.body) });
  } catch (error) {
    return fail(res, error);
  }
});

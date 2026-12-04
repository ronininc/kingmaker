// Governed HTTP surface for the Open-Gen image render adapter.
// Local lanes render only through a wired executor with independent artifact
// verification; a CLOUD model is a governed provider held at CONFIG_HOLD and is
// never silently called. The router never fabricates an image.
import { Router, type Request, type Response } from 'express';
import {
  validateOpenGenRequest,
  openGenDoctor,
  renderOpenGenImage,
  classifyModelLane,
  OPEN_GEN_ADAPTER_ID,
  OPEN_GEN_CONTRACT_SCHEMA_VERSION,
  OPEN_GEN_TRUTH_BOUNDARY,
} from '../runtime/open-gen/open-gen-adapter.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const openGenRouter = Router();

function fail(res: Response, error: unknown): Response {
  const normalized = normalizeDeterministicError(error);
  return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
}

openGenRouter.get('/contract', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    data: {
      adapterId: OPEN_GEN_ADAPTER_ID,
      schemaVersion: OPEN_GEN_CONTRACT_SCHEMA_VERSION,
      truthBoundary: OPEN_GEN_TRUTH_BOUNDARY,
    },
  });
});

// Truthful renderer status (local engine present, or CONFIG_HOLD, or unavailable).
openGenRouter.get('/doctor', (_req: Request, res: Response) => {
  res.json({ ok: true, data: openGenDoctor() });
});

// Classify a model into its lane (local vs. governed cloud) without side effects.
openGenRouter.get('/lane', (req: Request, res: Response) => {
  const model = typeof req.query.model === 'string' ? req.query.model : '';
  return res.json({ ok: true, data: { model, lane: classifyModelLane(model as never) } });
});

// Contract validation without side effects.
openGenRouter.post('/validate', (req: Request, res: Response) => {
  const validation = validateOpenGenRequest(req.body);
  return res.status(validation.ok ? 200 : 422).json({ ok: validation.ok, data: validation });
});

// Governed render. A cloud model returns CONFIG_HOLD; a local lane without a
// wired executor returns BLOCKED. Both are truthful governed outcomes returned
// with HTTP 200 — the runtime never invents an image and never hides a call.
openGenRouter.post('/render', async (req: Request, res: Response) => {
  try {
    return res.json({ ok: true, data: await renderOpenGenImage(req.body) });
  } catch (error) {
    return fail(res, error);
  }
});

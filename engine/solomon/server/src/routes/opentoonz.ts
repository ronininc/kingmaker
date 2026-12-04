// Read-only HTTP surface for the OpenToonz game-art engine: the truthful install doctor and the lane's
// contract. Production itself runs through the governed conversation turn (create lane → planGameArt),
// the same path CRM note-reports take; this router renders nothing and changes nothing.
import { Router, type Request, type Response } from 'express';
import { resolveOpenToonz } from '../runtime/opentoonz/opentoonz-resolver.js';
import { OPENTOONZ_ADAPTER_ID, OPENTOONZ_TRUTH_BOUNDARY, resolveImageMagick } from '../runtime/opentoonz/opentoonz-engine.js';
import { resolveFfmpeg } from '../runtime/hardware-video-encode.js';

export const openToonzRouter = Router();

openToonzRouter.get('/contract', (_req: Request, res: Response) => {
  res.json({ ok: true, data: { adapterId: OPENTOONZ_ADAPTER_ID, truthBoundary: OPENTOONZ_TRUTH_BOUNDARY, production: 'local-reversible', sale: 'proposal-only' } });
});

// Filesystem-only detection — never executes tcomposer; a render is proven only by the frames it writes.
openToonzRouter.get('/doctor', (_req: Request, res: Response) => {
  res.json({ ok: true, data: { ...resolveOpenToonz(), encoders: { imagemagick: resolveImageMagick(), ffmpeg: resolveFfmpeg() } } });
});

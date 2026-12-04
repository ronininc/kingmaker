// Read-only HTTP surface for the ArtCraft adapter: the install doctor, the app registry (licence, pinned commit,
// verdict, engine served) and the lane's contract. Jobs run only through the governed conversation turn
// (create lane → planArtcraft), where writes need the operator's "go ahead"; this router runs and changes nothing.
import { Router, type Request, type Response } from 'express';
import { ARTCRAFT_APPS, artcraftDoctor } from '../runtime/artcraft/artcraft-apps.js';
import { ARTCRAFT_ADAPTER_ID, ARTCRAFT_TRUTH_BOUNDARY } from '../runtime/artcraft/artcraft-engine.js';
import { artcraftSandboxSetting } from '../runtime/artcraft/artcraft-runner.js';

export const artcraftRouter = Router();

artcraftRouter.get('/contract', (_req: Request, res: Response) => {
  res.json({ ok: true, data: { adapterId: ARTCRAFT_ADAPTER_ID, truthBoundary: ARTCRAFT_TRUTH_BOUNDARY, osSandbox: artcraftSandboxSetting(), apps: ARTCRAFT_APPS } });
});

// Filesystem-only detection: never runs a binary. Only a job proves an app works.
artcraftRouter.get('/doctor', (_req: Request, res: Response) => {
  res.json({ ok: true, data: artcraftDoctor() });
});

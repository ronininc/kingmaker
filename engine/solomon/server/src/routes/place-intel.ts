// GET /api/place-intel — the lean God's Eye presentation's data: one read-only dossier of what is at a
// place right now (geocode → static map → nearest cameras → aircraft → news/incidents), each step
// bounded and independently fallible. See server/src/runtime/place-intel.ts.
//
//   GET /                        ?place=London  |  ?lat=51.5&lon=-0.12[&label=…] (session tenant)
//                                no place and no coordinates → the device home; home unknown → 200 {ok:false, error:'PLACE_REQUIRED', prompt}
//   GET /map/:file               the cached map PNG (map-<24 hex>.png only)
//   GET /camera-frame/:id        a camera's current frame, proxied from the God's Eye backend so the app
//                                never talks to :4173. Only a REAL frame is served: the backend's synthetic
//                                placeholder is refused (404 NO_LIVE_FRAME); a Street View still is served
//                                with X-Place-Intel-Frame: reference (it is not a live view).
//
// Read-only: no writes, no turns, no connector actions.
// Camera view: authenticated snapshot/change stream, then revisioned reads of already-acquired bytes.
import { Router, type Request, type Response } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAMERA_ID, MAP_FILE, fetchCameraFrame, placeIntelCacheDir, preparePlaceIntelDefaults, readPlaceIntel } from '../runtime/place-intel.js';
import { authSessionMiddleware, getAuthenticatedSession } from '../runtime/account-auth.js';
import { bindStreamAuthority } from '../runtime/authorized-snapshot-stream.js';
import { streamSnapshots } from '../runtime/snapshot-event-stream.js';
import { cameraCaptureSource, type createCameraCaptureSource } from '../runtime/camera-capture-source.js';

export function createPlaceIntelRouter(deps: {
  captures?: ReturnType<typeof createCameraCaptureSource>; read?: typeof readPlaceIntel;
} = {}): Router {
  const placeIntelRouter = Router();
  const captures = deps.captures ?? cameraCaptureSource;
  // Binary reads may only consume a camera currently watched by this exact session.
  const watchers = new Map<object, { session: string; tenantId: string; ids: string[] }>();

  placeIntelRouter.get('/camera-captures/events', authSessionMiddleware, (req: Request, res: Response) => {
    const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [];
    if (!ids.length || ids.length > 6 || new Set(ids).size !== ids.length || ids.some(id => !CAMERA_ID.test(id))) {
      return res.status(400).json({ ok: false, error: 'BAD_CAMERA_IDS' });
    }
    const session = getAuthenticatedSession(res), tenantId = session.account.defaultTenantId;
    const authority = bindStreamAuthority(res, tenantId);
    if (!authority) return;
    try {
      streamSnapshots(res, { event: 'camera.capture',
        snapshot: () => { if (!authority.authorized()) throw new Error('CAPTURE_AUTHORITY_REQUIRED');
          return { tenantId, frames: captures.snapshot(ids) }; },
        subscribe: changed => {
          const key = {}, stop = captures.watch(ids, authority.authorized, changed);
          watchers.set(key, { session: session.sessionToken, tenantId, ids });
          return () => { watchers.delete(key); stop(); };
        } });
    } catch (error) {
      authority.stop();
      if (!res.headersSent) res.status(503).json({ ok: false, error: 'CAPTURE_CAPACITY' }); else res.end();
    }
  });

  placeIntelRouter.get('/camera-captures/:id/:revision', authSessionMiddleware, (req: Request, res: Response) => {
    const session = getAuthenticatedSession(res), id = String(req.params.id), revision = Number(req.params.revision);
    if (!CAMERA_ID.test(id) || !Number.isSafeInteger(revision) || revision <= 0) return res.status(400).json({ ok: false, error: 'BAD_CAPTURE' });
    if (![...watchers.values()].some(watcher => watcher.session === session.sessionToken
      && watcher.tenantId === session.account.defaultTenantId && watcher.ids.includes(id))) {
      return res.status(403).json({ ok: false, error: 'CAPTURE_VIEW_REQUIRED' });
    }
    const frame = captures.frame(id, revision);
    if (!frame) return res.status(404).json({ ok: false, error: 'CAPTURE_SUPERSEDED' });
    res.setHeader('Content-Type', frame.contentType); res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Capture-Revision', String(revision));
    res.end(frame.bytes);
  });

  placeIntelRouter.get('/', authSessionMiddleware, async (req: Request, res: Response) => {
    const tenantId = getAuthenticatedSession(res).account.defaultTenantId;
    const authority = bindStreamAuthority(res, tenantId);
    if (!authority) return;
    try {
      const q = req.query as Record<string, unknown>;
      const num = (v: unknown) => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
      const dossier = await (deps.read ?? readPlaceIntel)({
        place: typeof q.place === 'string' ? q.place.slice(0, 160) : null,
        lat: num(q.lat), lon: num(q.lon ?? q.lng),
        label: typeof q.label === 'string' ? q.label.slice(0, 80) : null,
        tenantId,
      }, { deferFrames: true });
      if (!authority.authorized() || res.destroyed || res.writableEnded) return res.end();
      res.setHeader('Cache-Control', 'no-store');
      res.json(dossier);
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'PLACE_INTEL_FAILED' });
    }
  });

  placeIntelRouter.get('/map/:file', async (req: Request, res: Response) => {
    const file = String(req.params.file ?? '');
    if (!MAP_FILE.test(file)) return res.status(400).json({ ok: false, error: 'BAD_MAP_FILE' });
    await preparePlaceIntelDefaults();
    const path = join(placeIntelCacheDir(), file);
    if (!existsSync(path)) return res.status(404).json({ ok: false, error: 'MAP_NOT_FOUND' });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    return res.end(readFileSync(path));
  });

  placeIntelRouter.get('/camera-frame/:id', authSessionMiddleware, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    if (!CAMERA_ID.test(id)) return res.status(400).json({ ok: false, error: 'BAD_CAMERA_ID' });
    const authority = bindStreamAuthority(res, getAuthenticatedSession(res).account.defaultTenantId);
    if (!authority) return;
    const controller = new AbortController(); res.on('close', () => controller.abort());
    const probe = await fetchCameraFrame(id, { signal: controller.signal });
    if (!authority.authorized() || res.destroyed || res.writableEnded) return res.end();
    if (!probe.ok || !probe.bytes || !probe.contentType) {
      return res.status(probe.source === 'synthetic' ? 404 : 502).json({ ok: false, error: probe.source === 'synthetic' ? 'NO_LIVE_FRAME' : probe.error ?? 'FRAME_UNAVAILABLE' });
    }
    res.setHeader('Content-Type', probe.contentType);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Place-Intel-Frame', probe.source === 'upstream-image' ? 'live' : 'reference');
    return res.end(probe.bytes);
  });
  return placeIntelRouter;
}
export const placeIntelRouter = createPlaceIntelRouter();

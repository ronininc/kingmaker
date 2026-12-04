/**
 * Sync Routes
 *
 * Exposes build identity sync status - whether the running server's loaded
 * build stamp matches what is currently on disk.
 *
 * GET  /api/sync/status
 *   Returns sync state: VERIFIED | OUT_OF_SYNC | NO_STAMP
 *   Includes running buildId, disk buildId, and a plain-English message.
 *   Explicit read; SyncIndicator subscribes to /events instead of polling.
 *
 * POST /api/sync/reload
 *   Clears the build identity singleton and re-reads the stamp from disk.
 *   Hot-reloads the server's build identity without a process restart.
 *   Use after stamp:dev or refresh:dev while the server is running.
 *   Operator/root surface only.
 */

import { Router, Request, Response } from 'express';
import { getBuildSyncStatus, onBuildSyncChanged, reloadBuildIdentity } from '../utils/build-identity.js';
import { resolveRuntimeSurface } from '../runtime/runtime-surface.js';
import { streamSnapshots } from '../runtime/snapshot-event-stream.js';

export const syncRouter = Router();

// ROOT-only at the mount, exactly like /status. Reconnection rereads the stamp.
syncRouter.get('/events', (_req: Request, res: Response) => {
  try {
    streamSnapshots(res, { event: 'sync.snapshot', snapshot: getBuildSyncStatus,
      subscribe: (changed) => onBuildSyncChanged(changed, () => res.end()),
    });
  } catch {
    return res.status(500).json({ ok: false, error: 'SYNC_STREAM_FAILED' });
  }
});

// GET /api/sync/status - public (read-only, merchant-safe)
syncRouter.get('/status', (_req: Request, res: Response) => {
  try {
    const status = getBuildSyncStatus();
    return res.status(200).json({ ok: true, data: status });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: 'SYNC_CHECK_FAILED',
      message: (err as Error).message,
    });
  }
});

// POST /api/sync/reload - operator/root only
syncRouter.post('/reload', (req: Request, res: Response) => {
  const surface = resolveRuntimeSurface();
  if (surface === 'merchant') {
    return res.status(403).json({
      ok: false,
      error: 'SURFACE_RESTRICTED',
      message: 'Identity reload is not available on the merchant surface.',
    });
  }

  try {
    const newIdentity = reloadBuildIdentity();
    const status = getBuildSyncStatus();
    return res.status(200).json({
      ok: true,
      data: {
        reloaded: true,
        newBuildId: newIdentity.buildId,
        syncStatus: status.syncStatus,
        message: `Identity reloaded. ${status.message}`,
      },
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: 'RELOAD_FAILED',
      message: (err as Error).message,
    });
  }
});

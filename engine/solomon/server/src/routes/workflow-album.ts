// GET /api/workflow-album          → the tenant's whole album (or ?since=<cursor> delta)
// GET /api/workflow-album/stream   → legacy deltas, or full source snapshots with ?snapshot=1
//
// Tenancy is bound to SERVER authority exactly like the conversation feeds
// (requireBoundTenantIdFromRequest): an authenticated request is pinned to its
// account's tenant, the local guest to 'primary', and a caller can never name
// another tenant via query/header. The album aggregates every workflow a tenant
// runs, so it gets the same wall as the tenant-wide turn feed.
//
// Full snapshots share one observed source per watched tenant. No status-read
// timers; connection heartbeats and session-expiry deadlines never fetch status.

import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { subscribeTenantTurnFeed } from '../runtime/turn-feed.js';
import { onWorkflowAlbumChange } from '../runtime/workflow-registry.js';
import { installDefaultWorkflowAdapters } from '../runtime/workflow-adapters.js';
import { buildWorkflowAlbumSnapshot, parseAlbumSince } from '../runtime/workflow-album.js';
import { acquireWorkflowAlbum } from '../runtime/workflow-album-source.js';
import { streamSnapshots } from '../runtime/snapshot-event-stream.js';
import { resolveAuthenticatedSession } from '../storage/auth-accounts.js';
import { onRuntimeStatusChanged } from '../runtime/status-changes.js';
import { onStorageCommitted } from '../storage/commit-events.js';
import { TenantAccessDeniedError } from '../runtime/tenant-context.js';

export type AlbumTenantResolver = (req: Request, res: Response) => string;

const defaultResolver: AlbumTenantResolver = (req, res) =>
  requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });

const MAX_STREAMS_PER_TENANT = 6;
const DELTA_DEBOUNCE_MS = 400;
const KEEP_ALIVE_MS = 25_000;

export function createWorkflowAlbumRouter(options: { resolveTenant?: AlbumTenantResolver; installAdapters?: boolean } = {}): Router {
  const resolveTenant = options.resolveTenant ?? defaultResolver;
  if (options.installAdapters !== false) installDefaultWorkflowAdapters();
  const router = Router();
  const openStreams = new Map<string, number>();

  function tenantOr403(req: Request, res: Response): string | undefined {
    try {
      if (req.headers.authorization && !res.locals.authSession) throw new TenantAccessDeniedError('The presented session is no longer authorized.');
      const tenantId = resolveTenant(req, res);
      // Check both claims: a matching query must not mask a foreign header.
      if (req.header('x-tenant-id') && req.header('x-tenant-id') !== tenantId) throw new TenantAccessDeniedError('The tenant header does not match the bound session.');
      return tenantId;
    } catch (error) {
      if (sendTenantAccessDenied(res, error)) return undefined;
      res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED' });
      return undefined;
    }
  }

  router.get('/', (req: Request, res: Response) => {
    const tenantId = tenantOr403(req, res);
    if (!tenantId) return undefined;
    try {
      const data = buildWorkflowAlbumSnapshot(tenantId, parseAlbumSince(req.query.since));
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ok: true, data });
    } catch (error) {
      return res.status(500).json({ ok: false, error: 'WORKFLOW_ALBUM_UNAVAILABLE', message: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
    }
  });

  router.get('/stream', async (req: Request, res: Response) => {
    const tenantId = tenantOr403(req, res);
    if (!tenantId) return undefined;
    const open = openStreams.get(tenantId) ?? 0;
    if (open >= MAX_STREAMS_PER_TENANT) return res.status(429).json({ ok: false, error: 'WORKFLOW_ALBUM_STREAM_LIMIT' });
    openStreams.set(tenantId, open + 1);

    let closed = false, release = () => {}, offAuthority = () => {};
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const session = res.locals.authSession;
    const authorized = () => {
      // Optional guest and trusted fixture resolvers retain their existing read contract.
      if (!session?.sessionToken) return resolveTenant(req, res) === tenantId;
      const current = resolveAuthenticatedSession(session.sessionToken);
      if (!current) return false;
      return current.account.id === session.account.id && current.account.defaultTenantId === tenantId
        && current.account.accountStatus === 'ACTIVE';
    };
    const cleanup = () => {
      if (closed) return; closed = true; release(); offAuthority(); if (expiry) clearTimeout(expiry);
      const left = (openStreams.get(tenantId) ?? 1) - 1;
      if (left <= 0) openStreams.delete(tenantId); else openStreams.set(tenantId, left);
    };
    res.on('close', cleanup); res.on('finish', cleanup); res.on('error', cleanup);
    offAuthority = onRuntimeStatusChanged(() => {
      try { if (!authorized()) res.end(); } catch { res.end(); }
    });
    const expire = () => {
      const remaining = Date.parse(session.expiresAt) - Date.now();
      if (!Number.isFinite(remaining) || remaining <= 0) { res.end(); return; }
      expiry = setTimeout(expire, Math.min(2_147_483_647, remaining)); expiry.unref?.();
    };
    if (session?.expiresAt) expire();
    if (closed || res.destroyed || res.writableEnded) { cleanup(); return; }

    if (req.query.snapshot === '1') {
      try {
        const acquired = acquireWorkflowAlbum(tenantId); release = acquired.release;
        await acquired.source.ready;
        if (closed || res.destroyed || res.writableEnded) { cleanup(); release(); return; }
        if (!authorized()) { cleanup(); return res.status(401).json({ ok: false, error: 'auth_required' }); }
        streamSnapshots(res, { event: 'album',
          snapshot: () => { if (!authorized()) throw new Error('Album session no longer authorized'); return acquired.source.snapshot(); },
          subscribe: changed => acquired.source.subscribe(changed, () => {
            res.write('event: album-error\ndata: {"ok":false}\n\n'); res.end();
          }),
        });
      } catch { cleanup(); if (!res.headersSent) res.status(503).json({ ok: false, error: 'WORKFLOW_ALBUM_UNAVAILABLE' }); else res.end(); }
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let cursor = parseAlbumSince(req.query.since);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const send = () => {
      timer = null;
      if (closed) return;
      try {
        if (!authorized()) { res.end(); return; }
        const snapshot = buildWorkflowAlbumSnapshot(tenantId, cursor);
        cursor = snapshot.cursor;
        const empty = !snapshot.full && !snapshot.workflows.length && !snapshot.decisions.length && !snapshot.evidence.length && !snapshot.edges.length;
        if (!empty) res.write(`event: album\ndata: ${JSON.stringify(snapshot)}\n\n`);
      } catch {
        res.write(`event: album-error\ndata: {"ok":false}\n\n`);
      }
    };
    const schedule = () => { if (!timer && !closed) timer = setTimeout(send, DELTA_DEBOUNCE_MS); };

    const offAlbum = onWorkflowAlbumChange((changed) => { if (changed === tenantId) schedule(); });
    // Turn evidence and committed adapter-backed work both invalidate legacy reads.
    const offTurns = subscribeTenantTurnFeed(tenantId, schedule);
    const offMission = onStorageCommitted(event => {
      if (event.tenantId === tenantId && event.operation.startsWith('missionRuntime.')) schedule();
    });
    send();
    const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), KEEP_ALIVE_MS);
    const releaseLegacy = () => {
      if (timer) clearTimeout(timer);
      clearInterval(keepAlive);
      offAlbum();
      offTurns();
      offMission();
    };
    release = releaseLegacy;
    if (closed) releaseLegacy();
    return undefined;
  });

  return router;
}

/** Mounted behind optionalAuthSessionMiddleware in server/src/index.ts. */
export const workflowAlbumRouter = createWorkflowAlbumRouter();

import type { Response } from 'express';
import { getAuthenticatedSession } from './account-auth.js';
import { resolveAuthenticatedSession } from '../storage/auth-accounts.js';
import { onRuntimeStatusChanged } from './status-changes.js';
import { streamSnapshots } from './snapshot-event-stream.js';

/** A stream keeps the authority of its opening session, including while its source is idle. */
export function bindStreamAuthority(res: Response, tenantId: string, requiredRole?: 'ROOT'):
  { authorized(): boolean; stop(): void } | null {
  const session = getAuthenticatedSession(res);
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let stopAuthority = () => {};
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    stopAuthority();
    if (expiry) clearTimeout(expiry);
  };
  const validSession = () => {
    if (closed) return false;
    try {
      const current = resolveAuthenticatedSession(session.sessionToken);
      return current?.account.defaultTenantId === tenantId && current.account.accountStatus === 'ACTIVE'
        && (!requiredRole || current.account.role === requiredRole);
    } catch { return false; }
  };
  res.on('close', cleanup);
  res.on('finish', cleanup);
  res.on('error', cleanup);
  const refuse = () => { cleanup(); res.end(); };
  stopAuthority = onRuntimeStatusChanged(() => { if (!validSession()) refuse(); });
  const scheduleExpiry = () => {
    const remaining = Date.parse(session.expiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) { refuse(); return; }
    expiry = setTimeout(scheduleExpiry, Math.min(2_147_483_647, remaining));
    expiry.unref?.();
  };
  try {
    if (!validSession()) { cleanup(); res.status(401).json({ ok: false, error: 'auth_required' }); return null; }
    scheduleExpiry();
    if (closed || res.writableEnded || res.destroyed) { cleanup(); return null; }
    return { authorized: validSession, stop: cleanup };
  } catch (error) { cleanup(); throw error; }
}

export function streamAuthorizedSnapshots(res: Response, tenantId: string, options: {
  event: string;
  snapshot(): unknown;
  subscribe(changed: () => void): () => void;
  requiredRole?: 'ROOT';
}): void {
  const authority = bindStreamAuthority(res, tenantId, options.requiredRole);
  if (!authority) return;
  try {
    streamSnapshots(res, { ...options, snapshot: () => {
      if (!authority.authorized()) throw new Error('Snapshot session is no longer authorized.');
      return options.snapshot();
    } });
  } catch (error) { authority.stop(); throw error; }
}

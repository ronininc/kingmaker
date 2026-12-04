// LOCAL-PROCESS MUTATION GUARD (WP1, contract cs-v2 §B6).
//
// Loopback is ROOT with no login in sovereign local mode, so without this guard ANY local process — a
// script, an npm postinstall, an MCP server, a child Solomon spawned — could POST {confirmed:true} to a
// device, connector or comms route and commit. The guard closes that: while the desktop launched the
// backend (SOLOMON_DESKTOP_CONTROL_NONCE is set) or SOLOMON_CS_LOCAL_GUARD=1, every non-GET/HEAD/OPTIONS
// request under a guarded prefix needs principal operator_typed — the per-launch desktop nonce (which
// desktop main injects only into the authoritative window's requests), or a real bearer session.
// Otherwise: 403 {ok:false, error:'operator_principal_required'} plus a guard_refused ledger row
// (rate-limited to one per path per minute). Stopping is never guarded: /api/control/disarm and
// /api/control/proposals/:id/cancel stay open to anyone (GUARD_EXEMPT).
//
// With neither env set (a headless dev/test server) the guard is inert.

import type { NextFunction, Request, Response } from 'express';
import { parse as legacyUrlParse } from 'node:url';
import {
  CS_KEYS, ENV, GUARDED_MUTATION_PREFIXES, GUARD_EXEMPT, getControlService,
  type PrincipalVerifier,
} from '../contracts.js';
import { resolveAuthenticatedSession, type AuthenticatedSession } from '../../../storage/auth-accounts.js';
import { resolveSovereignLocalSession } from '../../sovereign-local-session.js';
import { LOCAL_PRIMARY_TENANT } from '../../tenant-constants.js';
import { createControlAudit, type ControlAudit } from './control-audit.js';

/** WP1's additions: route prefixes whose routers read a body confirmation flag (see guard-waivers.ts). */
export const EXTRA_GUARDED_PREFIXES: readonly string[] = Object.freeze([
  '/api/connector-capability-readiness',
  '/api/skill-reverse-engineering',
  '/api/mission-runtime-events',
  '/api/mission-action-ledger',
  '/api/key-handoff',
  '/api/spatial',
  '/api/upload',
  '/api/paid-media-audit',
  '/api/fabrication',
  '/api/codegen',
  '/api/media-direction',
  // Outbound slice 2: the owner's batch approve / drop / arm / config / test routes. No confirm flag is read
  // there (the hash on screen is the confirmation), but each is an owner act, so it needs the owner's principal.
  '/api/outbound',
]);

/** WP1's own exemptions. /api/key-handoff/shell/* is already gated by the per-launch shell token that only
 *  desktop main holds (a stronger, route-specific principal proof than the nonce). /api/key-handoff/terminal/seal is
 *  the one-shot Terminal window "connect my CRM" opens: it is gated by its own route-specific proof (a direct loopback
 *  peer, no relay headers, and the handoff's one-time 64-hex ticket, checked by hash), and a curl in Terminal can never
 *  carry the desktop nonce — guarded, every pasted CRM key was refused (403) before the route could check it.
 *  Stopping outbound is the safe direction, so /api/outbound/stop stays open like /api/control/disarm. */
export const EXTRA_GUARD_EXEMPT: readonly RegExp[] = Object.freeze([/^\/api\/key-handoff\/shell\//, /^\/api\/key-handoff\/terminal\/seal\/?$/, /^\/api\/outbound\/stop\/?$/]);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const GUARD_ROW_INTERVAL_MS = 60_000;

export function localGuardActive(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(String(env[ENV.desktopNonce] ?? '').trim()) || env[ENV.localGuard] === '1';
}

/** Normalize like the router would see it, erring toward MORE matches: decoded, lowercased (express routing
 *  is case-insensitive by default), repeated slashes collapsed. Works on a PATH; use routedPathCandidates()
 *  to turn a raw request-target into the path(s) express will actually route. */
export function normalizeGuardPath(rawUrl: string): string {
  let path = String(rawUrl ?? '').split('?')[0].split('#')[0];
  try { path = decodeURIComponent(path); } catch { /* keep the raw path */ }
  path = path.toLowerCase().replace(/\/{2,}/g, '/');
  if (!path.startsWith('/')) path = `/${path}`;
  return path;
}

/** Is the request-target in origin-form ("/path?query")? Anything else (absolute-form "http://host/path",
 *  authority-form, asterisk-form) routes on a DIFFERENT string than the raw text, so it is treated as suspect. */
export function isOriginForm(rawTarget: string): boolean {
  return String(rawTarget ?? '').startsWith('/');
}

/** Every path the guard must consider for one raw request-target: the raw text AND the pathname express
 *  routes on (express 4 routes on parseurl(req).pathname, whose non-fast path is node's legacy url.parse — for
 *  an absolute-form target "http://127.0.0.1:41111/api/device/x" that is "/api/device/x", not the raw text).
 *  Checking the union means a target that parses differently than it reads can never slip past the guard. */
export function routedPathCandidates(rawTarget: string): string[] {
  const raw = String(rawTarget ?? '');
  const out = new Set<string>([normalizeGuardPath(raw)]);
  try {
    const routed = legacyUrlParse(raw).pathname;
    if (routed) out.add(normalizeGuardPath(routed));
  } catch { /* unparseable: the raw candidate (and the non-origin-form rule) still apply */ }
  return [...out];
}

function underPrefix(path: string, prefix: string): boolean {
  const p = prefix.toLowerCase();
  return path === p || path.startsWith(`${p}/`);
}

function guardedPath(path: string): boolean {
  if (GUARD_EXEMPT.some((rx) => rx.test(path)) || EXTRA_GUARD_EXEMPT.some((rx) => rx.test(path))) return false;
  return GUARDED_MUTATION_PREFIXES.some((p) => underPrefix(path, p)) || EXTRA_GUARDED_PREFIXES.some((p) => underPrefix(path, p));
}

/** A mutating request is guarded when ANY routed-path candidate is guarded (an exemption in one reading never
 *  cancels a guarded reading), and — fail closed — whenever its request-target is not origin-form at all:
 *  no legitimate local client sends absolute/authority-form targets to the loopback backend. */
export function isGuardedMutation(method: string, rawPath: string): boolean {
  if (SAFE_METHODS.has(String(method ?? '').toUpperCase())) return false;
  if (!isOriginForm(rawPath)) return true;
  return routedPathCandidates(rawPath).some(guardedPath);
}

function bearer(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth) return null;
  const [scheme, token] = auth.split(/\s+/, 2);
  return scheme?.toLowerCase() === 'bearer' && token?.trim() ? token.trim() : null;
}

/** Identify (never elevate) the caller for the audit row. */
function identify(req: Request): { tenantId: string; userId: string } {
  let session: AuthenticatedSession | null = null;
  try { const token = bearer(req); session = token ? resolveAuthenticatedSession(token) : null; } catch { session = null; }
  if (!session) { try { session = resolveSovereignLocalSession(req); } catch { session = null; } }
  const tenantId = String(session?.account?.defaultTenantId ?? '').trim() || LOCAL_PRIMARY_TENANT;
  const userId = String(session?.account?.id ?? '').trim() || 'local-process';
  return { tenantId, userId };
}

export interface LocalGuardOptions {
  env?: NodeJS.ProcessEnv;
  verifier?: () => PrincipalVerifier | undefined;
  audit?: ControlAudit;
  now?: () => number;
  identify?: (req: Request) => { tenantId: string; userId: string };
}

export function createLocalProcessMutationGuard(opts: LocalGuardOptions = {}) {
  const env = () => opts.env ?? process.env;
  const verifier = opts.verifier ?? (() => getControlService<PrincipalVerifier>(CS_KEYS.principal));
  const now = opts.now ?? (() => Date.now());
  const who = opts.identify ?? identify;
  let audit: ControlAudit | null = opts.audit ?? null;
  const lastRow = new Map<string, number>();

  return function localProcessMutationGuard(req: Request, res: Response, next: NextFunction): Response | void {
    if (!localGuardActive(env())) return next();
    const rawPath = req.originalUrl || req.url || req.path || '/';
    if (!isGuardedMutation(req.method, rawPath)) return next();
    const candidates = routedPathCandidates(rawPath);
    const path = candidates.find(guardedPath) ?? candidates[candidates.length - 1];
    const ids = who(req);
    const v = verifier();
    if (!v) {
      return res.status(503).json({ ok: false, error: 'authority_unavailable', message: 'The control authority is not running, so this change is refused.' });
    }
    const principal = v.fromHttpRequest(req, ids);
    // Fail closed on non-origin-form targets even for the operator: express routes them on a parsed pathname
    // that differs from the raw text, and the desktop window never sends one.
    const originForm = isOriginForm(rawPath);
    if (principal.kind === 'operator_typed' && originForm) return next();
    const reason = principal.kind === 'operator_typed' ? 'non_origin_form_target' : 'operator_principal_required';

    const t = now();
    const last = lastRow.get(path);
    if (last === undefined || t - last >= GUARD_ROW_INTERVAL_MS) {
      lastRow.set(path, t);
      if (lastRow.size > 500) { const oldest = lastRow.keys().next().value as string | undefined; if (oldest !== undefined) lastRow.delete(oldest); }
      audit ??= createControlAudit();
      audit.record({ tenantId: ids.tenantId, userId: ids.userId, event: 'guard_refused', principal, status: 'REFUSED', reason, preview: `${req.method} ${path}` });
    }
    if (reason === 'non_origin_form_target') {
      return res.status(403).json({ ok: false, error: reason, message: 'This change must be sent to a plain local path.', principal: principal.kind });
    }
    return res.status(403).json({
      ok: false,
      error: 'operator_principal_required',
      message: 'This change must come from the Solomon window or a signed-in operator session.',
      principal: principal.kind,
    });
  };
}

/** The process-wide guard mounted in server/src/index.ts (reads the registered PrincipalVerifier per request). */
export const localProcessMutationGuard = createLocalProcessMutationGuard();

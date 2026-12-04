// NATIVE EXTRACTION — App Forge preview origin-isolation, native in Solomon's spine. Ports the preview half of
// apps/appforge/backend/app/routers/builds.py (preview / preview-token) + app/auth.py (issue/verify_preview_token),
// pinned by apps/appforge/backend/tests/test_preview_sandbox.py.
//
// The preview is MODEL-GENERATED HTML/JS, i.e. untrusted. Invariants:
//   • On the API origin (or when no separate preview origin is configured) it is served in an OPAQUE-ORIGIN
//     sandbox — CSP `sandbox allow-scripts`, NEVER `allow-same-origin` — so injected script cannot ride the
//     session cookie into same-origin credentialed requests. Plus nosniff. No cookie is ever (re)issued.
//   • Only on a DEDICATED, separately-configured preview origin (already cross-origin from the API, cookies
//     unreachable) does it drop the opaque sandbox so the generated app's localStorage works — still with
//     `frame-ancestors 'none'` (anti-clickjack) + nosniff.
//   • The dedicated origin never receives the session cookie, so access there is by a SHORT-LIVED,
//     BUILD-SCOPED view token (HMAC-signed, distinct issuer, ~2 min TTL): it authorizes viewing exactly one
//     build's preview for its owner — no API access, no other build, no other subscriber.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const PREVIEW_ISSUER = 'appforge-preview';

export interface PreviewRequestContext {
  /** Host header of the incoming preview request. */
  requestHost: string | null | undefined;
  /** Configured dedicated preview origin (e.g. https://preview.example.com), or empty when none. */
  previewBaseUrl: string | null | undefined;
}

/** True only when the request arrived on the configured, SEPARATE preview origin. */
export function servedOnDedicatedPreviewOrigin(ctx: PreviewRequestContext): boolean {
  let previewHost = '';
  try { previewHost = ctx.previewBaseUrl ? new URL(ctx.previewBaseUrl).host.toLowerCase() : ''; } catch { previewHost = ''; }
  if (!previewHost) return false;
  return (ctx.requestHost ?? '').trim().toLowerCase() === previewHost;
}

/** Response headers for serving an untrusted generated preview. */
export function previewSecurityHeaders(ctx: PreviewRequestContext): Record<string, string> {
  if (servedOnDedicatedPreviewOrigin(ctx)) {
    return { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff' };
  }
  return { 'Content-Security-Policy': 'sandbox allow-scripts', 'X-Content-Type-Options': 'nosniff' };
}

const b64u = (buf: Buffer | string): string => Buffer.from(buf).toString('base64url');

function sign(body: string, secret: string): string {
  return b64u(createHmac('sha256', secret).update(body).digest());
}

/** Issue a build-scoped preview view token. The secret is the operator's server secret (never a default). */
export function issuePreviewToken(buildId: string, subscriberId: string, secret: string, opts: { ttlSeconds?: number; nowMs?: number } = {}): string {
  if (!secret || secret.length < 16) throw new Error('FAIL_CLOSED: preview tokens require a server secret of at least 16 characters.');
  const now = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  const body = b64u(JSON.stringify({ sub: subscriberId, bid: buildId, iss: PREVIEW_ISSUER, iat: now, exp: now + (opts.ttlSeconds ?? 120) }));
  return `${body}.${sign(body, secret)}`;
}

/** Return the subscriber a valid token authorizes for THIS build, else null (bad sig / expired / other build). */
export function verifyPreviewToken(token: string | null | undefined, buildId: string, secret: string, opts: { nowMs?: number } = {}): string | null {
  if (!token || !secret) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const expected = Buffer.from(sign(body, secret));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let claims: { sub?: unknown; bid?: unknown; iss?: unknown; exp?: unknown };
  try { claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  const now = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  if (claims.iss !== PREVIEW_ISSUER || typeof claims.exp !== 'number' || claims.exp <= now) return null;
  if (typeof claims.sub !== 'string' || !claims.sub) return null;
  if (claims.bid !== buildId) return null;
  return claims.sub;
}

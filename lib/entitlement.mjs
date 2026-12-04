// lib/entitlement.mjs — the charge gate's verifier: Phase 4 entitlements, checked the Phase 4 way.
//
// A K Office seat on a non-owner installation is carried by an entitlement in the exact pattern Kingmaker's
// paid add-ons already use (host lib/addons.mjs + lib/addon-entitlement.mjs, which this module mirrors
// function-for-function in standalone form — the companion never imports host core by path):
//
//   envelope  { payload, sig, alg: 'ES256' } — payload is the claims JSON as a string; sig is ECDSA P-256
//             SHA-256 (ASN.1/DER) over the payload's exact UTF-8 bytes, STANDARD base64.
//   claims    { sku, installId, deviceSha256, expiresAt, order? } — sku must be the office's; installId /
//             deviceSha256 bind the entitlement to ONE installation when the values are known; expiresAt
//             is the end of the grant.
//   key       the pinned install-cert public key (lib/ronin-install-cert-public.pem, carried in this repo —
//             the same pin the host verifies against; a public key, safe to commit).
//   revoked   checked two ways, both fail-closed: a local kill list (revoked-entitlements.json in the
//             office folder — an addition to the host pattern, so the owner/host can kill an entitlement
//             offline) and the host's /cert-status answer, cached with a 3-day offline grace exactly as
//             addon-entitlement.mjs does; no trustworthy answer past grace = treated as revoked.
//
// Everything here FAILS CLOSED and never throws at the caller: any defect — malformed envelope, bad
// signature, wrong sku, wrong installation, expired, revoked, unconfirmable — is a refusal with a reason.
import { createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const K_OFFICE_SKU = 'addon.k-office';
export const ENTITLEMENT_SCHEMA = 'ronin.entitlement/1';
/** The pinned install-cert public key, carried with the companion (same pin as the host's lib/). */
export const CERT_KEY_PEM = new URL('./ronin-install-cert-public.pem', import.meta.url);

const DAY = 86_400_000;

/**
 * Verify a ronin.entitlement/1 envelope against a cert public key (PEM string/Buffer, or a URL/path to
 * one). Returns the parsed claims, or null on ANY defect. Byte-for-byte the host's check (addons.mjs).
 */
export function verifyEntitlementEnvelope(ent, certKeyPem = CERT_KEY_PEM) {
  try {
    if (!ent || ent.alg !== 'ES256' || typeof ent.payload !== 'string' || typeof ent.sig !== 'string') return null;
    const key = createPublicKey(typeof certKeyPem === 'string' || Buffer.isBuffer(certKeyPem) ? certKeyPem : readFileSync(certKeyPem));
    const ok = cryptoVerify('sha256', Buffer.from(ent.payload, 'utf8'), { key, dsaEncoding: 'der' }, Buffer.from(ent.sig.trim(), 'base64'));
    return ok ? JSON.parse(ent.payload) : null;
  } catch { return null; }
}

/** The id revocation is keyed by: the entitlement's opaque order ref, else installId:sku. Matches the host. */
export function entitlementId(claims) {
  return String(claims?.order || `${claims?.installId || ''}:${claims?.sku || ''}`);
}

/** Entitlement ids killed locally (office folder's revoked-entitlements.json — a JSON array of ids). */
export function localRevokedIds(dir) {
  try {
    const v = JSON.parse(readFileSync(join(dir, 'revoked-entitlements.json'), 'utf8'));
    return new Set(Array.isArray(v) ? v.map(String) : []);
  } catch { return new Set(); }
}

/**
 * Ask the update host whether this entitlement is revoked, caching the answer with an offline grace
 * window — the host's checkRevoked, mirrored. Returns true = revoked OR no trustworthy answer (fail
 * closed); false = confirmed good. Never throws.
 *   config — { url, key } update-host config (null when this install has none → cache or fail closed).
 */
export async function checkRevoked({ config, entId, installId = '', cacheFile, now = Date.now, fetchImpl = fetch, graceMs = 3 * DAY, timeoutMs = 10_000 }) {
  let cache = null;
  try { cache = JSON.parse(readFileSync(cacheFile, 'utf8')); } catch { /* none yet */ }
  if (config && config.url && config.key) {
    try {
      const url = `${config.url}/cert-status?entitlement=${encodeURIComponent(entId)}&install=${encodeURIComponent(installId)}`;
      const r = await fetchImpl(url, { headers: { Authorization: `Bearer ${config.key}` }, signal: AbortSignal.timeout(timeoutMs) });
      if (r.ok) {
        const revoked = Boolean((await r.json())?.revoked);
        try { mkdirSync(dirname(cacheFile), { recursive: true }); writeFileSync(cacheFile, JSON.stringify({ revoked, at: now() }), { mode: 0o600 }); } catch { /* best effort */ }
        return revoked;
      }
    } catch { /* offline or host error: fall back to the cache below */ }
  }
  // No fresh answer: trust a recent "not revoked" within the grace window; otherwise fail closed.
  if (cache && typeof cache.at === 'number' && (now() - cache.at) <= graceMs) return Boolean(cache.revoked);
  return true;
}

/**
 * The full Phase 4 check for one entitlement, for the office's sku. Async because revocation may ask the
 * update host. `install` ({ installId, deviceSha256 }) binds the entitlement to this installation when the
 * values are known. `revocation` may inject { config, fetchImpl, graceMs } for the /cert-status check
 * (cache lives in `dir`); `isRevoked(claims)` may be injected outright (tests, a host with its own answer).
 * Returns { ok: true, claims } or { ok: false, reason } — every defect is a refusal, never a throw.
 */
export async function verifyOfficeEntitlement(ent, {
  sku = K_OFFICE_SKU,
  install = {},
  dir = null,
  certKeyPem = CERT_KEY_PEM,
  now = Date.now,
  revocation = {},
  isRevoked = null,
} = {}) {
  const claims = verifyEntitlementEnvelope(ent, certKeyPem);
  if (!claims) return { ok: false, reason: 'entitlement signature did not verify' };
  if (sku && claims.sku !== sku) return { ok: false, reason: `entitlement is for ${claims.sku || 'another sku'}, not ${sku}` };
  if (install.installId && claims.installId !== install.installId) return { ok: false, reason: 'entitlement is bound to a different installation (installId)' };
  if (install.deviceSha256 && claims.deviceSha256 !== install.deviceSha256) return { ok: false, reason: 'entitlement is bound to a different device (deviceSha256)' };
  if (claims.expiresAt && Date.parse(claims.expiresAt) <= now()) return { ok: false, reason: 'entitlement expired' };
  if (!claims.expiresAt) return { ok: false, reason: 'entitlement carries no expiry (the Phase 4 pattern is expiring grants)' };
  const entId = entitlementId(claims);
  if (dir && localRevokedIds(dir).has(entId)) return { ok: false, reason: 'entitlement revoked (local kill list)' };
  let revoked;
  if (typeof isRevoked === 'function') {
    try { revoked = Boolean(await isRevoked(claims)); } catch { revoked = true; }
  } else if (dir) {
    const cacheFile = join(dir, `revocation-${entId.replace(/[^\w.-]/g, '_')}.json`);
    revoked = await checkRevoked({ config: revocation.config ?? null, entId, installId: claims.installId, cacheFile, now, fetchImpl: revocation.fetchImpl ?? fetch, graceMs: revocation.graceMs ?? 3 * DAY });
  } else {
    return { ok: false, reason: 'revocation could not be checked (no office folder, no injected check) — fail closed' };
  }
  if (revoked) return { ok: false, reason: 'entitlement revoked (or revocation unconfirmable past the grace window)' };
  return { ok: true, claims };
}

/** Read the stored entitlement for an office folder (entitlement.json, written at install; 0600 there). */
export function readStoredEntitlement(dir) {
  try { return JSON.parse(readFileSync(join(dir, 'entitlement.json'), 'utf8')); } catch { return null; }
}

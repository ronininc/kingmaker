// lib/office-secret.mjs — the office's per-install HMAC secret: the one key the seat tokens and the owner
// grant are both sealed with. It lives ONLY in the office store folder (office-secret.key, mode 0600),
// created on first use, and is never returned by any public function in this package, never written into a
// token, a grant, a ledger line, or a tool result. Whoever holds this file holds the office — which is
// exactly the installation itself, and no one else.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const OFFICE_SECRET_FILE = 'office-secret.key';

/** Read the office secret for `dir`, creating it (32 random bytes, hex, 0600) on first use. */
export function loadOfficeSecret(dir) {
  try { return readFileSync(join(dir, OFFICE_SECRET_FILE), 'utf8').trim(); } catch { /* not created yet */ }
  mkdirSync(dir, { recursive: true });
  const s = randomBytes(32).toString('hex');
  writeFileSync(join(dir, OFFICE_SECRET_FILE), s, { mode: 0o600 });
  return s;
}

/** HMAC-SHA256 over a payload string, keyed by the office secret. Returns a Buffer. */
export const officeHmac = (secret, payload) => createHmac('sha256', secret).update(String(payload)).digest();

/** Constant-time equality for two buffers that may differ in length. */
export function hmacEqual(a, b) {
  const x = Buffer.isBuffer(a) ? a : Buffer.from(a ?? '');
  const y = Buffer.isBuffer(b) ? b : Buffer.from(b ?? '');
  return x.length === y.length && timingSafeEqual(x, y);
}

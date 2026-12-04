// lib/owner-grant.mjs — the owner path: "let me use it free, seamlessly" (Robbie, 2026-10-27).
//
// The installation's OWNER never buys an entitlement for his own office. Instead, the owner-side installer
// writes ONE local artifact — owner-grant.json in the office folder — and the access gate (lib/access.mjs)
// checks it BEFORE the entitlement path. No artifact, no owner path; the entitlement gate is untouched.
//
// Why this is not a backdoor — the grant is bound three ways, and every check fails closed:
//   1. IDENTITY BINDING. The grant carries the installation's own identity (installId + deviceSha256, the
//      launcher's values — lib/install-identity.mjs). Verification requires the LIVE installation to
//      present the identical pair. A grant copied to another installation — even together with this
//      office's secret — verifies as nothing there, because the identity is not that installation's.
//   2. INTEGRITY. The grant is HMAC-SHA256-sealed with the office's per-install secret (office-secret.key,
//      0600, generated on that machine, never exported — lib/office-secret.mjs). Editing any field, or
//      presenting the grant on an installation whose secret differs, fails the seal. This is the seat
//      tokens' exact discipline (lib/k-office.mjs): a well-formed artifact this office never sealed is
//      refused, however pretty it looks.
//   3. LOCAL ACT ONLY. The grant can only be created by code running on the owner's own machine with
//      write access to the office folder — the same trust act as installing Kingmaker itself. There is
//      no network path, no tool, and no MCP surface that creates or verifies-to-mint from a grant;
//      lib/register.mjs and the tools stay read-only about staffing, exactly as Slice 1 left them.
// Revocation is the owner's own hand: delete the file, or rotate office-secret.key (which also retires
// every seat token), and the owner path is gone from that moment. Creations, refusals, and revocations
// are ledgered in office-ledger.jsonl beside the seat tokens' own record.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hmacEqual, loadOfficeSecret, officeHmac } from './office-secret.mjs';
import { identityComplete } from './install-identity.mjs';

export const OWNER_GRANT_FILE = 'owner-grant.json';
export const OWNER_GRANT_SCHEMA = 'kingmaker.owner-grant/1';

const grantPath = (dir) => join(dir, OWNER_GRANT_FILE);
const ledgerPath = (dir) => join(dir, 'office-ledger.jsonl');
const ledger = (dir, now, event) => { try { mkdirSync(dir, { recursive: true }); appendFileSync(ledgerPath(dir), `${JSON.stringify({ at: now(), ...event })}\n`); } catch { /* evidence, never a gate */ } };

/** The exact bytes the seal covers: the grant's claims, fixed key order, nothing else. */
const claimsBytes = (g) => JSON.stringify({
  schema: g.schema, grantId: g.grantId, installId: g.installId, deviceSha256: g.deviceSha256, grantedAt: g.grantedAt,
});

/**
 * Create the owner grant for an office folder, bound to `install` ({ installId, deviceSha256 } — both
 * required; an unbound installation gets no owner path). Owner-side only: called by the companion
 * installer on the owner's machine. Overwrites any prior grant (re-granting is the owner's act; the
 * ledger keeps both events). Returns the grant as written (its seal included — it names this install
 * and is worthless anywhere else).
 */
export function createOwnerGrant({ dir, install, now = Date.now } = {}) {
  if (!identityComplete(install)) throw new Error('an owner grant needs the installation identity (installId + deviceSha256)');
  const grant = {
    schema: OWNER_GRANT_SCHEMA,
    grantId: randomBytes(9).toString('base64url'),
    installId: install.installId,
    deviceSha256: install.deviceSha256,
    grantedAt: now(),
  };
  const sig = officeHmac(loadOfficeSecret(dir), claimsBytes(grant)).toString('base64url');
  mkdirSync(dir, { recursive: true });
  writeFileSync(grantPath(dir), JSON.stringify({ ...grant, sig }, null, 2), { mode: 0o600 });
  ledger(dir, now, { type: 'owner-grant-created', grantId: grant.grantId, installId: grant.installId });
  return { ...grant, sig };
}

/**
 * Verify the owner grant in an office folder against the LIVE installation identity. Returns
 * { ok: true, grant } or { ok: false, reason } — absent, malformed, unsealed, edited, or bound to a
 * different installation are all the same answer: no. Refusals are ledgered, as the seat tokens' are.
 */
export function verifyOwnerGrant({ dir, install, now = Date.now } = {}) {
  const refuse = (reason) => { ledger(dir, now, { type: 'owner-grant-refused', reason }); return { ok: false, reason }; };
  if (!identityComplete(install)) return refuse('the live installation identity is unknown — an unbound installation has no owner path');
  let grant;
  try { grant = JSON.parse(readFileSync(grantPath(dir), 'utf8')); } catch { return refuse('no owner grant on this installation'); }
  if (!grant || grant.schema !== OWNER_GRANT_SCHEMA || typeof grant.sig !== 'string') return refuse('malformed owner grant');
  const expected = officeHmac(loadOfficeSecret(dir), claimsBytes(grant));
  let got; try { got = Buffer.from(grant.sig, 'base64url'); } catch { return refuse('malformed owner grant seal'); }
  if (!hmacEqual(got, expected)) return refuse('owner grant seal did not verify');
  if (grant.installId !== install.installId || grant.deviceSha256 !== install.deviceSha256) {
    return refuse('owner grant is bound to a different installation');
  }
  return { ok: true, grant };
}

/** True when an owner grant file exists in the office folder (says nothing about validity). */
export const hasOwnerGrant = (dir) => existsSync(grantPath(dir));

/** Revoke the owner path: remove the grant. Returns true when one was present. Ledgered. */
export function revokeOwnerGrant({ dir, now = Date.now } = {}) {
  if (!hasOwnerGrant(dir)) return false;
  rmSync(grantPath(dir), { force: true });
  ledger(dir, now, { type: 'owner-grant-revoked' });
  return true;
}

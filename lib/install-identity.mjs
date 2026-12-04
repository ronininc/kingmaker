// lib/install-identity.mjs — the installation's own identity, as two values: installId + deviceSha256.
//
// These are the LAUNCHER's values (host lib/cli.mjs: installId/deviceSha256 "bind to the LAUNCHER's values,
// set when the entitlement is minted"; Kingmaker reads them from the handed-over install cert — a handoff
// format the host has NOT pinned yet). Until that handoff exists, the companion keeps the pair in a small
// file in the office folder (install-identity.json), written by the companion installer from the values the
// owner's install carries. When the host pins its handoff, this file is replaced by that read — the claims
// shape consumed everywhere else in this package ({ installId, deviceSha256 }) does not change.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const INSTALL_IDENTITY_FILE = 'install-identity.json';
export const INSTALL_IDENTITY_SCHEMA = 'kingmaker.install-identity/1';

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The installation identity recorded for an office folder, or null when absent/incomplete. */
export function readInstallIdentity(dir) {
  try {
    const v = JSON.parse(readFileSync(join(dir, INSTALL_IDENTITY_FILE), 'utf8'));
    const installId = clean(v?.installId);
    const deviceSha256 = clean(v?.deviceSha256);
    return installId && deviceSha256 ? { installId, deviceSha256 } : null;
  } catch { return null; }
}

/** Record the installation identity for an office folder (0600 — it names this install; treat it as state). */
export function writeInstallIdentity(dir, { installId, deviceSha256 } = {}) {
  const id = clean(installId);
  const dev = clean(deviceSha256);
  if (!id || !dev) throw new Error('an installation identity needs both installId and deviceSha256');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, INSTALL_IDENTITY_FILE), JSON.stringify({ schema: INSTALL_IDENTITY_SCHEMA, installId: id, deviceSha256: dev }, null, 2), { mode: 0o600 });
  return { installId: id, deviceSha256: dev };
}

/** True when an identity is complete (both values present) — the owner path requires total binding. */
export const identityComplete = (install) => Boolean(clean(install?.installId) && clean(install?.deviceSha256));

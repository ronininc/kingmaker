#!/usr/bin/env node
// scripts/stage-manifest.mjs — (re)build manifest.json, the ronin.addon/1 companion manifest the host's
// loader checks: every payload file's exact size + SHA-256, and the archive hash (SHA-256 over the payload
// files' bytes concatenated in manifest order). Run before committing any payload change; the manifest is
// honest or the package does not ship. (The manifest's own Release-key signature — manifest.json.sig — is
// produced by the release signing step, exactly as for every Kingmaker add-on; it is NOT produced here and
// nothing in this repo fakes it.)
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// The payload: exactly the files the host places. Repo-side tooling (install/, scripts/, test/, docs/)
// and the standalone program's own shell (bin/, the root install.sh/install.ps1, scripts/build-release.mjs
// — the standalone release is built by that script, not staged here) and installation state (see
// .gitignore) are NOT payload.
export const PAYLOAD_FILES = [
  'companion.json',
  'lib/register.mjs',
  'lib/tools.mjs',
  'lib/access.mjs',
  'lib/entitlement.mjs',
  'lib/owner-grant.mjs',
  'lib/install-identity.mjs',
  'lib/office-secret.mjs',
  'lib/host-home.mjs',
  'lib/k-office.mjs',
  'lib/runner.mjs',
  'lib/standing-rules.mjs',
  'lib/marketplace.mjs',
  'lib/audit-chain.mjs',
  'lib/call-bridge.mjs',
  'lib/call-client.mjs',
  'lib/money-call.mjs',
  'lib/brain-manifest.mjs',
  'lib/teller.mjs',
  'lib/market.mjs',
  'lib/merch.mjs',
  'lib/merch-catalog.mjs',
  'lib/ronin-install-cert-public.pem',
];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export function buildManifest() {
  const files = PAYLOAD_FILES.map((path) => {
    const buf = readFileSync(join(root, path));
    return { path, sha256: sha256(buf), size: buf.length, buf };
  });
  const archive = sha256(Buffer.concat(files.map((f) => f.buf)));
  return {
    schema: 'ronin.addon/1',
    id: 'k-office',
    version: '0.1.0',
    paid: true,
    sku: 'addon.k-office',
    requires: { kingmaker: '>=4.4.0' },
    entry: { module: 'lib/register.mjs', export: 'register' },
    files: files.map(({ path, sha256: h, size }) => ({ path, sha256: h, size })),
    archive: { sha256: archive },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const m = buildManifest();
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(m, null, 2) + '\n');
  console.log(`manifest.json staged: ${m.files.length} files, archive sha256 ${m.archive.sha256}`);
}

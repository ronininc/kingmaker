#!/usr/bin/env node
// bin/k-office-issuer.mjs — the minting bridge CLI (owner-side).
//
//   node bin/k-office-issuer.mjs --membership <record.json> --install <installId> --device <sha256>
//        --key <install-cert-private.pem> --pub <install-cert-public.pem> --out <entitlement.json>
//
// Reads a CRM membership record (JSON file), judges it, and — only when the membership is active and
// in period — writes the signed addon.k-office entitlement envelope (0600). The private key is taken
// as a PATH, read inside the issuer, never printed or logged (the no-sight law). The receipt prints
// public facts only: sku, install, expiry, order ref, and the public key's fingerprint.
import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { issueForMembership } from '../lib/issuer.mjs';

const pubFingerprint = (pem) => {
  const der = createPublicKey(pem).export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex').toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');
};

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`);
    if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
    o[a.slice(2)] = argv[i + 1];
    i += 1;
  }
  for (const k of ['membership', 'install', 'device', 'key', 'pub', 'out']) {
    if (!o[k]) throw new Error(`--${k} is required`);
  }
  return o;
}

try {
  const o = parseArgs(process.argv.slice(2));
  const membership = JSON.parse(readFileSync(o.membership, 'utf8'));
  const publicKeyPem = readFileSync(o.pub, 'utf8');
  const { envelope, claims } = issueForMembership({
    membership,
    installId: o.install,
    deviceSha256: o.device,
    keyPath: o.key,
    publicKeyPem,
  });
  writeFileSync(o.out, `${JSON.stringify(envelope)}\n`, { mode: 0o600 });
  try { chmodSync(o.out, 0o600); } catch { /* best effort */ }
  console.log(`issued ${claims.sku} for install ${claims.installId}`);
  console.log(`  expires:  ${claims.expiresAt} (the membership's period end — never beyond)`);
  console.log(`  order:    ${claims.order} (revocation is keyed by this ref)`);
  console.log(`  verifies: against install-cert public key ${pubFingerprint(publicKeyPem)}`);
  console.log(`  written:  ${o.out} (0600)`);
} catch (e) {
  console.error(`k-office-issuer: ${e.message}`);
  process.exit(1);
}

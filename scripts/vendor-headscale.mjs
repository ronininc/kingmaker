#!/usr/bin/env node
// scripts/vendor-headscale.mjs — THE headscale acquisition step (program item 16): downloads ONE pinned
// upstream headscale release (the official juanfont/headscale GitHub release, nothing else), verifies
// every asset's sha256 against the release's own checksums.txt, and only then installs the per-platform
// binaries + the pin record into vendor/headscale/. A checksum mismatch installs NOTHING and exits 1.
//
//   node scripts/vendor-headscale.mjs <version>        e.g. 0.29.6
//
// The pin record (vendor/headscale/pin.json) is generated HERE from the verified bytes — never
// hand-written. lib/headscale.mjs reads it at activation: the bootstrap record carries the pin, and a
// vendored binary whose bytes no longer match the pin is refused, never run.
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLATFORMS = Object.freeze({
  'darwin-arm64': (v) => `headscale_${v}_darwin_arm64`,
  'linux-amd64': (v) => `headscale_${v}_linux_amd64`,
});

const version = String(process.argv[2] ?? '').replace(/^v/, '');
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('usage: node scripts/vendor-headscale.mjs <version>   (e.g. 0.29.6)');
  process.exit(2);
}
const base = `https://github.com/juanfont/headscale/releases/download/v${version}`;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'vendor', 'headscale');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const get = async (url) => {
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`GET ${url} → HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
};

const checksumsText = (await get(`${base}/checksums.txt`)).toString('utf8');
const expected = new Map();
for (const line of checksumsText.split('\n')) {
  const m = line.trim().match(/^([0-9a-f]{64})\s+(.+)$/);
  if (m) expected.set(m[2], m[1]);
}

const platforms = {};
for (const [key, assetName] of Object.entries(PLATFORMS)) {
  const asset = assetName(version);
  const want = expected.get(asset);
  if (!want) { console.error(`✗ ${asset} is not in the release checksums.txt — refusing`); process.exit(1); }
  const bytes = await get(`${base}/${asset}`);
  const got = sha256(bytes);
  if (got !== want) { console.error(`✗ ${asset}: sha256 ${got} ≠ checksums.txt ${want} — MISMATCH, nothing installed`); process.exit(1); }
  platforms[key] = { file: `headscale-${key}`, upstreamAsset: asset, size: bytes.length, sha256: got, bytes };
  console.log(`✓ ${asset}: sha256 verified (${got.slice(0, 16)}…), ${bytes.length} bytes`);
}

mkdirSync(outDir, { recursive: true });
const pinPlatforms = {};
for (const [key, p] of Object.entries(platforms)) {
  writeFileSync(join(outDir, p.file), p.bytes);
  chmodSync(join(outDir, p.file), 0o755);
  const { bytes, ...record } = p;
  pinPlatforms[key] = record;
}
writeFileSync(join(outDir, 'checksums.txt'), checksumsText);
const pin = {
  schema: 'kingmaker.headscale-pin/1',
  name: 'headscale',
  version,
  release: `https://github.com/juanfont/headscale/releases/tag/v${version}`,
  checksums: { file: 'checksums.txt', sha256: sha256(Buffer.from(checksumsText, 'utf8')) },
  platforms: pinPlatforms,
};
writeFileSync(join(outDir, 'pin.json'), `${JSON.stringify(pin, null, 2)}\n`);
console.log(`✓ vendored headscale ${version} → vendor/headscale/ (pin.json generated from the verified bytes)`);

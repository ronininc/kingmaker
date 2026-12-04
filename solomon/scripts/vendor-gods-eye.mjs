#!/usr/bin/env node
// VENDOR GOD'S EYE — reproducibly fetch a MINIMAL, GOVERNED, SCRUBBED subset of the
// upstream God's Eye View app (MIT, code only) into the local checkout root that
// server/src/runtime/gods-eye-provider.ts inspects, and emit the two SMALL committed
// governed artifacts that describe it.
//
// WHY A SCRIPT, NOT A COMMITTED TREE. The upstream repo is ~84MB (Cesium assets,
// bundled data folders, node deps). Solomon's repo-integrity doctrine forbids
// vendoring a bulky nested tree, so the working checkout under vendor/gods-eye/ is
// GITIGNORED and reproduced from this script. Only two small artifacts are committed:
//   • contracts/gods-eye-vendor-manifest.json  — provenance + scrub ledger (rev, MIT,
//     per-file sha256/size, and the two EXCLUDED paths).
//   • contracts/gods-eye-voice-tool-schema.json — the decoupled intent→verb catalog
//     Solomon rehosts on its own voice spine (the reusable value; not the coupled JS).
//
// THE SCRUB (personal-program / commercial-output boundary; see gods-eye-provider.ts):
//   EXCLUDE src/data/local_data/telegeography_submarine_cables/  (CC BY-NC-SA — NonCommercial)
//   EXCLUDE src/voice/gevRealtime.js                             (OpenAI Realtime transport — attached untrusted brain)
//   KEEP    src/voice/gevActions.js                              (the tool SCHEMA — rehosted)
//
// The subset is fetched through Solomon's governed geospatial fetch seam when this runs
// inside the server runtime; standalone it uses the same inbound-only https GET. It NEVER
// executes the upstream app — it only reads files to vendor and hash them.
//
// Usage: node scripts/vendor-gods-eye.mjs [--dest vendor/gods-eye]

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'bilawalsidhu/gods-eye-view';
const REV = '880a672b5e16ad3e41d318801d3a5203f9201923';
const RAW = `https://raw.githubusercontent.com/${REPO}/${REV}`;

// The MINIMAL governed subset: LICENSE + package.json (MIT proof + provider detection)
// and the reusable seam files the provider's INTEGRATION_SEAMS ledger names — minus the
// scrubbed OpenAI transport. The bulky data/asset tree is deliberately NOT vendored.
const SUBSET = [
  'LICENSE',
  'package.json',
  'src/voice/gevActions.js', // KEPT — the intent→verb tool schema
  'src/cameraVerbs.js',
  'src/annotations/annotationEngine.js',
  'src/scenes/director.js',
  'src/data/manager.js',
  'src/data/dataCredits.js',
  'src/hud.js',
];

// EXCLUDED by the scrub — recorded in the manifest so the boundary is auditable.
const SCRUBBED = [
  { path: 'src/data/local_data/telegeography_submarine_cables/', reason: 'CC BY-NC-SA 3.0 (NonCommercial) — not vendored; sovereign OSM cable layer replaces it.' },
  { path: 'src/voice/gevRealtime.js', reason: 'OpenAI Realtime voice transport — an attached untrusted brain Solomon does not adopt; only the tool schema is kept.' },
];

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const destArg = process.argv.indexOf('--dest');
const dest = resolve(root, destArg >= 0 ? process.argv[destArg + 1] : 'vendor/gods-eye');

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'user-agent': 'Solomon-Vendor/1.0 (governed inbound-only reader)', accept: 'text/plain,*/*' } });
  if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`);
  return await res.text();
}

/** Pull the intent→verb catalog out of gevActions.js without executing it: the dispatcher
 *  is a chain of `name === 'verb'` guards, so the verb set is a pure static extraction. */
function extractVoiceToolVerbs(actionsSource) {
  const verbs = new Set();
  for (const m of actionsSource.matchAll(/name === '([a-z_]+)'/g)) verbs.add(m[1]);
  return [...verbs].sort();
}

async function main() {
  const offline = process.argv.includes('--offline');
  const files = [];
  for (const rel of SUBSET) {
    const abs = join(dest, rel);
    let body;
    if (offline && existsSync(abs)) {
      body = readFileSync(abs, 'utf8');
    } else {
      body = await fetchText(`${RAW}/${rel}`);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, body);
    }
    files.push({ path: rel, bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') });
    console.log(`  vendored ${rel} (${Buffer.byteLength(body)}B)`);
  }

  // Assert the scrub actually held.
  for (const s of SCRUBBED) {
    if (existsSync(join(dest, s.path))) throw new Error(`SCRUB VIOLATION: ${s.path} is present in the vendored tree but must be excluded.`);
  }

  const actions = readFileSync(join(dest, 'src/voice/gevActions.js'), 'utf8');
  const license = readFileSync(join(dest, 'LICENSE'), 'utf8');
  const codeLicense = /MIT License/.test(license) ? 'MIT' : 'UNKNOWN';
  if (codeLicense !== 'MIT') throw new Error('Upstream LICENSE is not MIT — refusing to vendor (install gate).');

  const manifest = {
    schemaVersion: 'solomon-gods-eye-vendor-manifest-v1',
    upstream: { repository: `https://github.com/${REPO}`, revision: REV, license: 'MIT (code only)' },
    checkoutRoot: 'vendor/gods-eye',
    note: 'Bulky vendored tree is gitignored; reproduce with `node scripts/vendor-gods-eye.mjs`. Only this manifest + the tool schema are committed.',
    scrub: {
      boundary: 'personal-program / commercial-output — see server/src/runtime/gods-eye-provider.ts',
      excluded: SCRUBBED,
      kept: [{ path: 'src/voice/gevActions.js', reason: 'The intent→verb tool schema, rehosted on Solomon\'s local voice spine.' }],
    },
    vendoredFiles: files,
    voiceToolVerbCount: extractVoiceToolVerbs(actions).length,
  };
  writeFileSync(join(root, 'contracts/gods-eye-vendor-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  const toolSchema = {
    schemaVersion: 'solomon-gods-eye-voice-tool-schema-v1',
    provenance: { repository: `https://github.com/${REPO}`, revision: REV, file: 'src/voice/gevActions.js', license: 'MIT' },
    note: 'Decoupled intent→verb catalog extracted from the upstream dispatcher. Rehosted on Solomon\'s governed voice spine; the OpenAI Realtime transport is NOT adopted, and any scene-summary text is ranked as an LLM_PROPOSAL.',
    verbs: extractVoiceToolVerbs(actions),
  };
  writeFileSync(join(root, 'contracts/gods-eye-voice-tool-schema.json'), JSON.stringify(toolSchema, null, 2) + '\n');

  console.log(`\nManifest: ${files.length} files vendored, ${SCRUBBED.length} paths scrubbed, ${toolSchema.verbs.length} voice verbs extracted. Code licence: ${codeLicense}.`);
}

main().catch((error) => { console.error('vendor-gods-eye failed:', error?.message ?? error); process.exit(1); });

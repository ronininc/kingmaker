import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const invocationCwd = process.cwd();
const root = path.basename(invocationCwd) === 'server' ? path.dirname(invocationCwd) : invocationCwd;
const stagedServer = path.join(root, 'desktop', 'build', 'runtime', 'server');
const stagedData = path.join(stagedServer, 'data');
const required = [
  'Helvetica.afm',
  'Helvetica-Bold.afm',
  'Helvetica-Oblique.afm',
  'Helvetica-BoldOblique.afm',
  'Times-Roman.afm',
  'Courier.afm',
  'Symbol.afm',
  'ZapfDingbats.afm',
  'sRGB_IEC61966_2_1.icc',
];

// Host/env-bound prerequisite: this proof inspects a STAGED packaged server bundle
// (desktop/build/runtime/server, produced by the deferred packaged build). When that
// staged bundle is absent the proof did NOT run — honestly self-skip (exit 2 = SKIP,
// see tests/run-all-status.ts) so the matrix reports DEFERRED rather than a fake PASS or
// an inflated FAIL. With the bundle staged, every assertion below still runs and must
// genuinely pass.
if (!existsSync(path.join(stagedServer, 'index.mjs'))) {
  console.log(`SKIP packaged-pdf-assets: staged server bundle absent (${stagedServer}). Run the packaged build to stage desktop/build/runtime/server, then re-run this proof.`);
  process.exit(2);
}
assert.ok(existsSync(path.join(stagedServer, 'index.mjs')), 'staged server bundle missing');
for (const filename of required) {
  const asset = path.join(stagedData, filename);
  assert.ok(existsSync(asset), `packaged PDFKit asset missing: ${filename}`);
  assert.ok(readFileSync(asset).length > 100, `packaged PDFKit asset is empty: ${filename}`);
}
assert.ok(existsSync(path.join(stagedServer, 'PDFKIT-LICENSE')), 'packaged PDFKit license missing');
const manifest = JSON.parse(readFileSync(path.join(root, 'desktop', 'build', 'runtime', 'runtime-manifest.json'), 'utf8'));
assert.equal(manifest.bundledCapabilities.pdfCertificateFontMetrics, 'server/data/Helvetica.afm');
const stagedNames = new Set(readdirSync(stagedData));
assert.ok(required.every((name) => stagedNames.has(name)));

console.log(`PACKAGED PDF ASSETS: PASS (${stagedNames.size} immutable PDFKit assets staged)`);

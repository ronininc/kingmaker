#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { INTERFACES } from './solomon-interface-screenshot-gallery.mjs';

const docsDir = 'docs/interface-snapshots';
const harness = 'scripts/solomon-interface-screenshot-gallery.mjs';
const readmePath = join(docsDir, 'README.md');
const manifestPath = join(docsDir, 'interface-snapshot-manifest.json');
for (const file of [harness, 'scripts/solomon-interface-screenshot-gallery-proof.mjs', readmePath, manifestPath]) {
  if (!existsSync(file)) throw new Error(`required screenshot gallery file missing: ${file}`);
}
const readme = readFileSync(readmePath, 'utf8');
const manifestText = readFileSync(manifestPath, 'utf8');
const manifest = JSON.parse(manifestText);
const source = readFileSync('app/src/dashboard/components/SolomonDashboardContent.tsx', 'utf8');
const packageJson = readFileSync('package.json', 'utf8');
for (const [, interfaceName,, selector] of INTERFACES) {
  if (!manifestText.includes(interfaceName)) throw new Error(`manifest missing interface name: ${interfaceName}`);
  if (!source.includes(`data-solomon-interface={selector}`) && !source.includes(`data-solomon-interface="${selector}"`) && !source.includes(`'${selector}'`)) throw new Error(`selector marker missing in source: ${selector}`);
}
for (const copy of ['These screenshots are committed for GitHub PR visual review.', 'These screenshots show current UI surfaces only. They do not prove live connector access, Clover writes, Google writes, controlled-validation readiness, or public release readiness.', 'Screenshot capture must not fall back to deterministic placeholder images.']) {
  if (!readme.includes(copy)) throw new Error(`README missing required truth-boundary copy: ${copy}`);
}
for (const forbidden of ['raw_secret', 'CLOVER_API_TOKEN=', 'GOOGLE_API_KEY=', 'controlled-validation ready', 'public release ready']) {
  if (readme.includes(forbidden) || manifestText.includes(forbidden)) throw new Error(`README/manifest contains forbidden claim or secret marker: ${forbidden}`);
}
for (const scriptName of ['solomon:interface-screenshot-gallery', 'solomon:interface-screenshot-gallery-proof']) {
  if (!packageJson.includes(scriptName)) throw new Error(`package script missing: ${scriptName}`);
}
const entries = manifest.screenshots ?? [];
if (entries.length !== INTERFACES.length) throw new Error(`manifest screenshot count mismatch: ${entries.length}`);
for (const entry of entries) {
  const pngPath = join(docsDir, entry.filename);
  const exists = existsSync(pngPath);
  if (exists) {
    const bytes = readFileSync(pngPath);
    if (bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) throw new Error(`not a valid non-empty PNG: ${entry.filename}`);
    if (!readme.includes(entry.filename) || !manifestText.includes(entry.filename)) throw new Error(`PNG missing from README/manifest: ${entry.filename}`);
    if (entry.captured !== true || entry.captureMode !== 'BROWSER_RENDERED') throw new Error(`PNG exists but manifest does not mark browser-rendered capture: ${entry.filename}`);
    if (statSync(pngPath).size === 0) throw new Error(`PNG is empty: ${entry.filename}`);
  } else {
    if (entry.captured !== false) throw new Error(`PNG missing but captured is not false: ${entry.filename}`);
    if (!['BROWSER_CAPTURE_UNAVAILABLE', 'MANIFEST_ONLY'].includes(entry.captureMode)) throw new Error(`PNG missing but capture mode is not unavailable/manifest-only: ${entry.filename}`);
  }
}
if (!entries.some((entry) => entry.captured) && readme.includes('BROWSER_RENDERED')) throw new Error('README claims browser-rendered capture when no PNGs exist.');
console.log('interface screenshot gallery proof passed');

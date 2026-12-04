#!/usr/bin/env tsx
// CC ASSET ACQUISITION PROOF — the descriptor catalog + URL builders for the photoreal render lane.
// Deterministic, PURE, NO network: asserts the builders reproduce the VERIFIED keyless URLs (the same
// ones downloaded in the render proof), are deterministic, reject malformed input, and that the source
// catalog is descriptor-only with the correct licence/mode per source (Sketchfab-CC stays token-gated).

import assert from 'node:assert/strict';
import {
  listAssetSources,
  resolveAssetSource,
  listAssetSourcesByKind,
  resolveHdriUrl,
  resolveHdriFilesApiUrl,
  resolveKhronosModelUrl,
  resolveKhronosModelReadmeUrl,
  CC_ASSET_SOURCES,
} from '../../server/src/runtime/cc-asset-acquisition.js';

let n = 0;
function check(id: string, cond: boolean, detail: string): void {
  if (!cond) throw new Error(`${id} failed: ${detail}`);
  n += 1;
  console.log(`PASS ${id} ${detail}`);
}

// ── 1. VERIFIED URLS — builders reproduce the exact keyless URLs used in the render proof ──────────
const HDRI = 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/brown_photostudio_01_2k.hdr';
const MODEL = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/CarConcept/glTF-Binary/CarConcept.glb';
check('URL-01', resolveHdriUrl('brown_photostudio_01', '2k') === HDRI, `HDRI builder → verified URL`);
check('URL-02', resolveHdriUrl('brown_photostudio_01') === HDRI, `HDRI builder defaults to 2k → verified URL`);
check('URL-03', resolveKhronosModelUrl('CarConcept') === MODEL, `Khronos model builder → verified URL`);
check('URL-04', resolveKhronosModelUrl('ToyCar') === MODEL.replace(/CarConcept/g, 'ToyCar'), `Khronos builder generalises to ToyCar`);
check('URL-05', resolveKhronosModelUrl('ClearCoatCarPaint') === MODEL.replace(/CarConcept/g, 'ClearCoatCarPaint'), `Khronos builder generalises to ClearCoatCarPaint`);
check('URL-06', resolveHdriUrl('brown_photostudio_01', '4k').endsWith('/4k/brown_photostudio_01_4k.hdr'), `resolution is threaded through path + filename`);
check('URL-07', resolveHdriFilesApiUrl('brown_photostudio_01') === 'https://api.polyhaven.com/files/brown_photostudio_01', `Poly Haven files API URL`);
check('URL-08', resolveKhronosModelReadmeUrl('CarConcept') === 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/CarConcept/README.md', `Khronos README (per-model licence) URL`);

// ── 2. DETERMINISM — same input, same output; independent of call count / order ──────────────────
check('DET-01', resolveHdriUrl('brown_photostudio_01', '2k') === resolveHdriUrl('brown_photostudio_01', '2k'), 'HDRI builder is deterministic');
check('DET-02', resolveKhronosModelUrl('CarConcept') === resolveKhronosModelUrl('CarConcept'), 'model builder is deterministic');
check('DET-03', JSON.stringify(listAssetSources()) === JSON.stringify(listAssetSources()), 'source catalog is deterministic');

// ── 3. INPUT VALIDATION — malformed input throws, never forms a surprising URL ────────────────────
check('VAL-01', throws(() => resolveHdriUrl('../etc/passwd', '2k')), 'a path-traversal slug is rejected');
check('VAL-02', throws(() => resolveHdriUrl('brown_photostudio_01', '16k' as never)), 'an unknown resolution is rejected');
check('VAL-03', throws(() => resolveKhronosModelUrl('Car/Concept')), 'a slash in a model name is rejected');
check('VAL-04', throws(() => resolveKhronosModelUrl('')), 'an empty model name is rejected');

// ── 4. SOURCE CATALOG — descriptors only, correct licence + acquisition mode per source ───────────
check('SRC-01', listAssetSources().length >= 3 && CC_ASSET_SOURCES.length === listAssetSources().length, 'at least 3 declared sources');
check('SRC-02', resolveAssetSource('polyhaven-hdris')?.license === 'CC0-1.0' && resolveAssetSource('polyhaven-hdris')?.mode === 'keyless', 'Poly Haven HDRIs = CC0, keyless');
check('SRC-03', resolveAssetSource('khronos-gltf-sample-models')?.mode === 'keyless' && /per-model/i.test(resolveAssetSource('khronos-gltf-sample-models')?.license ?? ''), 'Khronos models = keyless, per-model licence');
check('SRC-04', resolveAssetSource('sketchfab-cc')?.mode === 'token-required', 'Sketchfab-CC needs an operator token (never auto-downloaded)');
check('SRC-05', resolveAssetSource('nope') === null, 'an unknown source id → null');
check('SRC-06', listAssetSourcesByKind('hdri').every((s) => s.kind === 'hdri') && listAssetSourcesByKind('hdri').length >= 1, 'kind filter returns only HDRI sources');
check('SRC-07', listAssetSourcesByKind('model').every((s) => s.kind === 'model') && listAssetSourcesByKind('model').length >= 2, 'kind filter returns only model sources');

function throws(fn: () => unknown): boolean {
  try { fn(); return false; } catch { return true; }
}

console.log(`\nCC ASSET ACQUISITION: ${n}/${n} passed — URL builders reproduce the verified keyless URLs, deterministic, input-validated; catalog is descriptor-only, token-gated where required.`);

/**
 * TITAN GENERATIVE-IMAGE WIRING PROOF
 *
 * Proves Titan's `generative_image` kind is licence-gated, hash-pinned, and honest:
 *   - it is producible (advertised) and no longer a bare UNSUPPORTED_MEDIA_KIND refusal;
 *   - the default model is 'flux-local' (FLUX.1-schnell, Apache-2.0); SD1.5 is REFUSED by the policy gate
 *     and never silently swapped;
 *   - with no pinned permissive weight present, Titan produces a PROCEDURAL image that is labelled
 *     'procedural-deterministic', provenance.generative=false, disclosure embedded in the PNG, re-verified
 *     from disk (dims + sha256), deterministic by prompt — never claimed as generative;
 *   - a PENDING_PIN / mismatched weight never reaches the render lane;
 *   - a pinned, hash-verified weight + a ready lane PRODUCES a generative PNG re-verified from disk;
 *   - a genuine contract failure is FAILED (never masked by the fallback);
 *   - with proceduralFallback:false, an unready lane still DEFERS honestly (RENDERER_UNAVAILABLE, no file);
 *   - the REAL end-to-end call on this weightless host produces only the labelled procedural fallback;
 *   - with the real renderer and NO sd.cpp binary, a pinned weight is never read (zero streamed hashes: the lane
 *     cannot run, so Titan does not spend the multi-GB sha256) — the cheap manifest/pin refusals still apply —
 *     while a present binary still gets the full streamed gate (TGI-12).
 * No weights are downloaded or installed by this proof.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  produceGenerativeImage,
  produceTitanMediaArtifact,
  TITAN_PRODUCIBLE_MEDIA_KINDS,
  TITAN_UNSUPPORTED_MEDIA_KINDS,
} from '../../server/src/runtime/titan-media-production.js';
import { getEvidenceScreenshotsDir } from '../../server/src/utils/runtime-paths.js';
import { OPEN_GEN_ADAPTER_ID, OPEN_GEN_TRUTH_BOUNDARY } from '../../server/src/runtime/open-gen/open-gen-adapter.js';
import { SEED_MEDIA_WEIGHTS_MANIFEST, MEDIA_WEIGHTS_MANIFEST_SCHEMA, pinnedWeightHashStats, type MediaWeightsManifest } from '../../server/src/runtime/media-weights-manifest.js';
import { resolveSdcppBinary } from '../../server/src/runtime/open-gen/sdcpp-raster-lane.js';
import { renderProceduralImagePng, crc32, PROCEDURAL_IMAGE_ENGINE } from '../../server/src/runtime/procedural-image.js';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'titan-genimage-test-'));
for (const k of ['SOLOMON_SDCPP_BIN', 'OPEN_GEN_SDCPP_BIN', 'SOLOMON_SD15_WEIGHTS', 'OPEN_GEN_SD15_WEIGHTS', 'OPEN_GEN_WAN2GP_ENDPOINT', 'SOLOMON_FLUX_WEIGHTS', 'SOLOMON_MEDIA_WEIGHTS_MANIFEST']) delete process.env[k];

const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

let passed = 0;
function pass(id: string, msg: string): void { console.log(`  PASS ${id} ${msg}`); passed += 1; }

/** Walk PNG chunks; assert every CRC and return the tEXt map + IHDR. */
function readPngChunks(png: Buffer): { text: Record<string, string>; width: number; height: number; types: string[] } {
  let off = 8; const text: Record<string, string> = {}; const types: string[] = []; let width = 0; let height = 0;
  while (off < png.length) {
    const len = png.readUInt32BE(off); const type = png.toString('ascii', off + 4, off + 8);
    const data = png.subarray(off + 8, off + 8 + len);
    assert.equal(png.readUInt32BE(off + 8 + len), crc32(png.subarray(off + 4, off + 8 + len)), `CRC of ${type}`);
    types.push(type);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); }
    if (type === 'tEXt') { const z = data.indexOf(0); text[data.toString('latin1', 0, z)] = data.toString('latin1', z + 1); }
    off += 12 + len;
  }
  return { text, width, height, types };
}

const readyRender = (model: 'flux-local') => async (input: unknown, opts?: { outDir?: string }) => {
  const req = input as { outputName: string; model: string };
  assert.equal(req.model, model, 'the gated model is what reaches the lane');
  const outDir = opts?.outDir ?? getEvidenceScreenshotsDir();
  writeFileSync(join(outDir, req.outputName), ONE_BY_ONE_PNG);
  return {
    status: 'COMPLETED' as const, produced: true, adapterId: OPEN_GEN_ADAPTER_ID, lane: 'LOCAL_SDCPP' as const, model,
    inputHash: 'a'.repeat(64),
    artifact: { artifactId: 'og-test', artifactType: 'image/png' as const, filename: req.outputName, mimeType: 'image/png', byteSize: ONE_BY_ONE_PNG.length, sha256: 'ignored-titan-reverifies', reference: 'opengen://test/' + req.outputName, verified: true as const },
    qualityReport: { productionReady: false as const, truthBoundary: OPEN_GEN_TRUTH_BOUNDARY },
    reason: 'Local render completed and independently verified.',
  };
};

async function main(): Promise<void> {
  const weightsDir = mkdtempSync(join(tmpdir(), 'titan-genimage-weights-'));
  const weightFile = join(weightsDir, 'flux1-schnell.safetensors');
  const weightBytes = Buffer.from('synthetic-flux1-schnell-for-proof');
  writeFileSync(weightFile, weightBytes);
  const pinned: MediaWeightsManifest = {
    schemaVersion: MEDIA_WEIGHTS_MANIFEST_SCHEMA,
    entries: SEED_MEDIA_WEIGHTS_MANIFEST.entries.map((e) => e.id === 'flux1-schnell' ? { ...e, sha256: createHash('sha256').update(weightBytes).digest('hex'), bytes: weightBytes.length } : e),
  };
  const neverRender = async () => { throw new Error('the render lane must not be reached'); };

  // TGI-01 advertised + not refused.
  assert.ok(!('generative_image' in TITAN_UNSUPPORTED_MEDIA_KINDS));
  assert.ok(TITAN_PRODUCIBLE_MEDIA_KINDS.includes('generative_image' as never));
  assert.ok('audio_track' in TITAN_UNSUPPORTED_MEDIA_KINDS);
  pass('TGI-01', 'generative_image is producible (gated generative OR labelled procedural); audio_track stays unsupported');

  // TGI-02 empty prompt.
  {
    const r = await produceGenerativeImage({ mediaKind: 'generative_image', scene: {} });
    assert.equal(r.productionStatus, 'FAILED');
    assert.match(r.failureReason ?? '', /requires a scene\.logline or scene\.title/);
    pass('TGI-02', 'an empty prompt fails closed with a diagnostic reason');
  }

  // TGI-03 SD1.5 refused by the policy gate — no render, no fallback swap, no file.
  {
    const before = readdirSync(getEvidenceScreenshotsDir());
    const r = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'a lighthouse' } }, { model: 'sd15', render: neverRender });
    assert.equal(r.productionStatus, 'FAILED');
    assert.equal(r.artifact, null);
    assert.match(r.failureReason ?? '', /MEDIA_WEIGHT_REFUSED: Stable Diffusion 1\.5 is EXCLUDED/);
    assert.deepEqual(readdirSync(getEvidenceScreenshotsDir()), before, 'a refused model writes nothing');
    pass('TGI-03', 'SD1.5 is refused by the policy gate: FAILED, no render, no silent swap to a fallback');
  }

  // TGI-04 no weight → labelled procedural fallback, re-verified, deterministic, disclosed in-file.
  {
    const r = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'a snowy mountain at dawn' }, width: 320, height: 180 }, { weightPath: null, render: neverRender });
    assert.equal(r.productionStatus, 'PRODUCED');
    assert.equal(r.artifact!.renderEngine, PROCEDURAL_IMAGE_ENGINE);
    assert.equal(r.provenance?.generative, false, 'a procedural fallback is never claimed generative');
    assert.equal(r.provenance?.model, null);
    assert.match(r.provenance?.disclosure ?? '', /NOT a generative-model output/);
    assert.match(r.provenance?.weightGate ?? '', /no permissive FLUX\.1-schnell weight file present/);
    assert.equal(r.artifact!.pixelWidth, 320);
    assert.equal(r.artifact!.pixelHeight, 180);
    assert.equal(r.qualityReport.productionReady, false);
    const bytes = readFileSync(r.artifact!.artifactPath);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), r.artifact!.sha256, 'published sha256 is of the bytes on disk');
    const chunks = readPngChunks(bytes);
    assert.deepEqual([chunks.width, chunks.height], [320, 180]);
    assert.match(chunks.text.Software, /procedural-deterministic/);
    assert.match(chunks.text.Description, /NOT a generative-model output/);
    assert.equal(chunks.types[chunks.types.length - 1], 'IEND');
    // determinism: same prompt+dims → identical bytes; different prompt → different bytes
    const again = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'a snowy mountain at dawn' }, width: 320, height: 180 }, { weightPath: null });
    assert.equal(again.artifact!.sha256, r.artifact!.sha256, 'same prompt → byte-identical PNG');
    const other = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'a red desert canyon' }, width: 320, height: 180 }, { weightPath: null });
    assert.notEqual(other.artifact!.sha256, r.artifact!.sha256);
    pass('TGI-04', 'no weight → procedural-deterministic PNG, generative:false, disclosure in tEXt, CRCs valid, deterministic');
  }

  // TGI-05 PENDING_PIN weight never reaches the lane → procedural fallback naming the PIN stage.
  {
    const r = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'harbour at night' }, width: 128, height: 128 }, { weightPath: weightFile, manifest: SEED_MEDIA_WEIGHTS_MANIFEST, render: neverRender });
    assert.equal(r.productionStatus, 'PRODUCED');
    assert.equal(r.provenance?.generative, false);
    assert.match(r.provenance?.weightGate ?? '', /\(PIN\).*PENDING_PIN/);
    pass('TGI-05', 'a PENDING_PIN weight is held before the lane; the output is the labelled procedural fallback');
  }

  // TGI-06 pinned + verified weight + ready lane → generative PNG re-verified from disk.
  {
    const r = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'a snowy mountain at dawn' } }, { weightPath: weightFile, manifest: pinned, render: readyRender('flux-local') });
    assert.equal(r.productionStatus, 'PRODUCED');
    assert.equal(r.provenance?.generative, true);
    assert.equal(r.provenance?.model, 'flux-local');
    assert.match(r.artifact!.renderEngine, /^flux-local \(LOCAL_SDCPP; weight flux1-schnell sha256 [a-f0-9]{12}/);
    assert.equal(r.artifact!.pixelWidth, 1, 'dimensions are re-derived from the bytes on disk');
    assert.match(r.artifact!.sha256, /^[a-f0-9]{64}$/);
    assert.match(r.artifact!.artifactUrl, /^\/evidence-screenshots\//);
    pass('TGI-06', 'pinned FLUX.1-schnell + ready lane produces a generative PNG re-verified from disk');
  }

  // TGI-07 a swapped weight file (hash mismatch) never reaches the lane.
  {
    const swapped = join(weightsDir, 'swap');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(swapped);
    const swappedFile = join(swapped, 'flux1-schnell.safetensors');
    writeFileSync(swappedFile, Buffer.from('synthetic-flux1-DEV!!-for-proof!!').subarray(0, weightBytes.length));
    const r = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'x' }, width: 64, height: 64 }, { weightPath: swappedFile, manifest: pinned, render: neverRender });
    assert.equal(r.provenance?.generative, false);
    assert.match(r.provenance?.weightGate ?? '', /\(HASH\).*does not match/);
    pass('TGI-07', 'a byte-swapped weight under the pinned name is refused at HASH; never rendered generatively');
  }

  // TGI-08 a real contract failure is FAILED, not masked by the fallback.
  {
    const failedRender = async () => ({
      status: 'BLOCKED' as const, produced: false, adapterId: OPEN_GEN_ADAPTER_ID, lane: null, model: null, inputHash: '', artifact: null,
      qualityReport: { productionReady: false as const, truthBoundary: OPEN_GEN_TRUTH_BOUNDARY },
      reason: 'CONTRACT_REJECTED: model must be a known Open-Gen model',
    });
    const r = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'x' } }, { weightPath: weightFile, manifest: pinned, render: failedRender });
    assert.equal(r.productionStatus, 'FAILED');
    assert.match(r.failureReason ?? '', /CONTRACT_REJECTED/);
    pass('TGI-08', 'a genuine contract failure surfaces as FAILED (the fallback never masks it)');
  }

  // TGI-09 fallback disabled → honest deferral, no file.
  {
    const before = readdirSync(getEvidenceScreenshotsDir());
    const r = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'x' } }, { weightPath: null, proceduralFallback: false });
    assert.equal(r.productionStatus, 'RENDERER_UNAVAILABLE');
    assert.equal(r.artifact, null);
    assert.match(r.failureReason ?? '', /RENDER_EXECUTION_DEFERRED/);
    assert.deepEqual(readdirSync(getEvidenceScreenshotsDir()), before);
    const deferredRender = async () => ({
      status: 'BLOCKED' as const, produced: false, adapterId: OPEN_GEN_ADAPTER_ID, lane: 'LOCAL_SDCPP' as const, model: 'flux-local' as const, inputHash: 'x'.repeat(64), artifact: null,
      qualityReport: { productionReady: false as const, truthBoundary: OPEN_GEN_TRUTH_BOUNDARY },
      reason: 'RENDER_EXECUTION_DEFERRED: flux-local sd.cpp lane not ready — sd.cpp binary not found (set SOLOMON_SDCPP_BIN or install stable-diffusion.cpp).',
    });
    const d = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'x' } }, { weightPath: weightFile, manifest: pinned, render: deferredRender, proceduralFallback: false });
    assert.equal(d.productionStatus, 'RENDERER_UNAVAILABLE');
    const f = await produceGenerativeImage({ mediaKind: 'generative_image', scene: { logline: 'x' }, width: 64, height: 64 }, { weightPath: weightFile, manifest: pinned, render: deferredRender });
    assert.equal(f.provenance?.generative, false, 'a deferred lane falls back to the labelled procedural image');
    assert.match(f.provenance?.weightGate ?? '', /generative lane deferred/);
    pass('TGI-09', 'fallback off → honest RENDERER_UNAVAILABLE with no file; fallback on → labelled procedural');
  }

  // TGI-10 end-to-end on this weightless host: only the labelled procedural fallback, no genimage file.
  {
    const before = readdirSync(getEvidenceScreenshotsDir());
    const r = await produceTitanMediaArtifact({ mediaKind: 'generative_image', scene: { logline: 'a real end-to-end render request' }, width: 256, height: 144 });
    assert.equal(r.productionStatus, 'PRODUCED');
    assert.equal(r.artifact!.renderEngine, PROCEDURAL_IMAGE_ENGINE);
    assert.equal(r.provenance?.generative, false);
    const added = readdirSync(getEvidenceScreenshotsDir()).filter((f) => !before.includes(f));
    assert.equal(added.filter((f) => f.startsWith('titan-genimage-')).length, 0, 'no generative image fabricated/downloaded');
    assert.equal(added.filter((f) => f.startsWith('titan-procimage-')).length, 1);
    pass('TGI-10', 'end-to-end on a weightless host: labelled procedural image only, zero generative artifacts');
  }

  // TGI-11 procedural renderer contract: deterministic, bounded, refuses an empty prompt.
  {
    const a = renderProceduralImagePng({ prompt: 'p', width: 97, height: 31, seed: 7 });
    const b = renderProceduralImagePng({ prompt: 'p', width: 97, height: 31, seed: 7 });
    assert.equal(a.sha256, b.sha256);
    assert.notEqual(renderProceduralImagePng({ prompt: 'p', width: 97, height: 31, seed: 8 }).sha256, a.sha256);
    assert.equal(a.generative, false);
    assert.equal(a.palette.length, 4);
    assert.equal(renderProceduralImagePng({ prompt: 'p', width: 99999, height: 1 }).width, 2048);
    assert.throws(() => renderProceduralImagePng({ prompt: '  ', width: 8, height: 8 }), /PROMPT_REQUIRED/);
    pass('TGI-11', 'procedural renderer is seed-deterministic, size-bounded, and refuses an empty prompt');
  }

  // TGI-12 no sd.cpp binary → Titan never streams the weight's sha256 (the lane cannot run); a binary → full gate.
  let skipped = 0;
  if (resolveSdcppBinary() !== null) {
    console.log(`  SKIP TGI-12 an sd.cpp binary is installed on this host (${resolveSdcppBinary()}), so the no-binary path cannot be exercised`);
    skipped += 1;
  } else {
    // A FRESH file identity each time: the digest cache (path, inode, size, stamps) would otherwise hide a hash.
    const freshWeight = () => { const d = mkdtempSync(join(tmpdir(), 'titan-genimage-fresh-')); const f = join(d, 'flux1-schnell.safetensors'); writeFileSync(f, weightBytes); return f; };
    const streams = async (run: () => Promise<unknown>) => { const b = pinnedWeightHashStats().streamed; const out = await run(); return { out: out as Awaited<ReturnType<typeof produceGenerativeImage>>, streamed: pinnedWeightHashStats().streamed - b }; };
    const req = { mediaKind: 'generative_image' as const, scene: { logline: 'a lighthouse in fog' }, width: 64, height: 64 };
    const before = readdirSync(getEvidenceScreenshotsDir());
    // real renderer (no `render` injected), pinned + present weight, no binary
    const fallback = await streams(() => produceGenerativeImage(req, { weightPath: freshWeight(), manifest: pinned }));
    assert.equal(fallback.streamed, 0, 'no byte of the pinned weight was hashed — the lane cannot run without sd.cpp');
    assert.equal(fallback.out.productionStatus, 'PRODUCED');
    assert.equal(fallback.out.provenance?.generative, false, 'the labelled procedural fallback, never a generative claim');
    assert.match(fallback.out.provenance?.weightGate ?? '', /sd\.cpp binary not found.*was not read \(HASH_NOT_SPENT/);
    const strict = await streams(() => produceGenerativeImage(req, { weightPath: freshWeight(), manifest: pinned, proceduralFallback: false }));
    assert.equal(strict.streamed, 0);
    assert.equal(strict.out.productionStatus, 'RENDERER_UNAVAILABLE');
    assert.match(strict.out.failureReason ?? '', /^RENDER_EXECUTION_DEFERRED: generative lane deferred: sd\.cpp binary not found/);
    // the cheap checks still run without reading: a PENDING_PIN weight is named as such, not as "no binary"
    const pending = await streams(() => produceGenerativeImage(req, { weightPath: freshWeight(), manifest: SEED_MEDIA_WEIGHTS_MANIFEST }));
    assert.equal(pending.streamed, 0);
    assert.match(pending.out.provenance?.weightGate ?? '', /\(PIN\).*PENDING_PIN/);
    assert.equal(readdirSync(getEvidenceScreenshotsDir()).filter((f) => !before.includes(f) && f.startsWith('titan-genimage-')).length, 0, 'no generative file');
    // with a binary present (a stub executable; the lane then defers on its missing FLUX components), Titan's
    // gate DOES stream the pinned weight — the saving is conditional on the lane being unable to run
    const binDir = mkdtempSync(join(tmpdir(), 'titan-genimage-bin-'));
    const fakeSd = join(binDir, 'sd');
    writeFileSync(fakeSd, '#!/bin/sh\nexit 3\n'); chmodSync(fakeSd, 0o755);
    process.env.SOLOMON_SDCPP_BIN = fakeSd;
    try {
      const withBinary = await streams(() => produceGenerativeImage(req, { weightPath: freshWeight(), manifest: pinned }));
      assert.ok(withBinary.streamed >= 1, `with sd.cpp present the pinned weight is hash-verified before the lane (${withBinary.streamed} streamed)`);
      assert.equal(withBinary.out.provenance?.generative, false, 'and the lane (missing clip_l/t5xxl/vae) still defers honestly');
    } finally { delete process.env.SOLOMON_SDCPP_BIN; }
    pass('TGI-12', 'no sd.cpp binary → the pinned weight is never read (0 streamed hashes, procedural fallback / RENDERER_UNAVAILABLE, PIN refusals still named); with a binary the full streamed gate runs');
  }

  console.log(`TITAN_GENERATIVE_IMAGE_WIRING_PASS ${passed}/${12 - skipped}${skipped ? ` (${skipped} SKIP)` : ''}`);
  if (passed !== 12 - skipped) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });

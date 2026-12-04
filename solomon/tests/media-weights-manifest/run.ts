#!/usr/bin/env tsx
/**
 * MEDIA-WEIGHTS MANIFEST PROOF
 *
 * Proves the hash-pinned weights manifest closes the "name is not provenance" gap in the licence gate:
 *   - the seed names the permissive targets but every digest is PENDING_PIN, and PENDING_PIN blocks;
 *   - a weight not in the manifest is refused (unpinned);
 *   - a pinned weight whose bytes match (streamed sha256) passes the manifest and THEN the licence gate;
 *   - a renamed/tampered file (size or hash mismatch) is refused before the licence gate runs;
 *   - SD1.5 is refused by POLICY even with acknowledgement; LTX-Video needs acknowledgement;
 *   - the operator manifest file overrides the seed by id, and malformed entries are dropped with a reason;
 *   - resolveComfyUiCapability consults the manifest (a licence-clear NAME alone no longer suffices).
 * No network, no real weights: tiny synthetic files stand in for weights.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SEED_MEDIA_WEIGHTS_MANIFEST, PENDING_PIN, MEDIA_WEIGHTS_MANIFEST_SCHEMA, isPinned, findManifestEntry,
  verifyPinnedWeight, verifyPinnedWeightSync, gatePinnedMediaWeight, gatePinnedMediaWeightSync, computeWeightPin,
  loadMediaWeightsManifest, validateManifestEntry, type MediaWeightsManifest,
} from '../../server/src/runtime/media-weights-manifest.js';
import { gateMediaWeightForCommercialUse, classifyMediaWeight } from '../../server/src/runtime/media-weights-licence-gate.js';
import { resolveComfyUiCapability } from '../../server/src/runtime/titan-media-production.js';

let passed = 0;
const ok = (id: string, msg: string) => { console.log(`PASS ${id} ${msg}`); passed += 1; };
const dir = mkdtempSync(join(tmpdir(), 'mw-manifest-'));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function main() {
  // MWM-01 seed: permissive targets present, all PENDING_PIN, none pinned.
  const ids = SEED_MEDIA_WEIGHTS_MANIFEST.entries.map((e) => e.id);
  for (const want of ['flux1-schnell', 'flux2-klein-4b', 'wan2.1-t2v-1.3b', 'cogvideox-2b', 'mochi-1', 'triposr', 'trellis-image-large']) assert.ok(ids.includes(want), want);
  assert.ok(SEED_MEDIA_WEIGHTS_MANIFEST.entries.every((e) => e.sha256 === PENDING_PIN && e.bytes === null && !isPinned(e)), 'no fabricated digests in the seed');
  for (const e of SEED_MEDIA_WEIGHTS_MANIFEST.entries) {
    const g = gateMediaWeightForCommercialUse({ id: e.id, name: e.name, source: e.source, licence: e.licence });
    assert.equal(g.allowed, true, `${e.name} must be a permissive (COMMERCIAL_CLEAR) target`);
  }
  ok('MWM-01', `seed lists ${ids.length} permissive targets, every digest honestly PENDING_PIN`);

  // MWM-02 PENDING_PIN blocks, even for a real file carrying the right name.
  const fluxFile = join(dir, 'flux1-schnell.safetensors');
  const fluxBytes = Buffer.from('synthetic-flux-schnell-weights-v1');
  writeFileSync(fluxFile, fluxBytes);
  const pendingGate = await gatePinnedMediaWeight(fluxFile, { manifest: SEED_MEDIA_WEIGHTS_MANIFEST });
  assert.equal(pendingGate.allowed, false);
  assert.equal(pendingGate.stage, 'PIN');
  assert.match(pendingGate.reason, /PENDING_PIN/);
  assert.equal(gatePinnedMediaWeightSync(fluxFile, { manifest: SEED_MEDIA_WEIGHTS_MANIFEST }).stage, 'PIN');
  ok('MWM-02', 'a PENDING_PIN entry blocks (async + sync) even when the file name matches');

  // MWM-03 unpinned (not in manifest) is refused.
  const stray = join(dir, 'mystery-model.safetensors');
  writeFileSync(stray, 'x');
  const strayGate = await gatePinnedMediaWeight(stray, { manifest: SEED_MEDIA_WEIGHTS_MANIFEST });
  assert.equal(strayGate.allowed, false);
  assert.equal(strayGate.stage, 'MANIFEST');
  ok('MWM-03', 'a weight absent from the manifest is refused as unpinned');

  // MWM-04 pin it → streamed sha256 matches → licence gate clears.
  const pin = await computeWeightPin(fluxFile);
  assert.equal(pin.sha256, sha(fluxBytes));
  assert.equal(pin.bytes, fluxBytes.length);
  const pinned: MediaWeightsManifest = {
    schemaVersion: MEDIA_WEIGHTS_MANIFEST_SCHEMA,
    entries: SEED_MEDIA_WEIGHTS_MANIFEST.entries.map((e) => e.id === 'flux1-schnell' ? { ...e, sha256: pin.sha256, bytes: pin.bytes } : e),
  };
  const entry = findManifestEntry(pinned, fluxFile)!;
  assert.ok(entry && isPinned(entry));
  const v = await verifyPinnedWeight(entry, fluxFile);
  assert.equal(v.status, 'VERIFIED');
  assert.equal(verifyPinnedWeightSync(entry, fluxFile).status, 'VERIFIED');
  const allowed = await gatePinnedMediaWeight(fluxFile, { manifest: pinned });
  assert.equal(allowed.allowed, true, allowed.reason);
  assert.equal(allowed.stage, 'ALLOWED');
  assert.equal(allowed.licence?.class, 'COMMERCIAL_CLEAR');
  ok('MWM-04', 'a pinned file whose streamed sha256 matches passes manifest → hash → licence gate');

  // MWM-05 THE KEY CASE: a different file renamed to the pinned name is refused (hash, then size).
  const imposter = join(dir, 'sub');
  mkdirSync(imposter);
  const imposterFile = join(imposter, 'flux1-schnell.safetensors');
  const imposterBytes = Buffer.from('synthetic-flux-DEV-weights-v1!'.padEnd(fluxBytes.length, '!').slice(0, fluxBytes.length));
  assert.equal(imposterBytes.length, fluxBytes.length);
  writeFileSync(imposterFile, imposterBytes);
  const mism = await gatePinnedMediaWeight(imposterFile, { manifest: pinned });
  assert.equal(mism.allowed, false);
  assert.equal(mism.stage, 'HASH');
  assert.equal(mism.verification?.status, 'HASH_MISMATCH');
  assert.equal(mism.licence, null, 'the licence gate never runs on unverified bytes');
  writeFileSync(imposterFile, Buffer.concat([imposterBytes, Buffer.from('extra')]));
  const sizeMism = await gatePinnedMediaWeight(imposterFile, { manifest: pinned });
  assert.equal(sizeMism.verification?.status, 'SIZE_MISMATCH');
  ok('MWM-05', 'a renamed imposter is refused on HASH_MISMATCH / SIZE_MISMATCH before any licence verdict');

  // MWM-06 policy + restricted: SD1.5 refused even acknowledged; LTX needs acknowledgement.
  const sd15 = { id: 'sd15', name: 'Stable Diffusion 1.5', source: 'runwayml/stable-diffusion-v1-5', licence: 'CreativeML OpenRAIL-M' };
  assert.equal(classifyMediaWeight(sd15).class, 'COMMERCIAL_RESTRICTED', 'licence is stated truthfully');
  const sdGate = gateMediaWeightForCommercialUse(sd15, { acknowledgedConditions: true });
  assert.equal(sdGate.allowed, false);
  assert.match(sdGate.policyExclusion ?? '', /EXCLUDED by Solomon media policy/);
  assert.equal(gateMediaWeightForCommercialUse({ id: 'sd3.5', name: 'SD3.5', licence: 'stability community' }).policyExclusion, undefined, 'SD3.5 is not caught by the SD1.5 exclusion');
  const ltx = { id: 'ltx', name: 'LTX-Video', licence: 'openrail-m' };
  assert.equal(gateMediaWeightForCommercialUse(ltx).allowed, false);
  assert.equal(gateMediaWeightForCommercialUse(ltx, { acknowledgedConditions: true }).allowed, true);
  // a pinned SD1.5 entry is still refused by policy (before any hashing)
  const sdFile = join(dir, 'v1-5-pruned-emaonly.safetensors');
  writeFileSync(sdFile, 'sd');
  const sdManifest: MediaWeightsManifest = { schemaVersion: MEDIA_WEIGHTS_MANIFEST_SCHEMA, entries: [{ ...sd15, modality: 'image', filenames: ['v1-5-pruned-emaonly.safetensors'], sha256: sha(Buffer.from('sd')), bytes: 2 }] };
  const sdPinned = await gatePinnedMediaWeight(sdFile, { manifest: sdManifest, acknowledgedConditions: true });
  assert.equal(sdPinned.allowed, false);
  assert.ok(sdPinned.policyExclusion);
  ok('MWM-06', 'SD1.5 refused by policy even pinned + acknowledged; LTX-Video only with acknowledgement');

  // MWM-07 operator manifest file overrides the seed by id; malformed entries dropped with reasons.
  const opFile = join(dir, 'operator-manifest.json');
  writeFileSync(opFile, JSON.stringify({ schemaVersion: MEDIA_WEIGHTS_MANIFEST_SCHEMA, entries: [
    { ...SEED_MEDIA_WEIGHTS_MANIFEST.entries[0], sha256: pin.sha256, bytes: pin.bytes },
    { id: 'bad', name: 'Bad', source: 's', licence: 'MIT', sha256: 'not-a-digest', bytes: 1, modality: 'image', filenames: [] },
  ] }));
  const loaded = loadMediaWeightsManifest({ SOLOMON_MEDIA_WEIGHTS_MANIFEST: opFile } as NodeJS.ProcessEnv);
  assert.ok(isPinned(loaded.manifest.entries.find((e) => e.id === 'flux1-schnell')!));
  assert.equal(loaded.manifest.entries.length, SEED_MEDIA_WEIGHTS_MANIFEST.entries.length);
  assert.ok(loaded.warnings.some((w) => /dropped: sha256/.test(w)));
  assert.equal(validateManifestEntry({ id: 'x', name: 'x', source: 's', licence: 'MIT', sha256: 'a'.repeat(64), modality: 'image', filenames: [] }).ok, false, 'a pinned entry needs bytes');
  assert.ok(loadMediaWeightsManifest({ SOLOMON_MEDIA_WEIGHTS_MANIFEST: join(dir, 'nope.json') } as NodeJS.ProcessEnv).warnings[0].includes('not found'));
  ok('MWM-07', 'operator manifest overrides the seed by id; malformed/missing files are reported, never merged');

  // MWM-08 resolveComfyUiCapability consults the manifest.
  const models = mkdtempSync(join(tmpdir(), 'mw-comfy-'));
  for (const d of ['unet', 'clip', 'vae']) mkdirSync(join(models, d));
  writeFileSync(join(models, 'unet', 'flux1-schnell.safetensors'), fluxBytes);
  writeFileSync(join(models, 'clip', 'clip_l.safetensors'), 'c');
  writeFileSync(join(models, 'vae', 'ae.safetensors'), 'v');
  process.env.SOLOMON_COMFYUI_MODELS_DIR = models;
  const held = resolveComfyUiCapability({ manifest: SEED_MEDIA_WEIGHTS_MANIFEST });
  assert.equal(held.state, 'CONFIG_HOLD', 'licence-clear NAME + PENDING_PIN manifest must hold');
  assert.match(held.reason, /hash-pinned media-weights manifest \(PIN\)/);
  const ready = resolveComfyUiCapability({ manifest: pinned });
  assert.equal(ready.state, 'WEIGHTS_READY_PENDING_QUALIFICATION', ready.reason);
  assert.match(ready.reason, /sha256-pinned/);
  writeFileSync(join(models, 'unet', 'flux1-schnell.safetensors'), imposterBytes);
  assert.equal(resolveComfyUiCapability({ manifest: pinned }).state, 'CONFIG_HOLD', 'swapped bytes under the same name hold the seam');
  delete process.env.SOLOMON_COMFYUI_MODELS_DIR;
  ok('MWM-08', 'the ComfyUI seam holds on PENDING_PIN / swapped bytes and clears only on a verified pin');

  console.log(`MEDIA_WEIGHTS_MANIFEST_PASS ${passed}/8`);
  if (passed !== 8) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

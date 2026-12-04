#!/usr/bin/env tsx
// Proves the ComfyUI seam is now COMPUTED (not a hardcoded CONFIG_HOLD): it reflects the real
// model set on disk, licence-gates the diffusion model (non-commercial fails closed), names what's
// missing, and the liveness probe never throws when ComfyUI is down.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { resolveComfyUiCapability, probeComfyUiRuntime, parseComfyUiMemory, resolveMediaModelTier } from '../../server/src/runtime/titan-media-production.js';
import { SEED_MEDIA_WEIGHTS_MANIFEST } from '../../server/src/runtime/media-weights-manifest.js';

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };

function makeModelsDir(files: { unet?: string; enc?: string; vae?: string }): string {
  const root = mkdtempSync(join(tmpdir(), 'comfy-seam-'));
  for (const d of ['unet', 'clip', 'vae', 'text_encoders', 'diffusion_models']) mkdirSync(join(root, d), { recursive: true });
  if (files.unet) writeFileSync(join(root, 'unet', files.unet), 'x');
  if (files.enc) writeFileSync(join(root, 'clip', files.enc), 'x');
  if (files.vae) writeFileSync(join(root, 'vae', files.vae), 'x');
  return root;
}

async function main() {
  // 1) Complete, licence-clear set (FLUX.2-klein) → WEIGHTS_READY only once its bytes are sha256-PINNED in the
  //    media-weights manifest; the seed manifest (PENDING_PIN) holds it (build/titan-spine).
  process.env.SOLOMON_COMFYUI_MODELS_DIR = makeModelsDir({ unet: 'flux2-klein-4B-Q4_K_M.gguf', enc: 'qwen3-4b-Q4.gguf', vae: 'flux2-vae.safetensors' });
  let cap = resolveComfyUiCapability({ manifest: SEED_MEDIA_WEIGHTS_MANIFEST });
  assert.equal(cap.state, 'CONFIG_HOLD', 'a licence-clear NAME with a PENDING_PIN manifest entry holds');
  const pinned = { ...SEED_MEDIA_WEIGHTS_MANIFEST, entries: SEED_MEDIA_WEIGHTS_MANIFEST.entries.map((e) => e.id === 'flux2-klein-4b' ? { ...e, sha256: createHash('sha256').update('x').digest('hex'), bytes: 1 } : e) };
  cap = resolveComfyUiCapability({ manifest: pinned });
  assert.equal(cap.state, 'WEIGHTS_READY_PENDING_QUALIFICATION', cap.reason);
  assert.ok(String(cap.diffusionModel).includes('klein'));
  ok('CSP-01 complete, licence-clear set (FLUX.2-klein) → CONFIG_HOLD while PENDING_PIN, WEIGHTS_READY once sha256-pinned');

  // 2) Complete but NON-COMMERCIAL (FLUX.2-dev) → CONFIG_HOLD via the licence gate.
  process.env.SOLOMON_COMFYUI_MODELS_DIR = makeModelsDir({ unet: 'flux2-dev-Q4.gguf', enc: 'qwen3-4b.gguf', vae: 'flux2-vae.safetensors' });
  cap = resolveComfyUiCapability();
  assert.equal(cap.state, 'CONFIG_HOLD');
  assert.ok(/licence gate/i.test(cap.reason), cap.reason);
  ok('CSP-02 non-commercial diffusion model (FLUX.2-dev) refused by the licence gate → CONFIG_HOLD');

  // 3) Incomplete set (no VAE) → CONFIG_HOLD naming the missing piece.
  process.env.SOLOMON_COMFYUI_MODELS_DIR = makeModelsDir({ unet: 'flux2-klein-4B.gguf', enc: 'qwen3.gguf' });
  cap = resolveComfyUiCapability();
  assert.equal(cap.state, 'CONFIG_HOLD');
  assert.ok(/VAE/i.test(cap.reason), cap.reason);
  ok('CSP-03 incomplete model set → CONFIG_HOLD naming what is missing');

  // 4) The REAL install right now (placeholders only) → CONFIG_HOLD, not a hardcoded literal.
  delete process.env.SOLOMON_COMFYUI_MODELS_DIR;
  cap = resolveComfyUiCapability();
  assert.equal(cap.state, 'CONFIG_HOLD', `real (placeholder-only) install must be CONFIG_HOLD, got ${cap.state}`);
  ok(`CSP-04 real ~/ComfyUI (placeholders only) → CONFIG_HOLD: "${cap.reason.slice(0, 70)}…"`);

  // 5) Liveness probe of a down endpoint returns reachable:false and never throws.
  const p = await probeComfyUiRuntime('http://127.0.0.1:59187', 800);
  assert.equal(p.reachable, false);
  ok('CSP-05 liveness probe of a down endpoint → reachable:false, no throw');

  // 6) Auto-scaling tier maps memory correctly — 8GB is capped, 24GB unlocks HIGH, 48GB unlocks video.
  assert.equal(resolveMediaModelTier(6 * 1024 ** 3).tier, 'INSUFFICIENT');
  assert.equal(resolveMediaModelTier(8 * 1024 ** 3).tier, 'MINIMAL');
  assert.equal(resolveMediaModelTier(16 * 1024 ** 3).tier, 'STANDARD');
  assert.equal(resolveMediaModelTier(24 * 1024 ** 3).tier, 'HIGH');
  const v = resolveMediaModelTier(48 * 1024 ** 3);
  assert.equal(v.tier, 'VIDEO_CAPABLE');
  assert.equal(v.videoCapable, true);
  ok('CSP-06 auto-scaling tier: 6GB→INSUFFICIENT, 8→MINIMAL, 16→STANDARD, 24→HIGH, 48→VIDEO_CAPABLE');

  // 7) /system_stats parsing pulls the box's VRAM + device — this is what makes it scale on a bigger box.
  const mem = parseComfyUiMemory({ system: { ram_total: 32 * 1024 ** 3 }, devices: [{ name: 'Apple M3 Max', type: 'mps', vram_total: 36 * 1024 ** 3 }] });
  assert.equal(mem.vramBytes, 36 * 1024 ** 3);
  assert.equal(mem.device, 'Apple M3 Max');
  assert.equal(resolveMediaModelTier(mem.vramBytes).tier, 'VIDEO_CAPABLE');
  ok('CSP-07 parses /system_stats memory → a 36GB box auto-resolves VIDEO_CAPABLE');

  console.log(`COMFYUI SEAM PROBE: ${passed}/7 PASSED`);
  if (passed !== 7) process.exit(1);
}

main();

#!/usr/bin/env tsx
/**
 * FLUX-LOCAL ON STABLE-DIFFUSION.CPP — wiring proof with a FAKE sd binary.
 *
 * What is proven (hermetic, no weights, no model):
 *   FSL-01 the seed manifest names all four FLUX.1 components and every one is PENDING_PIN, so real files with
 *          the right names still block the lane (per component, by name) and the binary is never spawned;
 *   FSL-02 once an operator manifest pins all four, flux-local runs through the REAL open-gen adapter + REAL
 *          executor: the sd binary receives --diffusion-model/--clip_l/--t5xxl/--vae with the pinned paths and
 *          the schnell sampling contract (cfg 1.0, euler, ≤8 steps, seed), the prompt as ONE argv element (no
 *          shell), and the adapter independently verifies the PNG it wrote;
 *   FSL-03 a delivery size above the 8GB-tier cap is generated at a /64-snapped size and lanczos-upscaled by the
 *          real ffmpeg (SKIP, not PASS, when ffmpeg is absent);
 *   FSL-04 a swapped byte (HASH), a file pinned for another role (ROLE_MISMATCH), a missing component and a
 *          missing binary each refuse before any spawn;
 *   FSL-05 the spawn runs INSIDE an admitted heavy-job lease (kind sd-raster, owner flux-sdcpp-lane, RAM
 *          estimate from the pinned sizes), and a budget that cannot fit it is refused CONFIG_HOLD, unspawned —
 *          reported as OpenGenResult status CONFIG_HOLD (a deferral, never a RENDER_FAILED);
 *   FSL-06 the 8GB M3 arithmetic, stated honestly: a FLUX.1-schnell Q4 + T5-XXL Q4 set cannot fit the 8GB
 *          profile (CONFIG_HOLD), while a ~3GB set would be admitted;
 *   FSL-07 Titan's generative_image reaches the lane end-to-end (generative:true, engine open-gen:flux-local)
 *          with the pinned set, and falls back to the LABELLED procedural image on the unpinned seed; the
 *          diffusion file Titan's gate hashed is not hashed again by the lane, and a second render hashes nothing;
 *   FSL-08 HASH COST: with no sd.cpp binary no weight byte is read (cheap manifest/pin checks still reported);
 *          a repeated readiness re-reads nothing (digest cached by inode+size+mtime+ctime), and a tampered or
 *          restored file is re-hashed (the cache never vouches for changed bytes).
 *   FSL-09 NO PARTIAL OUTPUT LEFT BEHIND: sd.cpp that crashes after writing part of the PNG (non-zero exit), and
 *          an upscale that fails after writing part of the delivered file, both end RENDER_FAILED with neither the
 *          partial generation (flux-work/) nor a partial delivered file left in the (statically served) outDir.
 * What is NOT proven here: a real FLUX render. No FLUX weights exist on this host and the network blocks the
 * download; the fake binary checks the invocation and paints a gradient. The real run needs an operator to
 * install sd.cpp, download + pin the four files, and run this lane on the Mac.
 */
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderOpenGenImage, classifyModelLane, OPEN_GEN_CONTRACT_SCHEMA_VERSION } from '../../server/src/runtime/open-gen/open-gen-adapter.js';
import { fluxLocalReadiness, estimateFluxRamMb, fluxGenerationSize, createFluxSdcppExecutor, FLUX_COMPONENTS } from '../../server/src/runtime/open-gen/flux-sdcpp-lane.js';
import { SEED_MEDIA_WEIGHTS_MANIFEST, MEDIA_WEIGHTS_MANIFEST_SCHEMA, PENDING_PIN, computeWeightPin, findManifestEntry, pinnedWeightHashStats, __resetPinnedWeightDigestCache, PINNED_DIGEST_RACY_MS } from '../../server/src/runtime/media-weights-manifest.js';
import { heavyJobAdmissionState, __setHeavyJobAdmissionDepsForTests, __resetHeavyJobAdmission, planHeavyJobBudget, EIGHT_GB_M3_PROFILE } from '../../server/src/runtime/heavy-job-admission.js';
import { resolveFfmpeg } from '../../server/src/runtime/hardware-video-encode.js';
import { produceTitanMediaArtifact } from '../../server/src/runtime/titan-media-production.js';

// Artifact directories are resolved per call, so setting these after import still isolates the run.
for (const k of ['SOLOMON_SDCPP_BIN', 'OPEN_GEN_SDCPP_BIN', 'SOLOMON_SD15_WEIGHTS', 'OPEN_GEN_SD15_WEIGHTS', 'OPEN_GEN_WAN2GP_ENDPOINT', 'SOLOMON_FLUX_WEIGHTS', 'SOLOMON_FLUX_DIFFUSION', 'SOLOMON_FLUX_CLIP_L', 'SOLOMON_FLUX_T5XXL', 'SOLOMON_FLUX_VAE', 'SOLOMON_FLUX_WEIGHTS_DIR', 'SOLOMON_FLUX_MAX_SIDE', 'SOLOMON_MEDIA_WEIGHTS_MANIFEST']) delete process.env[k];
const root = mkdtempSync(join(tmpdir(), 'flux-sdcpp-'));
process.env.SOLOMON_DATA_DIR = join(root, 'data');

let passed = 0; let skipped = 0;
const ok = (id: string, msg: string) => { console.log(`PASS ${id} ${msg}`); passed += 1; };
const skip = (id: string, why: string) => { console.log(`SKIP ${id} ${why}`); skipped += 1; };

// ── fixtures: a fake sd binary and four fake component files named as the manifest expects ─────────────
const fakeSd = join(root, 'bin', 'sd');
mkdirSync(join(root, 'bin'), { recursive: true });
copyFileSync(fileURLToPath(new URL('./fake-sd.mjs', import.meta.url)), fakeSd);
chmodSync(fakeSd, 0o755);
const log = join(root, 'sd-calls.jsonl');
process.env.FAKE_SD_LOG = log;
const calls = (): string[][] => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const weightsDir = join(root, 'weights');
mkdirSync(weightsDir, { recursive: true });
const files = {
  diffusion: join(weightsDir, 'flux1-schnell-Q4_K_S.gguf'),
  clip_l: join(weightsDir, 'clip_l.safetensors'),
  t5xxl: join(weightsDir, 't5xxl-Q4_K_M.gguf'),
  vae: join(weightsDir, 'ae.safetensors'),
};
for (const [role, path] of Object.entries(files)) writeFileSync(path, Buffer.from(`fake ${role} weights — not a model — ${'x'.repeat(4096 + role.length * 97)}`));

const idFor: Record<string, string> = { diffusion: 'flux1-schnell', clip_l: 'flux1-clip-l', t5xxl: 'flux1-t5xxl', vae: 'flux1-schnell-vae' };
async function pinnedManifest(): Promise<typeof SEED_MEDIA_WEIGHTS_MANIFEST> {
  const pins = new Map<string, { sha256: string; bytes: number }>();
  for (const [role, path] of Object.entries(files)) pins.set(idFor[role], await computeWeightPin(path));
  return { schemaVersion: MEDIA_WEIGHTS_MANIFEST_SCHEMA, entries: SEED_MEDIA_WEIGHTS_MANIFEST.entries.map((e) => (pins.has(e.id) ? { ...e, ...pins.get(e.id)! } : e)) };
}
const fluxEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ ...process.env, SOLOMON_SDCPP_BIN: fakeSd, SOLOMON_FLUX_WEIGHTS_DIR: weightsDir, ...extra });
const request = (over: Record<string, unknown> = {}) => ({
  schemaVersion: OPEN_GEN_CONTRACT_SCHEMA_VERSION, model: 'flux-local', prompt: 'a lighthouse at dusk; "storm" && rm -rf / $(whoami)',
  width: 512, height: 512, seed: 424242, steps: 4, outputName: 'flux-proof.png',
  governance: { networkAccess: 'DENIED', providerTokenRequired: false }, ...over,
});
const availableDoctor = () => ({ status: 'AVAILABLE' as const, sdcpp: fakeSd, wan2gpEndpoint: null, contractSchemaVersion: OPEN_GEN_CONTRACT_SCHEMA_VERSION, captureModeNote: '', reason: 'test', probedAt: new Date(0).toISOString() });
const pngSize = (path: string) => { const b = readFileSync(path); assert.deepEqual([...b.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }; };
/** Wait until every weight file was last changed more than the racy window ago, so a digest may be cached. */
const settleStamps = async () => {
  const newest = Math.max(...Object.values(files).map((f) => { const st = statSync(f); return Math.max(st.mtimeMs, st.ctimeMs); }));
  const wait = newest + PINNED_DIGEST_RACY_MS + 100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
};
const hermeticAdmission = () => __setHeavyJobAdmissionDepsForTests({
  pressureDeferred: () => false, budget: () => EIGHT_GB_M3_PROFILE, residentModels: () => ({ pinnedMb: 0, evictableMb: 0 }), readAvailableMb: () => 6000,
});

async function main() {
  // FSL-01 the seed blocks every component by name; no spawn
  {
    assert.equal(classifyModelLane('flux-local'), 'LOCAL_SDCPP');
    for (const c of FLUX_COMPONENTS) {
      const e = SEED_MEDIA_WEIGHTS_MANIFEST.entries.find((x) => x.id === c.manifestId);
      assert.ok(e && e.sha256 === PENDING_PIN, `${c.manifestId} is in the seed and PENDING_PIN`);
    }
    assert.equal(findManifestEntry(SEED_MEDIA_WEIGHTS_MANIFEST, files.t5xxl)?.id, 'flux1-t5xxl');
    const r = await fluxLocalReadiness({ env: fluxEnv(), manifest: SEED_MEDIA_WEIGHTS_MANIFEST });
    assert.equal(r.ready, false);
    assert.deepEqual(r.components.map((c) => `${c.role}:${c.stage}`), ['diffusion:PIN', 'clip_l:PIN', 't5xxl:PIN', 'vae:PIN']);
    assert.equal(r.estimatedMb, null);
    const out = join(root, 'out-01');
    const res = await renderOpenGenImage(request(), { doctor: availableDoctor, outDir: out, fluxReadiness: () => fluxLocalReadiness({ env: fluxEnv(), manifest: SEED_MEDIA_WEIGHTS_MANIFEST }) });
    assert.equal(res.status, 'BLOCKED');
    assert.match(res.reason, /^RENDER_EXECUTION_DEFERRED: flux-local sd\.cpp lane not ready — FLUX component set not cleared: diffusion=PIN, clip_l=PIN, t5xxl=PIN, vae=PIN/);
    assert.deepEqual(res.missingConfig, ['flux1-schnell:PIN', 'flux1-clip-l:PIN', 'flux1-t5xxl:PIN', 'flux1-schnell-vae:PIN']);
    assert.equal(calls().length, 0, 'the binary is never spawned for an unpinned set');
    assert.ok(!existsSync(out) || readdirSync(out).length === 0, 'no image fabricated');
    ok('FSL-01', 'seed manifest names all four FLUX components PENDING_PIN; the lane blocks per component and never spawns');
  }

  const manifest = await pinnedManifest();
  const readyProbe = (extra: Record<string, string> = {}) => () => fluxLocalReadiness({ env: fluxEnv(extra), manifest });
  hermeticAdmission();

  // FSL-02 pinned set → real adapter + real executor → exact FLUX argv, verified PNG
  {
    const r = await readyProbe()();
    assert.equal(r.ready, true, r.reason);
    assert.ok(r.components.every((c) => c.stage === 'ALLOWED' && c.sha256 && c.bytes));
    assert.equal(r.estimatedMb, estimateFluxRamMb(r.components.map((c) => c.bytes!)));
    const out = join(root, 'out-02');
    const res = await renderOpenGenImage(request(), { doctor: availableDoctor, outDir: out, fluxReadiness: readyProbe() });
    assert.equal(res.status, 'COMPLETED', res.reason);
    assert.equal(res.lane, 'LOCAL_SDCPP');
    assert.equal(res.artifact?.filename, 'flux-proof.png');
    assert.deepEqual(pngSize(join(out, 'flux-proof.png')), { width: 512, height: 512 });
    const argv = calls().at(-1)!;
    const val = (f: string) => argv[argv.indexOf(f) + 1];
    assert.equal(val('--diffusion-model'), files.diffusion);
    assert.equal(val('--clip_l'), files.clip_l);
    assert.equal(val('--t5xxl'), files.t5xxl);
    assert.equal(val('--vae'), files.vae);
    assert.equal(val('--cfg-scale'), '1.0');
    assert.equal(val('--sampling-method'), 'euler');
    assert.equal(val('--steps'), '4');
    assert.equal(val('--seed'), '424242');
    assert.equal(val('-W'), '512'); assert.equal(val('-H'), '512');
    assert.equal(val('-p'), request().prompt, 'the prompt is ONE argv element — shell metacharacters are inert');
    assert.ok(!argv.includes('-m') && !argv.includes('-M'), 'FLUX is not loaded as a single checkpoint');
    assert.ok(!existsSync(val('-o')), 'the intermediate generation file is cleaned up');
    ok('FSL-02', `pinned set → sd.cpp FLUX argv (4 component flags, cfg 1.0, euler, 4 steps, seed) → verified 512x512 PNG; estimate ${r.estimatedMb}MB`);
  }

  // FSL-03 above the cap → /64-snapped generation + real lanczos upscale
  {
    assert.deepEqual(fluxGenerationSize(1280, 720), { width: 1024, height: 576 });
    assert.deepEqual(fluxGenerationSize(700, 700), { width: 640, height: 640 });
    assert.deepEqual(fluxGenerationSize(4000, 100), { width: 1024, height: 256 });
    if (!resolveFfmpeg()) skip('FSL-03', 'ffmpeg not installed — the lanczos upscale path was not exercised');
    else {
      const out = join(root, 'out-03');
      const res = await renderOpenGenImage(request({ width: 1280, height: 720, outputName: 'flux-wide.png' }), { doctor: availableDoctor, outDir: out, fluxReadiness: readyProbe() });
      assert.equal(res.status, 'COMPLETED', res.reason);
      const argv = calls().at(-1)!;
      assert.equal(argv[argv.indexOf('-W') + 1], '1024');
      assert.equal(argv[argv.indexOf('-H') + 1], '576');
      assert.deepEqual(pngSize(join(out, 'flux-wide.png')), { width: 1280, height: 720 }, 'delivered at the requested size by the real ffmpeg lanczos step');
      ok('FSL-03', 'a 1280x720 request generates at 1024x576 and is lanczos-upscaled to 1280x720 by the real ffmpeg');
    }
  }

  // FSL-04 refusals before any spawn
  {
    const before = calls().length;
    const t5 = readFileSync(files.t5xxl);
    appendFileSync(files.t5xxl, 'tampered');
    const tampered = await readyProbe()();
    writeFileSync(files.t5xxl, t5);
    assert.equal(tampered.ready, false);
    assert.equal(tampered.components.find((c) => c.role === 't5xxl')!.stage, 'HASH');
    const swapped = await readyProbe({ SOLOMON_FLUX_CLIP_L: files.t5xxl })();
    assert.equal(swapped.components.find((c) => c.role === 'clip_l')!.stage, 'ROLE_MISMATCH');
    const missing = await readyProbe({ SOLOMON_FLUX_VAE: join(weightsDir, 'nope.safetensors') })();
    assert.equal(missing.components.find((c) => c.role === 'vae')!.stage, 'MISSING_FILE');
    const noBin = await fluxLocalReadiness({ env: { ...fluxEnv(), SOLOMON_SDCPP_BIN: join(root, 'no-such-sd') }, manifest });
    assert.equal(noBin.sdcpp === null || !existsSync(noBin.sdcpp), true);
    assert.equal(noBin.ready, false);
    for (const probe of [readyProbe({ SOLOMON_FLUX_CLIP_L: files.t5xxl }), readyProbe({ SOLOMON_FLUX_VAE: join(weightsDir, 'nope.safetensors') })]) {
      const res = await renderOpenGenImage(request(), { doctor: availableDoctor, outDir: join(root, 'out-04'), fluxReadiness: probe });
      assert.equal(res.status, 'BLOCKED');
      assert.match(res.reason, /RENDER_EXECUTION_DEFERRED/);
    }
    assert.equal(calls().length, before, 'no refusal spawned the binary');
    ok('FSL-04', 'tampered bytes (HASH), a file pinned for another role (ROLE_MISMATCH), a missing component and a missing binary all refuse unspawned');
  }

  // FSL-05 the spawn is inside an admitted sd-raster lease; an unfittable budget is CONFIG_HOLD, unspawned
  {
    process.env.FAKE_SD_SLEEP_MS = '600';
    const seen: Array<{ kind: string; owner: string; estimatedMb: number }> = [];
    const poll = setInterval(() => { for (const a of heavyJobAdmissionState().admitted) seen.push(a); }, 25);
    const r = await readyProbe()();
    const res = await renderOpenGenImage(request({ outputName: 'flux-admitted.png' }), { doctor: availableDoctor, outDir: join(root, 'out-05'), fluxReadiness: readyProbe() });
    clearInterval(poll);
    delete process.env.FAKE_SD_SLEEP_MS;
    assert.equal(res.status, 'COMPLETED', res.reason);
    assert.ok(seen.some((a) => a.kind === 'sd-raster' && a.owner === 'flux-sdcpp-lane' && a.estimatedMb === r.estimatedMb), `admitted lease observed while sd ran: ${JSON.stringify(seen.slice(0, 3))}`);
    assert.equal(heavyJobAdmissionState().admitted.length, 0, 'the lease is released after the run');
    const before = calls().length;
    __setHeavyJobAdmissionDepsForTests({ pressureDeferred: () => false, budget: () => ({ totalMb: 2048, osFloorMb: 1024, electronMb: 900 }), residentModels: () => ({ pinnedMb: 0, evictableMb: 0 }) });
    const held = await renderOpenGenImage(request({ outputName: 'flux-held.png' }), { doctor: availableDoctor, outDir: join(root, 'out-05b'), fluxReadiness: readyProbe() });
    hermeticAdmission();
    assert.equal(held.status, 'CONFIG_HOLD', `the refusal is reported as CONFIG_HOLD, not a failure: ${held.status} ${held.reason}`);
    assert.match(held.reason, /^RENDER_EXECUTION_DEFERRED: heavy admission refused the FLUX job \(CONFIG_HOLD\)/);
    assert.ok(!/RENDER_FAILED/.test(held.reason), 'a deferral never reads as a failed render');
    assert.ok(held.missingConfig?.some((m) => m.startsWith('heavy-admission-budget:sd-raster:')), `missingConfig names the budget: ${held.missingConfig}`);
    assert.equal(calls().length, before, 'a CONFIG_HOLD job is never spawned');
    ok('FSL-05', `sd ran inside an admitted sd-raster lease (owner flux-sdcpp-lane, ${r.estimatedMb}MB); an unfittable budget → status CONFIG_HOLD (RENDER_EXECUTION_DEFERRED, missingConfig names the budget) without spawning`);
  }

  // FSL-06 the honest 8GB arithmetic (approximate published file sizes)
  {
    const q4Set = [6.8e9 /* flux1-schnell Q4_K_S gguf */, 2.9e9 /* t5xxl Q4_K_M gguf */, 246e6 /* clip_l */, 335e6 /* ae */];
    const plan = planHeavyJobBudget({ profile: EIGHT_GB_M3_PROFILE, pinnedModelMb: 0, evictableModelMb: 0, admitted: [], request: { kind: 'sd-raster', estimatedMb: estimateFluxRamMb(q4Set) } });
    assert.equal(plan.decision, 'CONFIG_HOLD', 'FLUX.1-schnell Q4 + T5-XXL Q4 cannot fit the 8GB M3 profile');
    const small = planHeavyJobBudget({ profile: EIGHT_GB_M3_PROFILE, pinnedModelMb: 0, evictableModelMb: 0, admitted: [], request: { kind: 'sd-raster', estimatedMb: estimateFluxRamMb([3e9]) } });
    assert.equal(small.decision, 'ADMIT', 'a ~3GB component set would be admitted — the refusal is arithmetic, not a blanket ban');
    ok('FSL-06', `8GB M3: FLUX.1 Q4 set ≈ ${estimateFluxRamMb(q4Set)}MB → CONFIG_HOLD (honest); a ~3GB set → ADMIT`);
  }

  // FSL-07 Titan generative_image end-to-end through the real lane (env-configured), and the seed fallback
  {
    const manifestFile = join(root, 'operator-manifest.json');
    writeFileSync(manifestFile, JSON.stringify(manifest));
    Object.assign(process.env, { SOLOMON_SDCPP_BIN: fakeSd, SOLOMON_FLUX_WEIGHTS: files.diffusion, SOLOMON_MEDIA_WEIGHTS_MANIFEST: manifestFile });
    __resetPinnedWeightDigestCache();
    await settleStamps();
    const produced = await produceTitanMediaArtifact({ mediaKind: 'generative_image', scene: { logline: 'a lighthouse at dusk' }, width: 512, height: 512 });
    assert.equal(produced.productionStatus, 'PRODUCED', produced.failureReason);
    const firstRender = pinnedWeightHashStats().streamed;
    assert.equal(firstRender, 4, `four files, four streamed hashes — the diffusion file Titan's gate hashed is not hashed again by the lane (${firstRender})`);
    const again = await produceTitanMediaArtifact({ mediaKind: 'generative_image', scene: { logline: 'a lighthouse at dawn' }, width: 512, height: 512 });
    assert.equal(again.productionStatus, 'PRODUCED', again.failureReason);
    assert.equal(pinnedWeightHashStats().streamed, firstRender, 'a second render re-reads no weight bytes');
    assert.equal(produced.provenance?.generative, true);
    assert.equal(produced.provenance?.engine, 'open-gen:flux-local');
    assert.match(produced.artifact!.renderEngine, /^flux-local \(LOCAL_SDCPP; weight flux1-schnell sha256 [a-f0-9]{12}/);
    assert.deepEqual(pngSize(produced.artifact!.artifactPath), { width: 512, height: 512 });
    delete process.env.SOLOMON_MEDIA_WEIGHTS_MANIFEST; // seed only → every component PENDING_PIN
    const fallback = await produceTitanMediaArtifact({ mediaKind: 'generative_image', scene: { logline: 'a lighthouse at dusk' }, width: 256, height: 256 });
    assert.equal(fallback.productionStatus, 'PRODUCED');
    assert.equal(fallback.provenance?.generative, false, 'unpinned → the procedural image, labelled as not generative');
    assert.match(fallback.provenance!.weightGate, /PENDING_PIN|PIN/);
    ok('FSL-07', 'Titan generative_image → flux-local sd.cpp lane (generative:true, pinned weight named; 4 hashes on the first render, 0 on the second) and, unpinned, the labelled procedural fallback');
  }

  // FSL-08 hash cost: nothing read without a binary; cached across renders; changed bytes always re-hashed
  {
    __resetPinnedWeightDigestCache();
    const noBinEnv = { ...fluxEnv(), SOLOMON_SDCPP_BIN: join(root, 'no-such-sd') };
    const noBin = await fluxLocalReadiness({ env: noBinEnv, manifest });
    assert.equal(noBin.ready, false);
    assert.match(noBin.reason, /sd\.cpp binary not found/);
    assert.deepEqual(noBin.components.map((c) => c.stage), ['HASH_NOT_SPENT', 'HASH_NOT_SPENT', 'HASH_NOT_SPENT', 'HASH_NOT_SPENT']);
    assert.ok(noBin.components.every((c) => !c.allowed && c.sha256 === null), 'an unhashed component is never reported verified');
    const unpinnedNoBin = await fluxLocalReadiness({ env: noBinEnv, manifest: SEED_MEDIA_WEIGHTS_MANIFEST });
    assert.deepEqual(unpinnedNoBin.components.map((c) => c.stage), ['PIN', 'PIN', 'PIN', 'PIN'], 'the cheap checks are still reported without a binary');
    assert.equal(pinnedWeightHashStats().streamed, 0, 'no binary → not one weight byte read');
    const blocked = await renderOpenGenImage(request(), { doctor: availableDoctor, outDir: join(root, 'out-08'), fluxReadiness: () => fluxLocalReadiness({ env: noBinEnv, manifest }) });
    assert.equal(blocked.status, 'BLOCKED');
    assert.deepEqual(blocked.missingConfig, ['SOLOMON_SDCPP_BIN'], 'a pinned-but-unread file is not reported as missing config');
    await settleStamps();
    const first = await readyProbe()();
    assert.equal(first.ready, true, first.reason);
    assert.equal(pinnedWeightHashStats().streamed, 4, 'first readiness hashes the four files');
    const second = await readyProbe()();
    assert.equal(second.ready, true);
    assert.equal(pinnedWeightHashStats().streamed, 4, 'a repeated readiness re-reads nothing');
    assert.deepEqual(second.components.map((c) => c.sha256), first.components.map((c) => c.sha256));
    const original = readFileSync(files.t5xxl);
    const tampered = Buffer.from(original); tampered[tampered.length - 1] ^= 0x01; // same size, one bit flipped
    writeFileSync(files.t5xxl, tampered);
    const afterTamper = await readyProbe()();
    assert.equal(afterTamper.components.find((c) => c.role === 't5xxl')!.stage, 'HASH', 'a same-size in-place edit is caught (the cached digest is not reused)');
    writeFileSync(files.t5xxl, original);
    const restored = await readyProbe()();
    assert.equal(restored.ready, true);
    assert.equal(pinnedWeightHashStats().streamed, 6, 'the tampered and the restored file were each re-hashed');
    // racy rule: the restored file changed within the timestamp window, so its digest was NOT cached yet
    await readyProbe()();
    assert.equal(pinnedWeightHashStats().streamed, 7, 'a file changed within the racy window is re-hashed, never trusted from cache');
    ok('FSL-08', 'no binary → 0 bytes read (cheap PIN checks still reported, nothing claimed verified); repeat readiness → 0 re-reads; a same-size bit flip and its restore are each re-hashed; a freshly changed file is not cached (racy-stamp rule)');
  }

  // FSL-09 a failed sd.cpp run or upscale leaves no partial file in the served outDir
  {
    hermeticAdmission();
    const listing = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : []);
    // (a) sd.cpp writes part of the PNG, then dies
    const outA = join(root, 'out-09a');
    mkdirSync(outA, { recursive: true });
    writeFileSync(join(outA, 'earlier-evidence.png'), 'unrelated evidence already in the served dir');
    process.env.FAKE_SD_CRASH_AFTER_PARTIAL = '1';
    let crashed;
    try {
      crashed = await renderOpenGenImage(request({ outputName: 'flux-crash.png' }), { doctor: availableDoctor, outDir: outA, fluxReadiness: readyProbe() });
    } finally { delete process.env.FAKE_SD_CRASH_AFTER_PARTIAL; }
    assert.equal(crashed.status, 'BLOCKED');
    assert.match(crashed.reason, /^RENDER_FAILED: /, `a crashed sd.cpp is a failed render: ${crashed.reason}`);
    const argv = calls().at(-1)!;
    const partial = argv[argv.indexOf('-o') + 1];
    assert.ok(partial.startsWith(join(outA, 'flux-work')), 'the fake wrote its partial PNG into the lane\'s work dir');
    assert.ok(!existsSync(partial), `the partial generation ${partial} was removed`);
    assert.deepEqual(listing(outA), ['earlier-evidence.png'], 'nothing of the failed run is left in the served dir (no flux-work/, no delivered file); unrelated files untouched');
    // (b) sd.cpp succeeds, the lanczos upscale writes part of the delivered file and fails
    const outB = join(root, 'out-09b');
    const ready = await readyProbe()();
    const failingUpscale = async (a: { output: string }) => { writeFileSync(a.output, 'partial upscale'); throw new Error('ffmpeg: simulated failure mid-write'); };
    const upscaled = await renderOpenGenImage(request({ width: 1280, height: 720, outputName: 'flux-upscale-fail.png' }), {
      doctor: availableDoctor, outDir: outB, fluxReadiness: async () => ready,
      fluxExecutor: createFluxSdcppExecutor({ readiness: { ...ready, ffmpeg: ready.ffmpeg ?? '/usr/bin/false' }, runLanczos: failingUpscale }),
    });
    assert.match(upscaled.reason, /^RENDER_FAILED: .*simulated failure mid-write/);
    assert.deepEqual(listing(outB), [], 'neither the generation nor the partial delivered file is left behind');
    // (c) and a successful render still leaves exactly the delivered file (no flux-work/ residue)
    const outC = join(root, 'out-09c');
    const good = await renderOpenGenImage(request({ outputName: 'flux-ok.png' }), { doctor: availableDoctor, outDir: outC, fluxReadiness: readyProbe() });
    assert.equal(good.status, 'COMPLETED', good.reason);
    assert.deepEqual(listing(outC), ['flux-ok.png'], 'a successful render leaves only the delivered PNG');
    ok('FSL-09', 'sd.cpp crashing after a partial write and an upscale failing mid-write both end RENDER_FAILED with no partial file and no flux-work/ left in the served dir; success leaves only the delivered PNG');
  }

  __resetHeavyJobAdmission();
  rmSync(root, { recursive: true, force: true });
  const expected = 9 - skipped;
  console.log(`FLUX_SDCPP_LANE_PASS ${passed}/${expected}${skipped ? ` (${skipped} SKIP)` : ''}`);
  if (passed !== expected) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

#!/usr/bin/env tsx
// Governance proof for the Open-Gen local image render lane.
// Deterministic and offline: doctor + executor are injected. Proves the local
// governed contract, determinism, the CLOUD=CONFIG_HOLD provider boundary,
// fail-closed behavior, and independent artifact verification — never a fake image.

import { getAdapterCapability } from '../../server/src/runtime/adapter-capability-registry.js';
import {
  validateOpenGenRequest,
  computeInputHash,
  openGenDoctor,
  renderOpenGenImage,
  classifyModelLane,
  OPEN_GEN_ADAPTER_ID,
  OPEN_GEN_CONTRACT_SCHEMA_VERSION,
  type OpenGenRenderRequest,
  type OpenGenDoctorReport,
} from '../../server/src/runtime/open-gen/open-gen-adapter.js';
import {
  sdcppRasterReadiness,
  createSdcppRasterExecutor,
  type SdcppRasterReadiness,
} from '../../server/src/runtime/open-gen/sdcpp-raster-lane.js';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

const localReq: OpenGenRenderRequest = {
  schemaVersion: OPEN_GEN_CONTRACT_SCHEMA_VERSION,
  model: 'sdxl',
  prompt: 'a gold soccer crest, studio lighting',
  width: 1024,
  height: 1024,
  seed: 42,
  steps: 30,
  outputName: 'crest.png',
  governance: { networkAccess: 'DENIED', providerTokenRequired: false },
};

const availableDoctor = (): OpenGenDoctorReport => ({
  status: 'AVAILABLE', sdcpp: '/stub/sd', wan2gpEndpoint: null,
  contractSchemaVersion: OPEN_GEN_CONTRACT_SCHEMA_VERSION, captureModeNote: 'stub', reason: 'stub', probedAt: '2026-08-22T00:00:00.000Z',
});
const unavailableDoctor = (): OpenGenDoctorReport => ({
  status: 'RENDERER_UNAVAILABLE', sdcpp: null, wan2gpEndpoint: null,
  contractSchemaVersion: OPEN_GEN_CONTRACT_SCHEMA_VERSION, captureModeNote: 'stub', reason: 'no engine', probedAt: '2026-08-22T00:00:00.000Z',
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON OPEN-GEN IMAGE ADAPTER GOVERNANCE PROOF');
  console.log('============================================================\n');

  // OGI-01 — registered governed + audited.
  const cap = getAdapterCapability(OPEN_GEN_ADAPTER_ID);
  check(
    'OGI-01 registered as a governed, confirmation-required, audited adapter',
    !!cap && cap.capabilityClass === 'GOVERNED_CONFIRMATION_REQUIRED' && cap.userConfirmationRequired === true
      && cap.auditRequired === true && cap.solomonMustOwn.includes('governance') && cap.solomonMustOwn.includes('audit authority'),
    cap ? `class=${cap.capabilityClass}` : 'missing registry entry',
  );

  // OGI-02..05 contract.
  check('OGI-02 valid local request passes contract', validateOpenGenRequest(localReq).ok, 'accepted');
  check('OGI-03 unknown field rejected', validateOpenGenRequest({ ...localReq, sneaky: 1 }).ok === false, 'refused');
  const netOpen = validateOpenGenRequest({ ...localReq, governance: { networkAccess: 'ALLOWED', providerTokenRequired: false } });
  check('OGI-04 governance.networkAccess must be DENIED (local lane)', netOpen.ok === false && netOpen.errors.some((e) => e.includes('networkAccess')), 'refused');
  check('OGI-05 missing seed rejected (determinism required)', validateOpenGenRequest({ ...localReq, seed: undefined }).ok === false, 'seed required');

  // OGI-06 deterministic + seed-sensitive hash.
  const h1 = computeInputHash(localReq);
  const h2 = computeInputHash({ ...localReq });
  const h3 = computeInputHash({ ...localReq, seed: 43 });
  check('OGI-06 input hash deterministic + seed-sensitive', h1 === h2 && h1 !== h3, `stable=${h1 === h2}, seedChanges=${h1 !== h3}`);

  // OGI-07 doctor truthful.
  const doc = openGenDoctor();
  check('OGI-07 doctor reports truthful status', ['AVAILABLE', 'CONFIG_HOLD', 'RENDERER_UNAVAILABLE'].includes(doc.status), `status=${doc.status}`);

  // OGI-08 CLOUD model => CONFIG_HOLD provider boundary, never executes / hidden call.
  // flux-local now runs on stable-diffusion.cpp (four pinned FLUX files — tests/flux-sdcpp-lane), not Wan2GP.
  check('OGI-08 model lanes classify correctly', classifyModelLane('sdxl') === 'LOCAL_SDCPP' && classifyModelLane('flux-local') === 'LOCAL_SDCPP' && classifyModelLane('wan') === 'LOCAL_WAN2GP' && classifyModelLane('nano-banana') === 'MUAPI_CLOUD', 'local vs cloud lanes');
  const cloud = await renderOpenGenImage({ ...localReq, model: 'nano-banana' }, { doctor: availableDoctor });
  check(
    'OGI-09 cloud model => CONFIG_HOLD governed provider (not run, not hidden)',
    cloud.status === 'CONFIG_HOLD' && cloud.produced === false && cloud.artifact === null && cloud.lane === 'MUAPI_CLOUD'
      && cloud.reason.startsWith('EXTERNAL_PROVIDER_CONFIG_HOLD') && (cloud.missingConfig ?? []).includes('MUAPI_API_KEY'),
    cloud.reason,
  );

  // OGI-10 invalid contract fails closed.
  const bad = await renderOpenGenImage({ schemaVersion: 'nope' });
  check('OGI-10 invalid contract => BLOCKED, no artifact', bad.status === 'BLOCKED' && bad.produced === false && bad.artifact === null && bad.reason.startsWith('CONTRACT_REJECTED'), bad.reason);

  // OGI-11 renderer unavailable fails closed.
  const unavail = await renderOpenGenImage(localReq, { doctor: unavailableDoctor });
  check('OGI-11 renderer unavailable => BLOCKED', unavail.status === 'BLOCKED' && unavail.artifact === null && unavail.reason.startsWith('RENDERER_UNAVAILABLE'), unavail.reason);

  // OGI-12 available but no executor => deferred, no fake image.
  const deferred = await renderOpenGenImage(localReq, { doctor: availableDoctor });
  check('OGI-12 available but no executor => deferred, never invents an image', deferred.status === 'BLOCKED' && deferred.produced === false && deferred.artifact === null && deferred.reason.startsWith('RENDER_EXECUTION_DEFERRED'), deferred.reason);

  // OGI-13 executor output independently verified (PNG magic + sha256).
  const dir = mkdtempSync(join(tmpdir(), 'og-proof-'));
  const goodExecutor = async (_r: OpenGenRenderRequest, ctx: { inputHash: string; outDir: string }) => {
    const filePath = join(dir, 'crest.png');
    writeFileSync(filePath, Buffer.concat([PNG, Buffer.from(`-${ctx.inputHash}`)]));
    return { filePath, mimeType: 'image/png' };
  };
  const done = await renderOpenGenImage(localReq, { doctor: availableDoctor, executor: goodExecutor });
  const art = done.artifact;
  check(
    'OGI-13 executor output independently verified => COMPLETED',
    done.status === 'COMPLETED' && done.produced === true && !!art && art.sha256.length === 64 && art.byteSize > 0 && art.reference.startsWith('opengen://') && art.verified === true,
    art ? `sha256=${art.sha256.slice(0, 12)}…, bytes=${art.byteSize}` : 'no artifact',
  );

  // OGI-14 non-PNG output rejected.
  const badExecutor = async () => { const fp = join(dir, 'fake.png'); writeFileSync(fp, Buffer.from('not-a-png')); return { filePath: fp, mimeType: 'image/png' }; };
  const badPng = await renderOpenGenImage(localReq, { doctor: availableDoctor, executor: badExecutor });
  check('OGI-14 non-PNG output rejected (magic mismatch)', badPng.status === 'BLOCKED' && badPng.artifact === null && badPng.reason.includes('not a PNG'), badPng.reason);

  // OGI-15 never claims production-final.
  check('OGI-15 never claims production-final / cloud-active', done.qualityReport.productionReady === false && done.qualityReport.truthBoundary.includes('CONFIG_HOLD'), 'quality boundary truthful');

  // ── Built-in local SD1.5 raster lane (sd.cpp low-res generate -> lanczos upscale),
  //    mirroring the sovereign video delivery path. Deterministic + offline: sd.cpp and
  //    the lanczos step are injected, so no real binary/weights are needed to prove wiring.

  // OGI-16 readiness probe is truthful (honest structure, never asserts capability from nothing).
  const readiness = sdcppRasterReadiness();
  check(
    'OGI-16 raster readiness probe is truthful',
    typeof readiness.ready === 'boolean' && typeof readiness.reason === 'string' && readiness.reason.length > 0
      && (readiness.ready ? !!readiness.sdcpp && !!readiness.weights && !!readiness.ffmpeg : true),
    `ready=${readiness.ready}, reason=${readiness.reason}`,
  );

  const notReady: SdcppRasterReadiness = { ready: false, sdcpp: null, weights: null, ffmpeg: null, reason: 'SD1.5 weights not found (set SOLOMON_SD15_WEIGHTS).' };
  const readyStub: SdcppRasterReadiness = { ready: true, sdcpp: '/stub/sd', weights: '/stub/sd15.safetensors', ffmpeg: '/stub/ffmpeg', reason: 'stub ready' };

  // OGI-17 with weights absent, the SDCPP lane DISPATCHES and degrades to an honest DEFERRED
  //        (not the old unconditional "not wired", and never a fabricated image).
  const degraded = await renderOpenGenImage(localReq, { doctor: availableDoctor, rasterReadiness: () => notReady });
  check(
    'OGI-17 weights absent => dispatches to sd.cpp lane, honest DEFERRED (no fake image)',
    degraded.status === 'BLOCKED' && degraded.produced === false && degraded.artifact === null
      && degraded.reason.startsWith('RENDER_EXECUTION_DEFERRED') && degraded.reason.includes('raster lane not ready')
      && degraded.reason.includes('SD1.5 weights'),
    degraded.reason,
  );

  // OGI-18 the built-in executor really runs sd.cpp low-res generate -> lanczos upscale and
  //        the delivered artifact is independently verified => COMPLETED (weights present).
  const laneDir = mkdtempSync(join(tmpdir(), 'og-raster-'));
  let sdcppLowres = 0;
  let lanczosTarget = '';
  const rasterExecutor = createSdcppRasterExecutor({
    readiness: readyStub,
    runSdcpp: async ({ lowres, output }) => { sdcppLowres = lowres; writeFileSync(output, Buffer.concat([PNG, Buffer.from('lowres')])); },
    runLanczos: async ({ input, output, width, height }) => {
      lanczosTarget = `${width}x${height}`;
      if (!existsSync(input)) throw new Error('LANCZOS_INPUT_MISSING');
      writeFileSync(output, Buffer.concat([PNG, Buffer.from(`upscaled-${width}x${height}`)]));
    },
  });
  const rastered = await renderOpenGenImage(localReq, { doctor: availableDoctor, rasterReadiness: () => readyStub, rasterExecutor, outDir: laneDir });
  check(
    'OGI-18 sd.cpp generate -> lanczos upscale delivered + independently verified => COMPLETED',
    rastered.status === 'COMPLETED' && rastered.produced === true && !!rastered.artifact
      && rastered.artifact.verified === true && rastered.artifact.sha256.length === 64
      && sdcppLowres > 0 && sdcppLowres <= Math.min(localReq.width, localReq.height)
      && lanczosTarget === `${localReq.width}x${localReq.height}`,
    rastered.artifact ? `lowres=${sdcppLowres}, upscaledTo=${lanczosTarget}, sha=${rastered.artifact.sha256.slice(0, 12)}…` : rastered.reason,
  );

  // OGI-19 the executor guard never fabricates output when invoked while not ready — it throws.
  let guardThrew = false;
  try {
    await createSdcppRasterExecutor({ readiness: notReady })(localReq, { inputHash: 'x', outDir: laneDir, lane: 'LOCAL_SDCPP' });
  } catch (error) {
    guardThrew = error instanceof Error && error.message.startsWith('SDCPP_RASTER_NOT_READY');
  }
  check('OGI-19 executor guard throws (never fakes) when invoked while not ready', guardThrew, 'guarded');

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  OPEN-GEN IMAGE ADAPTER: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

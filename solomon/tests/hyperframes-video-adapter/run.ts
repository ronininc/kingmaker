#!/usr/bin/env tsx
// Governance proof for the HyperFrames deterministic video render lane.
// Deterministic and offline: the doctor + executor are injected, so no real
// Chromium/ffmpeg render is required. Proves the governed contract, determinism,
// fail-closed behavior, and independent artifact verification — never a fake MP4.

import {
  getAdapterCapability,
} from '../../server/src/runtime/adapter-capability-registry.js';
import {
  validateHyperframesRequest,
  computeInputHash,
  hyperframesDoctor,
  renderHyperframesVideo,
  HYPERFRAMES_ADAPTER_ID,
  HYPERFRAMES_CONTRACT_SCHEMA_VERSION,
  type HyperframesRenderRequest,
  type HyperframesDoctorReport,
} from '../../server/src/runtime/hyperframes/hyperframes-adapter.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

const validReq: HyperframesRenderRequest = {
  schemaVersion: HYPERFRAMES_CONTRACT_SCHEMA_VERSION,
  compositionHtml: '<div class="scene">hello</div>',
  width: 1080,
  height: 1920,
  fps: 30,
  frames: 90,
  governance: { networkAccess: 'DENIED', providerTokenRequired: false },
  assets: [{ name: 'logo.png', reference: 'assets/logo.png' }],
};

const availableDoctor = (): HyperframesDoctorReport => ({
  status: 'AVAILABLE',
  chromium: '/stub/chromium',
  ffmpeg: '/stub/ffmpeg',
  contractSchemaVersion: HYPERFRAMES_CONTRACT_SCHEMA_VERSION,
  captureModeNote: 'stub',
  reason: 'stub available',
  probedAt: '2026-08-22T00:00:00.000Z',
});
const unavailableDoctor = (): HyperframesDoctorReport => ({
  status: 'RENDERER_UNAVAILABLE',
  chromium: null,
  ffmpeg: null,
  contractSchemaVersion: HYPERFRAMES_CONTRACT_SCHEMA_VERSION,
  captureModeNote: 'stub',
  reason: 'no binaries',
  probedAt: '2026-08-22T00:00:00.000Z',
});

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON HYPERFRAMES VIDEO ADAPTER GOVERNANCE PROOF');
  console.log('============================================================\n');

  // HF-01 — registered in the adapter capability registry, governed + audited.
  const cap = getAdapterCapability(HYPERFRAMES_ADAPTER_ID);
  check(
    'HF-01 registered as a governed, confirmation-required, audited adapter',
    !!cap
      && cap.capabilityClass === 'GOVERNED_CONFIRMATION_REQUIRED'
      && cap.userConfirmationRequired === true
      && cap.auditRequired === true
      && cap.solomonMustOwn.includes('governance')
      && cap.solomonMustOwn.includes('audit authority'),
    cap ? `class=${cap.capabilityClass}, confirm=${cap.userConfirmationRequired}, audit=${cap.auditRequired}` : 'missing registry entry',
  );

  // HF-02 — valid request passes the contract.
  check('HF-02 valid request passes contract validation', validateHyperframesRequest(validReq).ok, 'well-formed request accepted');

  // HF-03 — unknown field rejected (fail closed).
  check(
    'HF-03 unknown top-level field rejected',
    validateHyperframesRequest({ ...validReq, sneaky: true }).ok === false,
    'unknown field is refused',
  );

  // HF-04 — network posture forced closed.
  const netOpen = validateHyperframesRequest({ ...validReq, governance: { networkAccess: 'ALLOWED', providerTokenRequired: false } });
  check(
    'HF-04 governance.networkAccess must be DENIED',
    netOpen.ok === false && netOpen.errors.some((e) => e.includes('networkAccess')),
    'non-DENIED network posture is refused',
  );

  // HF-05 — unsafe asset references rejected.
  const traversal = validateHyperframesRequest({ ...validReq, assets: [{ name: 'x.png', reference: '../secret' }] });
  const remote = validateHyperframesRequest({ ...validReq, assets: [{ name: 'x.png', reference: 'https://evil.example/x.png' }] });
  check(
    'HF-05 unsafe asset references (traversal / remote) rejected',
    traversal.ok === false && remote.ok === false,
    'no path traversal or remote schemes',
  );

  // HF-06 — deterministic input hash.
  const h1 = computeInputHash(validReq);
  const h2 = computeInputHash({ ...validReq });
  const h3 = computeInputHash({ ...validReq, frames: 120 });
  check('HF-06 input hash is deterministic and spec-sensitive', h1 === h2 && h1 !== h3, `stable=${h1 === h2}, changesWithSpec=${h1 !== h3}`);

  // HF-07 — real doctor reports a truthful status and never claims capture from config.
  const doc = hyperframesDoctor();
  check(
    'HF-07 doctor reports truthful status (capture proven only by render)',
    ['AVAILABLE', 'CONFIG_HOLD', 'RENDERER_UNAVAILABLE', 'FAILED_VALIDATION'].includes(doc.status)
      && doc.captureModeNote.toLowerCase().includes('proven by a real render'),
    `status=${doc.status}`,
  );

  // HF-08 — invalid contract fails closed.
  const r8 = await renderHyperframesVideo({ schemaVersion: 'wrong' });
  check(
    'HF-08 invalid contract => BLOCKED, no artifact',
    r8.status === 'BLOCKED' && r8.produced === false && r8.artifact === null && r8.reason.startsWith('CONTRACT_REJECTED'),
    r8.reason,
  );

  // HF-09 — renderer unavailable fails closed.
  const r9 = await renderHyperframesVideo(validReq, { doctor: unavailableDoctor });
  check(
    'HF-09 renderer unavailable => BLOCKED, no artifact',
    r9.status === 'BLOCKED' && r9.produced === false && r9.artifact === null && r9.reason.startsWith('RENDERER_UNAVAILABLE'),
    r9.reason,
  );

  // HF-10 — available but no executor => deferred, never a fake artifact.
  const r10 = await renderHyperframesVideo(validReq, { doctor: availableDoctor });
  check(
    'HF-10 available but no executor => deferred, never invents an MP4',
    r10.status === 'BLOCKED' && r10.produced === false && r10.artifact === null && r10.reason.startsWith('RENDER_EXECUTION_DEFERRED'),
    r10.reason,
  );

  // HF-11 — with an executor, the produced file is INDEPENDENTLY verified.
  const dir = mkdtempSync(join(tmpdir(), 'hf-proof-'));
  const goodExecutor = async (_req: HyperframesRenderRequest, ctx: { inputHash: string; outDir: string }) => {
    const filePath = join(dir, 'out.mp4');
    writeFileSync(filePath, Buffer.from(`\x00\x00\x00\x18ftypmp42-${ctx.inputHash}`));
    return { filePath, mimeType: 'video/mp4' };
  };
  const r11 = await renderHyperframesVideo(validReq, { doctor: availableDoctor, executor: goodExecutor });
  const goodArtifact = r11.artifact;
  const verifiedHashOk = !!goodArtifact
    && goodArtifact.sha256.length === 64
    && goodArtifact.byteSize > 0
    && goodArtifact.reference.startsWith('hyperframes://')
    && goodArtifact.verified === true;
  check(
    'HF-11 executor output is independently verified => COMPLETED',
    r11.status === 'COMPLETED' && r11.produced === true && verifiedHashOk,
    goodArtifact ? `sha256=${goodArtifact.sha256.slice(0, 12)}…, bytes=${goodArtifact.byteSize}` : 'no artifact',
  );

  // HF-12 — a lying executor (file that does not exist) is caught by verification.
  const lyingExecutor = async () => ({ filePath: join(dir, 'does-not-exist.mp4'), mimeType: 'video/mp4' });
  const r12 = await renderHyperframesVideo(validReq, { doctor: availableDoctor, executor: lyingExecutor });
  check(
    'HF-12 unverifiable artifact is rejected (no trust in the executor)',
    r12.status === 'BLOCKED' && r12.produced === false && r12.artifact === null && r12.reason.startsWith('ARTIFACT_MISSING'),
    r12.reason,
  );

  // HF-13 — never claims production-ready / generative capability.
  check(
    'HF-13 never claims production-final or generative capability',
    r11.qualityReport.productionReady === false && r11.qualityReport.truthBoundary.toLowerCase().includes('not a generative'),
    'quality boundary is truthful',
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  HYPERFRAMES VIDEO ADAPTER: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

/**
 * TITAN MEDIA PRODUCTION — the operator-gated /titan/produce-media route produces REAL files or refuses by name.
 *
 * Two renderers, verified INDEPENDENTLY (one being absent never hides the other):
 *   • scene_preview_png — a local Chromium renders the scene card to a PNG;
 *   • cinematic_still_png / video / 3d_model — Blender renders a PNG, an MP4 and a GLB.
 * A renderer that is absent is a SKIP (the truthful refusal is still asserted), never a PASS. When NEITHER ran,
 * the suite exits 2 (SKIP) — nothing real was produced, so nothing is claimed.
 *
 * CONTAINERS: Chromium refuses to run as root without --no-sandbox. On such a host set
 * SOLOMON_TEST_CHROMIUM_NO_SANDBOX=1 (opt-in, test-only): the test wraps the installed Playwright Chromium in a
 * --no-sandbox launcher inside its own temp dir and points SOLOMON_EVIDENCE_SCREENSHOT_BROWSER at it. The
 * production capture path itself is unchanged (it never disables the sandbox).
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import express from '../../server/node_modules/express/index.js';
import { missionRuntimeEventsRouter } from '../../server/src/routes/mission-runtime-events.js';
import { resolveEvidenceScreenshotBrowserPath } from '../../server/src/runtime/evidence-screenshot-capture.js';
import { titanOpenSourceCapabilityReport, TITAN_UNSUPPORTED_MEDIA_KINDS } from '../../server/src/runtime/titan-media-production.js';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';

// Point the runtime at a throwaway data root so a real render never lands in
// the operator's evidence store. Safe to set after import: the artifact
// directories are resolved per call, not captured at module load.
process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'titan-media-test-'));
initDb();

// Opt-in container launcher (see header). Only when no browser is configured explicitly.
let containerLauncher: string | null = null;
if (process.env.SOLOMON_TEST_CHROMIUM_NO_SANDBOX === '1' && !process.env.SOLOMON_EVIDENCE_SCREENSHOT_BROWSER) {
  const dir = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
  const chrome = existsSync(dir) ? readdirSync(dir).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()
    .map((d) => join(dir, d, 'chrome-linux', 'chrome')).find((c) => existsSync(c)) : undefined;
  if (chrome) {
    containerLauncher = join(process.env.SOLOMON_DATA_DIR, 'chromium-no-sandbox.sh');
    writeFileSync(containerLauncher, `#!/bin/sh\nexec ${JSON.stringify(chrome)} --no-sandbox "$@"\n`);
    chmodSync(containerLauncher, 0o755);
    process.env.SOLOMON_EVIDENCE_SCREENSHOT_BROWSER = containerLauncher;
  }
}
createTenant('primary', 'Titan Media Test Tenant');

const app = express();
app.use('/api/mission-runtime-events', missionRuntimeEventsRouter);
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as any).port}`;

async function post(path: string, body: any) {
  const res = await fetch(`${base}/api/mission-runtime-events${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-tenant-id': 'primary' }, body: JSON.stringify({ tenantId: 'primary', ...body }) });
  return { status: res.status, body: (await res.json()) as any };
}

async function main() {
  // Production is operator-gated like every other side-effecting mission route.
  const denied = await post('/titan/produce-media', { mediaKind: 'scene_preview_png' });
  assert.equal(denied.status, 400, 'media production must require operator confirmation');
  assert.equal(denied.body.error, 'OPERATOR_CONFIRMATION_REQUIRED');

  // A media kind Titan cannot synthesize must be REFUSED BY NAME with no
  // artifact. This is the anti-mock assertion: the failure mode being guarded
  // against is a placeholder frame returned as though it were produced.
  for (const kind of Object.keys(TITAN_UNSUPPORTED_MEDIA_KINDS)) {
    const refused = await post('/titan/produce-media', { mediaKind: kind, operatorConfirmed: true });
    assert.equal(refused.status, 200, `${kind} should answer, not error`);
    assert.equal(refused.body.data.productionStatus, 'UNSUPPORTED_MEDIA_KIND', `${kind} must be refused`);
    assert.equal(refused.body.data.artifact, null, `${kind} must not return an artifact`);
    assert.equal(refused.body.data.artifactProduced, false, `${kind} must not claim production`);
    assert.equal(refused.body.data.qualityReport.productionReady, false, `${kind} must not claim quality readiness`);
    assert.ok(String(refused.body.data.failureReason).length > 0, `${kind} must say why it is refused`);
    // The refusal must be recorded as a failure event, never a completion.
    assert.ok(refused.body.data.events.some((e: any) => e.type === 'media_export_failed'), `${kind} must emit media_export_failed`);
    assert.ok(!refused.body.data.events.some((e: any) => e.type === 'media_export_completed'), `${kind} must not emit media_export_completed`);
  }

  const unknown = await post('/titan/produce-media', { mediaKind: 'hologram', operatorConfirmed: true });
  assert.equal(unknown.body.data.productionStatus, 'UNSUPPORTED_MEDIA_KIND');
  assert.equal(unknown.body.data.artifact, null);

  // A producible kind must yield a REAL file on disk.
  const produced = await post('/titan/produce-media', {
    mediaKind: 'scene_preview_png',
    operatorConfirmed: true,
    proofId: 'titan-media-production-test',
    scene: { title: 'Rooftop Parkour Prototype', logline: 'A courier outruns a drone sweep across dusk rooftops.', beats: ['Vault the parapet', 'Slide under the vent bank', 'Catch the crane cable'] },
    // A cold browser can take longer while the exhaustive proof matrix is also
    // exercising local render engines. This is a completion proof, not a
    // latency claim; success still requires verified PNG bytes on disk.
    timeoutMs: 30000,
  });

  const data = produced.body.data;
  const browserPath = resolveEvidenceScreenshotBrowserPath();
  const verdicts: Record<string, string> = {};

  if (!browserPath) {
    // DEGRADE TRUTHFULLY: with no local browser the runtime must say so and
    // return nothing, rather than substituting a fixture to look successful.
    assert.equal(data.productionStatus, 'RENDERER_UNAVAILABLE');
    assert.equal(data.artifact, null);
    assert.equal(data.artifactProduced, false);
    verdicts.scene_preview_png = 'SKIP (no local Chromium — only the truthful RENDERER_UNAVAILABLE refusal was verified; set SOLOMON_EVIDENCE_SCREENSHOT_BROWSER, or SOLOMON_TEST_CHROMIUM_NO_SANDBOX=1 in a root container)';
    console.log(`scene_preview_png: ${verdicts.scene_preview_png}`);
  } else {
    verifyScenePreview(data);
    verdicts.scene_preview_png = `PASS (real PNG via ${containerLauncher ? 'the opt-in --no-sandbox container launcher' : browserPath})`;
    console.log(`scene_preview_png: ${verdicts.scene_preview_png}`);
  }

  // Blender kinds — verified on their own, whether or not a browser exists.
  const blender = titanOpenSourceCapabilityReport().blender;
  if (blender.state === 'AVAILABLE') {
    await verifyBlenderKinds();
    verdicts.blender = 'PASS (cinematic still PNG + revision + bounded interrupt, verified MP4, verified GLB)';
    console.log(`blender: ${verdicts.blender}`);
  } else {
    // The Blender kinds must refuse by name with no artifact — never a placeholder.
    const held = (await post('/titan/produce-media', { mediaKind: '3d_model', operatorConfirmed: true, proofId: 'titan-blender-absent', scene: { objects: [{ kind: 'cube', name: 'x' }] } })).body.data;
    assert.notEqual(held.productionStatus, 'PRODUCED', 'without Blender a 3d_model must not be reported produced');
    assert.equal(held.artifact, null);
    verdicts.blender = `SKIP (Blender ${blender.state} — only the truthful refusal (${held.productionStatus}) was verified)`;
    console.log(`blender: ${verdicts.blender}`);
  }

  const ran = Object.values(verdicts).filter((v) => v.startsWith('PASS')).length;
  if (!ran) {
    console.log(`titan media production: SKIP — no renderer ran on this host, nothing was produced (${Object.entries(verdicts).map(([k, v]) => `${k}: ${v}`).join('; ')})`);
    process.exitCode = 2;
    return;
  }
  console.log(`titan media production test passed (${ran}/2 renderers ran for real — ${Object.entries(verdicts).map(([k, v]) => `${k}: ${v}`).join('; ')})`);
}

function verifyScenePreview(data: any): void {
  assert.equal(data.productionStatus, 'PRODUCED', `expected production, got ${data.productionStatus}: ${data.failureReason ?? ''}`);
  assert.equal(data.artifactProduced, true);
  assert.ok(data.artifact, 'a produced result must carry an artifact');

  // Verify the artifact against the filesystem directly — the whole point is
  // that the reported status corresponds to bytes that actually exist.
  const artifactPath = String(data.artifact.artifactPath);
  assert.ok(existsSync(artifactPath), `artifact must exist on disk at ${artifactPath}`);
  const stats = statSync(artifactPath);
  assert.ok(stats.isFile(), 'artifact must be a regular file');
  assert.ok(stats.size > 0, 'artifact must have non-zero bytes on disk');
  // The reported size must equal the real size — a status field copied from a
  // request instead of measured from the result is the defect being guarded.
  assert.equal(data.artifact.fileSizeBytes, stats.size, 'reported fileSizeBytes must equal actual on-disk size');

  const bytes = readFileSync(artifactPath);
  assert.deepEqual(Array.from(bytes.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'artifact must carry real PNG magic bytes');
  assert.equal(data.artifact.sha256, createHash('sha256').update(bytes).digest('hex'), 'reported sha256 must match the bytes on disk');
  assert.ok(data.artifact.pixelWidth > 0 && data.artifact.pixelHeight > 0, 'artifact must report real pixel dimensions');
  assert.ok(data.artifact.artifactUrl.startsWith('/evidence-screenshots/'), 'artifact must be reachable through existing evidence plumbing');
  assert.ok(data.artifact.artifactUrl.includes(basename(artifactPath)), 'artifact url must point at the produced file');

  // A real render is still only a preview frame.
  assert.ok(String(data.truthBoundary).length > 0, 'a produced still must carry its truth boundary');
  assert.equal(data.qualityReport.tier, 'PROCEDURAL_PREVIEW');
  assert.equal(data.qualityReport.productionReady, false, 'verified rendering must not be confused with flagship art readiness');
  assert.ok(data.events.some((e: any) => e.type === 'media_export_completed'), 'production must emit media_export_completed');
}

async function verifyBlenderKinds(): Promise<void> {
  {
    const noir = (await post('/titan/produce-media', {
      mediaKind: 'cinematic_still_png', operatorConfirmed: true, proofId: 'titan-noir-detective-rain', width: 960, height: 540,
      scene: { preset: 'noir_detective_rain', title: 'The Last Clue', logline: 'A detective studies the storm above a rain-polished crime scene.', revision: 'base' },
    })).body.data;
    assert.equal(noir.productionStatus, 'PRODUCED', `Blender cinematic still failed: ${noir.failureReason ?? ''}`);
    assert.equal(noir.artifact.format, 'png');
    assert.equal(noir.artifact.networkUsed, false);
    assert.ok(noir.artifact.objectCount >= 100, 'rainy detective scene must be a substantive procedural scene, not a placeholder cube');
    assert.equal(noir.qualityReport.productionReady, false, 'procedural detective render must not be mislabeled AAA');

    const revisedNoir = (await post('/titan/produce-media', {
      mediaKind: 'cinematic_still_png', operatorConfirmed: true, proofId: 'titan-noir-detective-rain-revised', width: 960, height: 540,
      scene: { preset: 'noir_detective_rain', title: 'The Last Clue', logline: 'A detective studies the storm above a rain-polished crime scene.', revision: 'close amber lower' },
    })).body.data;
    assert.equal(revisedNoir.productionStatus, 'PRODUCED', `Blender revised still failed: ${revisedNoir.failureReason ?? ''}`);
    assert.notEqual(revisedNoir.artifact.sha256, noir.artifact.sha256, 'voice-style targeted revision must change the rendered bytes');
    assert.equal(revisedNoir.artifact.objectCount, noir.artifact.objectCount, 'camera/light revision must preserve scene contents');

    const interruptedNoir = (await post('/titan/produce-media', {
      mediaKind: 'cinematic_still_png', operatorConfirmed: true, proofId: 'titan-noir-interrupted', width: 1920, height: 1080, timeoutMs: 1,
      scene: { preset: 'noir_detective_rain', revision: 'base' },
    })).body.data;
    assert.equal(interruptedNoir.productionStatus, 'FAILED', 'bounded timeout must interrupt an over-budget render');
    assert.equal(interruptedNoir.artifact, null, 'interrupted render must not return a partial artifact');

    const video = (await post('/titan/produce-media', {
      mediaKind: 'video', operatorConfirmed: true, proofId: 'titan-real-video', width: 320, height: 180, frames: 8,
      scene: { beats: ['Enter the evidence room', 'Inspect the spatial sticker', 'Exit through the generated portal'] },
    })).body.data;
    assert.equal(video.productionStatus, 'PRODUCED', `Blender video failed: ${video.failureReason ?? ''}`);
    assert.equal(video.artifact.format, 'mp4');
    assert.equal(video.artifact.networkUsed, false);
    assert.equal(video.qualityReport.productionReady, false);
    assert.ok(video.artifact.frameCount >= 8, 'video must contain verified frames');
    const videoBytes = readFileSync(video.artifact.artifactPath);
    assert.equal(videoBytes.subarray(4, 8).toString('ascii'), 'ftyp', 'video must carry MP4 container magic');

    const model = (await post('/titan/produce-media', {
      mediaKind: '3d_model', operatorConfirmed: true, proofId: 'titan-real-glb', frames: 8,
      scene: { objects: [{ kind: 'cube', name: 'Evidence pedestal' }, { kind: 'sphere', name: 'Truth envelope', position: [0, 0, 2.5] }] },
    })).body.data;
    assert.equal(model.productionStatus, 'PRODUCED', `Blender GLB failed: ${model.failureReason ?? ''}`);
    assert.equal(model.artifact.format, 'glb');
    assert.equal(model.artifact.networkUsed, false);
    assert.equal(model.qualityReport.productionReady, false);
    assert.ok(model.artifact.objectCount >= 2);
    assert.equal(readFileSync(model.artifact.artifactPath).subarray(0, 4).toString('ascii'), 'glTF', 'model must carry binary glTF magic');
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => server.close());

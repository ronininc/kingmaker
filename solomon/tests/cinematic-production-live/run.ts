import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createCinematicBundle, defaultHeroTraversalPlan, heroTraversalBlenderScene,
} from '../../server/src/runtime/cinematic-production.js';
import { produceTitanMediaArtifact } from '../../server/src/runtime/titan-media-production.js';
import { verifyVideoQuality } from '../../server/src/runtime/video-quality-verifier.js';

async function main(): Promise<void> {
  process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'solomon-cinematic-live-'));
  const full = defaultHeroTraversalPlan('Original Hero — Isolated Traversal Proof');
  // The live gate proves every subsystem on 48 frames; the sealed production contract retains the
  // full 144-frame plan for the review render after this qualification passes.
  const plan = {
    ...full, width: 360, height: 640, frames: 48,
    trajectory: [
      { frame: 1, position: [0, 0, 1.4] as [number, number, number], move: 'launch' as const, pitchDeg: -12 },
      { frame: 18, position: [2, 9, 14] as [number, number, number], move: 'flight' as const, pitchDeg: 8 },
      { frame: 34, position: [-5, 20, 20] as [number, number, number], move: 'bank' as const, rollDeg: -28 },
      { frame: 48, position: [0, 32, 7] as [number, number, number], move: 'landing' as const, pitchDeg: -12 },
    ],
    shots: [
      { startFrame: 1, endFrame: 24, mode: 'pursuit' as const, lensMm: 32, distance: 8 },
      { startFrame: 25, endFrame: 48, mode: 'aerial' as const, lensMm: 44, distance: 14 },
    ],
    city: { ...full.city, blocks: 24, traffic: 6 }, cape: { ...full.cape, quality: 3 },
  };
  const bundle = createCinematicBundle({ tenantId: 'primary', jobId: 'live-proof', plan, assets: [], allowedRoots: [process.cwd()] });
  const result = await produceTitanMediaArtifact({
    mediaKind: 'video', tenantId: 'primary', proofId: 'isolated-hero-traversal-live',
    width: plan.width, height: plan.height, frames: plan.frames, timeoutMs: 300_000,
    scene: heroTraversalBlenderScene(bundle),
  });
  assert.equal(result.productionStatus, 'PRODUCED', result.failureReason);
  assert.ok(result.artifact && existsSync(result.artifact.artifactPath));
  assert.equal(result.artifact.format, 'mp4');
  assert.ok((result.artifact.frameCount ?? 0) >= plan.frames);
  assert.equal(readFileSync(result.artifact.artifactPath).subarray(4, 8).toString('ascii'), 'ftyp');
  const quality = await verifyVideoQuality({ outputPath: result.artifact.artifactPath });
  assert.equal(quality.correctionRequired, false, quality.correctionReasons.join(', '));
  assert.equal(quality.temporalDifference.samples, plan.frames - 1);
  console.log(JSON.stringify({
    status: result.productionStatus, artifactPath: result.artifact.artifactPath,
    sha256: result.artifact.sha256, frames: result.artifact.frameCount,
    resolution: [result.artifact.pixelWidth, result.artifact.pixelHeight], bytes: result.artifact.fileSizeBytes,
    manifestPath: bundle.manifestPath, manifestSha256: bundle.manifestSha256,
    quality,
  }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

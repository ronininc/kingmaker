import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'solomon-native-video-'));
  process.env.SOLOMON_DATA_DIR = root;
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { executeNativeVideoEffects, validateNativeEffectGraph } = await import('../../server/src/runtime/native-video-effects.js');
  const { resolveFfmpeg } = await import('../../server/src/runtime/hardware-video-encode.js');
  initDb();
  createTenant('native-video-test', 'Native video test');
  const input = join(root, 'fixture.mp4');
  const ffmpeg = resolveFfmpeg();
  // Host/env-bound prerequisite: this proof encodes and re-encodes real video with a
  // native ffmpeg binary. When ffmpeg is absent the proof did NOT run — honestly
  // self-skip (exit 2 = SKIP, see tests/run-all-status.ts) so the matrix reports
  // DEFERRED rather than a fake PASS or an inflated FAIL. With ffmpeg present every
  // assertion below still runs and must genuinely pass.
  if (!ffmpeg) {
    console.log('SKIP native-video-effects: ffmpeg not found; install ffmpeg or set SOLOMON_FFMPEG_BIN to run this proof.');
    process.exit(2);
  }
  execFileSync(ffmpeg!, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', input]);
  assert.equal(validateNativeEffectGraph([{ kind: 'saturation', value: 0.4 }, { kind: 'contrast', value: 1.2 }, { kind: 'vignette' }]).valid, true);
  assert.equal(validateNativeEffectGraph([{ kind: 'character_replace' as any }]).valid, false);
  assert.equal(validateNativeEffectGraph([{ kind: 'speed', value: 4 }]).valid, false);
  await assert.rejects(executeNativeVideoEffects({ tenantId: 'native-video-test', inputPath: input, effects: [{ kind: 'vignette' }], operatorConfirmed: false }), /OPERATOR_CONFIRMATION_REQUIRED/);
  const result = await executeNativeVideoEffects({ tenantId: 'native-video-test', inputPath: input, effects: [{ kind: 'saturation', value: 0.4 }, { kind: 'contrast', value: 1.2 }, { kind: 'vignette' }], operatorConfirmed: true });
  assert.equal(result.status, 'PRODUCED');
  assert.equal(result.externalProviderUsed, false);
  assert.equal(result.semanticModelUsed, false);
  assert.equal(existsSync(result.artifact.path), true);
  assert.ok(result.artifact.bytes > 0);
  assert.equal(result.artifact.width, 320);
  assert.equal(result.artifact.height, 180);
  assert.notEqual(result.artifact.sha256, result.graphDigest);
  assert.deepEqual(result.engines, {});
  assert.deepEqual(result.toolInvocations.map((item) => item.tool).sort(), ['ffmpeg', 'ffprobe']);
  assert.equal(result.toolInvocations.every((item) => item.executionObserved), true);
  assert.match(result.truthBoundary, /Titan, CodeGen, DimOS, and Godot were not invoked/);
  assert.match(result.truthBoundary, /Semantic replacement/);
  console.log('native-video-effects truth attribution verified');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

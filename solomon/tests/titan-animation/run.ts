#!/usr/bin/env tsx
// TITAN CAN MOVE. It was refusing to, on a stale claim.
//
// TITAN_UNSUPPORTED_MEDIA_KINDS carried: "animation_sequence: No timeline or
// frame sequencer exists; Titan can render one still frame, not an animation."
//
// That was true when written. godot-render-lane.ts has since driven Godot's
// Movie Maker mode to render frames on the GPU and mux them to h264 — proven at
// 45 frames of 1280x720, ffprobe-verified. renderWithGodot had ZERO callers
// outside its own file: built, proven, and never connected to the engine whose
// job it is.
//
// A refusal that outlives the gap it describes is worse than no refusal,
// because it stops anyone from looking again.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  produceTitanMediaArtifact, TITAN_PRODUCIBLE_MEDIA_KINDS, TITAN_UNSUPPORTED_MEDIA_KINDS,
} from '../../server/src/runtime/titan-media-production.js';

async function main(): Promise<void> {
  let passed = 0;

  // TA-01: The stale refusal is gone and the kind is advertised, so a caller can
  // actually ask for it.
  assert.ok(!('animation_sequence' in TITAN_UNSUPPORTED_MEDIA_KINDS), 'must no longer be refused outright');
  assert.ok(TITAN_PRODUCIBLE_MEDIA_KINDS.includes('animation_sequence' as never), 'must be advertised as producible');
  console.log('PASS TA-01 animation_sequence is no longer refused and is advertised as producible');
  passed += 1;

  // TA-02: A kind that is GENUINELY missing is still refused; a kind whose lane exists
  // but whose weights are not installed is neither refused-outright NOR falsely producible.
  // generative_image: the SD1.5 raster lane was wired (titan-media-production.ts), so its
  // stale outright refusal was removed — but its WEIGHTS are a consent-gated install
  // (SOLOMON_SD15_WEIGHTS), so it is NOT unconditionally producible either; it sits behind
  // a CONFIG_HOLD until the weights are present and qualified. Neither false refusal nor
  // false readiness. (Was asserted as still-refused before the SD1.5 wiring; #titan-animation.)
  assert.ok(!('generative_image' in TITAN_UNSUPPORTED_MEDIA_KINDS), 'generative_image is no longer refused outright — the SD1.5 raster lane is wired');
  // build/titan-spine: generative_image IS now advertised — it always produces SOMETHING honest: a
  // licence-gated, hash-pinned generative render when a pinned permissive weight is present, otherwise a
  // 'procedural-deterministic' PNG with provenance.generative=false (proven in tests/titan-generative-image).
  assert.ok(TITAN_PRODUCIBLE_MEDIA_KINDS.includes('generative_image' as never), 'generative_image is producible (gated generative OR labelled procedural fallback)');
  assert.ok('audio_track' in TITAN_UNSUPPORTED_MEDIA_KINDS, 'no audio lane exists');
  console.log('PASS TA-02 genuinely-missing (audio) still refused; generative_image producible with honest generative/procedural provenance');
  passed += 1;

  // TA-03: IT ACTUALLY RENDERS. Short and small so the suite stays quick; the
  // point is a real mp4 with real frames, not a plausible-looking result object.
  const result = await produceTitanMediaArtifact({
    mediaKind: 'animation_sequence', tenantId: 'primary',
    frames: 20, width: 640, height: 360,
    scene: { title: 'product showcase', parameters: [] },
  } as never);

  if (result.productionStatus === 'RENDERER_UNAVAILABLE') {
    // Honest skip: no GPU renderer on this machine. Reported, never passed off
    // as a success.
    console.log(`SKIP TA-03 renderer unavailable — ${String(result.failureReason).slice(0, 90)}`);
    console.log(`\ntitan-animation ${passed}/2 (render skipped: no renderer)`);
    return;
  }

  assert.equal(result.productionStatus, 'PRODUCED', String(result.failureReason));
  const a = result.artifact!;
  assert.ok(a, 'a produced status must carry an artifact');
  assert.equal(a.format, 'mp4');
  assert.ok(existsSync(a.artifactPath), 'the file must exist on disk');
  assert.ok((a.frameCount ?? 0) > 1, `an animation needs more than one frame, got ${a.frameCount}`);
  assert.ok(a.fileSizeBytes > 1024, 'a zero-ish file is not a render');
  assert.equal(a.networkUsed, false, 'rendering is local');
  console.log(`PASS TA-03 rendered ${a.frameCount} frames at ${a.pixelWidth}x${a.pixelHeight}, ${(a.fileSizeBytes / 1024).toFixed(0)}KB mp4`);
  passed += 1;

  console.log(`\ntitan-animation ${passed}/3`);
  if (passed !== 3) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });

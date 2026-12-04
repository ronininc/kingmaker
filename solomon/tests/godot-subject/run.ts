#!/usr/bin/env tsx
// TWO DIFFERENT PRODUCTS MUST NOT RENDER THE SAME FRAME.
//
// The showcase lane reported PRODUCED for every item and wrote a real mp4 to
// disk each time. Every check passed: ffprobe agreed it was a video, the frame
// count was right, the scene printed SOLOMON_SCENE_READY. And "Sunday Roast" and
// "Fish and Chips" came back BYTE-IDENTICAL, because the scene script built
// ground, lights, blocking and camera from the spec and never read the one field
// that said what the thing was.
//
// That is the worst class of failure available here — it looks finished. So the
// test is the comparison that caught it: render two items that differ only in
// name and require the pixels to differ. A marker scan cannot see this bug,
// because the markers were all correct.
//
// The live renders need a GPU and a real window (--headless captures nothing),
// so they SKIP honestly when Godot is absent rather than passing vacuously.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emitGodotProject, renderWithGodot } from '../../server/src/runtime/godot-render-lane.js';

function param(id: string, value: string) {
  return { id, label: id, kind: 'text', value } as never;
}
function spec(params: Array<ReturnType<typeof param>>, beats: string[] = ['a']) {
  return {
    title: 'Showcase', logline: 'test', beats,
    parameters: [param('camera_distance', '9' as never), ...params],
    provenance: {},
  } as never;
}

/**
 * Mean absolute per-channel difference between two frames, 0..255.
 *
 * A locked-off shot is NOT byte-identical across frames — global illumination,
 * screen-space reflections and volumetric fog keep converging — which is exactly
 * what made "the frames differ" such a misleading signal earlier. So motion is
 * judged by MAGNITUDE against a still shot of the same scene, not by inequality.
 */
function meanDiff(a: Buffer, b: Buffer): number {
  const n = Math.min(a.length, b.length);
  let total = 0;
  for (let i = 0; i < n; i += 1) total += Math.abs(a[i]! - b[i]!);
  return total / Math.max(1, n);
}

function godotPresent(): boolean {
  for (const p of ['/opt/homebrew/bin/godot', '/usr/local/bin/godot', process.env.SOLOMON_GODOT_BIN ?? '']) {
    if (p && existsSync(p)) return true;
  }
  return spawnSync('which', ['godot'], { encoding: 'utf8' }).status === 0;
}

/** The decoded pixels of one frame — the only evidence that settles this. */
function framePixels(mp4: string, index = 6): Buffer {
  const out = join(mkdtempSync(join(tmpdir(), 'gs-')), 'f.raw');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', mp4, '-vf', `select=eq(n\\,${index})`, '-vframes', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', out, '-y'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `frame extraction failed: ${r.stderr}`);
  return readFileSync(out);
}

async function render(params: Array<ReturnType<typeof param>>, name: string, beats?: string[], frames = 10) {
  const dir = mkdtempSync(join(tmpdir(), 'gs-out-'));
  return renderWithGodot({
    spec: spec(params, beats), outputPath: join(dir, `${name}.mp4`),
    frames, width: 320, height: 180,
  } as never);
}

async function main(): Promise<void> {
  let passed = 0;
  let skipped = 0;

  // GS-01: The scene script reads the subject at all. Structural, and it only
  // earns its place because it fails fast — the live checks below are the ones
  // that decide whether it reached a pixel.
  const dir = mkdtempSync(join(tmpdir(), 'gs-proj-'));
  emitGodotProject(spec([param('headline', 'Sunday Roast')]), dir, { width: 320, height: 180, quality: 'draft' } as never);
  const gd = readFileSync(join(dir, 'main.gd'), 'utf8');
  assert.match(gd, /_build_subject/);
  assert.match(gd, /print\("SOLOMON_SUBJECT="/);
  assert.match(gd, /"product_image"/);
  assert.match(gd, /"headline"/);
  console.log('PASS GS-01 the emitted scene script reads the subject and reports what it built');
  passed += 1;

  if (!godotPresent()) {
    console.log("SKIP GS-02..GS-08 — no Godot binary on this machine, and a render cannot be faked.");
    console.log(`\ngodot-subject ${passed}/1 (7 skipped)`);
    return;
  }

  // GS-02: THE ONE THAT CAUGHT IT.
  const roast = await render([param('headline', 'Sunday Roast')], 'roast');
  const fish = await render([param('headline', 'Fish and Chips')], 'fish');
  assert.ok(roast.rendered, `roast render failed: ${roast.reason}`);
  assert.ok(fish.rendered, `fish render failed: ${fish.reason}`);
  assert.notEqual(
    framePixels(roast.outputPath).toString('base64'),
    framePixels(fish.outputPath).toString('base64'),
    'two differently-named items rendered identical frames — the name never reached the render',
  );
  console.log('PASS GS-02 two differently-named items render visibly different frames');
  passed += 1;

  // GS-03: A named subject that produced nothing is a failure, not an artifact.
  // Proven through the real refusal path: an image that cannot be read.
  const missing = await render([
    param('headline', 'Sunday Roast'), param('product_image', '/tmp/solomon-no-such-image.png'),
  ], 'missing');
  assert.equal(missing.rendered, false);
  assert.equal(missing.code, 'SCENE_FAILED');
  assert.match(String(missing.reason), /Nothing was substituted/);
  console.log('PASS GS-03 an unreadable product image refuses rather than substituting something else');
  passed += 1;

  // GS-04: THE NEGATIVE THAT PROTECTS EVERY OTHER CALLER. Scene previews and
  // cinematic stills pass specs with no subject at all, and they are complete
  // without one — failing those would break the lane to fix the showcase.
  const envOnly = await render([param('surface', 'wet asphalt')], 'env');
  assert.ok(envOnly.rendered, `an environment-only scene must still render: ${envOnly.reason}`);
  console.log('PASS GS-04 a scene that names no subject still renders — only declared subjects are enforced');
  passed += 1;

  // GS-05: And the subject displaces the placeholder rather than rendering
  // through it, so the hero position belongs to the merchant's item.
  const named = framePixels(roast.outputPath);
  const bare = framePixels(envOnly.outputPath);
  assert.notEqual(named.toString('base64'), bare.toString('base64'));
  console.log('PASS GS-05 a scene with a subject differs from the same scene without one');
  passed += 1;

  // ── THE CAMERA MOVE ───────────────────────────────────────────────────────
  //
  // Same failure shape as the subject: spec.beats said "Slow orbit" and the
  // scene had no _process, no tween and no AnimationPlayer, so every frame was
  // rendered from one fixed camera. An "animation_sequence" was a still.

  const FR = 24;
  const orbit = await render([param('headline', 'Sunday Roast')], 'orbit', ['Slow orbit'], FR);
  const locked = await render([param('headline', 'Sunday Roast')], 'locked', ['Locked off, no camera move'], FR);
  assert.ok(orbit.rendered && locked.rendered, 'both camera renders must succeed');

  // GS-06: the beats DECIDE the move — this is what makes them read rather than
  // decorative. Unconditional motion would pass a first-vs-last check and still
  // mean the beats were ignored.
  assert.equal(orbit.cameraMove, 'orbit');
  assert.equal(locked.cameraMove, 'hold');
  console.log('PASS GS-06 the beats choose the move: "Slow orbit" -> orbit, "Locked off" -> hold');
  passed += 1;

  // GS-07: and the chosen move reaches the pixels. Judged by MAGNITUDE against
  // the locked-off shot of the identical scene, because a still shot's frames
  // are not identical either — GI and reflections keep converging.
  const orbitTravel = meanDiff(framePixels(orbit.outputPath, 0), framePixels(orbit.outputPath, FR - 1));
  const lockedTravel = meanDiff(framePixels(locked.outputPath, 0), framePixels(locked.outputPath, FR - 1));
  assert.ok(
    orbitTravel > lockedTravel * 5,
    `an orbit must move the frame far more than a locked shot settles: orbit ${orbitTravel.toFixed(2)} vs locked ${lockedTravel.toFixed(2)}`,
  );
  console.log(`PASS GS-07 the orbit moves the frame ${(orbitTravel / Math.max(lockedTravel, 0.001)).toFixed(1)}x more than a locked shot settles (${orbitTravel.toFixed(2)} vs ${lockedTravel.toFixed(2)})`);
  passed += 1;

  // GS-08: THE FRAMING SURVIVES THE MOVE. The subject is sized against the
  // tightest point of the shot, so it must be fully inside the frame at BOTH
  // ends — a move that pushes the name off the edge halfway through is the same
  // clipping bug with a camera attached.
  const first = framePixels(orbit.outputPath, 0);
  const last = framePixels(orbit.outputPath, FR - 1);
  const edgeInk = (buf: Buffer): number => {
    // Bright pixels touching the left/right border: the caption is near-white
    // against a dark scene, so ink at the edge means it is being cut off.
    let hits = 0;
    for (let y = 0; y < 180; y += 1) {
      for (const x of [0, 1, 318, 319]) {
        const i = (y * 320 + x) * 3;
        if (buf[i]! > 200 && buf[i + 1]! > 200 && buf[i + 2]! > 200) hits += 1;
      }
    }
    return hits;
  };
  assert.equal(edgeInk(first), 0, 'the subject touches the frame edge at the start of the move');
  assert.equal(edgeInk(last), 0, 'the subject touches the frame edge at the end of the move');
  console.log('PASS GS-08 the subject stays inside the frame at both ends of the move');
  passed += 1;

  console.log(`\ngodot-subject ${passed}/8${skipped ? ` (${skipped} skipped)` : ''}`);
  if (passed !== 8) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });

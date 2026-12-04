#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { detectEncodeCapability, encodeVideo, resolveFfmpeg } from '../../server/src/runtime/hardware-video-encode.js';

// The M3 has a dedicated media engine. Measured on this machine, 6s of 1080p30:
// libx264 costs 14.25s of CPU; hevc_videotoolbox costs 1.59s and produces a
// SMALLER file. On a laptop the operator is also trying to work on, that is the
// difference between usable and not.

const WORK = join(tmpdir(), 'solomon-encode-test');

async function main(): Promise<void> {
  let passed = 0;

  // HVE-01: capability is DETECTED by asking ffmpeg, never assumed.
  const cap = await detectEncodeCapability();
  if (!cap.ffmpeg) {
    assert.match(cap.reason, /ffmpeg was not found/i);
    console.log('PASS HVE-01 no ffmpeg is reported plainly');
    console.log('hardware video encode PASS (1/1, ffmpeg absent)');
    return;
  }
  assert.ok(resolveFfmpeg());
  assert.ok(cap.reason.length > 20);
  console.log(`PASS HVE-01 capability detected by asking ffmpeg: [${cap.hardware.join(', ') || 'software only'}]`);
  passed += 1;

  // HVE-02: when hardware is absent the SLOW PATH IS NAMED, so a 9x CPU cost is
  // never a silent surprise.
  if (cap.hardware.length === 0) {
    assert.match(cap.reason, /9x|software/i);
  } else {
    assert.match(cap.reason, /media engine|not the CPU/i);
  }
  console.log('PASS HVE-02 the reason states whether the CPU or the media engine will do the work');
  passed += 1;

  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(join(WORK, 'frames'), { recursive: true });
  execFileSync(cap.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'testsrc2=size=640x360:rate=30:duration=2', join(WORK, 'frames', '%04d.png'), '-y']);

  // HVE-03: a frame sequence encodes, and reports which path ran.
  const hevc = await encodeVideo({
    input: join(WORK, 'frames', '%04d.png'), output: join(WORK, 'out.mp4'),
    codec: 'hevc', fps: 30, bitrateMbps: 4,
  });
  assert.equal(hevc.encoded, true, hevc.note);
  assert.ok(existsSync(hevc.outputPath!));
  assert.ok((hevc.bytes ?? 0) > 1000, 'a real video must have real bytes');
  if (cap.hardware.includes('hevc')) {
    assert.equal(hevc.hardwareAccelerated, true);
    assert.match(hevc.note, /media engine/i);
  }
  console.log(`PASS HVE-03 a frame sequence encodes (${Math.round((hevc.bytes ?? 0) / 1024)}KB, hardware=${hevc.hardwareAccelerated})`);
  passed += 1;

  // HVE-04: THE FRAMERATE TRAP. A frame sequence needs its rate declared BEFORE
  // -i, or ffmpeg assumes 25fps and the video silently plays at the wrong speed.
  const probed = execFileSync(cap.ffmpeg.replace(/ffmpeg$/, 'ffprobe'),
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate',
     '-of', 'default=nw=1:nk=1', hevc.outputPath!]).toString().trim();
  assert.match(probed, /^30/, `output must be 30fps, got ${probed} — the rate was not applied before -i`);
  console.log(`PASS HVE-04 the declared framerate reaches the output (${probed}), not ffmpeg's 25fps default`);
  passed += 1;

  // HVE-05: FAKE SUCCESS. A missing input must never report an encode.
  const missing = await encodeVideo({
    input: join(WORK, 'nope', '%04d.png'), output: join(WORK, 'bad.mp4'),
  });
  assert.equal(missing.encoded, false, 'a failed encode must NOT report success');
  assert.match(missing.note, /exited|no file/i);
  assert.equal(existsSync(join(WORK, 'bad.mp4')), false);
  console.log('PASS HVE-05 a failed encode reports encoded:false and produces no file');
  passed += 1;

  // HVE-06: playable everywhere — yuv420p, or Safari and mobile refuse it.
  const pixFmt = execFileSync(cap.ffmpeg.replace(/ffmpeg$/, 'ffprobe'),
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt',
     '-of', 'default=nw=1:nk=1', hevc.outputPath!]).toString().trim();
  assert.equal(pixFmt, 'yuv420p', 'must be yuv420p or it will not play in Safari or on mobile');
  console.log('PASS HVE-06 output is yuv420p, so it plays in Safari and on mobile');
  passed += 1;

  rmSync(WORK, { recursive: true, force: true });
  console.log(`hardware video encode PASS (${passed}/6)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });

// EVIDENCE SQUARE MEDIA BINDING PROOF — a produced artifact (or its honest absence) renders
// on the live evidence square, "after the gold orb".
//
// (A) RENDER PATH: openEngineReporter().media(url) → the wall pane carries the url as
//     detail.imagePath, which LiveEvidencePane binds as <img>/<video>. This is the exact path
//     the image/video success branches drive.
// (B) SECURITY: servedMediaUrl only turns a path genuinely under the media dir into a URL;
//     an arbitrary filesystem path resolves to null (never leaked).
// (C) END-TO-END HONEST: a real "generate an image" / "make a movie" turn opens a RENDER pane
//     on the square and — with the lanes off on this box — settles it FAILED with the honest
//     line, never a fabricated frame.

// NOTE (creative-direction gate): since 693ced3a an undirected create request is honestly
// NEEDS human.media.<field> (HUMAN_TASTE_IS_AUTHORITY). (C) is about what reaches the square,
// so it answers the six through the real slot path first
// (tests/_support/operator-creative-direction.ts) — the gate is driven, never bypassed.

import assert from 'node:assert/strict';
import { planWithOperatorDirection } from '../_support/operator-creative-direction.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'evsq-media-'));
// This suite proves its lane on the 8 GB DESKTOP target, so it pins that tier. The device-tier gate itself
// (a PHONE refuses or degrades the heavy lanes) is proved by tests/device-router-governed-turn; without the pin a
// smaller CI runner would turn this lane-wiring proof into a device-tier one and FAIL instead of testing the lane.
process.env.SOLOMON_DEVICE_TIER = 'DESKTOP';


async function main(): Promise<void> {
  const { openEngineReporter } = await import('../../server/src/runtime/engine-pane-reporter.js');
  const { currentWall } = await import('../../server/src/runtime/evidence-feed.js');
  const { planRoute, servedMediaUrl } = await import('../../server/src/runtime/route-dispatch.js');
  const { getGeneratedMediaDir } = await import('../../server/src/utils/runtime-paths.js');
  const ctx = (transcript: string) => ({ tenantId: 'ronin', userId: 'op', conversationId: 'evsq', transcript });

  // ── (A) RENDER PATH: a media frame binds the artifact URL the board renders ──
  const url = '/generated-media/image_abc/solomon_image_00001_.png';
  const reporter = openEngineReporter({ engine: 'TITAN', title: 'Image · a red apple' });
  reporter.media(url, 'Generated an image of a red apple.');
  reporter.settle(true);
  const mediaPane = currentWall().find((p) => p.paneId === reporter.paneId);
  assert.ok(mediaPane, 'the render opened a pane on the evidence square');
  assert.equal(mediaPane!.kind, 'RENDER', 'it is a RENDER pane (the board binds it visually)');
  assert.equal(mediaPane!.status, 'DONE', 'a produced artifact settles DONE');
  const boundUrl = mediaPane!.frames.map((f) => f.detail?.imagePath).find(Boolean);
  assert.equal(boundUrl, url, 'the pane carries the served URL as imagePath → LiveEvidencePane renders it');
  console.log(`PASS render-path: RENDER pane bound ${boundUrl}`);

  // ── (B) SECURITY: only paths under the media dir become a URL ──
  const inside = join(getGeneratedMediaDir(), 'image_xyz', 'shot.png');
  assert.equal(servedMediaUrl(inside), '/generated-media/image_xyz/shot.png', 'in-dir path → served URL');
  assert.equal(servedMediaUrl('/etc/passwd'), null, 'out-of-dir path is never served');
  assert.equal(servedMediaUrl(join(getGeneratedMediaDir(), '..', 'secret.png')), null, 'traversal is rejected');
  assert.equal(servedMediaUrl(null), null, 'no path → no URL');
  console.log('PASS security: only in-dir media paths resolve to a URL.');

  // ── (C) END-TO-END: a real image turn binds the honest state to the square ──
  const { plan: imgPlan, asked, answered } = await planWithOperatorDirection(planRoute, 'create', ctx('generate an image of a matte-black Batman suit'));
  // Build-first (operator decision 2026-09-27, Machine UI branch): an undirected create STARTS on turn one and asks its open direction as a follow-up, so no NEEDS wall.
  assert.ok(asked.length === 0 && answered.length > 0, 'the operator direction was recorded through the slot path before the final plan');
  assert.equal(imgPlan.kind, 'READY', 'image plan READY');
  await (imgPlan as { execute: () => Promise<unknown> }).execute();
  const imgPane = currentWall().find((p) => p.kind === 'RENDER' && p.title.startsWith('Image · '));
  assert.ok(imgPane, 'the image turn opened an Image pane on the square');
  assert.equal(imgPane!.status, 'FAILED', 'lane is off on this box → honestly FAILED, not a fake render');
  assert.ok(imgPane!.frames.some((f) => /install|provision|not|off/i.test(f.text)), 'the pane shows the honest, actionable line');
  console.log(`PASS end-to-end image: ${imgPane!.title} → ${imgPane!.status}`);

  const vidPlan = await planRoute('render', ctx('make a movie of a dragon flying over a castle'));
  await (vidPlan as { execute: () => Promise<unknown> }).execute();
  const vidPane = currentWall().find((p) => p.kind === 'RENDER' && p.title.startsWith('Video · '));
  assert.ok(vidPane, 'the video turn opened a Video pane on the square');
  assert.equal(vidPane!.status, 'FAILED', 'video lane off → honestly FAILED');
  console.log(`PASS end-to-end video: ${vidPane!.title} → ${vidPane!.status}`);

  console.log('\nEVIDENCE_SQUARE_MEDIA_PROOF: produced artifacts bind to the square (visual on success, honest line when off).');
}

main().catch((error) => { console.error(error); process.exit(1); });

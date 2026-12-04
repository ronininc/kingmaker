// MEDIA ROUTE WIRING PROOF — the three new lanes are reachable from a real transcript and
// behave HONESTLY end-to-end through inferWorkflowRoute → planRoute → execute.
//
// The point the operator asked for: "generate an image of X" reaches the diffusion IMAGE lane
// (not a silent SVG poster), "make a mounting bracket" reaches the parametric CAD lane (not a
// PLAN_ONLY dead-end), and a text→video request reaches the diffusion VIDEO lane on the render
// route. On this box the media weights are not installed, so image/video fail CLOSED + HONEST —
// which is exactly what proves they are wired to the REAL engine and not to boilerplate.

// NOTE (creative-direction gate): since 693ced3a the create lane asks for six pieces of
// operator creative direction (HUMAN_TASTE_IS_AUTHORITY) before it plans production, so a
// cold "generate an image of X" is honestly NEEDS human.media.<field>. This suite proves
// lane WIRING, not the interview, so it asserts the gate fires and then answers it through
// the real spoken-reply slot path (tests/_support/operator-creative-direction.ts).

import assert from 'node:assert/strict';
import { planWithOperatorDirection } from '../_support/operator-creative-direction.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'media-route-wiring-'));
// This suite proves its lane on the 8 GB DESKTOP target, so it pins that tier. The device-tier gate itself
// (a PHONE refuses or degrades the heavy lanes) is proved by tests/device-router-governed-turn; without the pin a
// smaller CI runner would turn this lane-wiring proof into a device-tier one and FAIL instead of testing the lane.
process.env.SOLOMON_DEVICE_TIER = 'DESKTOP';


async function main(): Promise<void> {
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const ctx = (transcript: string) => ({ tenantId: 'ronin', userId: 'op', conversationId: 'mrw', transcript });

  // ── 1. IMAGE: "generate an image of X" → create route → diffusion image lane ──
  const imgText = 'generate an image of a matte-black Batman suit on a mannequin';
  assert.equal(inferWorkflowRoute(imgText, ''), 'create', 'image request routes to create');
  const imgCold = await planRoute('create', ctx(imgText));
  // Build-first (operator decision 2026-09-27, Machine UI branch): an undirected create STARTS on turn one and asks its open direction as a follow-up, so no NEEDS wall.
  assert.ok(imgCold.kind === 'READY', 'undirected image request starts on turn one (direction asked as a follow-up)');
  const { plan: imgPlan } = await planWithOperatorDirection(planRoute, 'create', ctx(imgText));
  assert.equal(imgPlan.kind, 'READY', 'image plan is READY once directed');
  assert.ok(/generate an image/i.test(imgPlan.kind === 'READY' ? imgPlan.spoken : ''), 'plan announces image generation, not a poster');
  const imgExec = await (imgPlan as { execute: () => Promise<{ executed: boolean; spoken: string; output?: { kind?: string } }> }).execute();
  assert.equal(imgExec.executed, false, 'image lane is off on this box → honest executed:false');
  assert.ok(/install|provision|off|not/i.test(imgExec.spoken), 'names how to enable, honestly');
  assert.ok(!/designed a .* poster/i.test(imgExec.spoken), 'does NOT silently substitute a poster');
  assert.equal(imgExec.output?.kind, 'image_lane_unavailable', 'output marks the image lane unavailable');
  console.log(`PASS image wiring: create → image lane → ${imgExec.spoken.slice(0, 90)}`);

  // A graphic-design request on the SAME route still goes to the vector poster (not diverted).
  // Same conversation → same durable brief, so no re-interview; the helper is a no-op if READY.
  const { plan: posterPlan } = await planWithOperatorDirection(planRoute, 'create', ctx('design a poster for the grand opening of Vito\'s Pizza'));
  assert.equal(posterPlan.kind, 'READY', 'poster plan is READY');
  assert.ok(/design a/i.test(posterPlan.kind === 'READY' ? posterPlan.spoken : ''), 'poster stays on the vector design path');
  console.log('PASS split: "design a poster" stays vector, "generate an image" goes diffusion.');

  // ── 2. FABRICATION: "make a mounting bracket" → fabrication route → parametric CAD lane ──
  const partText = 'make a mounting bracket 60 by 40 by 5 with two holes';
  assert.equal(inferWorkflowRoute(partText, ''), 'fabrication', 'part request routes to fabrication');
  const partPlan = await planRoute('fabrication', ctx(partText));
  assert.equal(partPlan.kind, 'READY', 'part plan is READY');
  // Reaches the CAD lane (announces writing real STEP/STL) — NOT the PLAN_ONLY dead-end.
  // We do not execute it here: execution invokes the coding model (slow) and is proven separately
  // by tests/cad-fabrication. Reaching the CAD lane is the wiring claim.
  assert.ok(/parametric CAD|STEP\/STL/i.test(partPlan.kind === 'READY' ? partPlan.spoken : ''), 'bracket reaches the CAD lane, not PLAN_ONLY');
  console.log(`PASS fabrication wiring: fabrication → CAD lane → ${partPlan.kind === 'READY' ? partPlan.spoken.slice(0, 90) : ''}`);

  // ── 3. VIDEO: "make a movie of X" now classifies to render → diffusion video lane (end-to-end) ──
  const vidText = 'make a movie of a dragon flying over a castle';
  assert.equal(inferWorkflowRoute(vidText, ''), 'render', 'a standalone creative "make a movie of X" routes to render (video lane)');
  const vidPlan = await planRoute('render', ctx(vidText));
  assert.equal(vidPlan.kind, 'READY', 'video plan is READY');
  assert.ok(/generate a video/i.test(vidPlan.kind === 'READY' ? vidPlan.spoken : ''), 'render route recognises a text→video request');
  const vidExec = await (vidPlan as { execute: () => Promise<{ executed: boolean; spoken: string; output?: { kind?: string } }> }).execute();
  assert.equal(vidExec.executed, false, 'video lane is off on this box → honest executed:false');
  assert.ok(/install|provision|off|not|no video model/i.test(vidExec.spoken), 'names how to enable, honestly');
  assert.equal(vidExec.output?.kind, 'video_lane_unavailable', 'output marks the video lane unavailable');
  console.log(`PASS video wiring: "make a movie" → render → video lane → ${vidExec.spoken.slice(0, 80)}`);

  // The SPLIT holds: promotional / merchant / game / scene motion still routes to the showcase
  // (scene) lane — that well-tested path is deliberately untouched.
  assert.equal(inferWorkflowRoute('make a trailer for my app', ''), 'showcase', 'a trailer for an app stays showcase');
  assert.equal(inferWorkflowRoute('create a video for our website', ''), 'showcase', 'a video FOR a surface stays showcase');
  assert.equal(inferWorkflowRoute('build a playable 3d game scene with physics', ''), 'showcase', 'a game scene stays showcase');
  console.log('PASS split: promo/for-target/game motion stays on the showcase scene lane.');

  console.log('\nMEDIA_ROUTE_WIRING_PROOF: image + fabrication + video lanes are wired and honest end-to-end.');
}

main().catch((error) => { console.error(error); process.exit(1); });

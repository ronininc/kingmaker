#!/usr/bin/env tsx
/**
 * VOICE: ACTION CONFIRMATIONS + MEDIA-WITH-DESTINATION ROUTING (Codex 3827476929 + 3827476934)
 *
 * (A) 3827476929 — the always-on noise gate (isUnintelligibleTranscript) classified a short action
 *     confirmation like "go" or "run it" as unintelligible (no >=4-char token, not a question/greeting),
 *     so processGovernedVoiceWorkflow returned the "say that again" refusal BEFORE
 *     processSolomonVoiceCommand could reach its confirmation handlers (e.g. the showcase AFFIRMATIVE).
 *     Now recognised action confirmations are exempt from the gate.
 *
 * (B) 3827476934 — a media request that merely NAMES a destination ("generate an image for my app",
 *     "make a trailer for my app", "create a video for our website") was suppressed: the blanket
 *     TITAN_STAND_DOWN matched "app"/"website" and returned null, so the build classifier saw
 *     create-verb + web-noun and routed to CodeGen — producing an app/site instead of the media. The
 *     stand-down now strips DESTINATION phrases first, so it only fires when the surface is the OBJECT.
 *
 * GATE SENSITIVITY: (A) drop `!ACTION_CONFIRMATION.test(...)` and VC-01 flips; (B) revert titanMediaRoute
 * to `if (TITAN_STAND_DOWN.test(lower)) return null` and VM-01/02/03 flip to 'codegen'/no-media.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/voice-confirmation-and-media-routing/run.ts
 */
import assert from 'node:assert/strict';
import { isUnintelligibleTranscript, inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; }

// ── (A) action confirmations are NOT noise ──
for (const yes of ['go', 'go ahead', 'run it', 'do it', 'build it', 'render it', 'make it', 'proceed', 'confirm', "let's go"]) {
  check(`VC-01 "${yes}" is not classified as unintelligible noise`, isUnintelligibleTranscript(yes) === false);
}
// Genuine ambient noise is still refused (the gate is not defanged).
check('VC-02 repeated ambient noise is still unintelligible', isUnintelligibleTranscript('buh buh buh buh') === true);
check('VC-02b filler with no content word is still unintelligible', isUnintelligibleTranscript('uh uh mm') === true);
// "go find the latest news" is a real command (has content), not a bare confirmation — and not noise.
check('VC-03 a real command starting with a confirmation verb is not noise', isUnintelligibleTranscript('go find the latest news') === false);

// ── (B) media-with-destination routes to the MEDIA lane, not CodeGen ──
check('VM-01 "generate an image for my app" → create (image), not codegen',
  inferWorkflowRoute('generate an image for my app', 'unknown') === 'create');
check('VM-02 "make a trailer for my app" → showcase (motion), not codegen',
  inferWorkflowRoute('make a trailer for my app', 'unknown') === 'showcase');
check('VM-03 "create a video for our website" → showcase, not codegen',
  inferWorkflowRoute('create a video for our website', 'unknown') === 'showcase');

// ── (B) control: when the surface IS the object being created, stand-down still routes to CodeGen ──
check('VM-04 "build me an app" still routes to codegen (surface is the object)',
  inferWorkflowRoute('build me an app', 'unknown') === 'codegen');
check('VM-05 "build a landing page for my store" still routes to codegen (page is the object)',
  inferWorkflowRoute('build a landing page for my store', 'unknown') === 'codegen');

// ── media-MODIFIED UI COMPONENT (a web feature) must route to CodeGen, not Titan — the destination-strip
// must not turn "build a photo gallery for my website" into a Titan image render. ──
check('VM-06 "build a photo gallery for my website" → codegen (photo gallery is a web feature)',
  inferWorkflowRoute('build a photo gallery for my website', 'unknown') === 'codegen');
check('VM-07 "build a video player for my app" → codegen (video player is a UI component)',
  inferWorkflowRoute('build a video player for my app', 'unknown') === 'codegen');
check('VM-08 "build an image carousel for the landing page" → codegen',
  inferWorkflowRoute('build an image carousel for the landing page', 'unknown') === 'codegen');
// ...but a STANDALONE media request with a destination still routes to media (the original fix holds).
check('VM-09 "generate an image for my app" still → create (standalone image)',
  inferWorkflowRoute('generate an image for my app', 'unknown') === 'create');
check('VM-10 "make a trailer for my app" still → showcase (standalone motion)',
  inferWorkflowRoute('make a trailer for my app', 'unknown') === 'showcase');

console.log(`\nVOICE_CONFIRMATION_AND_MEDIA_ROUTING PASS (${passed}/${passed})`);
if (passed < 23) process.exit(1);

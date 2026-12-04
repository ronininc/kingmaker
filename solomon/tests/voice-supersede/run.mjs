import assert from 'node:assert/strict';
import { PackagedSpeechOrchestrator } from '../../desktop/packaged-speech-orchestrator.mjs';

// The stale/overlapping-voice fix: when a new turn begins from HOT_WINDOW (a
// follow-up), or a turn fails mid-answer, any still-playing narration is silenced
// via the existing playback.stop() (which sends stop-narration -> the renderer
// cancels window.speechSynthesis). This proves the state machine calls it; the
// actual audio-overlap resolution is confirmed on a relaunched build with a live mic.
const stopCalls = [];
const orch = new PackagedSpeechOrchestrator({
  runners: { playback: { stop: (a) => stopCalls.push(a ?? {}) } },
});

// 1) A follow-up during HOT_WINDOW silences the lingering prior answer first.
orch.state = 'HOT_WINDOW';
orch.hotWindowDeadlineMs = null;
const accepted = orch.hotWindowSpeech();
assert.equal(accepted, true, 'hot-window follow-up is accepted');
assert.ok(stopCalls.some((c) => c.reason === 'new-turn-supersede'),
  'lingering playback is stopped before the follow-up captures');

// 2) A failed turn silences any playing narration (no ownerless stale voice).
stopCalls.length = 0;
orch.state = 'SYNTHESIZING';
orch.fail('degraded', 'unit-test');
assert.ok(stopCalls.some((c) => String(c.reason).startsWith('fail:')),
  'playback is stopped when a turn fails mid-answer');

console.log('voice supersede: all checks PASS');

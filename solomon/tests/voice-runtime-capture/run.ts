import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

// Voice capture/wake runtime contract. Marker-scans the honest capture hook and
// composer diagnostics: explicit mic permission, distinct mic vs recognition
// state, service-blocked latch, and the full degraded-state vocabulary. Speaking
// (TTS) must never be conflated with listening (recognition).

const read = (p: string) => readFileSync(p, 'utf8');
const files = {
  hook: 'app/src/dashboard/useSolomonVoiceCapture.ts',
  composer: 'app/src/dashboard/components/GlobalSolomonCommandComposer.tsx',
  config: 'app/src/dashboard/solomonHolographicUiConfig.ts',
};
for (const [k, p] of Object.entries(files)) assert.ok(existsSync(p), `missing ${k}: ${p}`);
const hook = read(files.hook);
const composer = read(files.composer);
const config = read(files.config);

function testExplicitMicPermission() {
  // The hook must EXPLICITLY request the mic (getUserMedia), not rely on
  // SpeechRecognition constructor presence as proof it works.
  assert.ok(hook.includes('getUserMedia') && hook.includes('requestMic'), 'hook explicitly requests mic permission via getUserMedia');
  assert.ok(hook.includes("micPermission") && hook.includes('recognitionRuntime'), 'hook exposes distinct mic-permission and recognition-runtime state');
  // The Electron no-service case is detected and latched, not thrashed.
  assert.ok(hook.includes('isElectronRuntime') && hook.includes("'service-blocked'"), 'hook detects Electron + latches service-blocked recognition');
  assert.ok(hook.includes("'network'") && hook.includes("'service-not-allowed'"), 'hook maps the no-service error codes honestly');
}

function testComposerDiagnostics() {
  for (const sel of ['voiceCaptureDiagnostics', 'micPermissionState', 'speechRecognitionState', 'wakeRuntimeState', 'pushToTalkRuntimeState', 'capturedTranscriptReview']) {
    assert.ok(composer.includes(`SEL.${sel}`), `composer missing voice diagnostic selector ${sel}`);
  }
  // Speaking vs listening are distinguished (not conflated).
  assert.ok(composer.includes('listening is a separate capability'), 'diagnostics distinguish speaking from listening');
  // Wake stops thrashing when the service is blocked.
  assert.ok(composer.includes('wakeServiceBlockedRef'), 'wake latches service-blocked instead of thrash-restarting');
}

function testVoiceStates() {
  for (const state of ['VOICE_OFF', 'MIC_PERMISSION_REQUIRED', 'SPEECH_RECOGNITION_UNAVAILABLE', 'PUSH_TO_TALK_READY', 'CAPTURING_COMMAND', 'TRANSCRIPT_REVIEW', 'LISTENING_FOR_WAKE', 'WAKE_DETECTED', 'WAKE_UNSUPPORTED', 'ELECTRON_MIC_PERMISSION_REQUIRED', 'TEXT_ONLY_FALLBACK']) {
    assert.ok(composer.includes(`'${state}'`), `composer missing voice state ${state}`);
  }
  for (const copy of [
    'Microphone permission is required for speech input.',
    'This browser/runtime does not support continuous wake listening; push-to-talk is available.',
    'I heard this. Review before routing.',
    'Voice input is unavailable; typed fallback uses the same route.',
  ]) assert.ok(composer.includes(copy) || config.includes(copy), `voice copy missing: ${copy}`);
}

function testPushToTalkTransitions() {
  // Push-to-talk requests mic then transitions listening -> transcript review.
  assert.ok(composer.includes('capture.start') && composer.includes('setInReview'), 'push-to-talk feeds the transcript review gate');
  assert.ok(composer.includes('requestMic') || hook.includes('requestMic'), 'capture path requests mic before recognition');
}

function main() {
  testExplicitMicPermission();
  testComposerDiagnostics();
  testVoiceStates();
  testPushToTalkTransitions();
  console.log('VOICE_RUNTIME_CAPTURE PASS');
}

main();

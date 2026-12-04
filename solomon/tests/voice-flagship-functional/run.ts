import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const read=(p:string)=>readFileSync(p,'utf8');
// STATIC SOURCE/CONFIG GUARD — this whole suite is a source scan. It asserts the
// voice workflow config declares the right privacy/governance stance (no auto-
// execution, no raw audio stored, no provider token required, editable transcript)
// and that the packaged live-runner reads barge-in from its context object. It does
// NOT put audio through mic -> STT -> governed runtime -> Truth Envelope -> TTS, so
// it must never be read as proof that voice works at runtime. Live voice is proven
// only by a manual hardware capture; the honest status of that stays DEFERRED.
const s=read('app/src/dashboard/voiceFlagshipWorkflow.ts'); for (const m of ['editableTranscript:true','manualTranscriptFallback:true','sharedTextVoiceGovernancePath:true','noVoiceAutoExecution:true','rawAudioStored:false','rawTranscriptStoredByDefault:false','ttsStatus','providerTokenRequired:false']) assert(s.includes(m), m);
const liveRunners=read('desktop/packaged-speech-live-runners.mjs');
assert.doesNotMatch(liveRunners, /(?<![?.\w])source\s*===\s*['"]barge_in['"]/, 'governed voice submit must read barge-in source from its context object');
console.log('Voice / TTS config + governance source markers present (STATIC source guard — runtime voice NOT exercised; live voice remains DEFERRED to a manual hardware proof)');

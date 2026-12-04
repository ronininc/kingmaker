import assert from 'node:assert/strict';
import { isSpeechMuteCommand } from '../../desktop/packaged-speech-live-runners.mjs';

const wake = ['Jarvis Prime'];
assert.equal(isSpeechMuteCommand('mute', wake), true);
assert.equal(isSpeechMuteCommand('Jarvis Prime, mute.', wake), true);
assert.equal(isSpeechMuteCommand('jarvis prime please stop speaking', wake), true);
assert.equal(isSpeechMuteCommand('Hey Solomon, mute', wake), false, 'factory identity must not control a custom wake profile');
assert.equal(isSpeechMuteCommand('do not mute the video', wake), false);
assert.equal(isSpeechMuteCommand('mute the television', wake), false);
console.log('VOICE_RUNTIME_CONTROLS PASS · custom wake mute is exact and factory identity is rejected');

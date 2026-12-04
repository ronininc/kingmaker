import assert from 'node:assert/strict';
import { ResidentSystemSpeech } from '../../server/src/runtime/resident-system-tts.js';

async function main() {
  const executable = process.env.SOLOMON_NATIVE_SPEECH_TEST_EXECUTABLE;
  if (process.platform !== 'darwin' || !executable) {
    console.log('SKIP native Mac speech: set SOLOMON_NATIVE_SPEECH_TEST_EXECUTABLE to the packaged helper');
    return;
  }
  const worker = new ResidentSystemSpeech(executable);
  try {
    const coldAt = Date.now();
    const warm = await worker.warm();
    assert.ok(warm.ok, `native voice warms successfully: ${warm.reason ?? 'no failure reason'}`);
    const coldWarmMs = Date.now() - coldAt;
    const warmedAt = Date.now();
    const answer = await worker.synthesize({ text: 'There are nine sources on the dashboard.' });
    assert.ok(answer.ok && answer.audioBase64 && (answer.bytes ?? 0) > 44, 'native answer contains real WAV audio');
    const warmedSynthesisMs = Date.now() - warmedAt;
    const controller = new AbortController();
    const old = worker.synthesize({ text: 'This narration is being replaced. '.repeat(100) }, controller.signal);
    setTimeout(() => controller.abort(), 10);
    assert.equal((await old).ok, false, 'old synthesis is cancelled');
    const replacementAt = Date.now();
    const replacement = await worker.synthesize({ text: 'Here is the updated evidence.' });
    assert.ok(replacement.ok && replacement.audioBase64, 'a real AVSpeechSynthesizer replacement must speak after cancellation');
    console.log(JSON.stringify({ status: 'PASS', coldWarmMs, warmedSynthesisMs, replacementSynthesisMs: Date.now() - replacementAt }));
  } finally { worker.dispose(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

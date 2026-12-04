import assert from 'node:assert/strict';
import { PackagedSpeechOrchestrator } from '../../desktop/packaged-speech-orchestrator.mjs';
import { createVoicePipeline, planStageRelease, readPipelinePressure, STAGE_DONE_AT } from '../../desktop/voice-pipeline.mjs';
import { assessCriticalPressure, parseMemoryReadout } from '../../desktop/voice-make-room.mjs';

// THE CONVERSATION HOLD (desktop/voice-pipeline.mjs). On the 8 GB host memory pressure is the steady state, so
// adaptive mode used to unload the one resident chat model (qwen3:0.6b) after EVERY answer — and the very next
// hot-window utterance cold-loaded it (measured 1.6-9.8 s) while the release itself held the first spoken word
// ~1.1 s. Now: while a hot window / open session follows the answer, adaptive HOLDS the model; it is released at
// the 'idle' boundary (the conversation ended) under pressure, or mid-conversation only under CRITICAL pressure.
// STT is still released before think and TTS before listen, so STT + LLM + TTS are never resident at once.
// Fakes stand in for whisper, Ollama and Kokoro; no model, microphone or network is touched.

let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed += 1; console.log(`  ok  ${label}`); };
const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const elevated = { known: true, elevated: true, signal: 'guardrail', critical: false, criticalWhy: 'free_21pct' };
const critical = { known: true, elevated: true, signal: 'guardrail', critical: true, criticalWhy: 'kernel_pressure_critical' };
const calm = { known: true, elevated: false, signal: 'guardrail', critical: false };

// ── 1) The plan (pure) ──────────────────────────────────────────────────────────────────────────────────
ok(STAGE_DONE_AT.idle === 'llm', "'idle' (the conversation ended) is the LLM's boundary");
const held = planStageRelease({ mode: 'adaptive', boundary: 'answered', pressure: elevated, conversationContinues: true });
ok(held.release === null && held.reason === 'held_for_conversation', 'adaptive, steady-state pressure, a hot window follows: the model that answered is HELD');
const crit = planStageRelease({ mode: 'adaptive', boundary: 'answered', pressure: critical, conversationContinues: true });
ok(crit.release === 'llm' && crit.reason === 'critical_pressure:kernel_pressure_critical', 'critical pressure still releases it mid-conversation, and says why');
ok(planStageRelease({ mode: 'adaptive', boundary: 'answered', pressure: elevated }).release === 'llm', 'no conversation follows (no hot window): released at answered under pressure, as before');
ok(planStageRelease({ mode: 'strict', boundary: 'answered', pressure: elevated, conversationContinues: true }).release === 'llm', "strict is the owner's literal sentence: unchanged, released at every answer");
ok(planStageRelease({ mode: 'adaptive', boundary: 'idle', pressure: elevated, llmHeld: false }).reason === 'nothing_held', 'idle with nothing held releases nothing');
ok(planStageRelease({ mode: 'adaptive', boundary: 'idle', pressure: elevated, llmHeld: true }).release === 'llm', 'idle after a held conversation, under pressure: the model is released then');
ok(planStageRelease({ mode: 'adaptive', boundary: 'idle', pressure: calm, llmHeld: true }).release === null, 'idle with no pressure: the model stays warm (its server keep_alive governs)');
ok(planStageRelease({ mode: 'off', boundary: 'idle', pressure: critical, llmHeld: true }).release === null, 'off releases nothing at idle either');
ok(planStageRelease({ mode: 'adaptive', boundary: 'transcribed', pressure: elevated, conversationContinues: true }).release === 'stt', 'the conversation hold is the LLM only: STT is still released before think');

// ── 2) Critical = the kernel's own verdict, never the steady state ──────────────────────────────────────
ok(assessCriticalPressure({ ok: true, freePercent: 21, vmPressureLevel: 2 }).critical === false, '21 % free with the kernel at "warning" (this host on every logged voice turn) is not critical');
ok(assessCriticalPressure({ ok: true, freePercent: 30, vmPressureLevel: 4 }).critical === true, "the kernel's critical state (level 4) is critical");
ok(assessCriticalPressure({ ok: true, freePercent: 9, vmPressureLevel: 2 }).why === 'free_9pct_below_12', 'free memory under the 12 % floor is critical');
ok(assessCriticalPressure({ ok: true, freePercent: 15, vmPressureLevel: 2 }, { SOLOMON_MEMORY_CRITICAL_PCT: '20' }).critical === true, 'SOLOMON_MEMORY_CRITICAL_PCT moves the floor');
ok(assessCriticalPressure({ ok: false }).critical === false, 'an unreadable kernel is never critical (no release on a guess)');
const three = parseMemoryReadout('21\ntotal = 8192.00M  used = 6654.12M  free = 1537.88M  (encrypted)\n2\n');
ok(three.ok && three.freePercent === 21 && three.swapUsedMB === 6654 && three.vmPressureLevel === 2, 'the three-key sysctl readout parses (free %, swap, kernel level)');
ok(parseMemoryReadout('40\ntotal = 6144.00M  used = 5000.00M  free = 1144.00M').vmPressureLevel === null, 'the two-key readout still parses (kernel level absent → null)');

{
  const seen = [];
  const exec = async (file, args) => { seen.push([file, ...args]); return '21\ntotal = 8192.00M  used = 6654.12M  free = 1537.88M\n4\n'; };
  const r = await readPipelinePressure({ backendUrl: 'http://127.0.0.1:3001', fetchImpl: async () => ({ ok: true, json: async () => ({ data: { pressure: true } }) }), exec });
  ok(r.signal === 'guardrail' && r.elevated === true && r.critical === true && r.criticalWhy === 'kernel_pressure_critical', 'guardrail says elevated; the one cheap sysctl decides critical');
  ok(seen.length === 1 && seen[0].includes('kern.memorystatus_vm_pressure_level'), "the kernel's pressure level is read in the same single sysctl");
  const steady = await readPipelinePressure({ backendUrl: 'http://127.0.0.1:3001', fetchImpl: async () => ({ ok: true, json: async () => ({ data: { pressure: true } }) }), exec: async () => '21\ntotal = 8192.00M  used = 6654.12M  free = 1537.88M\n2\n' });
  ok(steady.elevated === true && steady.critical === false, "this host's steady state: elevated, not critical");
  const noKernel = await readPipelinePressure({ backendUrl: 'http://127.0.0.1:3001', fetchImpl: async () => ({ ok: true, json: async () => ({ data: { pressure: true } }) }), exec: async () => { throw new Error('no sysctl'); } });
  ok(noKernel.elevated === true && noKernel.critical === false, 'guardrail readable, kernel not: elevated, never critical');
}

// ── 3) The pipeline object remembers the hold and lets go at idle ───────────────────────────────────────
{
  const calls = []; const logs = [];
  let pressure = elevated;
  const p = createVoicePipeline({ mode: 'adaptive', pressureTtlMs: 0, readPressure: async () => pressure, log: (tag, d) => logs.push({ tag, ...d }),
    stages: { llm: { release: () => { calls.push('llm'); return { released: ['qwen3:0.6b'] }; } } } });
  const a = await p.stageDone('answered', { conversationContinues: true, generation: 1 });
  ok(a.release === null && a.reason === 'held_for_conversation' && p.llmHeld === true && calls.length === 0, 'answered + hot window: held, nothing unloaded');
  ok(logs.some((l) => l.event === 'stage_held' && l.stage === 'llm' && l.reason === 'held_for_conversation' && l.critical === false), "the hold is logged ('[voice-pipeline]' stage_held) with the pressure it held through");
  const a2 = await p.stageDone('answered', { conversationContinues: true, generation: 2 });
  ok(a2.release === null && calls.length === 0, 'a second answer in the same conversation: still held (no cold reload between turns)');
  const idle = await p.stageDone('idle', { generation: 2 });
  ok(idle.release === 'llm' && idle.released === true && calls.join() === 'llm' && p.llmHeld === false, 'the conversation ended under pressure: released once, at idle');
  const again = await p.stageDone('idle');
  ok(again.reason === 'nothing_held' && calls.length === 1, 'a second idle has nothing held: no release, no pressure read');
  pressure = critical;
  const c = await p.stageDone('answered', { conversationContinues: true });
  ok(c.release === 'llm' && calls.length === 2 && p.llmHeld === false, 'critical pressure mid-conversation: released at answered');
}

// ── 4) The orchestrator: a two-turn conversation in the hot window ──────────────────────────────────────
function makeHarness(pressureRef) {
  const events = []; const loaded = new Set(); let maxLoaded = 0; let llmLoads = 0;
  const load = (s) => { if (s === 'llm' && !loaded.has('llm')) llmLoads += 1; loaded.add(s); maxLoaded = Math.max(maxLoaded, loaded.size); events.push(`load:${s}`); };
  const packet = (n) => ({ packetId: `grp:hold-${n}`, renderPlan: [], narrationPlan: [{ cueId: `cue:${n}`, sequenceIndex: 0, text: 'Paris is the capital of France.', requiresCommitIds: [] }] });
  let turn = 0;
  const stages = {
    stt: { release: () => { if (!loaded.has('stt')) return { released: false, why: 'not_loaded' }; loaded.delete('stt'); events.push('release:stt'); return { released: true }; } },
    llm: { release: async () => { if (!loaded.has('llm')) return { released: [] }; loaded.delete('llm'); events.push('release:llm'); return { released: ['qwen3:0.6b'] }; } },
    tts: { release: () => { if (!loaded.has('tts')) return { released: false, why: 'not_loaded' }; loaded.delete('tts'); events.push('release:tts'); return { released: true }; } },
  };
  const runners = {
    wake: { start: async () => ({ ok: true }), pushPcm: () => {}, stop: () => {} },
    vad: { start: async () => ({ ok: true }), pushPcm: () => {}, endOfTurn: async () => ({ ok: true, speechMs: 800 }), cancel: () => {} },
    stt: { transcribe: async () => { load('stt'); await settle(3); events.push('transcribed'); return { ok: true, result: { utteranceId: `u${turn}`, text: 'what is the capital of France?', language: 'en', durationMs: 900 } }; }, cancel: () => {} },
    governedTurn: { submit: async () => { turn += 1; load('llm'); await settle(10); events.push(`answered:${turn}`); return { ok: true, packet: packet(turn), responseId: `resp-${turn}`, missionId: 'm-1' }; } },
    render: { commit: async () => ({ ok: true, renderer: 'app-canvas', acks: [] }), cancel: () => {} },
    kokoro: { synthesize: async ({ request }) => { load('tts'); await settle(3); events.push(`synth:${request.cueId}`); return { ok: true, result: { responseId: request.responseId, cueId: request.cueId, sampleRate: 24000, channels: 1, durationMs: 900, runtimeVersion: 'kokoro-ane' } }; }, cancel: () => {} },
    playback: { play: async ({ cueId }) => { await settle(3); events.push(`play:${cueId}`); return { ok: true, audible: true }; }, stop: () => {}, pause: () => {}, resume: () => {} },
    pipeline: createVoicePipeline({ mode: 'adaptive', pressureTtlMs: 0, stages, readPressure: async () => pressureRef.value }),
  };
  return { runners, events, loaded, stats: () => ({ maxLoaded, llmLoads }) };
}
async function speak(o, first) {
  if (first) o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
  else assert.ok(o.hotWindowSpeech(), 'hot-window follow-up accepted');
  o.inputSpeechStarted({ audioStartMs: 1000, source: first ? 'wake' : 'hot_window' });
  o.ingestPcm(new Float32Array(480));
  o.inputSpeechStopped({ audioEndMs: 1800, speechMs: 800, source: first ? 'wake' : 'hot_window' });
  const r = await o.runCommandTurn({ source: first ? 'wake' : 'hot_window', liveEndpoint: { ok: true, speechMs: 800 } });
  await settle(25);
  return r;
}
{
  const pressure = { value: elevated };
  const h = makeHarness(pressure);
  const o = new PackagedSpeechOrchestrator({ runners: h.runners, registerOwner: () => ({ granted: true, release: () => {} }), config: { followUpWindowSeconds: 12, sourceClassification: 'TEST_FIXTURE' } });
  await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
  const r1 = await speak(o, true);
  ok(r1.ok === true && o.state === 'HOT_WINDOW', 'turn 1 answered and spoken; the hot window is open');
  ok(!h.events.includes('release:llm') && h.loaded.has('llm'), 'turn 1: the model that answered is still resident for the follow-up');
  ok(h.events.indexOf('release:stt') > -1 && h.events.indexOf('release:stt') < h.events.indexOf('answered:1'), 'turn 1: STT still released before think');
  ok(h.events.indexOf('release:tts') > h.events.indexOf('play:cue:1'), 'turn 1: TTS still released after the last cue played');
  const r2 = await speak(o, false);
  ok(r2.ok === true && h.stats().llmLoads === 1, 'turn 2 in the hot window: answered WITHOUT reloading the model (1 load for 2 answers)');
  ok(!h.events.includes('release:llm'), 'turn 2: still held');
  ok(h.stats().maxLoaded < 3, `STT + LLM + TTS never resident at once while the model is held (max ${h.stats().maxLoaded})`);
  o.hotWindowExpire();
  await settle(25);
  ok(o.state === 'ARMED_LOCAL' && h.events.at(-1) === 'release:llm' && !h.loaded.has('llm'), 'the hot window closed: the held model is released at idle, under pressure');
  const traced = o.getTrace().filter((e) => e.type === 'pipeline.stage_release').map((e) => e.boundary);
  ok(traced.includes('idle'), "the orchestrator trace records the idle release");
}
{
  const pressure = { value: critical };
  const h = makeHarness(pressure);
  const o = new PackagedSpeechOrchestrator({ runners: h.runners, registerOwner: () => ({ granted: true, release: () => {} }), config: { followUpWindowSeconds: 12, sourceClassification: 'TEST_FIXTURE' } });
  await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
  await speak(o, true);
  ok(h.events.indexOf('release:llm') > h.events.indexOf('answered:1') && h.events.indexOf('release:llm') < h.events.indexOf('load:tts'), 'critical pressure: the LLM is released before Kokoro loads, as before');
}
{
  const pressure = { value: elevated };
  const h = makeHarness(pressure);
  const o = new PackagedSpeechOrchestrator({ runners: h.runners, registerOwner: () => ({ granted: true, release: () => {} }), config: { followUpWindowSeconds: 0, sourceClassification: 'TEST_FIXTURE' } });
  await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
  await speak(o, true);
  ok(o.state === 'ARMED_LOCAL' && h.events.filter((e) => e === 'release:llm').length === 1 && h.events.indexOf('release:llm') < h.events.indexOf('load:tts'), 'no hot window configured: released at answered (before Kokoro), exactly once');
}

console.log(`PASS ${passed}/${passed} voice-conversation-hold: the one resident chat model is held through the hot window (no cold reload between follow-ups), released at idle under pressure or mid-conversation only under critical pressure; STT/TTS releases and strict unchanged`);

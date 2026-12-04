import assert from 'node:assert/strict';
import { PackagedSpeechOrchestrator } from '../../desktop/packaged-speech-orchestrator.mjs';
import { createVoicePipeline, planStageRelease, readPipelinePressure, voicePipelineMode, STAGE_DONE_AT } from '../../desktop/voice-pipeline.mjs';
import { releaseThinkingModels, OLLAMA_LOOPBACK } from '../../desktop/voice-make-room.mjs';

// THE VOICE PIPELINE (owner, 2026-10-06): "Pipeline, don't parallelize: transcribe → unload → think → unload →
// speak. Never hold STT + LLM + TTS in RAM at once." desktop/voice-pipeline.mjs decides per SOLOMON_VOICE_PIPELINE
// (strict | adaptive (default) | off) which finished stage to release at each boundary the orchestrator reports;
// adaptive acts only on the memory-pressure guardrail's signal. Fakes stand in for whisper, Ollama and Kokoro: each
// records when it is loaded (used) and released, so the test can prove the ORDER and that the three stages are
// never resident at once. No model, microphone or network is touched.

let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed += 1; console.log(`  ok  ${label}`); };
const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// ── 1) Mode + plan (pure) ─────────────────────────────────────────────────────────────────────────────
ok(voicePipelineMode({}) === 'adaptive', 'default mode is adaptive');
ok(voicePipelineMode({ SOLOMON_VOICE_PIPELINE: 'STRICT' }) === 'strict' && voicePipelineMode({ SOLOMON_VOICE_PIPELINE: 'off' }) === 'off', 'strict and off are honoured (case-insensitive)');
ok(voicePipelineMode({ SOLOMON_VOICE_PIPELINE: 'turbo' }) === 'adaptive', 'an unknown mode falls back to adaptive');
ok(STAGE_DONE_AT.transcribed === 'stt' && STAGE_DONE_AT.answered === 'llm' && STAGE_DONE_AT.spoken === 'tts', 'boundaries map to the stage just finished');
ok(['transcribed', 'answered', 'spoken'].every((b) => planStageRelease({ mode: 'strict', boundary: b }).release === STAGE_DONE_AT[b]), 'strict releases the finished stage at every boundary');
ok(['transcribed', 'answered', 'spoken'].every((b) => planStageRelease({ mode: 'off', boundary: b }).release === null), 'off releases nothing');
const calm = { known: true, elevated: false, signal: 'guardrail' };
const hot = { known: true, elevated: true, signal: 'guardrail' };
ok(planStageRelease({ mode: 'adaptive', boundary: 'answered', pressure: calm }).release === null, 'adaptive keeps stages warm without pressure');
ok(planStageRelease({ mode: 'adaptive', boundary: 'answered', pressure: { known: false, elevated: false } }).reason === 'pressure_unknown', 'adaptive never releases on an unknown reading');
const under = planStageRelease({ mode: 'adaptive', boundary: 'answered', pressure: hot });
ok(under.release === 'llm' && under.reason === 'memory_pressure:guardrail', 'adaptive under pressure releases the stage NOT needed next (the LLM before speak)');
ok(planStageRelease({ mode: 'adaptive', boundary: 'transcribed', pressure: hot }).release === 'stt', 'adaptive under pressure releases STT before think');
ok(planStageRelease({ mode: 'strict', boundary: 'bogus' }).release === null, 'an unknown boundary releases nothing');

// ── 2) The pipeline object: logging, caching, bounds ────────────────────────────────────────────────────
{
  const logs = []; const calls = [];
  const stages = {
    stt: { release: (o) => { calls.push(['stt', o.reason]); return { released: true, pid: 1 }; } },
    llm: { release: async () => { calls.push(['llm']); return { ok: true, released: ['qwen3:0.6b'] }; } },
    tts: { release: () => { calls.push(['tts']); return { released: false, why: 'busy' }; } },
  };
  const strict = createVoicePipeline({ mode: 'strict', stages, log: (tag, d) => logs.push({ tag, ...d }) });
  const r1 = await strict.stageDone('transcribed', { generation: 3 });
  ok(r1.released === true && calls[0][0] === 'stt' && calls[0][1] === 'pipeline_strict:transcribed', 'strict: STT released with a stage reason');
  const line = logs.find((l) => l.event === 'stage_release');
  ok(line.tag === '[voice-pipeline]' && line.stage === 'stt' && line.mode === 'strict' && line.reason === 'strict_pipeline' && line.boundary === 'transcribed' && line.generation === 3, 'every release is logged with stage, mode, reason and boundary');
  const r2 = await strict.stageDone('answered');
  ok(r2.released === true && logs.at(-1).models?.[0] === 'qwen3:0.6b', 'strict: the LLM release reports the model it unloaded');
  const r3 = await strict.stageDone('spoken');
  ok(r3.released === false && logs.at(-1).why === 'busy', 'a busy stage is not released, and the log says why');

  let reads = 0; const adaptiveCalls = [];
  const adaptiveStages = { stt: { release: () => { adaptiveCalls.push('stt'); return { released: true }; } }, llm: { release: () => { adaptiveCalls.push('llm'); return { released: ['m'] }; } } };
  let pressure = calm;
  const adaptive = createVoicePipeline({ mode: 'adaptive', stages: adaptiveStages, readPressure: async () => { reads += 1; return pressure; }, pressureTtlMs: 50 });
  const calmResult = await adaptive.stageDone('transcribed');
  ok(calmResult.release === null && adaptiveCalls.length === 0, 'adaptive, calm: nothing released');
  await adaptive.stageDone('answered');
  ok(reads === 1, 'one pressure reading stands in for "now" within its TTL');
  await settle(60);
  pressure = hot;
  const hotResult = await adaptive.stageDone('answered');
  ok(hotResult.released === true && adaptiveCalls.join() === 'llm' && reads === 2, 'adaptive, pressure: the LLM is released before speak');

  let offReads = 0;
  const off = createVoicePipeline({ mode: 'off', stages: adaptiveStages, readPressure: async () => { offReads += 1; return hot; } });
  ok((await off.stageDone('answered')).release === null && offReads === 0, 'off: nothing released, pressure never read');

  const hung = createVoicePipeline({ mode: 'strict', capMs: 80, stages: { stt: { release: () => new Promise(() => {}) }, llm: { release: () => { throw new Error('boom'); } } } });
  const t0 = Date.now();
  const timedOut = await hung.stageDone('transcribed');
  ok(timedOut.released === false && timedOut.outcome.why === 'release_timeout' && Date.now() - t0 < 1000, 'a hung release is bounded, never a stuck turn');
  ok((await hung.stageDone('answered')).released === false, 'a throwing release never throws into the turn');
  ok((await hung.stageDone('spoken')).outcome.why === 'no_release', 'a stage with nothing to release says so');
  const slowRead = createVoicePipeline({ mode: 'adaptive', capMs: 80, stages: adaptiveStages, readPressure: () => new Promise(() => {}) });
  ok((await slowRead.stageDone('answered')).reason === 'pressure_unknown', 'a pressure read that never answers counts as unknown (no release)');
}

// ── 3) The orchestrator drives the boundaries in the owner's order ──────────────────────────────────────
function makeTurnRunners(pipeline) {
  const events = []; const loaded = new Set(); let maxLoaded = 0;
  const load = (s) => { loaded.add(s); maxLoaded = Math.max(maxLoaded, loaded.size); events.push(`load:${s}`); };
  const packet = {
    packetId: 'grp:pipe-1', renderPlan: [],
    narrationPlan: [
      { cueId: 'cue:1', sequenceIndex: 0, text: 'Paris is the capital of France.', requiresCommitIds: [] },
      { cueId: 'cue:2', sequenceIndex: 1, text: 'It has been since the tenth century.', requiresCommitIds: [] },
    ],
  };
  const stages = {
    stt: { release: () => { if (!loaded.has('stt')) return { released: false, why: 'not_loaded' }; loaded.delete('stt'); events.push('release:stt'); return { released: true }; } },
    llm: { release: async () => { if (!loaded.has('llm')) return { released: [] }; loaded.delete('llm'); events.push('release:llm'); return { released: ['qwen3:0.6b'] }; } },
    tts: { release: () => { if (!loaded.has('tts')) return { released: false, why: 'not_loaded' }; loaded.delete('tts'); events.push('release:tts'); return { released: true }; } },
  };
  const runners = {
    wake: { start: async () => ({ ok: true }), pushPcm: () => {}, stop: () => {} },
    vad: { start: async () => ({ ok: true }), pushPcm: () => {}, endOfTurn: async () => ({ ok: true, speechMs: 800 }), cancel: () => {} },
    stt: { transcribe: async () => { load('stt'); await settle(5); events.push('transcribed'); return { ok: true, result: { utteranceId: 'u1', text: 'what is the capital of France?', language: 'en', durationMs: 900 } }; }, cancel: () => {} },
    governedTurn: { submit: async () => { load('llm'); await settle(20); events.push('answered'); return { ok: true, packet, responseId: 'resp-1', missionId: 'm-1' }; } },
    render: { commit: async () => ({ ok: true, renderer: 'app-canvas', acks: [] }), cancel: () => {} },
    kokoro: { synthesize: async ({ request }) => { load('tts'); await settle(5); events.push(`synth:${request.cueId}`); return { ok: true, result: { responseId: request.responseId, cueId: request.cueId, sampleRate: 24000, channels: 1, durationMs: 900, runtimeVersion: 'kokoro-ane' } }; }, cancel: () => {} },
    playback: { play: async ({ cueId }) => { await settle(5); events.push(`play:${cueId}`); return { ok: true, audible: true }; }, stop: () => {}, pause: () => {}, resume: () => {} },
    ...(pipeline ? { pipeline: pipeline(stages) } : {}),
  };
  return { runners, events, loaded, maxLoadedRef: () => maxLoaded };
}
async function runTurn(pipeline) {
  const h = makeTurnRunners(pipeline);
  const o = new PackagedSpeechOrchestrator({ runners: h.runners, registerOwner: () => ({ granted: true, release: () => {} }), config: { followUpWindowSeconds: 0, sourceClassification: 'TEST_FIXTURE' } });
  await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
  o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
  o.inputSpeechStarted({ audioStartMs: 1000, source: 'wake' });
  o.ingestPcm(new Float32Array(480));
  o.inputSpeechStopped({ audioEndMs: 1800, speechMs: 800, source: 'wake' });
  const result = await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 800 } });
  await settle(30); // the 'spoken' boundary is reported after the turn returns
  return { ...h, result, trace: o.getTrace() };
}
{
  const strict = await runTurn((stages) => createVoicePipeline({ mode: 'strict', stages }));
  const ev = strict.events; const at = (e) => ev.indexOf(e);
  ok(strict.result.ok === true, 'strict: the turn completes and speaks');
  ok(at('transcribed') < at('release:stt') && at('release:stt') < at('answered'), 'strict: transcribe → release STT → think');
  ok(at('answered') < at('release:llm') && at('release:llm') < at('load:tts'), 'strict: think → release the LLM → speak (before Kokoro loads)');
  ok(at('play:cue:2') < at('release:tts'), 'strict: speak → release TTS, only after the last cue played');
  ok(strict.maxLoadedRef() < 3 && strict.loaded.size === 0, `strict: STT + LLM + TTS were never resident at once (max ${strict.maxLoadedRef()}), nothing left loaded`);
  const traced = strict.trace.filter((e) => e.type === 'pipeline.stage_release').map((e) => e.stage);
  ok(['stt', 'llm', 'tts'].every((s) => traced.includes(s)), 'the orchestrator trace records each stage release');

  const calmTurn = await runTurn((stages) => createVoicePipeline({ mode: 'adaptive', stages, readPressure: async () => calm }));
  ok(calmTurn.result.ok === true && !calmTurn.events.some((e) => e.startsWith('release:')), 'adaptive, calm: every stage stays warm');
  const hotTurn = await runTurn((stages) => createVoicePipeline({ mode: 'adaptive', stages, readPressure: async () => hot }));
  const hev = hotTurn.events; const hat = (e) => hev.indexOf(e);
  ok(hotTurn.result.ok === true && hat('release:stt') > -1 && hat('release:llm') < hat('load:tts') && hat('release:tts') > hat('play:cue:2'), 'adaptive, pressure: the stage not needed next is released before the next one loads');
  const offTurn = await runTurn((stages) => createVoicePipeline({ mode: 'off', stages }));
  ok(offTurn.result.ok === true && !offTurn.events.some((e) => e.startsWith('release:')), 'off: today\'s behaviour, nothing released');
  const bare = await runTurn(null);
  ok(bare.result.ok === true && !bare.trace.some((e) => e.type === 'pipeline.stage_release'), 'no pipeline runner: the orchestrator is unchanged');
}

// ── 4) The LLM release: Solomon's resident model, loopback only, verified ───────────────────────────────
{
  const requests = [];
  let resident = [
    { name: 'qwen3:0.6b', expires_at: new Date(Date.now() + 2 * 3600e3).toISOString() },  // the voice model that answered
    { name: 'qwen3:1.7b', expires_at: new Date(Date.now() + 180e3).toISOString() },
    { name: 'someone-elses:7b', expires_at: new Date(Date.now() + 60e3).toISOString() },
    { name: 'qwen3:4b', expires_at: new Date(Date.now() + 30 * 24 * 3600e3).toISOString() },
  ];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/api/ps')) return { ok: true, json: async () => ({ models: resident }) };
    const { model } = JSON.parse(init.body);
    resident = resident.filter((m) => m.name !== model);
    return { ok: true, json: async () => ({ done: true }) };
  };
  const logs = [];
  const env = { SOLOMON_RELEASABLE_OLLAMA_MODELS: 'qwen3:1.7b,qwen3:4b' };
  const out = await releaseThinkingModels({ reason: 'pipeline_strict:answered', fetchImpl, env, log: (tag, d) => logs.push({ tag, ...d }) });
  const unloaded = requests.filter((r) => r.body).map((r) => r.body);
  ok(out.released.includes('qwen3:0.6b') && out.released.includes('qwen3:1.7b'), 'the voice model that answered (and Solomon\'s other idle model) are unloaded');
  ok(unloaded.every((b) => b.keep_alive === 0), 'unloaded with keep_alive 0 — Ollama\'s own API, no process signal');
  ok(!unloaded.some((b) => b.model === 'someone-elses:7b' || b.model === 'qwen3:4b'), 'never a model outside Solomon\'s roster, never a forever pin');
  ok(requests.every((r) => r.url.startsWith(OLLAMA_LOOPBACK)), 'loopback only');
  ok(logs.some((l) => l.tag === '[voice-room]' && l.event === 'release_llm' && l.reason === 'pipeline_strict:answered' && l.verified === true), 'logged with its reason and a verified /api/ps');
  const down = await releaseThinkingModels({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  ok(down.ok === false && down.released.length === 0, 'Ollama down: nothing released, never throws');
}

// ── 5) The pressure signal: the guardrail first, the desktop's own reading second ───────────────────────
{
  const seen = [];
  const guardrail = await readPipelinePressure({ backendUrl: 'http://127.0.0.1:3001', fetchImpl: async (url) => { seen.push(url); return { ok: true, json: async () => ({ ok: true, data: { pressure: true, voiceWindowOpen: true, signal: 'memory-pressure-guardrail' } }) }; } });
  ok(guardrail.elevated === true && guardrail.signal === 'guardrail' && seen[0] === 'http://127.0.0.1:3001/api/voice-tts/pipeline-state', 'reads the memory-pressure guardrail from the backend');
  const calmRead = await readPipelinePressure({ backendUrl: 'http://127.0.0.1:3001', fetchImpl: async () => ({ ok: true, json: async () => ({ data: { pressure: false } }) }) });
  ok(calmRead.known === true && calmRead.elevated === false, 'a calm guardrail reads as known, not elevated');
  const fallback = await readPipelinePressure({ backendUrl: 'http://127.0.0.1:3001', fetchImpl: async () => { throw new Error('busy'); },
    exec: async () => '12\ntotal = 6144.00M  used = 4900.00M  free = 1244.00M  (encrypted)\n' });
  ok(fallback.elevated === true && fallback.signal === 'desktop_kernel', 'backend unreachable: the desktop\'s make-room kernel reading stands in');
  const unknown = await readPipelinePressure({ backendUrl: 'http://127.0.0.1:3001', fetchImpl: async () => { throw new Error('busy'); }, exec: async () => { throw new Error('no sysctl'); } });
  ok(unknown.known === false && unknown.elevated === false, 'nothing readable: unknown, never elevated');
}

console.log(`PASS ${passed}/${passed} voice-pipeline: modes, plan, logged releases, bounded, owner's order (transcribe → release STT → think → release LLM → speak → release TTS), never all three resident, adaptive on the guardrail signal, LLM release, pressure fallback`);

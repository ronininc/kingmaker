import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

// Mission items 2/9/10/17: the ONE PackagedSpeechOrchestrator state machine.
// Drives the full sequence with deterministic in-memory runners and asserts the
// transition, ownership, sequence, cancellation, self-trigger, render-before-speak,
// hot-window, and temp-artifact invariants.

const url = new URL('../../desktop/packaged-speech-orchestrator.mjs', import.meta.url);
const runnerUrl = new URL('../../desktop/packaged-speech-runners.mjs', import.meta.url);

// A deterministic clock the test advances explicitly.
function makeClock() { const c = { t: 1000 }; const fn = () => c.t; fn.advance = (ms: number) => { c.t += ms; }; return fn as (() => number) & { advance: (ms: number) => void }; }

// Owner registry that enforces single-owner (mirrors voiceRuntimeController).
function makeOwnerRegistry(preclaimed: Set<string> = new Set()) {
  const held = new Map<string, string>();
  for (const k of preclaimed) held.set(k, 'someone-else');
  return (kind: string, id: string) => {
    if (held.has(kind) && held.get(kind) !== id) return { granted: false, release: () => {} };
    held.set(kind, id);
    return { granted: true, release: () => { if (held.get(kind) === id) held.delete(kind); } };
  };
}

// Fully deterministic happy-path runners. Each records calls for assertions.
function makeRunners(overrides: any = {}) {
  const calls: any = { wakePcm: 0, vadPcm: 0, vadEnd: 0, sttFinal: 0, sttCapturedFrames: 0, playbackStops: 0, kokoroCancels: 0, played: [] as string[] };
  const packet = {
    packetId: 'grp:test-1', sessionId: 'sess-v', tenantId: 'primary',
    renderPlan: [{ commitId: 'commit:A', sequenceIndex: 0, nodes: [{ nodeId: 'src1', kind: 'source', label: 's', accessibleText: 's' }], edges: [] }],
    narrationPlan: [{ cueId: 'cue:1', sequenceIndex: 0, text: 'The evidence is visible.', requiresCommitIds: ['commit:A'], highlight: { nodeIds: ['src1'], edgeIds: [], sourceIds: ['src1'], unknownIds: [], contradictionIds: [], proofGateIds: [] } }],
    createdAt: '2026-07-15T00:00:00Z',
  };
  return {
    calls,
    runners: {
      wake: { start: async () => ({ ok: true }), pushPcm: () => { calls.wakePcm += 1; }, stop: () => {} },
      vad: { start: async () => ({ ok: true }), pushPcm: () => { calls.vadPcm += 1; }, endOfTurn: async () => { calls.vadEnd += 1; return { ok: true, speechMs: 800 }; }, cancel: () => {} },
      stt: { transcribe: async ({ captured }: any) => { calls.sttFinal += 1; calls.sttCapturedFrames = captured.length; return ({ ok: true, tempArtifact: '/tmp/solomon-asr-x/capture.wav', result: { voiceSessionId: 'sess-v', utteranceId: 'utt-1', text: 'what evidence is currently visible?', language: 'en', confidenceClass: 'MEDIUM', durationMs: 820, modelId: 'ggml-tiny.en', modelDigest: 'sha', runtimeVersion: 'whisper.cpp', sequence: 1 } }); }, cancel: () => {} },
      governedTurn: {
        submit: async () => ({ ok: true, packet, responseId: 'resp-1', missionId: 'mission-1', ollamaReadiness: 'OLLAMA_PROVEN_LOCAL' }),
        ...(overrides.governedTurn || {}),
      },
      render: { commit: async () => ({ ok: true, renderer: 'app-canvas', acks: [{ ackId: 'ack:resp-1:commit:A', commitId: 'commit:A', missionId: 'mission-1', responseId: 'resp-1', evidenceIds: ['src1'], renderer: 'app-canvas', status: 'FALLBACK_COMMITTED', sequence: 0, timestamp: 't' }] }), cancel: () => {} },
      kokoro: { synthesize: async ({ request }: any) => ({ ok: true, tempArtifact: `/tmp/solomon-kokoro-${request.cueId}.wav`, result: { responseId: request.responseId, cueId: request.cueId, sampleRate: 24000, channels: 1, durationMs: 1400, audioDigest: 'sha-audio', runtimeVersion: 'kokoro-onnx', modelDigest: 'sha-model', sequence: request.sequence } }), cancel: () => { calls.kokoroCancels += 1; } },
      playback: { play: async ({ cueId }: any) => { calls.played.push(cueId); }, stop: () => { calls.playbackStops += 1; }, pause: () => {}, resume: () => {} },
      ...(overrides.runners || {}),
    },
  };
}

async function main(): Promise<void> {
  const { PackagedSpeechOrchestrator, ORCHESTRATOR_STATES, ORCHESTRATOR_OWNER_KINDS, isCompleteTranscriptCandidate, stripEchoedNarrationPrefix } =
    (await import(url.href)) as typeof import('../../desktop/packaged-speech-orchestrator.mjs');
  const { stripLeadingWakeInvocation } =
    (await import(runnerUrl.href)) as typeof import('../../desktop/packaged-speech-runners.mjs');

  console.log('\n=== PACKAGED SPEECH ORCHESTRATOR ===\n');
  let pass = 0;
  const ok = (n: string, c: boolean, d = '') => { assert.ok(c, `${n} ${d}`); pass += 1; console.log(`  PASS ${n}`); };

  // 1) Arm → ARMED_LOCAL, all owners claimed exactly once.
  {
    const clock = makeClock();
    const { runners } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12, sourceClassification: 'TEST_FIXTURE' } });
    ok('ORC-01 starts in STANDBY', o.current === 'STANDBY');
    const armed = await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a', missionId: 'mission-1' });
    ok('ORC-02 arm() → ARMED_LOCAL', armed === true && o.current === 'ARMED_LOCAL');
    const counts = o.ownerCounts();
    ok('ORC-03 exactly one owner for every orchestrator concern', ORCHESTRATOR_OWNER_KINDS.every((k) => counts[k] === 1));
  }

  // 1b) The BACKSTOP: any turn-level failure that still parks DEGRADED (render_commit_failed
  //     / no_narration) must be recoverable by the TAP-to-talk summon — a push_to_talk wake —
  //     exactly like a spoken wake, or one failed turn bricks voice until a manual re-arm
  //     (the operator's "I muted it and can't get it back" symptom; the mic UI even says
  //     "tap the mic to talk again"). Proves the recovery the main.mjs push-to-talk handler
  //     routes DEGRADED taps into instead of rejecting BUSY:DEGRADED. (governed_turn_failed
  //     itself no longer parks DEGRADED — see ORC-41 — but fail() remains the render/narration
  //     path, and this asserts the summon-recovery contract for it via a direct fail().)
  {
    const o = new PackagedSpeechOrchestrator({ runners: makeRunners().runners, clock: makeClock(), registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    ok('ORC-42 armed before failure', o.current === 'ARMED_LOCAL');
    o.fail('degraded', 'render_commit_failed'); // a still-terminal turn failure
    ok('ORC-42B a still-terminal turn failure parks the pipeline in DEGRADED', o.current === 'DEGRADED');
    const tapped = o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'push_to_talk' });
    ok('ORC-42C tap-to-talk (push_to_talk) recovers a DEGRADED pipeline and accepts the wake', tapped === true && o.current === 'WAKE_ACCEPTED');

    const o2 = new PackagedSpeechOrchestrator({ runners: makeRunners().runners, clock: makeClock(), registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12, sourceClassification: 'TEST_FIXTURE' } });
    await o2.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o2.fail('degraded', 'no_narration');
    const spoken = o2.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    ok('ORC-42D spoken wake recovers a DEGRADED pipeline too (parity across summon gestures)', spoken === true && o2.current === 'WAKE_ACCEPTED');
  }

  // 2b) Streaming PCM endpoint lifecycle: speech start/stop commits the turn and
  // the batch endOfTurn detector is not run a second time.
  {
    const clock = makeClock();
    const { runners, calls } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    o.inputSpeechStarted({ audioStartMs: 1000, source: 'wake' });
    o.ingestPcm(new Float32Array(480));
    o.inputSpeechStopped({ audioEndMs: 1800, speechMs: 800, source: 'wake' });
    const res = await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 800 } });
    const types = o.getTrace().map((event) => event.type);
    ok('ORC-07B streaming speech start/stop commits one input turn', res.ok === true && types.includes('input_audio_buffer.speech_started') && types.includes('input_audio_buffer.speech_stopped') && types.includes('input_audio_buffer.committed'));
    ok('ORC-07C committed streaming endpoint bypasses duplicate batch VAD', calls.vadEnd === 0);
  }

  // 2c) Semantic endpointing must preserve an unfinished command through the
  // kind of deliberate pause that previously clipped live operator speech.
  {
    const clock = makeClock();
    const partial = { text: 'make a commercial showing what you can do and' };
    const { runners } = makeRunners({ runners: { stt: {
      transcribe: async () => ({ ok: false, reason: 'unused' }),
      transcribePartial: async () => ({ ok: true, result: partial }),
      cancel: () => {},
    } } });
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    for (let i = 0; i < 20; i += 1) o.ingestPcm(new Float32Array(480));
    o.requestInterimTranscript();
    await new Promise((resolve) => setTimeout(resolve, 0));
    ok('ORC-07D unfinished semantic clause survives a long thinking pause', o.semanticSilenceThreshold(1900) >= 6000);
    partial.text = "what's time";
    o.partialTranscriptText = partial.text;
    o.partialTranscriptUpdatedAtMs = Date.now() - 1300;
    ok('ORC-07D2 active speech prevents a stable partial from ending capture', o.semanticEndpointReady(Date.now(), 496) === false);
    ok('ORC-07D3 stable complete language ends capture only after acoustic speech stops', o.semanticEndpointReady(Date.now(), 1200) === true);
    // Noisy room (live 2026-10-02: 22 s of dead air after a finished request): language that two
    // finished rolling passes re-heard unchanged for 4 s closes the turn even with the acoustic bar lit.
    partial.text = 'open the crm and show me my newest leads';
    o.partialTranscriptText = '';
    o.requestInterimTranscript();
    await new Promise((resolve) => setTimeout(resolve, 0));
    o.partialTranscriptUpdatedAtMs = Date.now() - 4500;
    ok('ORC-07D3a one stable pass is not proof enough while the room is loud', o.semanticEndpointReady(Date.now(), 300) === false);
    partial.text = 'Open the CRM and show me my newest leads.';
    for (let i = 0; i < 2; i += 1) { o.requestInterimTranscript(); await new Promise((resolve) => setTimeout(resolve, 0)); }
    ok('ORC-07D3b two passes re-hearing the same words close a noisy-room turn', o.semanticEndpointReady(Date.now(), 300) === true);
    partial.text = 'leads';
    o.partialPassesSinceChange = 0;
    for (let i = 0; i < 3; i += 1) { o.requestInterimTranscript(); await new Promise((resolve) => setTimeout(resolve, 0)); }
    ok('ORC-07D3c a regressed (shorter) pass is never counted as the operator being done', o.semanticEndpointReady(Date.now(), 300) === false);
    ok('ORC-07D4 Whisper filler cannot become an endpoint or authoritative command', isCompleteTranscriptCandidate('Thank you.') === false && isCompleteTranscriptCandidate('Thanks for watching.') === false);
    // Live 2026-10-02: Solomon's own last sentence led the operator's answer and was searched.
    const said = "I heard the request, but I cannot safely infer the workflow yet. No execution was performed.";
    ok('ORC-07F1 an echoed head of Solomon\'s own line is cut, the operator\'s words kept',
      stripEchoedNarrationPrefix('No execution was performed. Yeah, Solomon, this was a research request.', said) === 'Yeah, Solomon, this was a research request.');
    ok('ORC-07F2 two shared words are not an echo', stripEchoedNarrationPrefix('the workflow map please', said) === 'the workflow map please');
    ok('ORC-07F3 words Solomon said, but not at the head, stay', stripEchoedNarrationPrefix('research it, no execution was performed', said) === 'research it, no execution was performed');
    ok('ORC-07F4 a capture that is ALL echo leaves nothing', stripEchoedNarrationPrefix('cannot safely infer the workflow yet.', said) === '');
    ok('ORC-07D5 a clipped grammatical tail cannot become an authoritative command', isCompleteTranscriptCandidate("what's the") === false && isCompleteTranscriptCandidate("what's the time") === true);
  }

  // 2d) A fluent "Hey Solomon, what's ..." invocation crosses the wake
  // detector boundary. The bounded wake pre-roll must reach STT, otherwise the
  // opening command words are discarded before transcription begins.
  {
    ok('ORC-07D6 acoustic wake aliases are stripped without touching mid-sentence mentions',
      stripLeadingWakeInvocation('A Solomon what happened in AI this week', ['Solomon']) === 'what happened in AI this week'
      && stripLeadingWakeInvocation('Ay Solomon, what happened in AI this week', ['Solomon']) === 'what happened in AI this week'
      && stripLeadingWakeInvocation('Tell me what I do', ['Solomon']) === 'Tell me what I do');
  }
  {
    const clock = makeClock();
    const { runners, calls } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, preRollMaxFrames: 100, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    for (let i = 0; i < 80; i += 1) o.ingestPcm(new Float32Array(480));
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    for (let i = 0; i < 20; i += 1) o.ingestPcm(new Float32Array(480));
    const res = await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 600 } });
    const ended = o.getTrace().find((event) => event.type === 'vad.speech_ended');
    ok('ORC-07E wake-boundary onset reaches STT without old ambient audio', res.ok === true && calls.sttCapturedFrames === 70 && ended?.onsetMerged === 50);
  }

  // 2d2) Mute-to-commit / push-to-talk = the operator's deliberate commit. A transcript that merely
  // SOUNDS unfinished ("... and the") is still theirs and must reach the governed turn; only automatic
  // endpoints keep the unfinished-tail guard (2026-09-28: live commands were silently dropped).
  for (const [label, ctx, expectOk] of [
    ['ORC-07E2 mute-committed unfinished tail still submits', { source: 'wake', liveEndpoint: { ok: true, speechMs: 900, committedBy: 'mute' } }, true],
    ['ORC-07E3 push-to-talk unfinished tail still submits', { source: 'push_to_talk', liveEndpoint: { ok: true, speechMs: 900 } }, true],
    ['ORC-07E4 automatic endpoint unfinished tail is still dropped', { source: 'wake', liveEndpoint: { ok: true, speechMs: 900, committedBy: 'silence' } }, false],
  ] as const) {
    const clock = makeClock();
    const { runners } = makeRunners();
    runners.stt.transcribe = async () => ({ ok: true, result: { text: 'open ronininc and show me the leads and the' } });
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: `tail-${label}`, audioSessionId: `tail-a-${label}` });
    for (let i = 0; i < 40; i += 1) o.ingestPcm(new Float32Array(480));
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    for (let i = 0; i < 24; i += 1) o.ingestPcm(new Float32Array(480));
    const res: any = await o.runCommandTurn(ctx as any);
    ok(label, expectOk ? res.reason !== 'stt_incomplete' : res.reason === 'stt_incomplete');
  }

  // 2e) A completed rolling Whisper result is the final transcript for the same
  // committed PCM. Running batch Whisper again is duplicate work and was a
  // measured four-second penalty on the simplest weather question.
  {
    const clock = makeClock();
    const { runners, calls } = makeRunners();
    let rollingFrames = 0;
    runners.stt.transcribePartial = async ({ captured }: any) => {
      rollingFrames = captured.length;
      return { ok: true, result: { text: "what's the weather like today" } };
    };
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    for (let i = 0; i < 80; i += 1) o.ingestPcm(new Float32Array(480));
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    for (let i = 0; i < 24; i += 1) o.ingestPcm(new Float32Array(480));
    o.requestInterimTranscript();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const res = await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 720 } });
    const reused = o.getTrace().find((event) => event.type === 'stt.rolling_reused');
    ok('ORC-07F completed rolling transcript includes wake onset and skips duplicate final Whisper', res.ok === true && rollingFrames === 74 && calls.sttFinal === 0 && reused?.textLength === 29);
  }

  // A later rolling pass may contain only the newest phrase on long/noisy
  // speech. It must not erase the fuller hypothesis assembled from the same PCM.
  {
    const clock = makeClock();
    const { runners } = makeRunners();
    const hypotheses = [
      'update every sheet with the changes from this discussion',
      'discussion',
    ];
    runners.stt.transcribePartial = async () => ({ ok: true, result: { text: hypotheses.shift() || '' } });
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: 'rolling-regression-v', audioSessionId: 'rolling-regression-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    for (let i = 0; i < 24; i += 1) o.ingestPcm(new Float32Array(480));
    o.requestInterimTranscript();
    await new Promise((resolve) => setTimeout(resolve, 0));
    o.requestInterimTranscript();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const res = await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 720 } });
    const ignored = o.getTrace().find((event) => event.type === 'input_audio_transcription.regression_ignored');
    ok('ORC-07G rolling transcript regression cannot replace the fuller utterance', res.ok === true && ignored?.candidateLength === 10 && ignored?.retainedLength === 56);
  }

  // 2) Full happy turn, render-before-speak ordering, ends in HOT_WINDOW.
  {
    const clock = makeClock();
    const { runners, calls } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.ingestPcm(new Float32Array(480)); o.ingestPcm(new Float32Array(480));
    ok('ORC-04 pre-wake PCM routes to wake only', calls.wakePcm === 2 && calls.vadPcm === 0);
    ok('ORC-05 wake accept → WAKE_ACCEPTED', o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' }) === true && o.current === 'WAKE_ACCEPTED');
    // In WAKE_ACCEPTED, PCM must actually route to the VAD runner (not to wake).
    const vadBefore = calls.vadPcm;
    o.ingestPcm(new Float32Array(480)); o.ingestPcm(new Float32Array(480));
    ok('ORC-07 post-wake PCM routes to VAD (real increment, not >=0)', calls.vadPcm === vadBefore + 2 && calls.wakePcm === 2);
    const res = await o.runCommandTurn({ personalityProfile: 'professional' });
    ok('ORC-06 full turn ok', res.ok === true && res.finalState === 'HOT_WINDOW');
    ok('ORC-08 exactly one cue played', calls.played.length === 1 && calls.played[0] === 'cue:1');
    // render.committed must precede narration.synthesized AND playback.cue_start.
    const trace = o.getTrace();
    const iRender = trace.findIndex((e) => e.type === 'render.committed');
    const iSynth = trace.findIndex((e) => e.type === 'narration.synthesized');
    const iPlay = trace.findIndex((e) => e.type === 'playback.cue_start');
    ok('ORC-09 render commit precedes synth (render-before-speak)', iRender >= 0 && iSynth > iRender);
    ok('ORC-10 render commit precedes playback', iRender >= 0 && iPlay > iRender);
    // sequence monotonicity across the whole trace.
    const seqs = trace.map((e) => e.sequence);
    ok('ORC-11 emitted sequence strictly monotonic', seqs.every((s, i) => i === 0 || s > seqs[i - 1]));
    // trace carries no raw transcript text.
    ok('ORC-12 trace carries no raw transcript text', !JSON.stringify(trace).includes('what evidence is currently visible?'));
    // temp artifacts tracked (STT wav + kokoro wav).
    ok('ORC-13 temp artifacts tracked for cleanup', o.outstandingTempArtifacts().length === 2);
    // hot window expiry → ARMED_LOCAL.
    clock.advance(13000); o.hotWindowExpire();
    ok('ORC-14 hot-window expiry → ARMED_LOCAL', o.current === 'ARMED_LOCAL');
  }

  // An opening line must not wait behind a later evidence-bound cue. Hold the
  // renderer unresolved to prove ordering, not a machine-dependent time budget.
  for (const outcome of ['committed', 'failed', 'interrupted']) {
    const base = makeRunners();
    const governed = await base.runners.governedTurn.submit();
    governed.packet.narrationPlan.unshift({ ...governed.packet.narrationPlan[0],
      cueId: 'opening', sequenceIndex: 0, text: 'Here is the result.', requiresCommitIds: [],
    });
    governed.packet.narrationPlan[1].sequenceIndex = 1;
    let finishRender!: (value: any) => void;
    const committed = await base.runners.render.commit();
    const renderWait = new Promise(resolve => { finishRender = resolve; });
    const runners: any = base.runners;
    runners.governedTurn.submit = async () => governed;
    runners.render.commit = () => renderWait;
    const synthesized: string[] = [];
    const synthesize = runners.kokoro.synthesize;
    runners.kokoro.synthesize = (args: any) => { synthesized.push(args.request.cueId); return synthesize(args); };
    const o = new PackagedSpeechOrchestrator({ runners, clock: makeClock(), registerOwner: makeOwnerRegistry() });
    await o.arm({ voiceSessionId: 'latency-v', audioSessionId: 'latency-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    const turn = o.runCommandTurn({});
    // Drain immediate work while leaving the evidence promise intentionally pending.
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(base.calls.played, ['opening'], 'A later evidence cue blocked the ready opening line');
    assert.deepEqual(synthesized, ['opening'], 'Evidence-bound synthesis must still wait for its commit');
    if (outcome === 'interrupted') o.requestInterrupt({ phraseId: 'solomon_stop' });
    finishRender(outcome === 'failed' ? { ok: false, acks: [], reason: 'test_missing_evidence' } : committed);
    const result = await turn;
    assert.deepEqual(base.calls.played, outcome === 'committed' ? ['opening', 'cue:1'] : ['opening']);
    assert.deepEqual(synthesized, outcome === 'committed' ? ['opening', 'cue:1'] : ['opening']);
    assert.equal(result.ok, outcome !== 'interrupted');
    ok(`ORC-LATENCY ${outcome}: ready opening plays immediately; evidence/cancellation gates retained`, true);
    o.dispose();
  }

  // 3) Self-trigger suppression: "Hey Solomon" during SPEAKING is suppressed.
  {
    const clock = makeClock();
    const { runners } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry() });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 }); (o as any).state = 'SPEAKING';
    const before = o.snapshot().counters.selfTriggerSuppressed;
    const r = o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'tts_playback', sequence: 2 });
    ok('ORC-15 self-trigger "Hey Solomon" during SPEAKING suppressed', r === false && o.snapshot().counters.selfTriggerSuppressed === before + 1 && o.current === 'SPEAKING');
  }

  // 4) Interrupt during SPEAKING: stops playback, preserves packet, → HOT_WINDOW.
  {
    const clock = makeClock();
    const { runners, calls } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12 } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    // Drive to SPEAKING by hand-injecting a turn that we interrupt mid-playback.
    (o as any).state = 'SPEAKING'; (o as any).lastPacket = { packetId: 'grp:test-1' }; (o as any).responseId = 'resp-1'; (o as any).lastAcks = [{ commitId: 'commit:A' }];
    const genBefore = o.snapshot().generation;
    const interrupted = o.requestInterrupt({ phraseId: 'solomon_stop', detectedAtMs: clock() });
    ok('ORC-16 interrupt accepted from SPEAKING', interrupted === true);
    ok('ORC-17 interrupt stopped the one playback stream + bumped generation', calls.playbackStops === 1 && o.snapshot().generation === genBefore + 1);
    ok('ORC-18 interrupt → HOT_WINDOW (canonical state machine)', o.current === 'HOT_WINDOW');
    const interruptEv = o.getTrace().find((e) => e.type === 'transition' && e.reason === 'interrupt');
    ok('ORC-19 interrupt preserved packet/response/mission/acks', !!interruptEv && interruptEv.preservedPacketId === 'grp:test-1' && interruptEv.preservedResponseId === 'resp-1' && interruptEv.preservedAcks === 1);
    // A late stage result from the superseded generation is rejected.
    const stale = o.validateInbound({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a', generation: genBefore, sequence: 99 }, 'stt');
    ok('ORC-20 late result from superseded generation rejected', stale.ok === false && stale.reason === 'superseded_generation');
  }

  // 5) Inbound validation: wrong session, out-of-order, duplicate.
  {
    const clock = makeClock();
    const { runners } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry() });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    ok('ORC-21 wrong voice session rejected', o.validateInbound({ voiceSessionId: 'other', sequence: 1 }, 'wake').reason === 'wrong_voice_session');
    ok('ORC-22 wrong audio session rejected', o.validateInbound({ voiceSessionId: 'sess-v', audioSessionId: 'other', sequence: 1 }, 'wake').reason === 'wrong_audio_session');
    o.validateInbound({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a', generation: 0, sequence: 5 }, 'vad');
    ok('ORC-23 out-of-order (<= last) sequence rejected', o.validateInbound({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a', generation: 0, sequence: 5 }, 'vad').reason === 'stale_or_duplicate_sequence');
    ok('ORC-23b lower sequence rejected', o.validateInbound({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a', generation: 0, sequence: 3 }, 'vad').reason === 'stale_or_duplicate_sequence');
  }

  // 6) Illegal transition rejected (out-of-order transitions).
  {
    const { runners } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry() });
    // From STANDBY you cannot jump straight to SPEAKING.
    ok('ORC-24 illegal transition STANDBY→SPEAKING rejected', o.transition('SPEAKING', 'illegal') === false && o.current === 'STANDBY');
    ok('ORC-25 DEGRADED reachable from any state (failure escape)', o.transition('DEGRADED', 'x') === true && o.current === 'DEGRADED');
  }

  // 7) Owner duplicate → arm fails DEGRADED (fail closed).
  {
    const { runners } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(new Set(['narration'])) });
    const armed = await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    ok('ORC-26 duplicate owner (narration held elsewhere) → arm fails, DEGRADED', armed === false && o.current === 'DEGRADED');
  }

  // 8) followUpWindowSeconds = 0 → SPEAKING goes straight to ARMED_LOCAL.
  {
    const { runners } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0 } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    const res = await o.runCommandTurn({});
    ok('ORC-27 no hot window (0s) → turn ends ARMED_LOCAL', res.ok === true && res.finalState === 'ARMED_LOCAL');
  }

  // 9) Wake runtime unavailable → arm fails DEGRADED (never armed from model existence).
  {
    const { runners } = makeRunners();
    runners.wake.start = async () => ({ ok: false });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry() });
    const armed = await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    ok('ORC-28 wake runtime unavailable → DEGRADED, not ARMED_LOCAL', armed === false && o.current === 'DEGRADED');
  }

  // 9b) Speaker-consistency gate: enroll the addressed speaker; reject an unrelated voice / TV
  // speech BEFORE the governed submit; re-accept the addressed speaker; reset clears enrollment.
  {
    const clock = makeClock();
    let nextEmbedding: number[] | null = [1, 0, 0]; // the addressed speaker's voiceprint
    const { runners } = makeRunners({ runners: { speaker: { identify: async () => ({ embedding: nextEmbedding }) } } });
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    const lastDecision = () => o.getTrace().filter((e) => e.type === 'speaker.decision').pop();

    // Turn 1: the addressed speaker → enrolls + the turn proceeds normally.
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    const t1 = await o.runCommandTurn({ personalityProfile: 'professional' });
    const d1 = lastDecision();
    ok('ORC-30 first utterance enrolls the addressed speaker + turn proceeds', t1.ok === true && !!d1 && d1.enrolled === true && d1.accepted === true);

    // Turn 2: a DIFFERENT voice (another person / a TV). In the single-operator
    // DEFAULT, speaker identity is PERSONALIZE-ONLY and never gates the action
    // (locked identity-gating doctrine): the mismatch is measured and surfaced as an
    // ADVISORY (identityUsedForAuthorization:false), but the already-transcribed
    // command still PROCEEDS — discarding it would make the orb inert whenever
    // Solomon's own narration poisoned the centroid. It must not enroll the
    // interloper either, proven by Turn 3. Strict rejection is ORC-31B.
    nextEmbedding = [0, 1, 0]; // orthogonal ⇒ cosine 0 ⇒ mismatch
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 2 });
    const t2 = await o.runCommandTurn({ personalityProfile: 'professional' });
    const d2 = lastDecision();
    const advisory2 = o.getTrace().filter((e) => e.type === 'speaker.advisory_open').pop();
    ok('ORC-31 measured mismatch is advisory-only by default and does NOT gate the command', t2.ok === true && !!d2 && d2.accepted === false && d2.reason === 'unrelated_voice' && !!advisory2 && advisory2.identityUsedForAuthorization === false);

    // Turn 3: the addressed speaker returns → accepted again (interloper didn't poison the centroid).
    nextEmbedding = [1, 0, 0];
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 3 });
    const t3 = await o.runCommandTurn({ personalityProfile: 'professional' });
    ok('ORC-32 addressed speaker re-accepted after an interloper', t3.ok === true);

    // Session end clears the enrolled speaker.
    o.resetSpeakerSession();
    ok('ORC-33 resetSpeakerSession clears enrollment', (o as any).speakerGate.enrolled === false);
  }

  // 9a-strict) A STRICT multi-person session (speakerIsolationRequired:true) DOES
  // reject a measured mismatch as noise before the governed submit — the guarantee
  // ORC-31 asserted before speaker-ID became personalize-only-by-default. Kept under
  // test here, now correctly gated behind the opt-in config (the only place identity
  // may gate an action) rather than firing on every single-operator turn.
  {
    const clock = makeClock();
    let nextEmbedding: number[] | null = [1, 0, 0]; // the addressed speaker's voiceprint
    const { runners } = makeRunners({ runners: { speaker: { identify: async () => ({ embedding: nextEmbedding }) } } });
    const o = new PackagedSpeechOrchestrator({ runners, clock, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12, sourceClassification: 'TEST_FIXTURE', speakerIsolationRequired: true } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    const s1 = await o.runCommandTurn({ personalityProfile: 'professional' }); // addressed speaker enrolls + proceeds
    nextEmbedding = [0, 1, 0]; // orthogonal ⇒ mismatch
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 2 });
    const s2 = await o.runCommandTurn({ personalityProfile: 'professional' });
    ok('ORC-31B strict isolation rejects a measured mismatch as noise before governed submit', s1.ok === true && s2.ok === false && s2.reason === 'speaker_mismatch' && o.current === 'ARMED_LOCAL');
  }

  // 9bb) Two concurrent room conversations are separated as a graph of speaker
  // slices before STT. Only the enrolled operator's slice may reach transcription.
  {
    let transcribedFrames = 0;
    let enrolled = false;
    const { runners } = makeRunners({ runners: {
      speaker: { identify: async ({ utteranceId }: any) => {
        if (!enrolled) { enrolled = true; return { embedding: [1, 0, 0] }; }
        return { embedding: String(utteranceId || '').endsWith('-1') ? [0, 1, 0] : [1, 0, 0] };
      } },
      stt: { transcribe: async ({ captured }: any) => {
        transcribedFrames = captured.length;
        return { ok: true, result: { voiceSessionId: 'sess-v', utteranceId: 'utt-multi', text: 'dime el clima hoy', language: 'und', confidenceClass: 'UNAVAILABLE', durationMs: 1200, modelId: 'ggml-base.bin', sequence: 1 } };
      }, cancel: () => {} },
    } });
    // Segment filtering discards a non-addressed speaker's slice — that is identity
    // gating an action, so it is a STRICT-isolation-only feature (speakerIsolationRequired).
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, speakerIsolationRequired: true } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    await o.runCommandTurn({}); // enroll operator
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 2 });
    for (let i = 0; i < 80; i += 1) o.ingestPcm(new Float32Array(480));
    const result = await o.runCommandTurn({});
    const filtered = o.getTrace().filter((e) => e.type === 'speaker.segments_filtered').pop();
    ok('ORC-32B concurrent conversation slices keep only the addressed speaker before multilingual STT', result.ok === true && transcribedFrames === 40 && filtered?.accepted === 1 && filtered?.rejected === 1);
  }

  // 9c) No speaker runner ⇒ gate is a no-op (graceful degradation, existing behavior preserved).
  {
    const { runners } = makeRunners(); // no speaker runner
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0 } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    const res = await o.runCommandTurn({});
    ok('ORC-34 no speaker runner → turn proceeds unchanged (no speaker.decision)', res.ok === true && o.getTrace().every((e) => e.type !== 'speaker.decision'));
  }

  // 9d) Production strict isolation fails closed when the embedding lane is missing or fails.
  {
    const { runners } = makeRunners();
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, speakerIsolationRequired: true } });
    await o.arm({ voiceSessionId: 'strict-v', audioSessionId: 'strict-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    const res = await o.runCommandTurn({});
    const decision = o.getTrace().find((e) => e.type === 'speaker.decision');
    ok('ORC-35 strict isolation rejects speech when speaker runtime is unavailable', res.ok === false && res.reason === 'speaker_isolation_unavailable' && decision?.reason === 'speaker_runtime_unavailable');
  }
  {
    const { runners } = makeRunners({ runners: { speaker: { identify: async () => ({ embedding: null }) } } });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, speakerIsolationRequired: true } });
    await o.arm({ voiceSessionId: 'strict-v', audioSessionId: 'strict-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    const res = await o.runCommandTurn({});
    ok('ORC-36 strict isolation rejects a missing embedding before governed submission', res.ok === false && res.reason === 'speaker_isolation_unavailable');
  }
  {
    const { runners } = makeRunners({ runners: { speaker: { identify: async () => ({ embedding: null }) } } });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, speakerIsolationRequired: true } });
    await o.arm({ voiceSessionId: 'clap-v', audioSessionId: 'clap-a' });
    o.onWakeEvent({ phraseId: 'clap_session', sequence: 1 });
    const res = await o.runCommandTurn({ source: 'session' });
    const degraded = o.getTrace().find((e) => e.type === 'speaker.degraded_open');
    ok('ORC-36B an explicit clap turn survives a first-embedding race without weakening later mismatch gates', res.ok === true && degraded?.reason === 'operator_clap_authorized_first_turn');
  }

  // 10) All 17 mission states are modelled.
  // 9e) A final-pass miss must recover the rolling transcript from the same PCM.
  {
    let submitted = '';
    const { runners } = makeRunners({ runners: { stt: {
      transcribePartial: async () => ({ ok: true, result: { text: 'make the commercial from all current capabilities' } }),
      transcribe: async () => ({ ok: false, reason: 'empty_transcript' }),
      cancel: () => {},
    } }, governedTurn: { submit: async ({ transcript }: any) => {
      submitted = transcript.text;
      return makeRunners().runners.governedTurn.submit();
    } } });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0 } });
    await o.arm({ voiceSessionId: 'recover-v', audioSessionId: 'recover-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    for (let i = 0; i < 20; i += 1) o.ingestPcm(new Float32Array(480));
    o.requestInterimTranscript();
    const res = await o.runCommandTurn({});
    ok('ORC-37 completed rolling STT becomes the authoritative transcript without a duplicate final pass', res.ok === true && submitted === 'make the commercial from all current capabilities' && o.getTrace().some((e) => e.type === 'stt.rolling_reused'));
  }

  // 9e2) PROGRESS while the answer is being worked (operator 2026-10-02: "too silent to know what's
  // happening"): a slow governed turn gets spoken progress beats, capped, and then the real answer.
  {
    const lines: string[] = [];
    const base = makeRunners();
    const { runners, calls } = makeRunners({
      governedTurn: { submit: async () => { await new Promise((resolve) => setTimeout(resolve, 400)); return base.runners.governedTurn.submit(); } },
      runners: { progress: { synthesize: async ({ index }: any) => {
        const text = index === 0 ? 'Research is on it.' : 'Still working on it.';
        lines.push(text);
        return { ok: true, result: { responseId: 'p', cueId: `p${index}`, sampleRate: 24000, channels: 1, durationMs: 900, nativeText: text } };
      } } },
    });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, progressFirstMs: 5, progressEveryMs: 10, progressMaxLines: 2 } });
    await o.arm({ voiceSessionId: 'prog-v', audioSessionId: 'prog-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    const res = await o.runCommandTurn({});
    const progressPlayed = calls.played.filter((id: string) => id.startsWith('progress:'));
    ok('ORC-37P1 a slow answer gets spoken progress beats, capped at the configured max', progressPlayed.length === 2 && lines.length === 2, JSON.stringify(calls.played));
    ok('ORC-37P2 the real answer still plays after the progress beats', res.ok === true && calls.played.some((id: string) => !id.startsWith('progress:') && !id.startsWith('ack:')));
    ok('ORC-37P3 progress beats come BEFORE the answer', calls.played.findIndex((id: string) => id.startsWith('progress:')) < calls.played.findIndex((id: string) => !id.startsWith('progress:') && !id.startsWith('ack:')));
  }
  {
    let asked = 0;
    const { runners, calls } = makeRunners({ runners: { progress: { synthesize: async () => { asked += 1; return null; } } } });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, progressFirstMs: 5000 } });
    await o.arm({ voiceSessionId: 'prog-fast-v', audioSessionId: 'prog-fast-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    const res = await o.runCommandTurn({});
    ok('ORC-37P4 a fast answer gets no progress line at all', res.ok === true && asked === 0 && !calls.played.some((id: string) => id.startsWith('progress:')));
  }

  // 9f) Client/input rejection is turn-local and cannot poison the voice session.
  {
    const { runners } = makeRunners({ governedTurn: { submit: async () => ({ ok: false, reason: 'evaluation_http:422', failureClass: 'input', recoverable: true }) } });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12 } });
    await o.arm({ voiceSessionId: 'recover-v', audioSessionId: 'recover-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    const res = await o.runCommandTurn({});
    ok('ORC-38 recoverable governed 4xx returns to ARMED_LOCAL instead of DEGRADED', res.reason === 'governed_recoverable' && o.current === 'ARMED_LOCAL');
    ok('ORC-39 next wake is accepted without rearming the runtime', o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 2 }) === true && o.current === 'WAKE_ACCEPTED');
  }

  // 9g) ROOT fix for "muted it and can't get it back": a transport/infrastructure governed
  //     failure (governed_http:0 — the reasoning backend was unreachable or timed out, common
  //     on a loaded host) is TRANSIENT and must NOT brick voice. The turn now stays ARMED_LOCAL
  //     and keeps listening (main speaks the "couldn't reach my reasoning service" line) rather
  //     than parking DEGRADED — so the operator just tries again, no summon/tap needed. The
  //     DEGRADED tap/spoken-wake recovery (ORC-40) is now only a backstop for render/narration.
  {
    const { runners } = makeRunners({ governedTurn: { submit: async () => ({ ok: false, reason: 'governed_http:0', failureClass: 'infrastructure', recoverable: false, timedOut: true }) } });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12 } });
    await o.arm({ voiceSessionId: 'infra-v', audioSessionId: 'infra-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    const res = await o.runCommandTurn({});
    ok('ORC-41 transport-class governed failure stays ARMED_LOCAL (no DEGRADED brick)', res.reason === 'governed_failed' && o.current === 'ARMED_LOCAL');
    ok('ORC-41C the failure carries its real reason + transcript so the operator hears WHY', res.detail === 'governed_http:0' && typeof res.transcript?.text === 'string' && res.transcript.text.length > 0);
    ok('ORC-41B next command is accepted immediately without any re-arm/summon', o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 2 }) === true && o.current === 'WAKE_ACCEPTED');
  }

  // 9g) A nonempty but clipped final fragment must not beat a complete rolling
  // hypothesis from the same utterance and trigger the evaluator's 10-char 422.
  {
    let submitted = '';
    const { runners } = makeRunners({ runners: { stt: {
      transcribePartial: async () => ({ ok: true, result: { text: 'render the complete capability commercial now' } }),
      transcribe: async () => ({ ok: true, result: { text: 'ren', utteranceId: 'clipped', confidenceClass: 'LOW', modelId: 'tiny' } }),
      cancel: () => {},
    } }, governedTurn: { submit: async ({ transcript }: any) => {
      submitted = transcript.text;
      return makeRunners().runners.governedTurn.submit();
    } } });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0 } });
    await o.arm({ voiceSessionId: 'clip-v', audioSessionId: 'clip-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    for (let i = 0; i < 20; i += 1) o.ingestPcm(new Float32Array(480));
    o.requestInterimTranscript();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const res = await o.runCommandTurn({});
    ok('ORC-40 clipped short final yields to the complete rolling transcript', res.ok === true && submitted === 'render the complete capability commercial now');
  }

  // 9g2) Live 2026-10-02: the rolling pass heard 63 characters, the final pass over MORE audio kept
  // "confident." — exactly the old 10-char floor, so the fragment won and Solomon had to ask.
  {
    let submitted = '';
    const rolling = 'use the research engine to check how confident the forecast is for tempe today';
    const { runners } = makeRunners({ runners: { stt: {
      transcribePartial: async () => ({ ok: true, result: { text: rolling } }),
      transcribe: async () => ({ ok: true, result: { text: 'confident.', utteranceId: 'clipped10', confidenceClass: 'LOW', modelId: 'tiny' } }),
      cancel: () => {},
    } }, governedTurn: { submit: async ({ transcript }: any) => {
      submitted = transcript.text;
      return makeRunners().runners.governedTurn.submit();
    } } });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0 } });
    await o.arm({ voiceSessionId: 'clip10-v', audioSessionId: 'clip10-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    for (let i = 0; i < 20; i += 1) o.ingestPcm(new Float32Array(480));
    o.requestInterimTranscript();
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let i = 0; i < 20; i += 1) o.ingestPcm(new Float32Array(480)); // more audio → the final pass runs
    const res = await o.runCommandTurn({});
    ok('ORC-40B a final keeping under 40% of the rolling words yields to the rolling transcript', res.ok === true && submitted === rolling, submitted);
  }

  // A synthesis result is not playback proof: a rejected WAV must fail the turn
  // before the success-only follow-up window can open.
  {
    const { runners } = makeRunners({ runners: { playback: {
      play: async () => ({ ok: false, reason: 'wav_playback_failed' }),
      stop: () => {}, pause: () => {}, resume: () => {},
    } } });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12 } });
    await o.arm({ voiceSessionId: 'playback-failure-v', audioSessionId: 'playback-failure-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    o.ingestPcm(new Float32Array(480));
    const result = await o.runCommandTurn({});
    // A reply that cannot be SPOKEN fails the turn honestly (never HOT_WINDOW, never "completed"), but
    // it must not deafen voice: the orchestrator stays ARMED_LOCAL so the next wake/tap is heard
    // (operator report 2026-09-27: one speech failure left every later question unheard in DEGRADED).
    ok('ORC-PLAYBACK failed WAV fails the turn, stays armed, and never enters HOT_WINDOW',
      result.ok === false && result.reason === 'wav_playback_failed'
      && o.current === 'ARMED_LOCAL'
      && o.getTrace().some((event) => event.type === 'playback.failed')
      && !o.getTrace().some((event) => event.type === 'transition' && event.to === 'HOT_WINDOW'));
    o.dispose();
  }

  // The acknowledgment starts while the governed promise is pending, and is
  // serialized with the real answer. A failed background answer must not become
  // a completed SPEAKING turn merely because the acknowledgment played.
  for (const mode of ['success', 'failure', 'interrupt']) {
    const { createVoiceTurnRecorder } = await import('../../desktop/voice-turn-recorder.mjs');
    const records: any[] = [];
    const recorder = createVoiceTurnRecorder({ sink: (record: any) => records.push(record) });
    const base = makeRunners();
    let finish: (value: any) => void = () => {};
    let started = false;
    let ackPlayed = false;
    const pending = new Promise((resolve) => { finish = resolve; });
    const runners = base.runners as any;
    runners.governedTurn.submit = () => { started = true; return pending; };
    runners.acknowledgement = { synthesize: async () => ({ ok: true, result: { nativeText: 'Let me check.', durationMs: 100, sampleRate: 24000 } }) };
    const o = new PackagedSpeechOrchestrator({ runners, onEvent: (event: any) => recorder.record(event), registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0 } });
    runners.playback.play = async ({ cueId }: any) => {
      if (cueId.startsWith('ack:')) {
        ackPlayed = true;
        assert.equal(started, true);
        assert.equal(o.current, 'ACKNOWLEDGING');
        if (mode === 'interrupt') o.requestInterrupt({});
        finish(mode === 'failure' ? { ok: false, reason: 'governed_http:0' } : await makeRunners().runners.governedTurn.submit());
      } else {
        assert.equal(ackPlayed, true);
        base.calls.played.push(cueId);
      }
    };
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    for (let i = 0; i < 20; i++) o.ingestPcm(new Float32Array(480));
    const result = await o.runCommandTurn({});
    ok(`ORC-ACK ${mode} acknowledges before the background result`, ackPlayed);
    if (mode === 'success') {
      ok('ORC-ACK answer completes after ack', result.ok && base.calls.played.length === 1 && records.at(-1)?.reachedState === 'SPEAKING');
      // voice-turns.jsonl read transcriptChars/answerChars = 0 on EVERY turn (the recorder listened
      // for fields the orchestrator never emitted). A completed turn must record both lengths.
      ok('ORC-REC completed turn records transcript + answer lengths', records.at(-1)?.transcriptChars > 0 && records.at(-1)?.answerChars > 0);
    } else {
      ok(`ORC-ACK ${mode} cannot count as an answered turn`, !result.ok && base.calls.played.length === 0 && records.every((r) => r.outcome !== 'completed' && r.reachedState !== 'SPEAKING'));
    }
    o.dispose();
  }

  // A reply whose synthesis failed (Kokoro timed out under swap, 2026-09-28 08:50) is a per-turn TTS failure,
  // not a broken ear: the turn stays ARMED_LOCAL (answer shown as text), the next wake is accepted, and the
  // caller gets ttsFailed + the synth reasons + the packet so it can show the answer and decide on a re-warm.
  {
    const base = makeRunners();
    const runners = base.runners as any;
    runners.kokoro.synthesize = async () => ({ ok: false, reason: 'kokoro_ane_timeout' });
    const o = new PackagedSpeechOrchestrator({ runners, registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 12 } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    for (let i = 0; i < 20; i++) o.ingestPcm(new Float32Array(480));
    const result: any = await o.runCommandTurn({});
    ok('ORC-TTS1 a failed synthesis ends the turn ARMED_LOCAL, not DEGRADED', !result.ok && result.reason === 'no_narration' && o.current === 'ARMED_LOCAL');
    ok('ORC-TTS2 the result carries ttsFailed, the synth reasons and the packet for text display', result.ttsFailed === true && result.synthFailures?.[0] === 'kokoro_ane_timeout' && !!result.packet?.narrationPlan?.length);
    ok('ORC-TTS3 no DEGRADED transition was recorded', !o.getTrace().some((e: any) => e.type === 'transition' && e.to === 'DEGRADED'));
    ok('ORC-TTS4 the next wake is accepted without a re-arm', o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 2 }) === true && o.current === 'WAKE_ACCEPTED');
    o.dispose();
  }

  ok('ORC-29 mission and acknowledgment states present', ORCHESTRATOR_STATES.length === 18 && ['ACKNOWLEDGING', 'STANDBY', 'ARMED_LOCAL', 'WAKE_ACCEPTED', 'VAD_ACTIVE', 'TRANSCRIBING', 'SYNTHESIZING', 'SPEAKING', 'INTERRUPTED', 'HOT_WINDOW'].every((s) => (ORCHESTRATOR_STATES as readonly string[]).includes(s)));

  console.log(`\n=== PACKAGED SPEECH ORCHESTRATOR: ${pass}/${pass} passed ===\n`);
}

main().catch((e) => { console.error(e); process.exit(1); });

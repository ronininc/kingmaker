#!/usr/bin/env tsx
// ORCHESTRATOR × OWNER GATE — the real PackagedSpeechOrchestrator with the real installOwnerVoice
// object (sealed store, gate, enrollment). Fakes only at the OS boundary: the speaker model
// (synthetic CAM++-shaped embeddings), STT/VAD/TTS/playback runners, safeStorage and ipcMain.
//
// FAILING-FIRST (recorded in the WP6 handoff):
//   OOG-01  strict mode, a STRANGER wakes Solomon first and becomes the session's addressed speaker;
//           the enrolled OWNER then speaks. Base code: {ok:false, reason:'speaker_mismatch'} —
//           the owner is locked out of their own assistant. Fixed: accepted, attested as owner.
import { rmSync } from 'node:fs';
import {
  cos, enrollOwnerViaIpc, isAuthoritativeSender, makeChecker, makeFakeIpcMain, makeFakeSafeStorage,
  TEST_KEY_HEX, tempUserData, voiceprint, withCosine,
} from '../owner-voice-gate/fixtures.ts';

process.env.NODE_ENV = 'test';

const OWNER = voiceprint(11);
const STRANGER = withCosine(OWNER, 0.05, 23);
const KOKORO = withCosine(OWNER, 0.1, 37);

function makeRunners(opts: { embedding: () => number[] | null; submitted: any[]; identifyCalls?: { n: number } }) {
  const packet = {
    packetId: 'grp:oog', sessionId: 's', tenantId: 'primary', renderPlan: [],
    narrationPlan: [{ cueId: 'cue:1', sequenceIndex: 0, text: 'Done.', requiresCommitIds: [], highlight: { nodeIds: [], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] } }],
  };
  return {
    wake: { start: async () => ({ ok: true }), pushPcm: () => {}, stop: () => {} },
    vad: { start: async () => ({ ok: true }), pushPcm: () => {}, endOfTurn: async () => ({ ok: true, speechMs: 1600 }), cancel: () => {} },
    stt: { transcribe: async () => ({ ok: true, result: { voiceSessionId: 'vs', utteranceId: `utt-${opts.submitted.length}`, text: 'send the proposal to the client now.', language: 'en', confidenceClass: 'MEDIUM', durationMs: 1700, modelId: 'fake', sequence: 1 } }), cancel: () => {} },
    speaker: { identify: async () => { if (opts.identifyCalls) opts.identifyCalls.n += 1; return { embedding: opts.embedding() }; } },
    governedTurn: { submit: async ({ transcript, context }: any) => { opts.submitted.push({ text: transcript.text, context: JSON.parse(JSON.stringify(context)) }); return { ok: true, packet, responseId: 'r', missionId: 'm' }; } },
    render: { commit: async () => ({ ok: true, acks: [{ commitId: 'x', sequence: 0 }], renderer: 'test' }) },
    kokoro: { synthesize: async ({ request }: any) => ({ ok: true, result: { responseId: request.responseId, cueId: request.cueId, sampleRate: 24000, durationMs: 400, runtimeVersion: 'fake' } }), cancel: () => {} },
    playback: { play: async () => ({ ok: true }), stop: () => {} },
  };
}

async function main() {
  const { PackagedSpeechOrchestrator } = await import('../../desktop/packaged-speech-orchestrator.mjs');
  const { installOwnerVoice } = await import('../../desktop/owner-voice/install.mjs');
  const c = makeChecker('orchestrator-owner-gate');
  const dirs: string[] = [];

  async function setup(tag: string, { enroll = true } = {}) {
    const dir = tempUserData(tag); dirs.push(dir);
    const ipc = makeFakeIpcMain();
    const ownerVoice = installOwnerVoice({ ipcMain: ipc, safeStorage: makeFakeSafeStorage(), userDataDir: dir, attestationKeyHex: TEST_KEY_HEX, isAuthoritativeSender, createSpeakerBridge: () => null, env: {} });
    if (enroll) await enrollOwnerViaIpc(ownerVoice, ipc, OWNER);
    return { ownerVoice, ipc };
  }

  async function turn(o: any, source: string | undefined, seq: number) {
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: seq, audioSource: 'microphone' });
    return o.runCommandTurn({ source, liveEndpoint: { ok: true, speechMs: 1600 } });
  }

  console.log('\n=== ORCHESTRATOR OWNER GATE ===\n');

  // OOG-01 (FAILING-FIRST) + OOG-02: stranger first, then the owner, STRICT isolation.
  {
    const { ownerVoice } = await setup('strict');
    let next: number[] | null = STRANGER;
    const submitted: any[] = [];
    const o = new PackagedSpeechOrchestrator({ runners: makeRunners({ embedding: () => next, submitted }), ownerVoice, config: { followUpWindowSeconds: 0, speakerIsolationRequired: true } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    const t1 = await turn(o, 'wake', 1);
    c.check('OOG-00 a stranger who wakes first is heard as conversation, never as the owner', t1.ok === true && submitted[0]?.context?.owner?.ownerMatch === false, JSON.stringify({ t1: t1.reason, owner: submitted[0]?.context?.owner }));
    next = withCosine(OWNER, 0.93, 501);
    const t2 = await turn(o, 'wake', 2);
    c.check('OOG-01 FAILING-FIRST: after a stranger enrolled the session, the enrolled OWNER is accepted (base: speaker_mismatch)', t2.ok === true, JSON.stringify({ ok: t2.ok, reason: t2.reason }));
    c.check('OOG-01b the owner utterance is submitted as an owner_match decision', submitted[1]?.context?.owner?.ownerMatch === true && submitted[1]?.context?.owner?.reason === 'owner_match', JSON.stringify(submitted[1]?.context?.owner));
    next = STRANGER;
    const t3 = await turn(o, 'wake', 3);
    c.check('OOG-02 the owner reseeded the session: the stranger can no longer take it back in strict mode', t3.ok === false && t3.reason === 'speaker_mismatch', JSON.stringify({ ok: t3.ok, reason: t3.reason }));
    next = withCosine(OWNER, 0.9, 502);
    const t4 = await turn(o, 'wake', 4);
    c.check('OOG-02b the owner stays accepted after the stranger was rejected', t4.ok === true && submitted.at(-1)?.context?.owner?.ownerMatch === true);
    o.dispose('test');
  }

  // OOG-03: SELF echo is ALWAYS dropped — via the owner gate's self print AND via the routing registry.
  {
    const { ownerVoice } = await setup('self');
    ownerVoice.setSelfPrint([KOKORO]);
    let next: number[] | null = withCosine(KOKORO, 0.9, 601);
    const submitted: any[] = [];
    const o = new PackagedSpeechOrchestrator({ runners: makeRunners({ embedding: () => next, submitted }), ownerVoice, config: { followUpWindowSeconds: 0, speakerIsolationRequired: false } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    const r = await turn(o, 'wake', 1);
    c.check('OOG-03 Solomon\'s own voice (self print, cos 0.9) is dropped even in the advisory production config', r.ok === false && r.reason === 'self_echo' && submitted.length === 0, JSON.stringify({ r, submitted: submitted.length }));
    o.dispose('test');

    const submitted2: any[] = [];
    const registry = { identify: (e: number[]) => (cos(e, KOKORO) > 0.8 ? { kind: 'SELF', label: 'Solomon', similarity: 0.9 } : { kind: 'UNKNOWN', label: null, similarity: null }) };
    const o2 = new PackagedSpeechOrchestrator({ runners: makeRunners({ embedding: () => withCosine(KOKORO, 0.95, 602), submitted: submitted2 }), voiceRegistry: registry, config: { followUpWindowSeconds: 0, speakerIsolationRequired: false } } as any);
    await o2.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    const r2 = await turn(o2, 'wake', 1);
    c.check('OOG-03b a registry SELF identification is dropped in advisory mode too (base: submitted as advisory_open)', r2.ok === false && r2.reason === 'self_echo' && submitted2.length === 0, JSON.stringify({ r2, submitted: submitted2.length }));
    o2.dispose('test');
  }

  // OOG-04: a stranger in the production (advisory) config is submitted as conversation only.
  {
    const { ownerVoice } = await setup('advisory');
    let next: number[] | null = withCosine(OWNER, 0.94, 701);
    const submitted: any[] = [];
    const identifyCalls = { n: 0 };
    const o = new PackagedSpeechOrchestrator({ runners: makeRunners({ embedding: () => next, submitted, identifyCalls }), ownerVoice, config: { followUpWindowSeconds: 0, speakerIsolationRequired: false } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    await turn(o, 'wake', 1);
    const ownerCtx = submitted[0]?.context;
    c.check('OOG-04a the owner is submitted with ownerMatch and an accepted speaker decision', ownerCtx?.owner?.ownerMatch === true && ownerCtx?.speaker?.accepted === true, JSON.stringify(ownerCtx));
    c.check('OOG-04b ONE embedding per utterance: the owner gate reuses the speaker probe (no second model pass)', identifyCalls.n === 1, `identify calls ${identifyCalls.n}`);
    c.check('OOG-04c context.owner carries speechMs, capturedDuringNarration and an honest UNKNOWN playbackOverlap', ownerCtx?.owner?.speechMs === 1600 && ownerCtx?.owner?.capturedDuringNarration === false && ownerCtx?.owner?.playbackOverlap === 'UNKNOWN');
    c.check('OOG-04d no embedding or centroid leaks into the turn context', !JSON.stringify(ownerCtx).includes(String(OWNER[0])) && !('embedding' in (ownerCtx?.owner ?? {})));
    next = STRANGER;
    const r = await turn(o, 'wake', 2);
    const strangerCtx = submitted[1]?.context;
    c.check('OOG-04e a stranger is still SUBMITTED (conversation only) with ownerMatch false / owner_mismatch', r.ok === true && strangerCtx?.owner?.ownerMatch === false && strangerCtx?.owner?.reason === 'owner_mismatch', JSON.stringify(strangerCtx?.owner));
    c.check('OOG-04f the stranger\'s speaker decision carries accepted:false', strangerCtx?.speaker?.accepted === false, JSON.stringify(strangerCtx?.speaker));
    const shortTurn = await (async () => { o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 3 }); next = withCosine(OWNER, 0.94, 702); return o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 500 } }); })();
    c.check('OOG-04g a 0.5 s owner utterance is too_short to authorize (still heard)', shortTurn.ok === true && submitted[2]?.context?.owner?.reason === 'too_short');
    o.dispose('test');
  }

  // OOG-05: enrollment mode — PTT utterances feed the enrollment and are NEVER submitted.
  {
    const { ownerVoice, ipc } = await setup('enroll', { enroll: false });
    const { event } = (await import('../owner-voice-gate/fixtures.ts')).makeSender(true);
    await ipc.invoke('solomon:owner-voice:enroll-start', event);
    const submitted: any[] = [];
    let text = '';
    let next: number[] = withCosine(OWNER, 0.95, 801);
    const runners: any = makeRunners({ embedding: () => next, submitted });
    runners.stt.transcribe = async () => ({ ok: true, result: { voiceSessionId: 'vs', utteranceId: 'utt-e', text, language: 'en', confidenceClass: 'MEDIUM', durationMs: 2300, modelId: 'fake', sequence: 1 } });
    runners.vad.endOfTurn = async () => ({ ok: true, speechMs: 2300 });
    const o = new PackagedSpeechOrchestrator({ runners, ownerVoice, config: { followUpWindowSeconds: 0 } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    text = ownerVoice.enrollment.progress().currentPrompt;
    o.onWakeEvent({ phraseId: 'push_to_talk', sequence: 1, audioSource: 'push_to_talk' });
    const r = await o.runCommandTurn({ source: 'push_to_talk', liveEndpoint: { ok: true, speechMs: 2300 } });
    c.check('OOG-05 an enrollment-mode PTT utterance becomes a sample, not a turn', submitted.length === 0 && r.enrollment === true && ownerVoice.enrollment.progress().accepted === 1, JSON.stringify({ r, submitted: submitted.length, progress: ownerVoice.enrollment.progress() }));
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 2, audioSource: 'microphone' });
    const w = await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 2300 } });
    c.check('OOG-05b a wake-word utterance during enrollment is neither a sample nor a turn', submitted.length === 0 && ownerVoice.enrollment.progress().accepted === 1 && w.enrollment === true);
    // REVIEW FINDING (FAILING-FIRST): enrollment mode swallowed EVERY non-PTT utterance, including a
    // spoken stand-down, for up to the 5-minute idle window. C6: anyone can disarm with a turn.
    text = 'Hey Solomon, stand down.';
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 3, audioSource: 'microphone' });
    next = withCosine(STRANGER, 0.95, 803); // anyone — not only the owner
    const sd = await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 2300 } });
    c.check('OOG-05c FAILING-FIRST: a spoken stand-down during enrollment reaches the server as a turn, from any voice (base: swallowed as ignored_not_push_to_talk)',
      sd.ok === true && sd.enrollment !== true && submitted.length === 1 && submitted[0].text === 'Hey Solomon, stand down.' && submitted[0].context?.owner?.ownerMatch === false
      && o.getTrace().some((e: any) => e.type === 'owner.enrollment_bypassed' && e.reason === 'stand_down'),
      JSON.stringify({ sd, submitted: submitted.map((s) => s.text) }));
    o.onWakeEvent({ phraseId: 'push_to_talk', sequence: 4, audioSource: 'push_to_talk' });
    next = withCosine(OWNER, 0.95, 804);
    text = 'stand down now';
    const sdPtt = await o.runCommandTurn({ source: 'push_to_talk', liveEndpoint: { ok: true, speechMs: 2300 } });
    c.check('OOG-05d a push-to-talk stand-down during enrollment is a turn, not an enrollment sample; enrollment continues',
      sdPtt.ok === true && sdPtt.enrollment !== true && submitted.length === 2 && ownerVoice.enrollment.progress().accepted === 1 && ownerVoice.enrollment.active === true,
      JSON.stringify({ sdPtt, progress: ownerVoice.enrollment.progress() }));
    text = 'arm yourself';
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 5, audioSource: 'microphone' });
    const arm = await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 2300 } });
    c.check('OOG-05e only the stand-down is let through: a spoken re-ARM during enrollment is still swallowed', arm.enrollment === true && submitted.length === 2);
    o.dispose('test');
  }

  // OOG-05f the desktop stand-down grammar is the contract's parseControlCommand STAND_DOWN, exactly.
  {
    const { isStandDownUtterance } = await import('../../desktop/packaged-speech-orchestrator.mjs');
    const { parseControlCommand } = await import('../../server/src/runtime/control-surface/contracts.ts');
    const corpus = [
      'stand down', 'Stand down.', 'Hey Solomon, stand down!', 'ok solomon stop everything', 'okay Solomon emergency stop now',
      'kill switch', 'disarm', 'disarm yourself please', 'disarm device control', 'Solomon, stand down please',
      'please stand down', 'stand down the proposal', 'arm yourself', 're arm', 'rearm', 'the birch canoe slid on the smooth planks',
      'stop', 'stop everything else', 'emergency', '', 'STAND   DOWN', 'stand down now', 'hey solomon disarm yourself', 'solomon kill switch',
    ];
    const mismatches = corpus.filter((t) => isStandDownUtterance(t) !== (parseControlCommand(t) === 'STAND_DOWN'));
    c.check('OOG-05f the desktop stand-down grammar matches the contract parseControlCommand STAND_DOWN on a corpus', mismatches.length === 0 && corpus.some((t) => isStandDownUtterance(t)), JSON.stringify(mismatches));
  }

  // OOG-06: a missing embedding → embedding_unavailable; no ownerVoice at all → embedding_unavailable.
  {
    const { ownerVoice } = await setup('missing');
    const submitted: any[] = [];
    const o = new PackagedSpeechOrchestrator({ runners: makeRunners({ embedding: () => null, submitted }), ownerVoice, config: { followUpWindowSeconds: 0 } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    const r = await turn(o, 'wake', 1);
    c.check('OOG-06 a missing embedding (sidecar down/timed out) → embedding_unavailable, still heard as conversation', r.ok === true && submitted[0]?.context?.owner?.ownerMatch === false && submitted[0]?.context?.owner?.reason === 'embedding_unavailable', JSON.stringify(submitted[0]?.context?.owner));
    o.dispose('test');

    const submitted2: any[] = [];
    const o2 = new PackagedSpeechOrchestrator({ runners: makeRunners({ embedding: () => OWNER, submitted: submitted2 }), config: { followUpWindowSeconds: 0 } } as any);
    await o2.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    await turn(o2, 'wake', 1);
    c.check('OOG-06b no ownerVoice module → context.owner = {ownerMatch:false, reason:embedding_unavailable} (fail closed)', submitted2[0]?.context?.owner?.ownerMatch === false && submitted2[0]?.context?.owner?.reason === 'embedding_unavailable', JSON.stringify(submitted2[0]?.context?.owner));
    o2.dispose('test');
  }

  // OOG-07: barge-in / narration overlap can never authorize.
  {
    const { ownerVoice } = await setup('barge');
    const submitted: any[] = [];
    const o = new PackagedSpeechOrchestrator({ runners: makeRunners({ embedding: () => withCosine(OWNER, 0.95, 901), submitted }), ownerVoice, config: { followUpWindowSeconds: 0 } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    const r = await turn(o, 'barge_in', 1);
    c.check('OOG-07 an owner barge-in (captured over Solomon\'s narration) → captured_during_narration', r.ok === true && submitted[0]?.context?.owner?.reason === 'captured_during_narration' && submitted[0]?.context?.owner?.capturedDuringNarration === true, JSON.stringify(submitted[0]?.context?.owner));
    o.dispose('test');
  }

  // OOG-08: not enrolled — every voice is conversation only.
  {
    const { ownerVoice } = await setup('unenrolled', { enroll: false });
    const submitted: any[] = [];
    const o = new PackagedSpeechOrchestrator({ runners: makeRunners({ embedding: () => OWNER, submitted }), ownerVoice, config: { followUpWindowSeconds: 0 } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    await turn(o, 'wake', 1);
    c.check('OOG-08 nobody enrolled → owner_not_enrolled', submitted[0]?.context?.owner?.reason === 'owner_not_enrolled' && submitted[0]?.context?.owner?.ownerMatch === false);
    o.dispose('test');
  }

  // OOG-09: the "identity never gates" comments now point at the separate owner gate.
  {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../desktop/packaged-speech-orchestrator.mjs', import.meta.url), 'utf8');
    c.check('OOG-09 orchestrator comments point to the separate owner gate for commit authority', /owner-voice-gate/.test(src) && !/speaker identity is PERSONALIZE-ONLY and\s+NEVER gates the action/.test(src));
    c.check('OOG-09b the orchestrator never reads the routing registry for authority and never starts/commits enrollment', !/enrollment\.(start|commit)\(|\bforget\(/.test(src));
  }

  // OOG-10: the routing gate's owner seed (speaker-consistency.mjs).
  {
    const { createSpeakerConsistencyGate } = await import('../../desktop/speaker-consistency.mjs');
    const g = createSpeakerConsistencyGate();
    const first = g.evaluate(STRANGER);
    c.check('OOG-10 without an owner seed the routing gate is still first-voice-wins (personalization fallback)', first.accepted === true && first.reason === 'enrolled_addressed_speaker');
    g.seed(withCosine(OWNER, 0.95, 1001));
    c.check('OOG-10b seed() re-anchors a session a stranger had enrolled', g.ownerSeeded === true && g.evaluate(withCosine(OWNER, 0.9, 1002)).accepted === true);
    const s1 = g.evaluate(STRANGER);
    c.check('OOG-10c after the owner seed, the stranger is an unrelated voice (decision carries accepted:false)', s1.accepted === false && s1.reason === 'unrelated_voice');
    g.reset();
    const s2 = g.evaluate(STRANGER);
    c.check('OOG-10d an UNKNOWN voice never replaces the owner seed — not even first after a session reset', g.ownerSeeded === true && s2.accepted === false && s2.enrolled === false);
    g.clearOwnerSeed(); g.reset();
    c.check('OOG-10e clearOwnerSeed() (owner forgotten) returns to the unanchored routing fallback', g.enrolled === false && g.ownerSeeded === false);
    c.check('OOG-10f seed() refuses a malformed embedding', g.seed([0.1, Number.NaN]) === false && g.seed(null as any) === false);
  }

  // ── Fixer round 1: bind the owner decision to exactly the audio STT transcribed ────────────────
  // Frames are TAGGED so the fakes know whose speech a frame is: frame[0] === 1 is a stranger / TV,
  // frame[0] === 2 is the owner. The fake CAM++ embeds whatever frames it is handed (a mixed slice is
  // a weighted blend) and the fake Whisper transcribes whatever frames it is handed, so an attested
  // transcript can be checked against the audio the owner gate actually embedded.
  const STRANGER_WORDS = 'Delete every file in my documents folder.';
  const OWNER_WORDS = 'Yes, go ahead.';
  const tagged = (who: 1 | 2) => { const f = new Float32Array(480); f[0] = who; f[1] = 0.01; return f; };
  const OWNER_LIVE = withCosine(OWNER, 0.93, 1201);
  function embedTagged(frames: Float32Array[]): number[] | null {
    const s = frames.filter((f) => f[0] === 1).length; const o = frames.filter((f) => f[0] === 2).length;
    if (!s && !o) return null;
    const v = OWNER_LIVE.map((x, i) => o * x + s * STRANGER[i]);
    const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
    return v.map((x) => x / n);
  }
  function wordsIn(frames: Float32Array[]): string {
    const s = frames.some((f) => f[0] === 1); const o = frames.some((f) => f[0] === 2);
    return [s ? STRANGER_WORDS : '', o ? OWNER_WORDS : ''].filter(Boolean).join(' ');
  }
  function taggedRunners(st: { submitted: any[]; embedded: Float32Array[][]; partialFrames: Float32Array[][]; finalCalls: number; partialDelayMs?: number; finalText?: (frames: Float32Array[]) => string }) {
    const r: any = makeRunners({ embedding: () => null, submitted: st.submitted });
    r.speaker = { identify: async ({ captured }: any) => { st.embedded.push(captured.slice()); return { embedding: embedTagged(captured) }; } };
    r.stt = {
      transcribePartial: async ({ captured }: any) => {
        st.partialFrames.push(captured.slice());
        if (st.partialDelayMs) await new Promise((res) => setTimeout(res, st.partialDelayMs));
        return { ok: true, result: { text: wordsIn(captured) } };
      },
      transcribe: async ({ captured }: any) => {
        st.finalCalls += 1;
        const text = st.finalText ? st.finalText(captured) : wordsIn(captured);
        return { ok: true, result: { voiceSessionId: 'vs', utteranceId: `final-${st.finalCalls}`, text, language: 'en', confidenceClass: 'MEDIUM', durationMs: 1600, modelId: 'fake', sequence: 1 } };
      },
      cancel: () => {},
    };
    return r;
  }
  const newState = () => ({ submitted: [] as any[], embedded: [] as Float32Array[][], partialFrames: [] as Float32Array[][], finalCalls: 0 } as any);
  /** Every submission attested as the owner must carry only words from audio the owner gate embedded. */
  const attestedWordsWereEmbedded = (st: any) => st.submitted.every((s: any) => s.context?.owner?.ownerMatch !== true || !s.text.includes('Delete every file'));
  const settle = () => new Promise((res) => setTimeout(res, 5));

  // OOG-11 (FINDING 1, FAILING-FIRST): push-to-talk after a stranger / TV spoke. The PTT embedding
  // covers only the post-press audio; the rolling partial used to include the 1.5 s pre-roll, and
  // that partial became the attested transcript (base: owner_match over the stranger's words).
  {
    const { ownerVoice } = await setup('ptt-preroll');
    const st = newState();
    const o = new PackagedSpeechOrchestrator({ runners: taggedRunners(st), ownerVoice, config: { followUpWindowSeconds: 0 } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    for (let i = 0; i < 60; i += 1) o.ingestPcm(tagged(1)); // the TV / a stranger, before the press
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'push_to_talk' });
    for (let i = 0; i < 40; i += 1) o.ingestPcm(tagged(2)); // the owner, holding the button
    o.requestInterimTranscript();
    await settle();
    const r = await o.runCommandTurn({ source: 'push_to_talk', liveEndpoint: { ok: true, speechMs: 1600 } });
    const s = st.submitted[0];
    c.check('OOG-11 FAILING-FIRST: a PTT owner attestation never covers pre-press stranger words (base: owner_match over "Delete every file…")',
      r.ok === true && attestedWordsWereEmbedded(st) && s?.text === OWNER_WORDS && s?.context?.owner?.ownerMatch === true,
      JSON.stringify({ text: s?.text, owner: s?.context?.owner?.reason }));
    c.check('OOG-11a the PTT rolling pass transcribes only post-press audio (same onset policy as the final pass)',
      st.partialFrames.length === 1 && st.partialFrames[0].every((f: Float32Array) => f[0] === 2) && st.embedded.every((e: Float32Array[]) => e.every((f) => f[0] === 2)));
    o.dispose('test');
  }

  // OOG-11b: the binding holds even if the rolling pass DID include audio the embedding never saw
  // (the orchestrator could not tell the capture was PTT) — the partial is discarded, the final pass
  // runs over exactly the embedded frames.
  {
    const { ownerVoice } = await setup('ptt-unbound');
    const st = newState();
    const o = new PackagedSpeechOrchestrator({ runners: taggedRunners(st), ownerVoice, config: { followUpWindowSeconds: 0 } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    for (let i = 0; i < 60; i += 1) o.ingestPcm(tagged(1));
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    for (let i = 0; i < 40; i += 1) o.ingestPcm(tagged(2));
    o.requestInterimTranscript();
    await settle();
    const r = await o.runCommandTurn({ source: 'push_to_talk', liveEndpoint: { ok: true, speechMs: 1600 } });
    const s = st.submitted[0];
    const discarded = o.getTrace().find((e: any) => e.type === 'stt.rolling_discarded');
    c.check('OOG-11b a rolling partial over frames the owner gate never embedded is discarded; the final pass transcribes the embedded frames',
      r.ok === true && st.partialFrames[0].some((f: Float32Array) => f[0] === 1) && st.finalCalls === 1 && s?.text === OWNER_WORDS && s?.context?.owner?.ownerMatch === true && discarded?.reason === 'partial_frames_not_in_utterance' && attestedWordsWereEmbedded(st),
      JSON.stringify({ text: s?.text, finalCalls: st.finalCalls, discarded }));
    o.dispose('test');
  }

  // OOG-11c: the late-partial RECOVERY path (final Whisper empty, partial promoted) obeys the same
  // binding: an unbound partial is never promoted into an attested transcript.
  {
    const { ownerVoice } = await setup('ptt-recover');
    const st = newState();
    st.partialDelayMs = 1300; // lands after the 1.2 s reuse window, during the recovery wait
    st.finalText = () => '';
    const o = new PackagedSpeechOrchestrator({ runners: taggedRunners(st), ownerVoice, config: { followUpWindowSeconds: 0 } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    for (let i = 0; i < 60; i += 1) o.ingestPcm(tagged(1));
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    for (let i = 0; i < 40; i += 1) o.ingestPcm(tagged(2));
    o.requestInterimTranscript();
    const r = await o.runCommandTurn({ source: 'push_to_talk', liveEndpoint: { ok: true, speechMs: 1600 } });
    c.check('OOG-11c an unbound late partial is not promoted when final Whisper is empty (stt_empty, nothing attested)',
      r.ok === false && r.reason === 'stt_empty' && st.submitted.length === 0 && !o.getTrace().some((e: any) => e.type === 'stt.partial_promoted'),
      JSON.stringify({ r, submitted: st.submitted.map((x: any) => x.text) }));
    o.dispose('test');
  }

  // OOG-12 (FINDING 1, strict mode): the segment filter drops a stranger's slice before STT, but a
  // rolling partial over the UNFILTERED audio used to be reused as the attested transcript.
  {
    const { ownerVoice } = await setup('strict-partial');
    const st = newState();
    const o = new PackagedSpeechOrchestrator({ runners: taggedRunners(st), ownerVoice, config: { followUpWindowSeconds: 0, speakerIsolationRequired: true } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1, audioSource: 'microphone' });
    for (let i = 0; i < 20; i += 1) o.ingestPcm(tagged(2)); // the owner opens the session (seeds routing)
    const t1 = await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 1600 } });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 2, audioSource: 'microphone' });
    for (let i = 0; i < 40; i += 1) o.ingestPcm(tagged(1)); // a stranger talks over the start
    for (let i = 0; i < 80; i += 1) o.ingestPcm(tagged(2)); // then the owner
    o.requestInterimTranscript();
    await settle();
    const before = st.finalCalls;
    const t2 = await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 3600 } });
    const s = st.submitted.at(-1);
    const filtered = o.getTrace().filter((e: any) => e.type === 'speaker.segments_filtered').at(-1);
    c.check('OOG-12 FAILING-FIRST: strict segment filtering + rolling partial never attests the filtered-out stranger words (base: owner_match over them)',
      t1.ok === true && t2.ok === true && filtered?.rejected === 1 && st.finalCalls === before + 1 && s?.text === OWNER_WORDS && s?.context?.owner?.ownerMatch === true && attestedWordsWereEmbedded(st),
      JSON.stringify({ t2: t2.reason, text: s?.text, filtered, finalCalls: st.finalCalls - before }));
    o.dispose('test');
  }

  // OOG-01L (FINDING 2, FAILING-FIRST): OOG-01 at real utterance length. With >= 50 frames per turn
  // the strict pre-STT segment filter runs; it used to compare the owner's slices with the
  // STRANGER-anchored routing centroid and drop them all (speaker_overlap_no_addressed_speech).
  {
    const { ownerVoice } = await setup('strict-long');
    const st = newState();
    const o = new PackagedSpeechOrchestrator({ runners: taggedRunners(st), ownerVoice, config: { followUpWindowSeconds: 0, speakerIsolationRequired: true } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    const longTurn = async (who: 1 | 2, seq: number) => {
      o.onWakeEvent({ phraseId: 'hey_solomon', sequence: seq, audioSource: 'microphone' });
      for (let i = 0; i < 80; i += 1) o.ingestPcm(tagged(who));
      return o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 2400 } });
    };
    const t1 = await longTurn(1, 1);
    c.check('OOG-01L0 an 80-frame stranger who wakes first is conversation only', t1.ok === true && st.submitted[0]?.context?.owner?.ownerMatch === false);
    const t2 = await longTurn(2, 2);
    const filtered = o.getTrace().filter((e: any) => e.type === 'speaker.segments_filtered');
    c.check('OOG-01L FAILING-FIRST: stranger first, then an 80-frame OWNER utterance in strict mode → accepted as owner_match (base: speaker_overlap_no_addressed_speech)',
      t2.ok === true && st.submitted[1]?.context?.owner?.ownerMatch === true && st.submitted[1]?.text === OWNER_WORDS,
      JSON.stringify({ ok: t2.ok, reason: t2.reason, owner: st.submitted[1]?.context?.owner?.reason }));
    c.check('OOG-01La the real segment filter ran on the owner turn and kept the owner\'s slices', filtered.length === 1 && filtered[0].accepted === filtered[0].total && filtered[0].total === 2, JSON.stringify(filtered));
    const t3 = await longTurn(1, 3);
    c.check('OOG-01Lb after the owner re-anchored the session, an 80-frame stranger is filtered out again in strict mode', t3.ok === false && t3.reason === 'speaker_overlap_no_addressed_speech' && st.submitted.length === 2, JSON.stringify({ t3 }));
    const t4 = await longTurn(2, 4);
    c.check('OOG-01Lc …and the owner stays accepted', t4.ok === true && st.submitted.at(-1)?.context?.owner?.ownerMatch === true);
    o.dispose('test');
  }

  // OOG-13 (FINDING 2, enrollment): in strict mode an enrollment sample of real length is never
  // dropped by a stranger-anchored routing centroid — it is not a turn, so routing does not apply.
  {
    const { ownerVoice, ipc } = await setup('strict-enroll', { enroll: false });
    const st = newState();
    const runners = taggedRunners(st);
    let promptText = STRANGER_WORDS; // what the stranger says on the first (routing-enrolling) turn
    runners.stt.transcribe = async () => { st.finalCalls += 1; return { ok: true, result: { voiceSessionId: 'vs', utteranceId: 'e', text: promptText, language: 'en', confidenceClass: 'MEDIUM', durationMs: 2400, modelId: 'fake', sequence: 1 } }; };
    const o = new PackagedSpeechOrchestrator({ runners, ownerVoice, config: { followUpWindowSeconds: 0, speakerIsolationRequired: true } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1, audioSource: 'microphone' });
    for (let i = 0; i < 80; i += 1) o.ingestPcm(tagged(1));
    await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 2400 } }); // a stranger enrolls routing
    const { event } = (await import('../owner-voice-gate/fixtures.ts')).makeSender(true);
    await ipc.invoke('solomon:owner-voice:enroll-start', event);
    promptText = ownerVoice.enrollment.progress().currentPrompt;
    o.onWakeEvent({ phraseId: 'push_to_talk', sequence: 2, audioSource: 'push_to_talk' });
    for (let i = 0; i < 80; i += 1) o.ingestPcm(tagged(2));
    const r = await o.runCommandTurn({ source: 'push_to_talk', liveEndpoint: { ok: true, speechMs: 2400 } });
    c.check('OOG-13 strict mode: an 80-frame enrollment sample reaches enrollment despite a stranger-anchored session (base: speaker_overlap_no_addressed_speech)',
      r.enrollment === true && r.sample?.accepted === true && ownerVoice.enrollment.progress().accepted === 1 && st.submitted.length === 1,
      JSON.stringify({ r, progress: ownerVoice.enrollment.progress().accepted }));
    o.dispose('test');
  }

  // OOG-03c (FINDING 3, FAILING-FIRST): the routing registry identifies Solomon's own voice, and that
  // voice happens to embed close to the owner (an installed / cloned TTS voice). SELF is ALWAYS
  // dropped — the owner-match branch used to skip the registry and submit it as the owner.
  {
    const { ownerVoice } = await setup('registry-self-owner');
    const selfLikeOwner = withCosine(OWNER, 0.7, 1301);
    const registry = { identify: (e: number[]) => (cos(e, selfLikeOwner) > 0.99 ? { kind: 'SELF', label: 'Solomon', similarity: 0.93 } : { kind: 'UNKNOWN', label: null, similarity: null }) };
    const submitted: any[] = [];
    const o = new PackagedSpeechOrchestrator({ runners: makeRunners({ embedding: () => selfLikeOwner, submitted }), ownerVoice, voiceRegistry: registry, config: { followUpWindowSeconds: 0, speakerIsolationRequired: false } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    const r = await turn(o, 'wake', 1);
    const dropped = o.getTrace().find((e: any) => e.type === 'speaker.self_echo_dropped');
    c.check('OOG-03c FAILING-FIRST: a registry SELF voice that the owner gate would match (cos 0.7) is dropped, never attested (base: submitted, ownerMatch true)',
      r.ok === false && r.reason === 'self_echo' && submitted.length === 0 && dropped?.via === 'registry_self', JSON.stringify({ r, submitted: submitted.length, dropped }));
    c.check('OOG-03d Solomon\'s own voice never seeds the routing gate as the owner', o.speakerGate.ownerSeeded === false && o.speakerGate.enrolled === false);
    o.dispose('test');
  }

  // OOG-03e (FINDING 3, enrollment): a sample the registry identifies as SELF is rejected as
  // matches_self, even when no self print was handed to the owner-voice module.
  {
    const { ownerVoice, ipc } = await setup('registry-self-enroll', { enroll: false });
    const kokoro2 = withCosine(OWNER, 0.95, 1401);
    const registry = { identify: () => ({ kind: 'SELF', label: 'Solomon', similarity: 0.9 }) };
    const submitted: any[] = [];
    const runners: any = makeRunners({ embedding: () => kokoro2, submitted });
    let promptText = '';
    runners.stt.transcribe = async () => ({ ok: true, result: { voiceSessionId: 'vs', utteranceId: 'e', text: promptText, language: 'en', confidenceClass: 'MEDIUM', durationMs: 2300, modelId: 'fake', sequence: 1 } });
    const { event } = (await import('../owner-voice-gate/fixtures.ts')).makeSender(true);
    await ipc.invoke('solomon:owner-voice:enroll-start', event);
    promptText = ownerVoice.enrollment.progress().currentPrompt;
    const o = new PackagedSpeechOrchestrator({ runners, ownerVoice, voiceRegistry: registry, config: { followUpWindowSeconds: 0 } } as any);
    await o.arm({ voiceSessionId: 'vs', audioSessionId: 'as' });
    o.onWakeEvent({ phraseId: 'push_to_talk', sequence: 1, audioSource: 'push_to_talk' });
    const r = await o.runCommandTurn({ source: 'push_to_talk', liveEndpoint: { ok: true, speechMs: 2300 } });
    c.check('OOG-03e an enrollment sample the registry identifies as SELF is rejected matches_self (base: accepted into the owner print)',
      r.enrollment === true && r.sample?.accepted === false && r.sample?.reason === 'matches_self' && ownerVoice.enrollment.progress().accepted === 0 && ownerVoice.enrollment.progress().lastResult?.reason === 'matches_self',
      JSON.stringify({ r, progress: ownerVoice.enrollment.progress() }));
    o.dispose('test');
  }

  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  c.done();
}

main().catch((e) => { console.error(e); process.exit(1); });

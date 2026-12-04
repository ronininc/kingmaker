import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';

// Finding packaged-speech:acks+dismiss (PR #54, Codex 3817535647 / 3817535651):
//   (a) render acks leaked across turns — on the non-blocking render path the local
//       `render` stays null, so the return fell back to a PRIOR turn's this.lastAcks.
//   (b) an unanchored DISMISS_RE matched completion language ANYWHERE in a longer
//       command, so "I'm done with the analysis, now open the dashboard" wrongly
//       ended the session.
// This test imports the REAL orchestrator module and asserts both are fixed.

const url = new URL('../../desktop/packaged-speech-orchestrator.mjs', import.meta.url);

function makeClock() {
  const c = { t: 1000 };
  const fn = () => c.t;
  (fn as any).advance = (ms: number) => { c.t += ms; };
  return fn as (() => number) & { advance: (ms: number) => void };
}

function makeOwnerRegistry() {
  const held = new Map<string, string>();
  return (kind: string, id: string) => {
    if (held.has(kind) && held.get(kind) !== id) return { granted: false, release: () => {} };
    held.set(kind, id);
    return { granted: true, release: () => { if (held.get(kind) === id) held.delete(kind); } };
  };
}

const ack = (responseId: string) => ({ ackId: `ack:${responseId}:commit:A`, commitId: 'commit:A', missionId: 'mission-1', responseId, evidenceIds: ['src1'], renderer: 'app-canvas', status: 'FALLBACK_COMMITTED', sequence: 0, timestamp: 't' });

// requiresCommitIds decides the render path: [] → the spoken answer is commit-free,
// so resolveRender() runs in the BACKGROUND (the leak path). A non-empty list makes
// the cue AWAIT its render acks (deterministic own-acks path).
function packetFor(n: number, requiresCommitIds: string[]) {
  return {
    packetId: `grp:test-${n}`, sessionId: 'sess-v', tenantId: 'primary',
    renderPlan: [{ commitId: 'commit:A', sequenceIndex: 0, nodes: [{ nodeId: 'src1', kind: 'source', label: 's', accessibleText: 's' }], edges: [] }],
    narrationPlan: [{ cueId: 'cue:1', sequenceIndex: 0, text: 'The answer is ready.', requiresCommitIds, highlight: { nodeIds: ['src1'], sourceIds: ['src1'] } }],
    createdAt: '2026-07-15T00:00:00Z',
  };
}

const baseRunners = () => ({
  wake: { start: async () => ({ ok: true }), pushPcm: () => {}, stop: () => {} },
  vad: { start: async () => ({ ok: true }), pushPcm: () => {}, endOfTurn: async () => ({ ok: true, speechMs: 800 }), cancel: () => {} },
  stt: {
    transcribe: async () => ({ ok: true, result: { voiceSessionId: 'sess-v', utteranceId: 'utt', text: 'what evidence is currently visible?', language: 'en', confidenceClass: 'MEDIUM', durationMs: 820, modelId: 'ggml', modelDigest: 'sha', runtimeVersion: 'whisper.cpp', sequence: 1 } }),
    cancel: () => {},
  },
  kokoro: {
    synthesize: async ({ request }: any) => ({ ok: true, result: { responseId: request.responseId, cueId: request.cueId, sampleRate: 24000, channels: 1, durationMs: 1400, samples: 1000, audioDigest: 'sha', runtimeVersion: 'kokoro-onnx', modelDigest: 'sha', sequence: request.sequence } }),
    cancel: () => {},
  },
  playback: { play: async () => {}, stop: () => {}, pause: () => {}, resume: () => {} },
});

async function main(): Promise<void> {
  const { PackagedSpeechOrchestrator, matchesVoiceDismiss } =
    (await import(url.href)) as typeof import('../../desktop/packaged-speech-orchestrator.mjs');

  console.log('\n=== PACKAGED SPEECH DISMISS + ACKS ===\n');
  let pass = 0;
  const ok = (n: string, c: boolean, d = '') => { assert.ok(c, `${n} ${d}`); pass += 1; console.log(`  PASS ${n}`); };

  // (b) DISMISS anchoring — the dismiss must BE the utterance, not merely appear in it.
  ok('DISM-01 bare "thanks, we\'re done" dismisses', matchesVoiceDismiss("thanks, we're done") === true);
  ok('DISM-02 bare "you\'re dismissed" dismisses', matchesVoiceDismiss("you're dismissed") === true);
  ok('DISM-03 "okay that\'s all, thanks" dismisses', matchesVoiceDismiss("okay that's all, thanks") === true);
  ok('DISM-04 completion language INSIDE a command does NOT dismiss',
    matchesVoiceDismiss("I'm done with the analysis, now open the dashboard") === false);
  ok('DISM-05 "we\'re done here so let\'s look at the sales report" does NOT dismiss',
    matchesVoiceDismiss("we're done here so let's look at the sales report") === false);

  // (a1) A turn returns its OWN render acks. Commit-GATED cue → resolveRender is awaited.
  {
    const runners: any = { ...baseRunners(),
      governedTurn: { submit: async () => ({ ok: true, packet: packetFor(1, ['commit:A']), responseId: 'resp-own', missionId: 'mission-1' }) },
      render: { commit: async () => ({ ok: true, renderer: 'app-canvas', acks: [ack('resp-own')] }), cancel: () => {} },
    };
    const o = new PackagedSpeechOrchestrator({ runners, clock: makeClock(), registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a', missionId: 'mission-1' });
    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    const t = await o.runCommandTurn({ source: 'wake' });
    ok('ACK-01 a turn returns its OWN render acks', t.ok === true && Array.isArray(t.acks) && t.acks.length === 1 && t.acks[0].responseId === 'resp-own');
  }

  // (a2) Acks are NOT reused across turns — the cross-turn background race.
  // Turn 1's render commit is DEFERRED and lands only DURING turn 2 (resolved from turn
  // 2's stt hook), populating this.lastAcks with turn 1's acks after turn 2's own reset.
  // Turn 2's render never commits within the turn, so on the non-blocking return the old
  // code fell back to this.lastAcks — leaking turn 1's acks. The responseId binding must
  // reject them (turn 1's responseId != turn 2's), returning [].
  {
    let submitCalls = 0;
    let sttCalls = 0;
    let resolveTurn1Render: (() => void) | null = null;
    const runners: any = { ...baseRunners(),
      governedTurn: { submit: async () => { submitCalls += 1; return { ok: true, packet: packetFor(submitCalls, []), responseId: `resp-${submitCalls}`, missionId: 'mission-1' }; } },
      stt: {
        transcribe: async () => {
          sttCalls += 1;
          // During turn 2, release turn 1's deferred render commit so it lands mid-turn-2.
          if (sttCalls === 2 && resolveTurn1Render) resolveTurn1Render();
          return { ok: true, result: { voiceSessionId: 'sess-v', utteranceId: 'utt', text: 'what evidence is currently visible?', language: 'en', confidenceClass: 'MEDIUM', durationMs: 820, modelId: 'ggml', modelDigest: 'sha', runtimeVersion: 'whisper.cpp', sequence: 1 } };
        },
        cancel: () => {},
      },
      render: {
        commit: async () => {
          if (resolveTurn1Render === null) {
            // Turn 1: hand back a promise resolved later (during turn 2).
            return await new Promise((res) => { resolveTurn1Render = () => res({ ok: true, renderer: 'app-canvas', acks: [ack('resp-1')] }); });
          }
          // Turn 2: never commits within the turn (stays pending in the background).
          return await new Promise(() => {});
        },
        cancel: () => {},
      },
    };
    const o = new PackagedSpeechOrchestrator({ runners, clock: makeClock(), registerOwner: makeOwnerRegistry(), config: { followUpWindowSeconds: 0, sourceClassification: 'TEST_FIXTURE' } });
    await o.arm({ voiceSessionId: 'sess-v', audioSessionId: 'sess-a', missionId: 'mission-1' });

    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    const t1 = await o.runCommandTurn({ source: 'wake' });
    ok('ACK-02 turn 1 completes (its deferred render lands later)', t1.ok === true);

    o.onWakeEvent({ phraseId: 'hey_solomon', audioSource: 'microphone' });
    const t2 = await o.runCommandTurn({ source: 'wake' });
    ok('ACK-03 turn 2 does NOT reuse the prior turn\'s acks', t2.ok === true && Array.isArray(t2.acks) && t2.acks.length === 0);
    ok('ACK-04 turn 2 acks never reference turn 1\'s responseId',
      Array.isArray(t2.acks) && !t2.acks.some((a: any) => a.responseId === 'resp-1'));
  }

  console.log(`\n  ${pass} assertions passed\n`);
}

main().catch((err) => { console.error(err); process.exit(1); });

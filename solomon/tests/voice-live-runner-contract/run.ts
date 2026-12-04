#!/usr/bin/env tsx
// LIVE RUNNER CONTRACT — the real buildLiveSpeechRunners().governedTurn.submit with a fake HTTP
// backend (the desktop→server wire boundary) and the real owner-voice attestation mint. The minted
// header is verified with the SERVER's contract functions (decodeVoiceAttestationToken,
// transcriptSha256 from server/src/runtime/control-surface/contracts.ts).
//
// FAILING-FIRST (recorded in the WP6 handoff):
//   VLR-01  a MISMATCHED voice (advisory-open decision, similarity -0.33, reason unrelated_voice)
//           must get verifiedSpeaker=false → an utterance-isolated conversationId and no ambient
//           context. Base code: verifiedSpeaker=true (it only checked similarity !== null against a
//           reason string that never occurs), so a stranger inherited the owner's conversation.
//   VLR-05  a route-engine turn whose groundedResponsePacket is null but whose verbatim answer
//           contract has a spokenLine must be SPOKEN. Base code: {ok:false, reason:'no_packet:…'}
//           — confirmation replies were silent on packaged voice.
import { rmSync } from 'node:fs';
import { decodeVoiceAttestationToken, transcriptSha256, VOICE_ATTESTATION_HEADER } from '../../server/src/runtime/control-surface/contracts.ts';
import { isAuthoritativeSender, makeChecker, makeFakeSafeStorage, TEST_KEY_HEX, tempUserData } from '../owner-voice-gate/fixtures.ts';

process.env.NODE_ENV = 'test';

const PATHS = { sttExecutable: '', sttModel: '', vadModel: '', ttsExecutable: '', ttsModel: '', ttsVoices: '' };
const PACKET = {
  packetId: 'grp:vlr', renderPlan: [],
  narrationPlan: [{ cueId: 'cue:1', sequenceIndex: 0, text: 'x', requiresCommitIds: [], highlight: { nodeIds: [], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] } }],
};

function harness({ ownerVoice, turnData, twoArg = false }: { ownerVoice?: any; turnData?: any; twoArg?: boolean }) {
  const posts: Array<{ path: string; body: any; headers: any; argc: number }> = [];
  const ipc: Array<{ channel: string; payload: any }> = [];
  const ambient = { contextCalls: 0, observeCalls: 0 };
  const data = turnData ?? {
    groundedResponsePacket: PACKET, answerSource: 'route-engine', solomonResponse: 'The proposal is ready.',
    answerContract: { mode: 'verbatim', spokenLine: 'The proposal is ready.' }, answerEvidence: { sources: [] },
    conversationResult: { disposition: 'ACCEPTED', missionId: 'm' },
  };
  const httpPost = twoArg
    ? async (path: string, body: any) => { posts.push({ path, body, headers: undefined, argc: 2 }); return respond(path); }
    : async (path: string, body: any, ...rest: any[]) => { posts.push({ path, body, headers: rest[0], argc: 2 + rest.length }); return respond(path); };
  function respond(path: string) {
    if (path === '/api/conversation/turn') return { ok: true, status: 200, json: { data } };
    if (path === '/api/guardrails/verify-spoken') return { ok: true, status: 200, json: { data: { safeToAssert: true } } };
    if (path === '/api/ambient/observe') return { ok: true, status: 200, json: { data: { spoke: false } } };
    if (path === '/api/evaluate') return { ok: true, status: 200, json: { data: { answer: 'evaluated', answerEvidence: { sources: [] } } } };
    if (path === '/api/grounded-godot/render') return { ok: true, status: 200, json: { data: { renderer: 'app-canvas', acks: [{ commitId: 'c' }] } } };
    return { ok: false, status: 404, json: null };
  }
  return { posts, ipc, ambient, deps: {
    paths: PATHS, startWakeSidecar: () => ({ ok: true }), stopWakeSidecar: () => {}, getWakeState: () => 'ARMED',
    sendToRenderer: (channel: string, payload: any) => { ipc.push({ channel, payload: JSON.parse(JSON.stringify(payload ?? null)) }); },
    awaitDisplayCommit: async () => ({ ok: true, renderer: 'test' }),
    ambientContext: {
      contextForTask: () => { ambient.contextCalls += 1; return { hasContext: true, usedCount: 1, fragments: [{ text: 'earlier owner context' }] }; },
      observe: () => { ambient.observeCalls += 1; }, purge: () => {},
    },
    conversationId: 'conv-owner', voiceSessionId: 'vs-1', audioSessionId: 'as-1', tenantId: 'primary', userId: 'owner',
    httpPost, ...(ownerVoice ? { ownerVoice } : {}),
  } };
}

async function main() {
  const { buildLiveSpeechRunners } = await import('../../desktop/packaged-speech-live-runners.mjs');
  const { installOwnerVoice } = await import('../../desktop/owner-voice/install.mjs');
  const c = makeChecker('voice-live-runner-contract');
  const dir = tempUserData('vlr');
  const ownerVoice = installOwnerVoice({ safeStorage: makeFakeSafeStorage(), userDataDir: dir, attestationKeyHex: TEST_KEY_HEX, isAuthoritativeSender, createSpeakerBridge: () => null, env: {} });
  console.log('\n=== VOICE LIVE RUNNER CONTRACT ===\n');

  const TEXT = 'Send the proposal to the client.';
  const turnPost = (h: any) => h.posts.find((p: any) => p.path === '/api/conversation/turn');
  const ownerDecision = { ownerMatch: true, reason: 'owner_match', similarity: 0.874, selfSimilarity: null, threshold: 0.62, ownerEnrollmentId: 'owner_00000000-0000-4000-8000-000000000000', speechMs: 1800, capturedDuringNarration: false, playbackOverlap: 'UNKNOWN', decidedAt: new Date().toISOString() };
  const mismatchDecision = { ownerMatch: false, reason: 'owner_mismatch', similarity: 0.12, selfSimilarity: null, threshold: 0.62, ownerEnrollmentId: 'owner_00000000-0000-4000-8000-000000000000', speechMs: 1800, capturedDuringNarration: false, playbackOverlap: 'UNKNOWN', decidedAt: new Date().toISOString() };

  // VLR-01 (FAILING-FIRST): mismatched voice, exactly the context the base orchestrator produced.
  {
    const h = harness({ ownerVoice });
    const runners = buildLiveSpeechRunners(h.deps as any);
    const r = await runners.governedTurn.submit({ transcript: { text: TEXT, utteranceId: 'utt-stranger' }, context: { source: 'wake', speaker: { enrolled: false, similarity: -0.33, reason: 'unrelated_voice' }, owner: mismatchDecision }, missionId: null });
    const post = turnPost(h);
    c.check('VLR-01 FAILING-FIRST: a mismatched voice gets an ISOLATED conversationId (base: inherited the owner conversation)', r.ok === true && /:isolated:utt-stranger$/.test(post?.body?.conversationId || ''), JSON.stringify({ ok: r.ok, conversationId: post?.body?.conversationId }));
    c.check('VLR-01b the mismatched voice gets no ambient room context and is not observed', h.ambient.contextCalls === 0 && h.ambient.observeCalls === 0 && !h.posts.some((p) => p.path === '/api/ambient/observe'), JSON.stringify(h.ambient));
  }
  // VLR-01c: Solomon's own echo decision is not a verified speaker either.
  {
    const h = harness({ ownerVoice });
    const runners = buildLiveSpeechRunners(h.deps as any);
    await runners.governedTurn.submit({ transcript: { text: 'I will delete it now.', utteranceId: 'utt-echo' }, context: { speaker: { enrolled: false, similarity: 0.91, reason: 'solomon_own_voice' } }, missionId: null });
    c.check('VLR-01c a solomon_own_voice decision is never verifiedSpeaker (base: true)', /:isolated:utt-echo$/.test(turnPost(h)?.body?.conversationId || ''), turnPost(h)?.body?.conversationId);
  }
  // VLR-02/03/04: the owner.
  {
    const h = harness({ ownerVoice });
    const runners = buildLiveSpeechRunners(h.deps as any);
    const r = await runners.governedTurn.submit({ transcript: { text: TEXT, utteranceId: 'utt-owner' }, context: { source: 'wake', speaker: { accepted: true, enrolled: true, similarity: 0.874, reason: 'owner_verified_speaker' }, owner: ownerDecision }, missionId: null });
    const post = turnPost(h);
    c.check('VLR-02 the owner keeps the session conversation (verifiedSpeaker via context.owner.ownerMatch)', r.ok === true && post?.body?.conversationId === 'conv-owner', post?.body?.conversationId);
    const token = post?.headers?.[VOICE_ATTESTATION_HEADER];
    const decoded = decodeVoiceAttestationToken(String(token || ''), TEST_KEY_HEX);
    c.check('VLR-03 the conversation turn carries a solvox2 attestation that the SERVER contract verifies', typeof token === 'string' && token.startsWith('solvox2.') && decoded.ok === true, JSON.stringify(decoded));
    const payload: any = decoded.ok ? decoded.payload : null;
    c.check('VLR-03b attestation transcriptSha256 === transcriptSha256(the EXACT posted userText)', !!payload && payload.transcriptSha256 === transcriptSha256(post.body.userText) && post.body.userText === TEXT);
    c.check('VLR-03c the attested decision is the owner gate verdict (owner_match, similarity 3dp, utterance bound)', !!payload && payload.ownerMatch === true && payload.reason === 'owner_match' && payload.similarity === 0.874 && payload.utteranceId === 'utt-owner' && payload.voiceSessionId === 'vs-1' && /^dec_[0-9a-f]{32}$/.test(payload.decisionId));
    const otherPosts = h.posts.filter((p) => p.path !== '/api/conversation/turn');
    c.check('VLR-03d only /api/conversation/turn carries the attestation header', otherPosts.every((p) => !p.headers || !p.headers[VOICE_ATTESTATION_HEADER]));
    const ipcJson = JSON.stringify(h.ipc);
    c.check('VLR-04 the token NEVER reaches the renderer (no IPC payload contains it or any solvox2 string)', !ipcJson.includes(String(token)) && !ipcJson.includes('solvox2'), `ipc channels: ${h.ipc.map((x) => x.channel).join(',')}`);
    const tIpc = h.ipc.find((x) => x.channel === 'solomon:voice:transcript');
    c.check('VLR-04b the transcript IPC carries a display-only ownerVerified boolean', tIpc?.payload?.ownerVerified === true, JSON.stringify(tIpc?.payload));
  }
  // VLR-04c: a stranger's attestation says so (the server makes it unverified_voice).
  {
    const h = harness({ ownerVoice });
    const runners = buildLiveSpeechRunners(h.deps as any);
    await runners.governedTurn.submit({ transcript: { text: TEXT, utteranceId: 'utt-s2' }, context: { owner: mismatchDecision, speaker: { accepted: false, enrolled: false, similarity: 0.1, reason: 'unrelated_voice' } }, missionId: null });
    const d = decodeVoiceAttestationToken(String(turnPost(h)?.headers?.[VOICE_ATTESTATION_HEADER] || ''), TEST_KEY_HEX);
    const tIpc = h.ipc.find((x) => x.channel === 'solomon:voice:transcript');
    c.check('VLR-04c a stranger is attested honestly as ownerMatch:false/owner_mismatch and displayed unverified', d.ok === true && (d as any).payload.ownerMatch === false && (d as any).payload.reason === 'owner_mismatch' && tIpc?.payload?.ownerVerified === false);
  }
  // VLR-05 (FAILING-FIRST): null packet + route-engine verbatim contract → spoken.
  {
    const spoken = 'Okay — I opened Safari.';
    const h = harness({ ownerVoice, turnData: {
      groundedResponsePacket: null, answerSource: 'route-engine', solomonResponse: spoken, spokenResponse: spoken,
      answerContract: { mode: 'verbatim', spokenLine: spoken }, dispatchExecuted: true,
      controlSurface: { kind: 'agent', status: 'COMPLETED', verified: true }, conversationResult: { disposition: 'ACCEPTED' },
    } });
    const runners = buildLiveSpeechRunners(h.deps as any);
    const r: any = await runners.governedTurn.submit({ transcript: { text: 'open safari', utteranceId: 'utt-np' }, context: { owner: ownerDecision }, missionId: null });
    const cueText = (r?.packet?.narrationPlan || []).map((cue: any) => cue.text).join(' ');
    c.check('VLR-05 FAILING-FIRST: a null-packet route-engine verbatim reply is SPOKEN (base: no_packet, silent)', r.ok === true && cueText.includes('opened Safari'), JSON.stringify({ ok: r.ok, reason: r.reason, cueText }));
    c.check('VLR-05b …without calling /api/evaluate', !h.posts.some((p) => p.path === '/api/evaluate'));
    const ready = h.ipc.find((x) => x.channel === 'solomon:voice:answer-ready');
    c.check('VLR-05c the renderer is told the answer (answer-ready) like any spoken reply', ready?.payload?.answerText === spoken, JSON.stringify(ready?.payload?.answerText));
    const rendered: any = await runners.render.commit({ packet: r.packet, missionId: null, responseId: r.responseId });
    c.check('VLR-05d the synthetic reply packet is not posted to the render surface (no server packet exists)', !h.posts.some((p) => p.path === '/api/grounded-godot/render') && rendered.ok === false && rendered.reason === 'no_server_packet', JSON.stringify(rendered));
  }
  // VLR-06: null packet with deterministic / refusal contracts (not route-owned) → spoken; no contract → still honest no_packet.
  {
    const h = harness({ ownerVoice, turnData: { groundedResponsePacket: null, answerSource: 'legacy', answerContract: { mode: 'refusal', spokenLine: 'I can only do that for my owner\'s verified voice.' }, conversationResult: { disposition: 'REFUSED' } } });
    const r: any = await buildLiveSpeechRunners(h.deps as any).governedTurn.submit({ transcript: { text: 'delete my files', utteranceId: 'utt-ref' }, context: {}, missionId: null });
    c.check('VLR-06 a null-packet refusal contract is spoken', r.ok === true && (r.packet?.narrationPlan || []).some((cue: any) => /verified voice/.test(cue.text)), JSON.stringify({ ok: r.ok, reason: r.reason }));
    const h2 = harness({ ownerVoice, turnData: { groundedResponsePacket: null, answerSource: 'legacy', conversationResult: { disposition: 'HELD' } } });
    const r2: any = await buildLiveSpeechRunners(h2.deps as any).governedTurn.submit({ transcript: { text: 'what now', utteranceId: 'utt-np2' }, context: {}, missionId: null });
    c.check('VLR-06b a null packet with no spoken contract still reports no_packet honestly', r2.ok === false && /^no_packet:HELD$/.test(r2.reason), JSON.stringify(r2));
  }
  // VLR-07: tolerate a 2-arg httpPost (WP7 not merged yet) and a missing ownerVoice (no header, unverified).
  {
    const h = harness({ ownerVoice, twoArg: true });
    const r = await buildLiveSpeechRunners(h.deps as any).governedTurn.submit({ transcript: { text: TEXT, utteranceId: 'utt-2a' }, context: { owner: ownerDecision }, missionId: null });
    c.check('VLR-07 a 2-arg httpPost still completes the turn', r.ok === true && !!turnPost(h));
    const h2 = harness({});
    const r2 = await buildLiveSpeechRunners(h2.deps as any).governedTurn.submit({ transcript: { text: TEXT, utteranceId: 'utt-nov' }, context: {}, missionId: null });
    const p2 = turnPost(h2);
    c.check('VLR-07b no ownerVoice → no attestation header, isolated (unverified) conversation', r2.ok === true && !(p2?.headers && p2.headers[VOICE_ATTESTATION_HEADER]) && /:isolated:/.test(p2?.body?.conversationId || ''));
  }
  // VLR-08: the legacy session-routing reasons still count as a verified SPEAKER for context (not authority).
  {
    const h = harness({ ownerVoice });
    await buildLiveSpeechRunners(h.deps as any).governedTurn.submit({ transcript: { text: TEXT, utteranceId: 'utt-reg' }, context: { speaker: { accepted: true, enrolled: false, similarity: 0.8, reason: 'addressed_speaker' }, owner: { ...mismatchDecision, reason: 'owner_not_enrolled', ownerMatch: false } }, missionId: null });
    c.check('VLR-08 accepted addressed_speaker keeps the session conversation (routing), attested as not-owner', turnPost(h)?.body?.conversationId === 'conv-owner');
  }

  ownerVoice.dispose();
  rmSync(dir, { recursive: true, force: true });
  c.done();
}

main().catch((e) => { console.error(e); process.exit(1); });

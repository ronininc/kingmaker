#!/usr/bin/env tsx
// OWNER VOICE GATE — the desktop mint matches the frozen contract, the per-utterance owner decision
// matrix, never-enrolls, and the sealed voiceprint store. Synthetic embeddings throughout; the only
// fake is the OS keychain (a real AES-256-GCM sealer standing in for Electron safeStorage).
import { createHash } from 'node:crypto';
import { existsSync, linkSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as contract from '../../server/src/runtime/control-surface/contracts.ts';
import {
  cos, DIM, isAuthoritativeSender, makeChecker, makeFakeIpcMain, makeFakeSafeStorage, makePlaintextSafeStorage,
  makeSender, TEST_KEY_HEX, tempUserData, voiceprint, withCosine,
} from './fixtures.ts';

process.env.NODE_ENV = 'test';
const REPO = fileURLToPath(new URL('../../', import.meta.url));

// ── ATTESTATION_GOLDEN, copied by value from contract cs-v2 (server/src/runtime/control-surface/contracts.ts).
const GOLDEN = {
  keyHex: '1111111111111111111111111111111111111111111111111111111111111111',
  transcript: 'Go ahead.',
  transcriptSha256: '56824f6b49ea45c37caa959e155bf9d96d5c742809a4324f59ca5789711896d7',
  payload: {
    v: 1, decisionId: 'dec_00000000000000000000000000000001', utteranceId: 'utt_golden_1', voiceSessionId: 'vs_golden',
    transcriptSha256: '56824f6b49ea45c37caa959e155bf9d96d5c742809a4324f59ca5789711896d7', ownerMatch: true,
    ownerEnrollmentId: 'owner_golden', similarity: 0.81, threshold: 0.62, selfSimilarity: 0.05, speechMs: 1400,
    capturedAt: '2026-09-29T12:00:00.000Z', capturedDuringNarration: false, playbackOverlap: 'NONE', pad: 'UNAVAILABLE',
    reason: 'owner_match',
  },
  mac: 'b46e71770d2ca375a3b9317d76157e0d96d195ec99036886f967a8c77584160c',
  token: 'solvox2.eyJjYXB0dXJlZEF0IjoiMjAyNi0wOS0yOVQxMjowMDowMC4wMDBaIiwiY2FwdHVyZWREdXJpbmdOYXJyYXRpb24iOmZhbHNlLCJkZWNpc2lvbklkIjoiZGVjXzAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAxIiwib3duZXJFbnJvbGxtZW50SWQiOiJvd25lcl9nb2xkZW4iLCJvd25lck1hdGNoIjp0cnVlLCJwYWQiOiJVTkFWQUlMQUJMRSIsInBsYXliYWNrT3ZlcmxhcCI6Ik5PTkUiLCJyZWFzb24iOiJvd25lcl9tYXRjaCIsInNlbGZTaW1pbGFyaXR5IjowLjA1LCJzaW1pbGFyaXR5IjowLjgxLCJzcGVlY2hNcyI6MTQwMCwidGhyZXNob2xkIjowLjYyLCJ0cmFuc2NyaXB0U2hhMjU2IjoiNTY4MjRmNmI0OWVhNDVjMzdjYWE5NTllMTU1YmY5ZDk2ZDVjNzQyODA5YTQzMjRmNTljYTU3ODk3MTE4OTZkNyIsInV0dGVyYW5jZUlkIjoidXR0X2dvbGRlbl8xIiwidiI6MSwidm9pY2VTZXNzaW9uSWQiOiJ2c19nb2xkZW4ifQ.b46e71770d2ca375a3b9317d76157e0d96d195ec99036886f967a8c77584160c',
};
const CONTRACT_SHA256 = 'fb4a2869c4bde51d8b7988bbffcd282f9bd0f292dc5485e7243ebae16a793a77';

async function main() {
  const c = makeChecker('owner-voice-gate');
  const canonical = await import('../../desktop/owner-voice/canonical.mjs');
  const att = await import('../../desktop/owner-voice/voice-attestation.mjs');
  const storeMod = await import('../../desktop/owner-voice/owner-print-store.mjs');
  const gateMod = await import('../../desktop/owner-voice/owner-voice-gate.mjs');
  const { installOwnerVoice } = await import('../../desktop/owner-voice/install.mjs');
  const dirs: string[] = [];
  const mkdir = (t: string) => { const d = tempUserData(t); dirs.push(d); return d; };
  console.log('\n=== OWNER VOICE GATE ===\n');

  // ── 1. Contract parity ─────────────────────────────────────────────────────────────────────────
  const contractPath = join(REPO, 'server/src/runtime/control-surface/contracts.ts');
  const contractText = readFileSync(contractPath, 'utf8');
  c.check('OVG-01 the seeded contract is the frozen cs-v2 file (sha256)', createHash('sha256').update(readFileSync(contractPath)).digest('hex') === CONTRACT_SHA256);
  const seededToken = /token: '(solvox2\.[A-Za-z0-9_-]+\.[0-9a-f]{64})'/.exec(contractText)?.[1];
  c.check('OVG-02 the copied golden constants equal the seeded contract text and export', seededToken === GOLDEN.token && contract.ATTESTATION_GOLDEN.token === GOLDEN.token && contract.ATTESTATION_GOLDEN.mac === GOLDEN.mac && JSON.stringify(contract.ATTESTATION_GOLDEN.payload) === JSON.stringify(GOLDEN.payload));
  const minted = att.mintVoiceAttestation(GOLDEN.keyHex, GOLDEN.payload);
  c.check('OVG-03 the desktop .mjs mint reproduces ATTESTATION_GOLDEN.token exactly', minted === GOLDEN.token, minted);
  c.check('OVG-03b …and the golden mac', minted.split('.')[2] === GOLDEN.mac);
  c.check('OVG-04 transcriptSha256("Go ahead.") matches the golden hash', canonical.transcriptSha256(GOLDEN.transcript) === GOLDEN.transcriptSha256);
  const tricky = ['  Go   ahead. ', 'Go\tahead.\n', 'Café au lait', 'Café au lait', 'line1\r\nline2', ' yes go ', '', 'Ünïcödé — “quotes”', 'emoji 🎙️ test'];
  c.check('OVG-05 normalizeTranscriptForHash/transcriptSha256 are byte-identical to the contract on tricky input', tricky.every((t) => canonical.normalizeTranscriptForHash(t) === contract.normalizeTranscriptForHash(t) && canonical.transcriptSha256(t) === contract.transcriptSha256(t)));
  const nested = { b: [3, { z: 1, a: null, u: undefined }], a: 'x"y', c: { e: true, d: -0.5, f: [] }, m: 'é' };
  c.check('OVG-06 canonicalJson is byte-identical to the contract (sorting, undefined, nesting, unicode)', canonical.canonicalJson(nested) === contract.canonicalJson(nested));
  const payload = att.buildVoiceAttestationPayload({ utteranceId: 'u-1', voiceSessionId: 'vs-1', transcript: 'Open Safari.', decision: { ownerMatch: true, reason: 'owner_match', similarity: 0.876543, selfSimilarity: 0.123456, threshold: 0.62, ownerEnrollmentId: 'owner_x' }, speechMs: 1234.4, capturedAt: new Date().toISOString(), capturedDuringNarration: false, playbackOverlap: 'UNKNOWN', pad: 'UNAVAILABLE' });
  c.check('OVG-07 decisionId is dec_ + 32 hex and similarity is rounded to 3 decimals', /^dec_[0-9a-f]{32}$/.test(payload.decisionId) && payload.similarity === 0.877 && payload.selfSimilarity === 0.123 && payload.speechMs === 1234);
  c.check('OVG-07b the payload carries exactly the contract fields (no embedding, no transcript text)', JSON.stringify(Object.keys(payload).sort()) === JSON.stringify(Object.keys(GOLDEN.payload).sort()) && !JSON.stringify(payload).includes('Open Safari'));
  const tok = att.mintVoiceAttestation(TEST_KEY_HEX, payload);
  const dec = contract.decodeVoiceAttestationToken(tok, TEST_KEY_HEX);
  c.check('OVG-08 the SERVER contract verifies a desktop-minted token (MAC + format)', dec.ok === true && (dec as any).payload.transcriptSha256 === contract.transcriptSha256('Open Safari.'));
  const tampered = tok.replace(/.$/, (ch) => (ch === '0' ? '1' : '0'));
  c.check('OVG-08b a tampered token is rejected by the server contract (bad_mac)', (contract.decodeVoiceAttestationToken(tampered, TEST_KEY_HEX) as any).reason === 'bad_mac');
  const forged = att.buildVoiceAttestationPayload({ utteranceId: 'u', voiceSessionId: 'v', transcript: 't', decision: { ownerMatch: true, reason: 'owner_mismatch', similarity: 0.3, threshold: 0.62 }, speechMs: 900 });
  c.check('OVG-09 ownerMatch can only be attested together with reason owner_match', forged.ownerMatch === false);
  let threw = false; try { att.mintVoiceAttestation('not-a-key', GOLDEN.payload); } catch { threw = true; }
  c.check('OVG-09b an invalid key refuses to mint', threw);

  // ── 2. Gate matrix ─────────────────────────────────────────────────────────────────────────────
  const OWNER = voiceprint(1001);
  const SELF = withCosine(OWNER, 0.1, 1002);
  const safe = makeFakeSafeStorage();
  const dir = mkdir('gate');
  const store = storeMod.createOwnerPrintStore({ dir: join(dir, 'owner-voice'), safeStorage: safe, env: {} });
  let selfPrint: number[] | null = null;
  const gate = gateMod.createOwnerVoiceGate({ store, env: {}, getSelfPrint: () => selfPrint });
  const good = { speechMs: 1400, capturedDuringNarration: false, playbackOverlap: 'NONE', pad: 'UNAVAILABLE' };
  c.check('OVG-10 not enrolled → owner_not_enrolled', gate.evaluate({ embedding: OWNER, ...good }).reason === 'owner_not_enrolled');
  store.save({ centroid: OWNER, sampleCount: 5, embeddingModelId: 'test-model' });
  const at = (x: number, s: number) => withCosine(OWNER, x, s);
  const d81 = gate.evaluate({ embedding: at(0.81, 1), ...good });
  c.check('OVG-11 owner at 0.81 → owner_match (similarity 0.81, threshold 0.62)', d81.ownerMatch === true && d81.reason === 'owner_match' && d81.similarity === 0.81 && d81.threshold === 0.62 && /^owner_/.test(d81.ownerEnrollmentId), JSON.stringify(d81));
  const d20 = gate.evaluate({ embedding: at(0.2, 2), ...good });
  c.check('OVG-12 stranger at 0.2 → owner_mismatch', d20.ownerMatch === false && d20.reason === 'owner_mismatch' && d20.similarity === 0.2, JSON.stringify(d20));
  c.check('OVG-13 0.5 s of speech → too_short', gate.evaluate({ embedding: at(0.81, 3), ...good, speechMs: 500 }).reason === 'too_short');
  c.check('OVG-13b unknown speech length → too_short (fail closed)', gate.evaluate({ embedding: at(0.81, 3), ...good, speechMs: undefined }).reason === 'too_short');
  c.check('OVG-14 captured during narration → captured_during_narration', gate.evaluate({ embedding: at(0.81, 4), ...good, capturedDuringNarration: true }).reason === 'captured_during_narration');
  c.check('OVG-14b measured playback overlap → captured_during_narration', gate.evaluate({ embedding: at(0.81, 4), ...good, playbackOverlap: 'OVERLAP' }).reason === 'captured_during_narration');
  c.check('OVG-15 PAD FAIL → pad_fail', gate.evaluate({ embedding: at(0.81, 5), ...good, pad: 'FAIL' }).reason === 'pad_fail');
  c.check('OVG-16 null embedding → embedding_unavailable', gate.evaluate({ embedding: null, ...good }).reason === 'embedding_unavailable');
  c.check('OVG-16b wrong-dimension / NaN embedding → embedding_unavailable', gate.evaluate({ embedding: OWNER.slice(0, 64), ...good }).reason === 'embedding_unavailable' && gate.evaluate({ embedding: OWNER.map((x, i) => (i === 3 ? NaN : x)), ...good }).reason === 'embedding_unavailable');
  selfPrint = SELF;
  const selfDecision = gate.evaluate({ embedding: withCosine(SELF, 0.9, 6), ...good });
  c.check('OVG-17 Solomon\'s own voice at 0.9 → self_echo', selfDecision.reason === 'self_echo' && selfDecision.ownerMatch === false && selfDecision.selfSimilarity === 0.9, JSON.stringify(selfDecision));
  c.check('OVG-17b decision order: self_echo outranks too_short', gate.evaluate({ embedding: withCosine(SELF, 0.9, 7), ...good, speechMs: 100 }).reason === 'self_echo');
  c.check('OVG-17c decision order: too_short outranks narration and PAD', gate.evaluate({ embedding: at(0.9, 8), ...good, speechMs: 100, capturedDuringNarration: true, pad: 'FAIL' }).reason === 'too_short');
  c.check('OVG-17d an owner utterance is not mistaken for self (selfSimilarity reported, below 0.42)', (() => { const d = gate.evaluate({ embedding: at(0.85, 9), ...good }); return d.reason === 'owner_match' && typeof d.selfSimilarity === 'number' && d.selfSimilarity < 0.42; })());
  selfPrint = null;
  const strictGate = gateMod.createOwnerVoiceGate({ store, env: { SOLOMON_OWNER_VOICE_THRESHOLD: '0.9' } });
  c.check('OVG-18 SOLOMON_OWNER_VOICE_THRESHOLD=0.9 makes 0.81 a mismatch', strictGate.evaluate({ embedding: at(0.81, 10), ...good }).reason === 'owner_mismatch');
  const looseGate = gateMod.createOwnerVoiceGate({ store, env: { SOLOMON_OWNER_VOICE_THRESHOLD: '0.1' } });
  const loose = looseGate.evaluate({ embedding: at(0.3, 11), ...good });
  c.check('OVG-18b a too-low env threshold is clamped to 0.5 — never trivially open', loose.threshold === 0.5 && loose.reason === 'owner_mismatch', JSON.stringify(loose));
  c.check('OVG-18c SOLOMON_OWNER_MIN_SPEECH_MS raises the speech floor', gateMod.createOwnerVoiceGate({ store, env: { SOLOMON_OWNER_MIN_SPEECH_MS: '2000' } }).evaluate({ embedding: at(0.9, 12), ...good }).reason === 'too_short');
  const edge = gate.evaluate({ embedding: at(0.6196, 13), ...good });
  c.check('OVG-18d verdict and attested similarity never disagree at the threshold edge (3dp)', (edge.similarity! >= edge.threshold) === edge.ownerMatch, JSON.stringify(edge));

  // Never flips: ten different strangers, repeatedly; the sealed file and centroid are untouched.
  const sealedBefore = createHash('sha256').update(readFileSync(store.file)).digest('hex');
  const centroidBefore = JSON.stringify(store.current()!.centroid);
  const verdicts: string[] = [];
  for (let i = 0; i < 10; i += 1) verdicts.push(gate.evaluate({ embedding: at(0.2 + i * 0.03, 200 + i), ...good }).reason);
  for (let i = 0; i < 10; i += 1) verdicts.push(gate.evaluate({ embedding: at(0.35, 300), ...good }).reason);
  c.check('OVG-19 twenty stranger evaluations never flip to owner_match', verdicts.every((v) => v === 'owner_mismatch'), verdicts.join(','));
  c.check('OVG-19b …and the gate never enrolls: sealed file and centroid unchanged', createHash('sha256').update(readFileSync(store.file)).digest('hex') === sealedBefore && JSON.stringify(store.current()!.centroid) === centroidBefore);
  const gateSrc = readFileSync(join(REPO, 'desktop/owner-voice/owner-voice-gate.mjs'), 'utf8');
  c.check('OVG-19c the gate module has no write path (no fs, no save, no enrollment import)', !/from 'node:fs'|\.save\(|owner-enrollment/.test(gateSrc));

  // ── 3. Sealed store ────────────────────────────────────────────────────────────────────────────
  {
    const sdir = join(mkdir('seal'), 'owner-voice');
    const safe2 = makeFakeSafeStorage();
    const s1 = storeMod.createOwnerPrintStore({ dir: sdir, safeStorage: safe2, env: {} });
    s1.save({ centroid: OWNER, sampleCount: 4, embeddingModelId: 'cam-test', selfPrint: SELF });
    const raw = readFileSync(s1.file);
    const text = raw.toString('latin1');
    c.check('OVG-20 the sealed file is 0600', (statSync(s1.file).mode & 0o777) === 0o600, (statSync(s1.file).mode & 0o777).toString(8));
    c.check('OVG-20b the sealed file holds no float array, field name or id in plaintext', !/-?0\.\d{5,}/.test(text) && !text.includes('centroid') && !text.includes('owner_') && !text.includes('embeddingModelId') && !text.includes(String(OWNER[0]).slice(0, 8)));
    const s2 = storeMod.createOwnerPrintStore({ dir: sdir, safeStorage: safe2, env: {} });
    const st = s2.load({ embeddingModelId: 'cam-test' });
    c.check('OVG-21 round trip: a fresh store unseals the same owner print', st.enrolled === true && cos(s2.current()!.centroid, OWNER) > 0.999999 && s2.current()!.sampleCount === 4 && cos(s2.current()!.selfPrint, SELF) > 0.999999);
    c.check('OVG-21b the unsealed centroid is L2-normalized', Math.abs(Math.sqrt(s2.current()!.centroid.reduce((a: number, x: number) => a + x * x, 0)) - 1) < 1e-9);
    const s3 = storeMod.createOwnerPrintStore({ dir: sdir, safeStorage: safe2, env: {} });
    c.check('OVG-22 a different embedding model id → reenroll_required (gate: not enrolled)', s3.load({ embeddingModelId: 'another-model' }).state === 'reenroll_required' && gateMod.createOwnerVoiceGate({ store: s3, env: {} }).evaluate({ embedding: OWNER, ...good }).reason === 'owner_not_enrolled');
    // [fixer r1, finding 5] the identity is label + model FILE digest; the label alone never proves the space.
    const dA = 'a1'.repeat(32); const dB = 'b2'.repeat(32);
    const idA = storeMod.composeEmbeddingModelId('cam-test', dA);
    c.check('OVG-22b composeEmbeddingModelId keys the label to the model file digest (and ignores a malformed digest)', idA === `cam-test@sha256:${dA}` && storeMod.composeEmbeddingModelId('cam-test', 'nope') === 'cam-test');
    c.check('OVG-22c compatibility: same digest yes; other digest no; digest not yet known yes (provisional); other label no; label-only print vs a known digest no',
      storeMod.embeddingModelIdsCompatible(idA, idA) === true
      && storeMod.embeddingModelIdsCompatible(idA, storeMod.composeEmbeddingModelId('cam-test', dB)) === false
      && storeMod.embeddingModelIdsCompatible(idA, 'cam-test') === true
      && storeMod.embeddingModelIdsCompatible(idA, 'another-model') === false
      && storeMod.embeddingModelIdsCompatible('cam-test', idA) === false);
    const sdirD = join(mkdir('seal-digest'), 'owner-voice');
    const sd = storeMod.createOwnerPrintStore({ dir: sdirD, safeStorage: safe2, env: {} });
    sd.save({ centroid: OWNER, sampleCount: 4, embeddingModelId: idA });
    const sd2 = storeMod.createOwnerPrintStore({ dir: sdirD, safeStorage: safe2, env: {} });
    c.check('OVG-22d a print sealed under digest A: another model FILE under the same label → reenroll_required; the same file → enrolled',
      sd2.load({ embeddingModelId: storeMod.composeEmbeddingModelId('cam-test', dB) }).state === 'reenroll_required'
      && sd2.load({ embeddingModelId: idA }).state === 'enrolled');
    const probe = `${s1.file}.probe`;
    linkSync(s1.file, probe); // a second name on the same inode, to observe the zero-fill after unlink
    const size = statSync(probe).size;
    const f = s2.forget();
    const after = readFileSync(probe);
    c.check('OVG-23 forget() zero-fills the sealed bytes before unlinking', f.removed === true && after.length === size && after.every((b) => b === 0) && !existsSync(s2.file));
    rmSync(probe, { force: true });
    const s4 = storeMod.createOwnerPrintStore({ dir: sdir, safeStorage: safe2, env: {} });
    c.check('OVG-23b forget + reload → not_enrolled', s4.load({ embeddingModelId: 'cam-test' }).state === 'not_enrolled' && s2.current() === null);
    c.check('OVG-23c no plaintext or temp file is left behind', readdirSync(sdir).length === 0, readdirSync(sdir).join(','));
  }
  {
    const udir = join(mkdir('nosealing'), 'owner-voice');
    const s = storeMod.createOwnerPrintStore({ dir: udir, safeStorage: makeFakeSafeStorage(false), env: {} });
    let code = '';
    try { s.save({ centroid: OWNER, sampleCount: 3 }); } catch (e: any) { code = e.code; }
    c.check('OVG-24 sealing unavailable → save refused with SEALING_UNAVAILABLE, nothing written', code === 'SEALING_UNAVAILABLE' && !existsSync(join(udir, 'owner.sealed')));
    const p = storeMod.createOwnerPrintStore({ dir: udir, safeStorage: makePlaintextSafeStorage(), env: {} });
    let pcode = '';
    try { p.save({ centroid: OWNER, sampleCount: 3 }); } catch (e: any) { pcode = e.code; }
    c.check('OVG-24b a "sealer" that returns plaintext is refused — biometrics are never written in the clear', pcode === 'SEALING_UNAVAILABLE' && !existsSync(join(udir, 'owner.sealed')));
    const ipc = makeFakeIpcMain();
    const ov = installOwnerVoice({ ipcMain: ipc, safeStorage: makeFakeSafeStorage(false), userDataDir: mkdir('nosealing-install'), attestationKeyHex: TEST_KEY_HEX, isAuthoritativeSender, createSpeakerBridge: () => null, env: {} });
    const st = ov.status();
    const refused = await ipc.invoke('solomon:owner-voice:enroll-start', makeSender(true).event);
    c.check('OVG-24c install reports sealing_unavailable (cannot enroll) and enroll-start is refused', st.state === 'sealing_unavailable' && st.canEnroll === false && refused.ok === false && refused.reason === 'SEALING_UNAVAILABLE');
    ov.dispose();
  }

  // ── 4. install: mint helper, status honesty ────────────────────────────────────────────────────
  {
    const noKey = installOwnerVoice({ safeStorage: makeFakeSafeStorage(), userDataDir: mkdir('nokey'), attestationKeyHex: undefined, isAuthoritativeSender, createSpeakerBridge: () => null, env: {} });
    c.check('OVG-25 no per-launch key → mintAttestation returns null (no header ⇒ unverified)', noKey.mintAttestation({ utteranceId: 'u', voiceSessionId: 'v', transcript: 't', decision: { ownerMatch: true, reason: 'owner_match', similarity: 0.9, threshold: 0.62 } }) === null && noKey.status().attestation === 'missing');
    noKey.dispose();
    const ov = installOwnerVoice({ safeStorage: makeFakeSafeStorage(), userDataDir: mkdir('mint'), attestationKeyHex: TEST_KEY_HEX, isAuthoritativeSender, createSpeakerBridge: () => null, env: {} });
    const t = ov.mintAttestation({ utteranceId: 'u2', voiceSessionId: 'v2', transcript: 'Open   Safari.', decision: { ownerMatch: false, reason: 'owner_not_enrolled', similarity: null, threshold: 0.62 }, speechMs: 1500 });
    const d = contract.decodeVoiceAttestationToken(String(t), TEST_KEY_HEX) as any;
    c.check('OVG-25b install.mintAttestation produces a server-verifiable token bound to the normalized transcript', d.ok === true && d.payload.transcriptSha256 === contract.transcriptSha256('Open Safari.') && d.payload.reason === 'owner_not_enrolled' && d.payload.ownerMatch === false);
    const st = ov.status();
    c.check('OVG-25c status never exposes the centroid', !('centroid' in st) && !JSON.stringify(st).includes('centroid'));
    ov.dispose();
  }

  // ── 5. Static: owner-voice never touches the routing registry or Electron ──────────────────────
  {
    const ovDir = join(REPO, 'desktop/owner-voice');
    const files = readdirSync(ovDir).filter((f) => f.endsWith('.mjs'));
    const offenders = files.filter((f) => /voice-registry|voiceRegistry|createVoiceRegistry/.test(readFileSync(join(ovDir, f), 'utf8')));
    c.check('OVG-26 nothing in desktop/owner-voice references voice-registry (routing stays routing-only)', files.length >= 7 && offenders.length === 0, offenders.join(','));
    const electron = files.filter((f) => /from ['"]electron['"]|require\(['"]electron['"]\)/.test(readFileSync(join(ovDir, f), 'utf8')));
    c.check('OVG-26b no desktop/owner-voice module imports Electron (everything is injected)', electron.length === 0, electron.join(','));
  }

  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  void DIM;
  c.done();
}

main().catch((e) => { console.error(e); process.exit(1); });

#!/usr/bin/env tsx
// SPEAKER SIDECAR SUPERVISOR — the owner gate's embedding lane. The REAL attachSpeakerSidecar
// bridge runs over a fake child process (stdin/stdout streams + exit events: the OS process
// boundary), and the REAL supervisor manages it. Proves: the bridge is resolved lazily per call,
// restarted after an exit (at most 5 times), timeouts resolve null → embedding_unavailable, warm()
// performs a dummy embed, and the per-call timeout is honored.
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enrollOwnerViaIpc, isAuthoritativeSender, makeChecker, makeFakeIpcMain, makeFakeSafeStorage, TEST_KEY_HEX, tempUserData, voiceprint } from '../owner-voice-gate/fixtures.ts';

process.env.NODE_ENV = 'test';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Poll a condition (restart timers are real, and other suites may be loading this box). */
async function waitFor(cond: () => boolean, timeoutMs = 3000) {
  const t0 = Date.now();
  while (!cond() && Date.now() - t0 < timeoutMs) await sleep(5);
  return cond();
}

/** A fake sidecar process speaking the speaker_id.py JSON-lines protocol. */
function fakeProc({ respond = true, delayMs = 0, dim = 192 } = {}) {
  const proc: any = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.requests = [] as any[];
  let buf = '';
  proc.stdin.on('data', (d: Buffer) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
      const cmd = JSON.parse(line);
      proc.requests.push({ op: cmd.op, utteranceId: cmd.utteranceId, bytes: Buffer.from(cmd.pcm || '', 'base64').length });
      if (cmd.op === 'embed_pcm' && respond) {
        setTimeout(() => proc.stdout.write(JSON.stringify({ event: 'speaker.embedding', utteranceId: cmd.utteranceId, dim, embedding: voiceprint(proc.requests.length, dim) }) + '\n'), delayMs);
      }
    }
  });
  // speaker_id.py reports the sha256 of the model FILE it loaded (checksum) next to the id label.
  proc.loaded = (checksum?: string) => proc.stdout.write(JSON.stringify({ event: 'speaker.model_loaded', dim, modelId: '3dspeaker-campplus-sv-zh-en', ...(checksum ? { checksum } : {}) }) + '\n');
  proc.die = (code = 1) => { proc.stdin.destroy(); proc.emit('exit', code, null); };
  return proc;
}

const frames = (n = 40) => Array.from({ length: n }, () => new Float32Array(480).fill(0.01));

async function main() {
  const { attachSpeakerSidecar, createLazySpeakerBridge } = await import('../../desktop/speaker-sidecar-bridge.mjs');
  const { createSpeakerSupervisor } = await import('../../desktop/owner-voice/speaker-supervisor.mjs');
  const { installOwnerVoice } = await import('../../desktop/owner-voice/install.mjs');
  const c = makeChecker('speaker-sidecar-supervisor');
  console.log('\n=== SPEAKER SIDECAR SUPERVISOR ===\n');

  // SSS-01 the bridge: per-call timeout, modelId, exit notification.
  {
    const proc = fakeProc({ respond: false });
    const bridge = attachSpeakerSidecar(proc);
    proc.loaded();
    await waitFor(() => bridge.ready === true);
    c.check('SSS-01 the bridge learns the model id from speaker.model_loaded', bridge.ready === true && bridge.modelId === '3dspeaker-campplus-sv-zh-en');
    const t0 = Date.now();
    const r = await bridge.identify({ captured: frames(), timeoutMs: 60 });
    const took = Date.now() - t0;
    c.check('SSS-01b a per-call timeoutMs is honored (null after ~60 ms, not the 1200 ms default)', r === null && took >= 50 && took < 1000, `${took}ms`);
    const pending = bridge.identify({ captured: frames(), timeoutMs: 10_000 });
    let exitInfo: any = null;
    bridge.onExit((info: any) => { exitInfo = info; });
    proc.die(9);
    c.check('SSS-01c an exit resolves in-flight requests to null immediately and notifies listeners', (await pending) === null && exitInfo?.code === 9 && bridge.alive === false);
    c.check('SSS-01d a dead bridge answers null without writing', (await bridge.identify({ captured: frames() })) === null);
  }

  // SSS-02 lazy getter: nothing is created until the first call; the facade resolves per call.
  {
    let getterCalls = 0;
    let current: any = null;
    const lazy = createLazySpeakerBridge(() => { getterCalls += 1; return current; });
    c.check('SSS-02 createLazySpeakerBridge does not resolve the bridge at construction', getterCalls === 0);
    c.check('SSS-02b with no bridge yet, identify → null', (await lazy.identify({ captured: frames() })) === null && getterCalls === 1);
    const proc = fakeProc(); current = attachSpeakerSidecar(proc); proc.loaded();
    const r = await lazy.identify({ captured: frames(), timeoutMs: 500 });
    c.check('SSS-02c a bridge that appears later is used on the next call (resolved per call, not captured at arm)', Array.isArray(r?.embedding) && getterCalls === 2);

    let creates = 0;
    const sup = createSpeakerSupervisor({ createSpeakerBridge: () => { creates += 1; const p = fakeProc(); const b = attachSpeakerSidecar(p); p.loaded(); return { ok: true, bridge: b }; }, env: {} });
    c.check('SSS-02d the supervisor spawns nothing until the first identify/warm', creates === 0 && sup.status().state === 'idle');
    const e = await sup.identify(frames(), { timeoutMs: 500 });
    c.check('SSS-02e the first identify resolves the bridge lazily ({ok, bridge} shape accepted)', creates === 1 && e?.dim === 192);
    sup.stop();
  }

  // SSS-03 restart after exit (backoff), at most 5 restarts.
  {
    const procs: any[] = [];
    const sup = createSpeakerSupervisor({
      createSpeakerBridge: () => { const p = fakeProc(); procs.push(p); const b = attachSpeakerSidecar(p); p.loaded(); return b; },
      env: {}, backoffMs: [5, 5, 5, 5, 5],
    });
    await sup.identify(frames(), { timeoutMs: 500 });
    procs[0].die();
    await waitFor(() => procs.length === 2 && sup.status().state === 'ready');
    c.check('SSS-03 after the sidecar exits the supervisor restarts it (backoff)', procs.length === 2 && sup.status().restarts === 1 && sup.status().state === 'ready', JSON.stringify(sup.status()));
    const after = await sup.identify(frames(), { timeoutMs: 500 });
    c.check('SSS-03b the restarted sidecar serves the next utterance', after?.dim === 192 && procs[1].requests.length === 1);
    for (let i = 1; i <= 5; i += 1) { procs[i].die(); await waitFor(() => (i < 5 ? procs.length === i + 2 && sup.status().state === 'ready' : sup.status().state === 'failed')); }
    c.check('SSS-03c at most 5 restarts, then an honest `failed`', procs.length === 6 && sup.status().restarts === 5 && sup.status().state === 'failed', JSON.stringify({ n: procs.length, s: sup.status() }));
    c.check('SSS-03d a failed lane returns null (→ embedding_unavailable), it never fabricates an embedding', (await sup.identify(frames(), { timeoutMs: 100 })) === null && procs.length === 6);
    sup.stop();
  }

  // SSS-04 timeout → null → the owner gate says embedding_unavailable (through the real orchestrator).
  {
    const dir = tempUserData('sss-timeout');
    const hung = fakeProc({ respond: false });
    const ipc = makeFakeIpcMain();
    const ov = installOwnerVoice({ ipcMain: ipc, safeStorage: makeFakeSafeStorage(), userDataDir: dir, attestationKeyHex: TEST_KEY_HEX, isAuthoritativeSender, env: { SOLOMON_OWNER_EMBED_TIMEOUT_MS: '80' },
      createSpeakerBridge: () => { const b = attachSpeakerSidecar(hung); hung.loaded(); return b; } });
    await enrollOwnerViaIpc(ov, ipc, voiceprint(31337)); // enrolled, so a missing embedding is reported as such
    const t0 = Date.now();
    const r = await ov.supervisor.identify(frames());
    const took = Date.now() - t0;
    c.check('SSS-04 SOLOMON_OWNER_EMBED_TIMEOUT_MS bounds identify → null on timeout', r === null && took >= 70 && took < 1500, `${took}ms`);
    const { PackagedSpeechOrchestrator } = await import('../../desktop/packaged-speech-orchestrator.mjs');
    let submittedOwner: any = null;
    const runners: any = {
      wake: { start: async () => ({ ok: true }), pushPcm: () => {}, stop: () => {} },
      vad: { start: async () => ({ ok: true }), pushPcm: () => {}, endOfTurn: async () => ({ ok: true, speechMs: 1500 }) },
      stt: { transcribe: async () => ({ ok: true, result: { utteranceId: 'u', text: 'what time is it right now?', durationMs: 1500 } }), cancel: () => {} },
      governedTurn: { submit: async ({ context }: any) => { submittedOwner = { ...context.owner }; return { ok: false, reason: 'test_stop' }; } },
      render: { commit: async () => ({ ok: false, acks: [] }) },
      kokoro: { synthesize: async () => null, cancel: () => {} },
      playback: { play: async () => ({ ok: true }), stop: () => {} },
    };
    const o = new PackagedSpeechOrchestrator({ runners, ownerVoice: ov, config: { followUpWindowSeconds: 0 } } as any);
    await o.arm({ voiceSessionId: 'v', audioSessionId: 'a' });
    o.onWakeEvent({ phraseId: 'hey_solomon', sequence: 1 });
    for (let i = 0; i < 30; i += 1) o.ingestPcm(new Float32Array(480).fill(0.01));
    await o.runCommandTurn({ source: 'wake', liveEndpoint: { ok: true, speechMs: 1500 } });
    const decision = o.getTrace().find((e: any) => e.type === 'speaker.decision');
    c.check('SSS-04b with no runner.speaker the orchestrator uses the supervised lane; its timeout → embedding_unavailable', submittedOwner?.reason === 'embedding_unavailable' && submittedOwner?.ownerMatch === false && hung.requests.some((q: any) => q.op === 'embed_pcm') && !!decision, JSON.stringify(submittedOwner));
    o.dispose('test');
    ov.dispose();
    rmSync(dir, { recursive: true, force: true });
  }

  // SSS-05 warm() does a dummy embed (after the model loads) so the first real turn is warm.
  {
    const proc = fakeProc();
    const sup = createSpeakerSupervisor({ createSpeakerBridge: () => { const b = attachSpeakerSidecar(proc); setTimeout(() => proc.loaded(), 10); return b; }, env: {} });
    const w = await sup.warm({ timeoutMs: 2000 });
    const warmReq = proc.requests.find((q: any) => q.utteranceId === 'owner-spk-warm');
    c.check('SSS-05 warm() waits for the model and runs one dummy embed', w.ok === true && w.dim === 192 && !!warmReq && warmReq.bytes === 34 * 480 * 4, JSON.stringify({ w, warmReq }));
    sup.stop();
    const nothing = createSpeakerSupervisor({ createSpeakerBridge: () => null, env: {} });
    const w2 = await nothing.warm({ timeoutMs: 200 });
    c.check('SSS-05b warm() with no sidecar reports speaker_unavailable honestly', w2.ok === false && w2.reason === 'speaker_unavailable' && nothing.status().state === 'unavailable');
    const bproc = fakeProc();
    const bridge = attachSpeakerSidecar(bproc);
    setTimeout(() => bproc.loaded(), 5);
    const bw = await bridge.warm({ timeoutMs: 1000 });
    c.check('SSS-05c the bridge itself exposes warm() (dummy embed)', bw.ok === true && bproc.requests.length === 1);
  }

  // SSS-06 malformed sidecar output is never passed on as an embedding.
  {
    const proc: any = fakeProc({ respond: false });
    const sup = createSpeakerSupervisor({ createSpeakerBridge: () => attachSpeakerSidecar(proc), env: {} });
    proc.stdin.on('data', (d: Buffer) => { for (const line of d.toString().split('\n').filter(Boolean)) { const cmd = JSON.parse(line); proc.stdout.write(JSON.stringify({ event: 'speaker.embedding', utteranceId: cmd.utteranceId, dim: 3, embedding: [0.1, Number.NaN, 0.2] }) + '\n'); } });
    const r = await sup.identify(frames(), { timeoutMs: 300 });
    c.check('SSS-06 a NaN/garbled embedding from the sidecar → null (never a fabricated voiceprint)', r === null);
    sup.stop();
  }

  // SSS-07 a deliberate stop by main (voice disarm) is not a crash; a healthy run resets the count.
  {
    const procs: any[] = [];
    const bridges: any[] = [];
    let clock = 1_000_000;
    const sup = createSpeakerSupervisor({
      createSpeakerBridge: () => { const p = fakeProc(); procs.push(p); const b = attachSpeakerSidecar(p); bridges.push(b); p.loaded(); return b; },
      env: {}, backoffMs: [5, 5, 5, 5, 5], now: () => clock,
    });
    for (let i = 0; i < 7; i += 1) {
      const r = await sup.identify(frames(), { timeoutMs: 500 });
      if (!r) break;
      bridges.at(-1).dispose(); // main's stopSpeakerSidecar(): dispose, then the process exits
      procs.at(-1).die(0);
      // No exit notification after a deliberate dispose(); the next identify() detects it lazily.
      await waitFor(() => sup.status().alive === false);
    }
    c.check('SSS-07 seven disarm/re-arm cycles are not counted as crashes (no false `failed`)', procs.length === 7 && sup.status().restarts === 0 && sup.status().state !== 'failed', JSON.stringify({ n: procs.length, s: sup.status() }));
    await sup.identify(frames(), { timeoutMs: 500 }); // re-armed: a live sidecar again
    for (let i = 0; i < 4; i += 1) { const n = procs.length; procs.at(-1).die(); await waitFor(() => procs.length === n + 1 && sup.status().state === 'ready'); }
    const beforeHealthy = sup.status().restarts;
    clock += 6 * 60 * 1000; // the latest sidecar then runs healthily for 6 minutes
    { const n = procs.length; procs.at(-1).die(); await waitFor(() => procs.length === n + 1 && sup.status().state === 'ready'); }
    c.check('SSS-07b a sidecar that ran healthily for 5+ minutes resets the consecutive crash count', beforeHealthy === 4 && sup.status().restarts === 1 && sup.status().state === 'ready', JSON.stringify({ beforeHealthy, s: sup.status() }));
    sup.stop();
  }

  // SSS-08 (FINDING 5): the embedding model identity is the sidecar-reported file digest, not the label.
  {
    const A = 'a1'.repeat(32); const B = 'b2'.repeat(32);
    const proc = fakeProc({ respond: false });
    const bridge = attachSpeakerSidecar(proc);
    proc.loaded(A);
    await waitFor(() => bridge.ready === true);
    c.check('SSS-08 the bridge learns the model file checksum from speaker.model_loaded', bridge.checksum === A && bridge.modelId === '3dspeaker-campplus-sv-zh-en');
    const lazy = createLazySpeakerBridge(() => bridge);
    c.check('SSS-08a the lazy facade exposes the current bridge\'s modelId and checksum', lazy.modelId === '3dspeaker-campplus-sv-zh-en' && lazy.checksum === A);
    const bad = fakeProc({ respond: false }); const badBridge = attachSpeakerSidecar(bad); bad.loaded('not-a-digest');
    await waitFor(() => badBridge.ready === true);
    c.check('SSS-08b a malformed checksum is not accepted as a model digest', badBridge.checksum === null);

    const seen: any[] = [];
    const sproc = fakeProc();
    const sup = createSpeakerSupervisor({ createSpeakerBridge: () => { const b = attachSpeakerSidecar(sproc); sproc.loaded(B); return b; }, env: {}, onModelIdentity: (id: any) => { seen.push({ ...id, atRequests: sproc.requests.length }); } });
    const e = await sup.identify(frames(), { timeoutMs: 500 });
    c.check('SSS-08c the supervisor reports the model identity (label + digest) before the first embedding is used', e?.dim === 192 && seen.length === 1 && seen[0].checksum === B && seen[0].label === '3dspeaker-campplus-sv-zh-en', JSON.stringify(seen));
    await sup.identify(frames(), { timeoutMs: 500 });
    c.check('SSS-08d an unchanged identity is reported once, not per utterance', seen.length === 1);
    sup.stop();
  }

  // SSS-09 (FINDING 5, FAILING-FIRST): swapping the model FILE under the same id label (what
  // scripts/solomon-provision-voice-models.mjs does) forces re-enrollment instead of comparing a
  // stale centroid from another embedding space. Base: still `enrolled` and owner_match.
  {
    const A = 'a1'.repeat(32); const B = 'b2'.repeat(32);
    const dir = tempUserData('sss-model-swap');
    const safeStorage = makeFakeSafeStorage();
    const OWNER = voiceprint(4242);
    const launch = (checksum: string) => {
      const ipc = makeFakeIpcMain();
      const ov = installOwnerVoice({ ipcMain: ipc, safeStorage, userDataDir: dir, attestationKeyHex: TEST_KEY_HEX, isAuthoritativeSender, env: {},
        createSpeakerBridge: () => { const p = fakeProc(); const b = attachSpeakerSidecar(p); p.loaded(checksum); return b; } });
      return { ov, ipc };
    };
    const good = { speechMs: 1600, capturedDuringNarration: false, playbackOverlap: 'NONE', pad: 'UNAVAILABLE' };
    const first = launch(A);
    await first.ov.supervisor.warm({ timeoutMs: 2000 });
    await enrollOwnerViaIpc(first.ov, first.ipc, OWNER);
    const SELF = voiceprint(4343);
    first.ov.setSelfPrint([SELF]);
    const enrolledId = first.ov.status().embeddingModelId;
    c.check('SSS-09 an enrollment is keyed to the model file digest, not only the id label', first.ov.status().enrolled === true && enrolledId === `3dspeaker-campplus-sv-zh-en@sha256:${A}`, String(enrolledId));
    first.ov.dispose();

    const swapped = launch(B);
    await swapped.ov.supervisor.identify(frames(), { timeoutMs: 1000 });
    const st = swapped.ov.status();
    const d = swapped.ov.gate.evaluate({ embedding: OWNER, ...good });
    c.check('SSS-09a FAILING-FIRST: the same label with a DIFFERENT model file → reenroll_required, the gate refuses the stale print (base: enrolled, owner_match)',
      st.state === 'reenroll_required' && st.enrolled === false && d.ownerMatch === false && d.reason === 'owner_not_enrolled', JSON.stringify({ state: st.state, id: st.embeddingModelId, reason: d.reason }));
    swapped.ov.dispose();

    const same = launch(A);
    await same.ov.supervisor.identify(frames(), { timeoutMs: 1000 });
    c.check('SSS-09b the SAME model file keeps the enrollment valid (no spurious re-enrollment)', same.ov.status().state === 'enrolled' && same.ov.gate.evaluate({ embedding: OWNER, ...good }).reason === 'owner_match');
    // The model-identity reload (store.load → the store zero-fills its old cache in place) must not
    // wipe the anti-print install.mjs read at launch (review finding: it aliased the cached array, so
    // re-enrollment lost matches_self and sealed selfPrint:null). The gate alone would not show it —
    // it prefers the freshly loaded record's copy — so probe the enrollment path and the re-sealed record.
    const { makeSender: mkSender } = await import('../owner-voice-gate/fixtures.ts');
    await same.ipc.invoke('solomon:owner-voice:enroll-start', mkSender(true).event);
    const selfSample = same.ov.enrollment.addSample({ embedding: SELF, speechMs: 2200, capturedDuringNarration: false, transcript: same.ov.enrollment.progress().currentPrompt });
    await same.ipc.invoke('solomon:owner-voice:enroll-cancel', mkSender(true).event);
    await same.ipc.invoke('solomon:owner-voice:forget', mkSender(true).event);
    await enrollOwnerViaIpc(same.ov, same.ipc, OWNER);
    const echo = same.ov.gate.evaluate({ embedding: SELF, ...good });
    c.check('SSS-09b2 after the model-identity reload, Solomon\'s own voice is still matches_self in enrollment and self_echo after forget + re-enroll (base: accepted / owner_mismatch)',
      selfSample.reason === 'matches_self' && echo.reason === 'self_echo' && typeof echo.selfSimilarity === 'number', JSON.stringify({ selfSample, echo }));
    same.ov.dispose();

    // A model swap in the middle of a guided enrollment cancels it: its samples span two spaces.
    let current = A;
    let lastProc: any = null;
    const ipc = makeFakeIpcMain();
    const enrollDir = tempUserData('sss-swap-enroll');
    const ov = installOwnerVoice({ ipcMain: ipc, safeStorage, userDataDir: enrollDir, attestationKeyHex: TEST_KEY_HEX, isAuthoritativeSender, env: {},
      createSpeakerBridge: () => { const p = fakeProc(); const b = attachSpeakerSidecar(p); p.loaded(current); lastProc = p; return b; } });
    await ov.supervisor.identify(frames(), { timeoutMs: 1000 });
    const { makeSender } = await import('../owner-voice-gate/fixtures.ts');
    await ipc.invoke('solomon:owner-voice:enroll-start', makeSender(true).event);
    const activeBefore = ov.enrollment.active;
    current = B;
    lastProc.die(1);
    await waitFor(() => ov.status().speaker.state === 'ready' && ov.status().speaker.restarts === 1);
    await ov.supervisor.identify(frames(), { timeoutMs: 1000 });
    c.check('SSS-09c a model change mid-enrollment cancels the enrollment (samples from two embedding spaces never mix)', activeBefore === true && ov.enrollment.active === false, JSON.stringify(ov.status().speaker));
    ov.dispose();
    rmSync(dir, { recursive: true, force: true });
    rmSync(enrollDir, { recursive: true, force: true });
  }

  // SSS-10 (REVIEW FINDING: the model id was a label, no sha256 pinned): the provisioning script pins
  // the CAM++ zh_en asset by sha256 (docs/provisioning/voice-models.json, the provisioner's manifest) and
  // refuses bytes that do not match. Hermetic: every model URL (the manifest's override envs) points at a
  // closed loopback port, so nothing is downloaded; only the speaker-file checks matter.
  {
    const script = fileURLToPath(new URL('../../scripts/solomon-provision-voice-models.mjs', import.meta.url));
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../../docs/provisioning/voice-models.json', import.meta.url)), 'utf8')) as { models: Array<{ id: string; url: string; sha256?: string; overrideEnv: string }> };
    const speaker = manifest.models.find((m) => m.id === 'speaker-id');
    const pin = speaker && /\/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced\.onnx$/.test(speaker.url) && /^[0-9a-f]{64}$/.test(speaker.sha256 ?? '') ? speaker.sha256 : undefined;
    const deadUrls = Object.fromEntries(manifest.models.map((m) => [m.overrideEnv, 'http://127.0.0.1:9/offline']));
    const root = tempUserData('sss-provision');
    const UP = join(root, 'up'); const MODELS = join(root, 'models');
    mkdirSync(join(UP, 'models', 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01'), { recursive: true });
    mkdirSync(join(UP, 'models', 'kokoro'), { recursive: true });
    writeFileSync(join(UP, 'models', 'kokoro', 'kokoro-v1.0.onnx'), 'placeholder');
    writeFileSync(join(UP, 'models', 'kokoro', 'voices-v1.0.bin'), 'placeholder');
    mkdirSync(join(MODELS, 'whisper-cpp'), { recursive: true });
    writeFileSync(join(MODELS, 'whisper-cpp', 'ggml-base.bin'), 'placeholder');
    mkdirSync(join(MODELS, 'speaker-id'), { recursive: true });
    const dest = join(MODELS, 'speaker-id', 'speaker-embedding-campplus-zh-en.onnx');
    const run = () => {
      const r = spawnSync(process.execPath, [script], { env: { ...process.env, SOLOMON_UPSTREAM_ROOT: UP, SOLOMON_MODEL_ROOT: MODELS, ...deadUrls, HTTPS_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9' }, encoding: 'utf8', timeout: 30000 });
      return `${r.stdout}${r.stderr}`;
    };
    writeFileSync(dest, 'not the CAM++ zh_en model');
    writeFileSync(`${dest}.source.json`, JSON.stringify({ asset: '3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx' }));
    const mismatch = run();
    c.check('SSS-10 the provisioning script pins the CAM++ zh_en asset by sha256, and a present file with other bytes is reported, not trusted',
      !!pin && new RegExp(`Speaker-id model \\(3D-Speaker CAM\\+\\+ zh_en advanced\\): existing file failed verification \\(size \\d+ ≠ expected \\d+ \\(truncated or wrong file\\)\\) — re-downloading`).test(mismatch)
        && /• Speaker-id model \(3D-Speaker CAM\+\+ zh_en advanced\) — download failed/.test(mismatch) && !/Speaker-id model .*(present, verified|sha256 verified)/.test(mismatch)
        && readFileSync(dest, 'utf8') === 'not the CAM++ zh_en model', mismatch.split('\n').filter((l) => /Speaker/.test(l)).join(' | '));
    rmSync(`${dest}.source.json`);
    const noProv = run();
    c.check('SSS-10b a present speaker file with no provenance note is still reported (the old zh-CN file under the zh-en name)',
      /Speaker-id model \(3D-Speaker CAM\+\+ zh_en advanced\): existing file failed verification .* — re-downloading \(owners enrolled on the old file must re-enroll\)/.test(noProv)
        && /• Speaker-id model \(3D-Speaker CAM\+\+ zh_en advanced\) — download failed/.test(noProv) && !/Speaker-id model .*(present, verified|sha256 verified)/.test(noProv), noProv.split('\n').filter((l) => /Speaker/.test(l)).join(' | '));
    rmSync(root, { recursive: true, force: true });
  }

  c.done();
}

main().catch((e) => { console.error(e); process.exit(1); });

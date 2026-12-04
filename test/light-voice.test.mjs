// test/light-voice.test.mjs — VOICE IN THE LIGHT RUNTIME (Robbie's order, 2026-10-28):
// the ear (Whisper) and the mouth (Kokoro) run IN the tab, riding the same sealed-artifact
// delivery as the engine seat. The invariants under test are the delivery and the honesty:
// the voice artifact seals, verifies and opens (or refuses, by code); the models are
// offered per-model (present / incomplete / absent) from the device-held store; a spoken
// ask carries its true surface from submission, never inferred later; a failure that
// happens BEFORE any transcript exists is recorded as a FAILED ask with its true reason;
// and the spoken plan (the pure speech-shaping half of the voice module) caps speech
// without ever touching text. The in-tab inference itself is the VM harness's proof
// (work/voice-proof/), on the feasibility POC's pattern — these are the wiring proofs.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { payloadFiles, checkPayload } from '../lib/payload.mjs';
import { ensureDeviceIdentity } from '../light-runtime/artifact.mjs';
import {
  buildVoiceArtifact, verifyAndOpenVoiceArtifact, createVoiceArtifactService,
  VOICE_MANIFEST_SCHEMA, WHISPER_TINY_ID, KOKORO_ID,
  WHISPER_BUNDLE_FILES, WHISPER_PINNED_FILES, KOKORO_BUNDLE_FILES, KOKORO_PINNED_FILES,
} from '../light-runtime/voice-artifact.mjs';
import { createAskRouter } from '../light-runtime/ask.mjs';
import { createLightRuntimeServer, listenLightRuntime } from '../light-runtime/server.mjs';
import { splitSentences, planSpeech, SPOKEN_MAX_WORDS } from '../light-runtime/voice/voice.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIGHT_DIR = join(ROOT, 'light-runtime');
const VOICE_DIR = join(LIGHT_DIR, 'voice');
const tmp = () => mkdtempSync(join(tmpdir(), 'light-voice-'));
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

/** A native-seat double at the ask-router boundary. */
const stubNative = ({ available = true } = {}) => ({
  available: () => available,
  submit: async () => ({ ok: true, id: 'job_stub_1', state: 'queued' }),
  get: async () => ({ ok: true, state: 'done', startedMs: Date.now() - 5, endedMs: Date.now(), answer: ['stub answer'] }),
});

/** A fixture voice-models store: every expected file, with distinct recognizable bytes. */
function fixtureStore({ whisper = true, kokoro = true, omit = [] } = {}) {
  const store = tmp();
  const put = (id, rel) => {
    if (omit.includes(`${id}/${rel}`)) return;
    const p = join(store, id, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, `fixture-bytes:${id}/${rel}\n`);
  };
  if (whisper) for (const rel of [...WHISPER_BUNDLE_FILES, ...WHISPER_PINNED_FILES]) put(WHISPER_TINY_ID, rel);
  if (kokoro) for (const rel of [...KOKORO_BUNDLE_FILES, ...KOKORO_PINNED_FILES]) put(KOKORO_ID, rel);
  return store;
}

test('voice artifact: seal → verify → open round-trip; a tampered package and a wrong pin both refuse', () => {
  const identity = ensureDeviceIdentity(tmp());
  const bundleFiles = [{ path: 'voice.mjs', bytes: Buffer.from('// the voice\n') }];
  const pinnedFiles = [{ path: 'vendor/ort/x.wasm', bytes: Buffer.from('wasm-bytes') }];
  const { text, manifest } = buildVoiceArtifact({ identity, bundleFiles, pinnedFiles, stt: { id: WHISPER_TINY_ID, dtype: 'q8', device: 'wasm' }, tts: null });
  assert.equal(manifest.schema, VOICE_MANIFEST_SCHEMA);
  assert.equal(manifest.pinned[0].sha256, sha256(pinnedFiles[0].bytes));
  const opened = verifyAndOpenVoiceArtifact({ identity, text, pinSignFp: identity.signFp });
  assert.equal(opened.files.get('voice.mjs').toString(), '// the voice\n');
  assert.equal(opened.manifest.stt.id, WHISPER_TINY_ID);
  assert.throws(() => verifyAndOpenVoiceArtifact({ identity, text, pinSignFp: 'f'.repeat(40) }), (e) => e.code === 'ARTIFACT_PIN');
  const mid = Math.floor(text.length * 0.6);
  const tampered = text.slice(0, mid) + (text[mid] === 'A' ? 'B' : 'A') + text.slice(mid + 1);
  assert.throws(() => verifyAndOpenVoiceArtifact({ identity, text: tampered, pinSignFp: identity.signFp }),
    (e) => ['ARTIFACT_SIGNATURE', 'ARTIFACT_OPEN', 'ARTIFACT_PARSE'].includes(e.code), 'a single flipped character refuses the package');
  const stranger = ensureDeviceIdentity(tmp());
  assert.throws(() => verifyAndOpenVoiceArtifact({ identity: stranger, text, pinSignFp: identity.signFp }),
    (e) => ['ARTIFACT_RECIPIENT', 'ARTIFACT_OPEN'].includes(e.code), 'a package sealed to another device does not open here');
});

test('voice artifact service: the full store offers both models, every pin matches its bytes', () => {
  const store = fixtureStore();
  const svc = createVoiceArtifactService({ voiceDir: VOICE_DIR, storeDir: store, identityDir: tmp() });
  const m = svc.manifest();
  assert.equal(m.schema, VOICE_MANIFEST_SCHEMA);
  assert.equal(m.sealed, true);
  assert.equal(m.stt.id, WHISPER_TINY_ID);
  assert.equal(m.tts.id, KOKORO_ID);
  assert.equal(m.tts.voice, 'af_heart');
  // Every pin — bundle and pinned alike — is the sha256 of the bytes actually on disk.
  for (const pin of [...m.bundle, ...m.pinned]) {
    const fromVoice = pin.path === 'voice.mjs' || pin.path.startsWith('vendor/');
    const abs = fromVoice ? join(VOICE_DIR, pin.path.replace(/^voice\.mjs$/, 'voice.mjs')) : join(store, pin.path);
    assert.ok(existsSync(abs), `the pinned file exists: ${pin.path}`);
    assert.equal(pin.sha256, sha256(readFileSync(abs)), `pin matches bytes: ${pin.path}`);
    assert.equal(pin.bytes, readFileSync(abs).length);
  }
  // The sealed set: voice.mjs + model meta. The weights are NOT in the bundle.
  assert.ok(svc.sessionFile('voice.mjs').equals(readFileSync(join(VOICE_DIR, 'voice.mjs'))));
  assert.ok(svc.sessionFile(`${WHISPER_TINY_ID}/tokenizer.json`).toString().includes('fixture-bytes'));
  assert.equal(svc.sessionFile(`${WHISPER_TINY_ID}/${WHISPER_PINNED_FILES[0]}`)?.toString().includes('fixture-bytes'), true, 'weights ride the session leg by fallthrough, pinned');
  assert.equal(svc.sessionFile('bogus/path.json'), null);
  // Pinned legs: runtimes + weights; nothing unpinned is served.
  assert.ok(svc.pinnedFile('vendor/ort/ort-wasm-simd-threaded.jsep.wasm').length > 1_000_000);
  assert.equal(sha256(svc.pinnedFile('vendor/transformers/transformers.js')), sha256(readFileSync(join(VOICE_DIR, 'vendor', 'transformers', 'transformers.js'))));
  assert.ok(svc.pinnedFile(`${KOKORO_ID}/${KOKORO_PINNED_FILES[0]}`).toString().includes('fixture-bytes'));
  assert.equal(svc.pinnedFile('vendor/transformers/nope.js'), null);
  assert.ok(svc.sealedText().startsWith('SCRIPTURE-ARMOR v4'));
});

test('voice artifact service: an absent store is an honest manifest, not an error', () => {
  const svc = createVoiceArtifactService({ voiceDir: VOICE_DIR, storeDir: tmp(), identityDir: tmp() });
  const m = svc.manifest();
  assert.equal(m.stt, null, 'no ear in the store — the manifest says so');
  assert.equal(m.tts, null, 'no mouth in the store — the manifest says so');
  assert.equal(m.incomplete, undefined, 'nothing present means nothing incomplete');
  assert.ok(svc.sessionFile('voice.mjs'), 'the voice module itself still ships — it reports the absence truthfully');
  assert.equal(svc.sessionFile(`${WHISPER_TINY_ID}/config.json`), null);
  assert.equal(svc.pinnedFile(`${WHISPER_TINY_ID}/${WHISPER_PINNED_FILES[0]}`), null);
  assert.ok(svc.pinnedFile('vendor/kokoro/kokoro.web.js'), 'the runtimes are tree files — present regardless of the store');
});

test('voice artifact service: a partial store names what is missing, per model', () => {
  const missing = `${KOKORO_ID}/voices/af_heart.bin`;
  const svc = createVoiceArtifactService({ voiceDir: VOICE_DIR, storeDir: fixtureStore({ omit: [missing] }), identityDir: tmp() });
  const m = svc.manifest();
  assert.equal(m.stt.id, WHISPER_TINY_ID, 'the complete ear is offered');
  assert.equal(m.tts, null, 'the mouth is not offered while its voice vector is missing');
  assert.deepEqual(m.incomplete, [missing], 'and the manifest names the missing file');
});

test('spoken plan: sentences split whole; the cap stops speech, never text', () => {
  assert.deepEqual(splitSentences('One. Two? Three! Four'), ['One.', 'Two?', 'Three!', 'Four']);
  const short = planSpeech('A short answer. Two sentences.');
  assert.equal(short.capped, false);
  assert.equal(short.sentences.length, 2);
  const longText = Array.from({ length: 30 }, (_, i) => `Sentence number ${i + 1} carries ten plain words in its line.`).join(' ');
  const long = planSpeech(longText);
  assert.equal(long.capped, true, 'a long answer is capped for speech');
  assert.ok(long.words <= SPOKEN_MAX_WORDS, 'the plan stays inside the spoken cap');
  assert.ok(long.sentences.length < long.totalSentences);
  assert.ok(longText.startsWith(long.sentences[0]), 'the spoken plan is a prefix — sentences are never cut mid-thought');
  const oneHuge = planSpeech(`${'word '.repeat(300).trim()}.`);
  assert.equal(oneHuge.sentences.length, 1, 'the first sentence is always taken whole, even past the cap');
  assert.equal(oneHuge.capped, false, 'one sentence IS the whole text — nothing was left unspoken');
});

test('ask surface: a spoken ask is labelled voice from submission; a typed ask is window', async () => {
  const r = createAskRouter({ engineStateDir: tmp(), native: stubNative() });
  const spoken = await r.submitAsk('write one sentence about a taco truck in Phoenix', { surface: 'voice' });
  assert.equal(spoken.surface, 'voice');
  const typed = await r.submitAsk('write one sentence about a taco truck in Phoenix');
  assert.equal(typed.surface, 'window', 'the default is the typed surface');
  const bogus = await r.submitAsk('write one sentence about a taco truck in Phoenix', { surface: 'bar' });
  assert.equal(bogus.surface, 'window', 'an unrecognized surface is never dressed as voice');
});

test('voice failure: a pre-transcript failure is recorded as a FAILED ask with its true reason', async () => {
  const r = createAskRouter({ engineStateDir: tmp(), native: stubNative() });
  const v = r.recordSurfaceFailure({ stage: 'microphone', error: 'Permission denied by the browser' });
  assert.equal(v.state, 'failed');
  assert.equal(v.surface, 'voice');
  assert.equal(v.text, null, 'no transcript exists — the record does not invent one');
  assert.equal(v.error, 'microphone: Permission denied by the browser');
  assert.match(v.diagnostics.source, /voice module self-report/);
  const listed = await r.listAsks();
  assert.ok(listed.some((a) => a.id === v.id && a.state === 'failed'), 'the failure is on the wall’s ask list, not in a console');
  const bare = r.recordSurfaceFailure({});
  assert.equal(bare.error, 'VOICE_UNAVAILABLE', 'even a bare report records a failure, never silence');
});

test('server: the voice legs serve, traversal refuses, and /voice/failure lands on the wall', async (t) => {
  const askRouter = createAskRouter({ engineStateDir: tmp(), native: stubNative() });
  const voiceService = createVoiceArtifactService({ voiceDir: VOICE_DIR, storeDir: fixtureStore(), identityDir: tmp() });
  const server = createLightRuntimeServer({ assetsDir: LIGHT_DIR, stateDir: tmp(), askRouter, voiceService });
  const addr = await listenLightRuntime(server, 0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${addr.port}`;

  const manifest = await (await fetch(`${base}/voice/manifest`)).json();
  assert.equal(manifest.schema, VOICE_MANIFEST_SCHEMA);
  assert.equal(manifest.stt.id, WHISPER_TINY_ID);

  const mod = await fetch(`${base}/voice/session/voice.mjs`);
  assert.equal(mod.status, 200);
  assert.ok((await mod.text()).includes('startVoice'), 'the session handoff serves the voice module');
  const meta = await fetch(`${base}/voice/session/${WHISPER_TINY_ID}/config.json`);
  assert.equal(meta.status, 200);
  assert.match(meta.headers.get('content-type'), /application\/json/);
  assert.equal((await fetch(`${base}/voice/session/..%2Fvoice.mjs`)).status, 400, 'a traversal path is refused');
  assert.equal((await fetch(`${base}/voice/session/nope.json`)).status, 404);

  const wasm = await fetch(`${base}/voice/file/vendor/ort/ort-wasm-simd-threaded.jsep.wasm`);
  assert.equal(wasm.status, 200);
  assert.equal(sha256(Buffer.from(await wasm.arrayBuffer())), sha256(readFileSync(join(VOICE_DIR, 'vendor', 'ort', 'ort-wasm-simd-threaded.jsep.wasm'))));
  assert.equal((await fetch(`${base}/voice/file/vendor/nope.js`)).status, 404, 'an unpinned path is not served');

  const fail = await fetch(`${base}/voice/failure`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stage: 'speech-to-text', error: 'the ear is not installed on this device' }) });
  assert.equal(fail.status, 202);
  const fv = await fail.json();
  assert.equal(fv.state, 'failed');
  assert.equal(fv.surface, 'voice');
  const asks = await (await fetch(`${base}/asks`)).json();
  assert.ok(asks.asks.some((a) => a.id === fv.id && /ear is not installed/.test(a.error)), 'the recorded failure is listed with its reason');

  const spoken = await fetch(`${base}/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'write one sentence about a taco truck in Phoenix', surface: 'voice' }) });
  assert.equal(spoken.status, 202);
  assert.equal((await spoken.json()).surface, 'voice', 'the ask path carries the spoken surface end-to-end');
});

test('payload wiring: the voice surface files are payload parts and the payload still checks', () => {
  const files = payloadFiles(ROOT);
  for (const f of ['light-runtime/voice-artifact.mjs', 'light-runtime/voice/voice.mjs',
    'light-runtime/voice/vendor/transformers/transformers.js',
    'light-runtime/voice/vendor/kokoro/kokoro.web.js',
    'light-runtime/voice/vendor/ort/ort-wasm-simd-threaded.jsep.wasm',
    'light-runtime/voice/vendor/ort/ort-wasm-simd-threaded.wasm']) {
    assert.ok(files.includes(f), `the payload lists ${f}`);
  }
  assert.equal(checkPayload(ROOT).ok, true);
});

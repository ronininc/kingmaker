// test/light-session-diagnosis.test.mjs — THE SESSION LEGS MUST EXPLAIN THEMSELVES
// (surface-rebuild pass 2; fix-lane item (ii) of the pass-1 report, §A.4): when the seat
// or voice session build refuses server-side, the pane's dynamic import learns only that
// the fetch failed — it threw away the endpoint's status and coded refusal, the one datum
// that diagnoses the failure (on the owner's Mac it separates a Node the armor refuses
// from a stale identity store from bundle files that are not there). The invariants:
// every artifact refusal answers in the one coded shape { error, errors } with the
// verbatim message; armor's PQ gate — uncoded prose in armor itself — is coded from its
// own words (ARMOR_PQ_UNAVAILABLE), never invented for anything else; the pane's
// sessionDiagnosis turns that answer into the status-line wording; a healthy leg answers
// 200 and the diagnosis finds nothing to report.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createArtifactService } from '../light-runtime/artifact.mjs';
import { createVoiceArtifactService } from '../light-runtime/voice-artifact.mjs';
import { createLightRuntimeServer, listenLightRuntime, artifactRefusal } from '../light-runtime/server.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIGHT_DIR = join(ROOT, 'light-runtime');
const tmp = () => mkdtempSync(join(tmpdir(), 'light-diag-'));

const PQ_TEXT = 'Scripture Armor v4 requires Node >= 24 (ML-KEM-768 / ML-DSA-65 in the standard library) — refusing to mint a classical-only identity';
const pqRefusal = () => { throw new Error(PQ_TEXT); };
const codedRefusal = () => { const e = new Error('the package does not open'); e.code = 'ARTIFACT_OPEN'; throw e; };
const plainRefusal = () => { throw new Error('the identity store is unreadable'); };
const refusingService = (fn) => ({ manifest: fn, sealedText: fn, sessionFile: fn, pinnedFile: fn });

async function withServer(opts, fn) {
  const server = createLightRuntimeServer({ assetsDir: LIGHT_DIR, stateDir: tmp(), ...opts });
  const addr = await listenLightRuntime(server, 0);
  try { return await fn(`http://127.0.0.1:${addr.port}`); }
  finally { server.closeAllConnections(); server.close(); }
}

/** The page's own diagnosis function, lifted out of index.html verbatim and run here —
 *  it is self-contained (fetch only), so what runs in this test is what runs in the tab. */
function pageDiagnosis() {
  const html = readFileSync(join(LIGHT_DIR, 'index.html'), 'utf8');
  const start = html.indexOf('async function sessionDiagnosis(url) {');
  assert.ok(start >= 0, 'the page carries sessionDiagnosis');
  const end = html.indexOf('// Boot the in-tab engine seat', start);
  assert.ok(end > start, 'sessionDiagnosis sits ahead of the seat boot it serves');
  return new Function(`${html.slice(start, end)}\nreturn sessionDiagnosis;`)();
}

test('artifactRefusal: an error keeps its own code; the PQ gate is coded from its own words; the rest is ARTIFACT_FAILED', () => {
  const coded = new Error('the frame signature does not verify'); coded.code = 'ARTIFACT_SIGNATURE';
  assert.deepEqual(artifactRefusal(coded), { code: 'ARTIFACT_SIGNATURE', message: 'the frame signature does not verify' });
  assert.deepEqual(artifactRefusal(new Error(PQ_TEXT)), { code: 'ARMOR_PQ_UNAVAILABLE', message: PQ_TEXT });
  assert.equal(artifactRefusal(new Error('PQ migration requires Node >= 24 (ML-KEM unavailable in this runtime)')).code, 'ARMOR_PQ_UNAVAILABLE');
  assert.deepEqual(artifactRefusal(new Error('the identity store is unreadable')), { code: 'ARTIFACT_FAILED', message: 'the identity store is unreadable' });
});

test('session legs: a PQ refusal answers 500 ARMOR_PQ_UNAVAILABLE with its message — engine session, voice session, and manifest alike', async () => {
  await withServer({ artifactService: refusingService(pqRefusal), voiceService: refusingService(pqRefusal) }, async (base) => {
    for (const path of ['/engine/session/seat.mjs', '/voice/session/voice.mjs', '/engine/manifest', '/voice/manifest']) {
      const r = await fetch(`${base}${path}`);
      assert.equal(r.status, 500, path);
      const j = await r.json();
      assert.equal(j.ok, false, path);
      assert.equal(j.error, 'ARMOR_PQ_UNAVAILABLE', path);
      assert.deepEqual(j.errors, [PQ_TEXT], path);
    }
  });
});

test('session legs: a coded refusal keeps its code; an uncoded non-PQ refusal is ARTIFACT_FAILED with its message', async () => {
  await withServer({ artifactService: refusingService(codedRefusal), voiceService: refusingService(plainRefusal) }, async (base) => {
    const r1 = await fetch(`${base}/engine/session/seat.mjs`);
    assert.equal(r1.status, 500);
    const j1 = await r1.json();
    assert.equal(j1.error, 'ARTIFACT_OPEN');
    assert.deepEqual(j1.errors, ['the package does not open']);
    const r2 = await fetch(`${base}/voice/session/voice.mjs`);
    assert.equal(r2.status, 500);
    const j2 = await r2.json();
    assert.equal(j2.error, 'ARTIFACT_FAILED');
    assert.deepEqual(j2.errors, ['the identity store is unreadable']);
  });
});

test('healthy legs: the real services answer the session files 200 — no error to report', async () => {
  const artifactService = createArtifactService({ seatDir: join(LIGHT_DIR, 'seat'), artifactsDir: tmp(), identityDir: tmp() });
  const voiceService = createVoiceArtifactService({ voiceDir: join(LIGHT_DIR, 'voice'), storeDir: tmp(), identityDir: tmp() });
  await withServer({ artifactService, voiceService }, async (base) => {
    const seat = await fetch(`${base}/engine/session/seat.mjs`);
    assert.equal(seat.status, 200);
    assert.match(seat.headers.get('content-type'), /javascript/);
    assert.ok((await seat.text()).length > 1000, 'the seat module itself is served');
    const voice = await fetch(`${base}/voice/session/voice.mjs`);
    assert.equal(voice.status, 200);
    assert.ok((await voice.text()).length > 1000, 'the voice module itself is served');
  });
});

test('the pane diagnosis: a 500-coded answer becomes the status-line wording; a healthy leg shows no error', async () => {
  const diagnose = pageDiagnosis();
  await withServer({ artifactService: refusingService(pqRefusal), voiceService: refusingService(pqRefusal) }, async (base) => {
    const seatWhy = await diagnose(`${base}/engine/session/seat.mjs`);
    assert.ok(seatWhy.startsWith('session endpoint answered 500 ARMOR_PQ_UNAVAILABLE'), seatWhy);
    assert.match(seatWhy, /Node >= 24/, 'the verbatim refusal rides along — it is the diagnosis');
    const voiceWhy = await diagnose(`${base}/voice/session/voice.mjs`);
    assert.ok(voiceWhy.startsWith('session endpoint answered 500 ARMOR_PQ_UNAVAILABLE'), voiceWhy);
  });
  const artifactService = createArtifactService({ seatDir: join(LIGHT_DIR, 'seat'), artifactsDir: tmp(), identityDir: tmp() });
  const voiceService = createVoiceArtifactService({ voiceDir: join(LIGHT_DIR, 'voice'), storeDir: tmp(), identityDir: tmp() });
  await withServer({ artifactService, voiceService }, async (base) => {
    for (const path of ['/engine/session/seat.mjs', '/voice/session/voice.mjs']) {
      const why = await diagnose(`${base}${path}`);
      assert.match(why, /answers 200/, path);
      assert.doesNotMatch(why, /500|ARMOR_|ARTIFACT_/, path);
    }
  });
});

test('page wiring: both session boots report through sessionDiagnosis, never the bare fetch exception', () => {
  const html = readFileSync(join(LIGHT_DIR, 'index.html'), 'utf8');
  assert.match(html, /sessionDiagnosis\('\/engine\/session\/seat\.mjs'\)/, 'the seat boot diagnoses its own endpoint');
  assert.match(html, /sessionDiagnosis\('\/voice\/session\/voice\.mjs'\)/, 'the voice boot diagnoses its own endpoint');
  assert.match(html, /the seat module did not load — \$\{why\} — asks fall back to the native engine/, 'the seat line prints the diagnosis and keeps the fallback note');
  assert.match(html, /the voice module did not load — \$\{why\} — typed asks are unaffected/, 'the voice line prints the diagnosis and keeps its note');
  assert.doesNotMatch(html, /did not load \(\$\{String\(e\?\.message \?\? e\)\}\)/, 'the raw import exception no longer stands in for the reason');
});

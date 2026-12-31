// test/studio-bind.test.mjs — the Studio stack binds with the owner's seat key.
// Proves: every admitted dependency is bound by one portable seat key, whatever this node has installed; local app
// and runtime checks are recorded as advisory facts and never turn an integration off; the receipt and seat key can
// move to another node (same seat) while a swapped receipt or planted key inside the state folder does not verify;
// the owner private key never lands in the state folder, the receipt or the authority; and the run-time gates open
// only with a valid seat receipt.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  STUDIO_BIND_SCHEMA, bindStudio, createSeatAnchor, defaultOwnerAnchor,
  readStudioBinding, requireStudioBinding, runStudioBindCommand,
} from '../lib/studio-bind.mjs';
import { createStudioWebsiteInbox } from '../lib/studio-website-inbox.mjs';
import { startStudioWebsiteRoles } from '../lib/studio-website-lifecycle.mjs';
import { iterateMethod, methodStoreIndexUrl } from '../lib/method-iteration.mjs';
import { checkStudioDependencies, excludedStudioFiles } from '../scripts/check-studio-dependencies.mjs';

const temp = t => { const dir = mkdtempSync(join(tmpdir(), 'km-studio-bind-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const CAPTURE = 'c'.repeat(64);
const HERMES_OK = () => ({ ok: true });
const HERMES_MISSING = () => ({ ok: false, reason: 'APP_NOT_INSTALLED' });
const HERMES_CHANGED = () => ({ ok: false, reason: 'APP_PIN_MISMATCH' });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

/** Every test picks its own seat key file through the documented override. */
async function withSeat(t, fn) {
  const dir = temp(t);
  const seatFile = join(dir, 'seat', 'owner.key');
  const previous = process.env.KINGMAKER_STUDIO_OWNER_ANCHOR;
  process.env.KINGMAKER_STUDIO_OWNER_ANCHOR = seatFile;
  try { return await fn({ seatFile, dir }); }
  finally { if (previous === undefined) delete process.env.KINGMAKER_STUDIO_OWNER_ANCHOR; else process.env.KINGMAKER_STUDIO_OWNER_ANCHOR = previous; }
}

function kevRuntime() {
  const dir = mkdtempSync(join(tmpdir(), 'km-kev-runtime-'));
  const launcher = join(dir, 'kev-launcher');
  const worker = join(dir, 'offline_worker.py');
  const python = join(dir, 'python3');
  writeFileSync(launcher, '#!/bin/sh\n');
  writeFileSync(worker, 'print(1)\n');
  writeFileSync(python, '#!/bin/sh\n');
  const runtime = { launcher, launcherSha: sha(readFileSync(launcher)), workerSha: sha(readFileSync(worker)),
    python, pythonSha: sha(readFileSync(python)) };
  return { dir, runtime, kev: { runtime, localWebsiteFacts: 'Owner website facts for the local Mac.' } };
}

/** Every regular file under dir, read as text (for "no owner key in state" checks). */
function stateText(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => ({ path: join(entry.parentPath ?? entry.path, entry.name), text: readFileSync(join(entry.parentPath ?? entry.path, entry.name), 'utf8') }));
}

test('a node with no Studio app or runtime still binds every admitted dependency, with the facts recorded', t => withSeat(t, async ({ seatFile }) => {
  const state = temp(t);
  // This is the missing-app fixture on every host; do not inspect the actual Mac seat.
  const result = bindStudio({ state, captureHelper: null, inspectApplication: () => ({ ok: false, reason: 'APP_NOT_INSTALLED' }) });
  assert.equal(result.ok, true);
  assert.equal(result.receipt.schema, STUDIO_BIND_SCHEMA);
  assert.equal(result.receipt.ownerKeyAnchor, 'seat-key-file');
  const { dependencies, checks } = result.receipt;
  assert.deepEqual(dependencies['open-jev'], { state: 'bound' });
  assert.deepEqual(dependencies['solomon-iteration'], { state: 'bound' });
  assert.deepEqual(dependencies.hermes, { state: 'bound' }, 'a missing Hermes app does not turn hermes off');
  assert.deepEqual(dependencies.kev, { state: 'bound' }, 'a missing Kev runtime does not turn kev off');
  assert.deepEqual(dependencies.openbot, { state: 'bound' }, 'OpenBot is admitted with its trusted native broker and bound by the seat');
  assert.deepEqual(checks, { captureHelperSha256: null, hermesApp: 'CAPTURE_HELPER_MISSING', openbotApp: 'APP_NOT_INSTALLED', kevRuntime: 'KEV_RUNTIME_NOT_STAGED' });
  assert.match(result.receipt.instanceId, /^seat-[a-f0-9]{16}$/);
  assert.equal(existsSync(seatFile), true, 'the seat key is created in the seat key file');
  assert.equal(statSync(seatFile).mode & 0o077, 0, 'the seat key file is private');
  assert.equal(statSync(join(seatFile, '..')).mode & 0o077, 0, 'the seat key directory is private');
  assert.equal(existsSync(join(state, 'studio-bind')), false, 'no key material is kept in the state folder');
  assert.equal(stateText(state).some(f => f.text.includes('PRIVATE KEY') && f.path.endsWith('studio-bind.json')), false);
  // The website authority is written because hermes is bound, even without the local app; no local Kev preview.
  const authority = JSON.parse(readFileSync(join(state, 'studio-website', 'authority.json'), 'utf8'));
  assert.equal(authority.scope, 'website-draft-only');
  assert.equal(authority.kevPreview, undefined, 'no local Kev preview runtime is handed out without matching pins');
  assert.deepEqual(readStudioBinding(state), { ok: true, receipt: result.receipt });
  assert.deepEqual(requireStudioBinding(state, 'hermes'), { state: 'bound' });
  assert.deepEqual(requireStudioBinding(state, 'kev'), { state: 'bound' });
  assert.deepEqual(requireStudioBinding(state, 'openbot'), { state: 'bound' });
}));

test('a changed or missing Hermes app is an advisory fact, never an off state', t => withSeat(t, async () => {
  const state = temp(t);
  const missing = bindStudio({ state, captureHelperSha256: CAPTURE, inspectApplication: HERMES_MISSING }).receipt;
  assert.deepEqual(missing.dependencies.hermes, { state: 'bound' });
  assert.equal(missing.checks.hermesApp, 'APP_NOT_INSTALLED');
  const changed = bindStudio({ state, captureHelperSha256: CAPTURE, inspectApplication: HERMES_CHANGED, rebind: true }).receipt;
  assert.deepEqual(changed.dependencies.hermes, { state: 'bound' });
  assert.equal(changed.checks.hermesApp, 'APP_PIN_MISMATCH');
  assert.deepEqual(requireStudioBinding(state, 'hermes'), { state: 'bound' });
}));

test('a changed Kev runtime file is recorded and keeps the local Kev preview out of the authority', t => withSeat(t, async () => {
  const state = temp(t);
  const { dir, kev } = kevRuntime();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(kev.runtime.launcher, 'tampered\n');
  const receipt = bindStudio({ state, captureHelperSha256: CAPTURE, inspectApplication: HERMES_OK, kev }).receipt;
  assert.deepEqual(receipt.dependencies.kev, { state: 'bound' });
  assert.equal(receipt.checks.kevRuntime, 'KEV_RUNTIME_PIN_MISMATCH');
  const authority = JSON.parse(readFileSync(join(state, 'studio-website', 'authority.json'), 'utf8'));
  assert.equal(authority.kevPreview, undefined);
}));

test('good bind: matching pins give the local Kev preview, private keys, and the seat public key in the authority', t => withSeat(t, async ({ seatFile }) => {
  const state = temp(t);
  const { dir, kev } = kevRuntime();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE, kev,
    tenant: 'owner-tenant', now: () => new Date('2026-12-27T10:00:00.000Z') });
  const { receipt } = result;
  assert.equal(receipt.tenantId, 'owner-tenant');
  assert.equal(receipt.boundAt, '2026-12-27T10:00:00.000Z');
  assert.deepEqual(receipt.checks, { captureHelperSha256: CAPTURE, hermesApp: 'ok', openbotApp: 'ok', kevRuntime: 'ok' });
  const website = join(state, 'studio-website');
  for (const key of ['authority.json', 'observer-signing-key.pem', 'renderer-signing-key.pem',
    'native-provider-signing-key.pem', 'kev-intake-signer.json']) {
    assert.equal(statSync(join(website, key)).mode & 0o077, 0, `${key} is private`);
  }
  assert.equal(statSync(website).mode & 0o077, 0, 'the website directory is private');
  const authority = JSON.parse(readFileSync(join(website, 'authority.json'), 'utf8'));
  assert.equal(authority.tenantId, 'owner-tenant');
  assert.equal(authority.instanceId, receipt.instanceId);
  assert.equal(authority.approvalPublicKey, createPublicKey(readFileSync(seatFile, 'utf8')).export({ type: 'spki', format: 'pem' }));
  assert.equal(authority.captureHelperSha256, CAPTURE);
  assert.equal(authority.kevPreview.enabled, true);
  assert.equal(authority.kevPreview.scope, 'website-preview-advisory-only');
  assert.deepEqual(authority.kevPreview.runtime, kev.runtime);
  const intake = JSON.parse(readFileSync(join(website, 'kev-intake-signer.json'), 'utf8'));
  assert.equal(typeof intake.privateKey, 'string');
  // The seat private key lives only in the seat key file, never in the state folder.
  const seatPem = readFileSync(seatFile, 'utf8');
  assert.match(seatPem, /^-----BEGIN PRIVATE KEY-----/);
  assert.equal(stateText(state).some(f => f.text.includes(seatPem.trim().split('\n')[1])), false, 'no copy of the seat key in state');
  assert.equal(readFileSync(join(state, 'studio-bind.json'), 'utf8').includes('PRIVATE KEY'), false);
  const again = bindStudio({ state, inspectApplication: HERMES_MISSING, captureHelperSha256: null });
  assert.equal(again.alreadyBound, true);
  assert.deepEqual(again.receipt, receipt, 'a valid receipt is reused, not rebuilt on a weaker check');
}));

test('the seat moves to another node: the copied key and state verify; another key on that node does not', t => withSeat(t, async ({ seatFile, dir }) => {
  const nodeA = join(dir, 'node-a', 'state');
  const first = bindStudio({ state: nodeA, inspectApplication: HERMES_MISSING }).receipt;
  // Node B gets the same seat key file and the copied state folder (the node moves).
  const nodeB = join(dir, 'node-b', 'state');
  cpSync(nodeA, nodeB, { recursive: true });
  const seatB = join(dir, 'node-b', 'seat', 'owner.key');
  mkdirSync(join(seatB, '..'), { recursive: true, mode: 0o700 });
  cpSync(seatFile, seatB);
  process.env.KINGMAKER_STUDIO_OWNER_ANCHOR = seatB;
  const onB = readStudioBinding(nodeB);
  assert.equal(onB.ok, true);
  assert.equal(onB.receipt.ownerKeySha256, first.ownerKeySha256);
  assert.equal(onB.receipt.instanceId, first.instanceId, 'the instance id belongs to the seat, not the machine');
  assert.deepEqual(requireStudioBinding(nodeB, 'hermes'), { state: 'bound' });
  // A node with no seat key (or a different one) cannot verify the seat's receipt.
  const otherSeat = join(dir, 'other-seat', 'owner.key');
  mkdirSync(join(otherSeat, '..'), { recursive: true, mode: 0o700 });
  generateSeat(otherSeat);
  process.env.KINGMAKER_STUDIO_OWNER_ANCHOR = otherSeat;
  assert.deepEqual(readStudioBinding(nodeB), { ok: false, reason: 'STUDIO_BIND_SEAT_KEY_MISMATCH' });
  rmSync(otherSeat);
  assert.deepEqual(readStudioBinding(nodeB), { ok: false, reason: 'STUDIO_BIND_SEAT_KEY_MISSING' });
}));

function generateSeat(file) {
  const pair = generateKeyPairSync('ed25519');
  writeFileSync(file, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  return pair;
}

test('swapping the receipt or planting key files inside the state folder does not forge a valid bind', t => withSeat(t, async ({ seatFile }) => {
  const state = temp(t);
  bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE });
  const valid = readStudioBinding(state).receipt;
  const receiptPath = join(state, 'studio-bind.json');
  const original = readFileSync(receiptPath, 'utf8');

  // Changing a dependency state in the receipt breaks the signature.
  const edited = JSON.parse(original);
  edited.dependencies['open-jev'] = { state: 'off', reason: 'FORGED' };
  writeFileSync(receiptPath, JSON.stringify(edited, null, 2));
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_SIGNATURE_INVALID' });

  // An attacker brings their own key pair and a matching receipt, plus matching key files in the state folder.
  const attacker = generateKeyPairSync('ed25519');
  const attackerPubDer = attacker.publicKey.export({ type: 'spki', format: 'der' });
  mkdirSync(join(state, 'studio-bind'), { mode: 0o700 });
  writeFileSync(join(state, 'studio-bind', 'owner.pub'), attacker.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
  writeFileSync(join(state, 'studio-bind', 'owner.key'), attacker.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const { signature: _drop, ...base } = valid;
  const forgedPayload = { ...base, ownerKeySha256: sha(attackerPubDer), dependencies: { ...base.dependencies, hermes: { state: 'off' } } };
  const forged = { ...forgedPayload, signature: sign(null, Buffer.from(JSON.stringify(forgedPayload)), attacker.privateKey).toString('base64url') };
  writeFileSync(receiptPath, JSON.stringify(forged, null, 2));
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_SEAT_KEY_MISMATCH' });
  assert.throws(() => requireStudioBinding(state, 'hermes'), /STUDIO_BINDING_REQUIRED:hermes/);
  assert.equal(readFileSync(seatFile, 'utf8') === readFileSync(join(state, 'studio-bind', 'owner.key'), 'utf8'), false, 'the seat key was not swapped');

  // The real receipt still verifies once put back; removing the seat key makes it unverifiable.
  writeFileSync(receiptPath, original);
  assert.equal(readStudioBinding(state).ok, true);
  rmSync(seatFile);
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_SEAT_KEY_MISSING' });
}));

test('the seat key is created once, never overwritten, and rebind clears the old state key folder', t => withSeat(t, async ({ seatFile }) => {
  const state = temp(t);
  const first = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE }).receipt;
  const firstKey = readFileSync(seatFile, 'utf8');
  mkdirSync(join(state, 'studio-bind'), { mode: 0o700 });
  writeFileSync(join(state, 'studio-bind', 'owner.key'), 'old plaintext key', { mode: 0o600 });
  const rebound = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE, rebind: true }).receipt;
  assert.equal(rebound.ownerKeySha256, first.ownerKeySha256);
  assert.equal(rebound.instanceId, first.instanceId);
  assert.equal(readFileSync(seatFile, 'utf8'), firstKey, 'the seat key is never overwritten');
  assert.equal(existsSync(join(state, 'studio-bind')), false, 'rebind clears the old state key folder');
  // A second node with the same seat key binds to the same seat instance.
  const nodeB = temp(t);
  const other = bindStudio({ state: nodeB }).receipt;
  assert.equal(other.ownerKeySha256, first.ownerKeySha256);
  assert.equal(other.instanceId, first.instanceId);
  assert.equal(readStudioBinding(nodeB).ok, true);
}));

test('a tampered receipt, a changed authority or an older receipt schema is refused', t => withSeat(t, async () => {
  const state = temp(t);
  const { dir, kev } = kevRuntime();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE, kev });
  const receiptPath = join(state, 'studio-bind.json');
  const original = readFileSync(receiptPath, 'utf8');
  writeFileSync(receiptPath, original.replace('"kev": {\n      "state": "bound"', '"kev": {\n      "state": "off"'));
  assert.equal(readStudioBinding(state).ok, false);
  assert.throws(() => requireStudioBinding(state, 'kev'), /STUDIO_BINDING_REQUIRED:kev/);
  writeFileSync(receiptPath, original);

  writeFileSync(receiptPath, original.replace('kingmaker.studio-bind/3', 'kingmaker.studio-bind/2'));
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_RECEIPT_INVALID' });
  writeFileSync(receiptPath, original);

  const authorityPath = join(state, 'studio-website', 'authority.json');
  const authority = readFileSync(authorityPath, 'utf8');
  writeFileSync(authorityPath, authority.replace('website-draft-only', 'website-draft-only '));
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_AUTHORITY_CHANGED' });
  writeFileSync(authorityPath, authority);
  assert.equal(readStudioBinding(state).ok, true);
}));

test('the default seat anchor is a portable file everywhere, the override wins, and it never overwrites the key', t => {
  const dir = temp(t);
  const home = join(dir, 'home');
  assert.equal(defaultOwnerAnchor({ env: {} }).location, join(process.env.HOME ?? '', '.solomon-secure', 'studio-owner', 'owner.key'));
  const override = defaultOwnerAnchor({ env: { KINGMAKER_STUDIO_OWNER_ANCHOR: join(dir, 'k') } });
  assert.deepEqual([override.kind, override.location], ['seat-key-file', join(dir, 'k')]);
  const seat = createSeatAnchor(join(home, 'seat', 'owner.key'));
  assert.equal(seat.read(), null);
  seat.write('key-bytes');
  assert.equal(seat.read(), 'key-bytes');
  assert.throws(() => seat.write('second'), /EEXIST/, 'a seat anchor never overwrites the owner key');
  assert.equal(statSync(join(home, 'seat')).mode & 0o077, 0);
  assert.throws(() => createSeatAnchor('relative/key'), /STUDIO_BIND_ANCHOR_PATH_REQUIRED/);
});

test('the run-time gates open with the seat receipt even when this node has no Studio app', t => withSeat(t, async () => {
  const state = temp(t);
  const inbox = createStudioWebsiteInbox(state);
  await assert.rejects(inbox({ text: 'hello', approval: {} }), /STUDIO_BINDING_REQUIRED:hermes/);

  const website = join(state, 'studio-website');
  mkdirSync(website, { mode: 0o700 });
  writeFileSync(join(website, 'authority.json'), JSON.stringify({ managedWebsiteRoles: true, scope: 'website-draft-only' }), { mode: 0o600 });
  assert.equal(await startStudioWebsiteRoles(state), null, 'roles do not start without the seat receipt');

  bindStudio({ state, inspectApplication: HERMES_MISSING });
  let failure = null;
  try { await inbox({ text: 'hello', approval: {} }); } catch (error) { failure = error; }
  assert.ok(failure, 'the inbox still fails closed on its missing socket');
  assert.doesNotMatch(String(failure?.message ?? failure), /STUDIO_BINDING_REQUIRED/, 'the seat gate lets hermes through on a node without the app');
}));

const SAMPLE = `# Method — Sample Widget Check

\`\`\`kingmaker-method
{
  "id": "sample-widget-check",
  "version": "1.0",
  "title": "Sample Widget Check",
  "domain": "sample",
  "inputs": { "width": 100 },
  "steps": [
    { "n": 1, "id": "note-start", "type": "note", "text": "checking at width {{inputs.width}}" }
  ]
}
\`\`\`

1. **note-start** — trace note with the effective inputs.
`;

test('local method iteration in Kingmaker state is refused until the seat is bound', t => withSeat(t, async () => {
  const state = temp(t);
  const storeDir = join(state, 'brain-library', 'methods');
  await mkdir(storeDir, { recursive: true });
  await writeFile(join(storeDir, 'sample-widget-check.method.md'), SAMPLE);
  await writeFile(join(storeDir, 'index.json'), JSON.stringify({ schema: 'kingmaker.methods/1', methods: [{
    id: 'sample-widget-check', title: 'Sample Widget Check', domain: 'sample', file: 'sample-widget-check.method.md',
    quality: { tier: 'draft', score: 40, basis: 'fixture' } }] }));
  const previous = process.env.SOL_GHOST_HOME;
  process.env.SOL_GHOST_HOME = state;
  try {
    const attempt = () => iterateMethod({ methodId: 'sample-widget-check', sourceIndexUrl: methodStoreIndexUrl(storeDir), storeDir, inputUpdates: { width: 320 } });
    await assert.rejects(attempt(), /STUDIO_BINDING_REQUIRED:solomon-iteration/);
    bindStudio({ state });
    const filed = await attempt();
    assert.equal(filed.toVersion, '1.1');
    assert.ok(existsSync(filed.path));
  } finally {
    if (previous === undefined) delete process.env.SOL_GHOST_HOME; else process.env.SOL_GHOST_HOME = previous;
  }
}));

test('the build gate is green, nothing is excluded from the payload, and the CLI prints the receipt', t => withSeat(t, async ({ seatFile }) => {
  const report = checkStudioDependencies();
  assert.equal(report.ok, true);
  assert.deepEqual(report.results.map(r => [r.id, r.ok, r.excluded === true]),
    [['open-jev', true, false], ['kev', true, false], ['hermes', true, false], ['openbot', true, false], ['solomon-iteration', true, false]]);
  assert.deepEqual(excludedStudioFiles(), []);

  const state = temp(t);
  const lines = [];
  const code = runStudioBindCommand(['bind', '--json'], { state, out: line => lines.push(line) });
  assert.equal(code, 0);
  const printed = JSON.parse(lines.join('\n'));
  assert.equal(printed.ok, true);
  assert.equal(printed.receipt.ownerKeyAnchor, 'seat-key-file');
  assert.match(printed.receipt.signature, /^[A-Za-z0-9_-]{86}$/);
  assert.match(printed.receipt.instanceId, /^seat-[a-f0-9]{16}$/);
  assert.equal(printed.receipt.dependencies.hermes.state, 'bound');
  assert.equal(existsSync(seatFile), true);
  const human = [];
  assert.equal(runStudioBindCommand(['bind'], { state, out: line => human.push(line) }), 0);
  assert.match(human.join('\n'), /already bound with the seat key/);
  assert.match(human.join('\n'), /Seat key fingerprint: [a-f0-9]{64} \(anchor: seat-key-file\)/);
  assert.match(human.join('\n'), /This node: hermes app CAPTURE_HELPER_MISSING, kev runtime KEV_RUNTIME_NOT_STAGED/);
  assert.equal(runStudioBindCommand(['nonsense'], { state, out: () => {} }), 2);
}));

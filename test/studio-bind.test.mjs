// test/studio-bind.test.mjs — the Studio stack binds on the owner's own Mac.
// Proves: missing app, changed app, missing runtime and a good bind each give the right receipt; the receipt is
// signed by an owner key that lives in an anchor outside the state folder, so a swapped receipt or a swapped
// key file inside the state folder does not verify; the owner private key never lands in the state folder, the
// receipt or the authority; and the run-time gate refuses the website inbox, the website roles and local method
// iteration without a valid local receipt.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  STUDIO_BIND_SCHEMA, bindStudio, createFileAnchor, createKeychainAnchor, defaultOwnerAnchor,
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
const OWNER_SERVICE_KEY = 'KINGMAKER_STUDIO_OWNER_ANCHOR';

/** Every test picks its own anchor file through the documented override, outside the state folder. */
async function withAnchor(t, fn) {
  const dir = temp(t);
  const anchorFile = join(dir, 'anchor', 'owner.key');
  const previous = process.env[OWNER_SERVICE_KEY];
  process.env[OWNER_SERVICE_KEY] = anchorFile;
  try { return await fn({ anchorFile, dir }); }
  finally { if (previous === undefined) delete process.env[OWNER_SERVICE_KEY]; else process.env[OWNER_SERVICE_KEY] = previous; }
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

test('missing app: hermes and kev are off, the rest bind, and the install still succeeds', t => withAnchor(t, async ({ anchorFile }) => {
  const state = temp(t);
  const result = bindStudio({ state, inspectApplication: HERMES_MISSING, captureHelperSha256: CAPTURE });
  assert.equal(result.ok, true);
  assert.equal(result.receipt.schema, STUDIO_BIND_SCHEMA);
  assert.equal(result.receipt.ownerKeyAnchor, 'file');
  const { dependencies } = result.receipt;
  assert.deepEqual(dependencies['open-jev'], { state: 'bound' });
  assert.deepEqual(dependencies['solomon-iteration'], { state: 'bound' });
  assert.deepEqual(dependencies.hermes, { state: 'off', reason: 'APP_NOT_INSTALLED' });
  assert.deepEqual(dependencies.kev, { state: 'off', reason: 'WEBSITE_ROLES_UNAVAILABLE' });
  assert.deepEqual(dependencies.openbot, { state: 'off', reason: 'OPENBOT_NATIVE_BROKER_MISSING' });
  assert.equal(result.receipt.authoritySha256, null);
  assert.equal(existsSync(join(state, 'studio-website')), false, 'no authority is written when hermes is off');
  assert.equal(existsSync(anchorFile), true, 'the owner key is created in the anchor outside the state folder');
  assert.equal(statSync(anchorFile).mode & 0o077, 0, 'the anchor key file is private');
  assert.equal(existsSync(join(state, 'studio-bind')), false, 'no owner key material is kept in the state folder');
  assert.equal(stateText(state).some(f => f.text.includes('PRIVATE KEY')), false, 'no private key in state');
  assert.equal(readStudioBinding(state).ok, true);
  assert.throws(() => requireStudioBinding(state, 'hermes'), /STUDIO_BINDING_REQUIRED:hermes/);
  assert.deepEqual(requireStudioBinding(state, 'solomon-iteration'), { state: 'bound' });
}));

test('changed app: hermes is off with the pin reason and nothing is bound for it', t => withAnchor(t, async () => {
  const state = temp(t);
  const { receipt } = bindStudio({ state, inspectApplication: HERMES_CHANGED, captureHelperSha256: CAPTURE });
  assert.deepEqual(receipt.dependencies.hermes, { state: 'off', reason: 'APP_PIN_MISMATCH' });
  assert.throws(() => requireStudioBinding(state, 'hermes'), /STUDIO_BINDING_REQUIRED:hermes/);
}));

test('missing runtime: hermes binds, kev is off, and the authority carries no kev preview', t => withAnchor(t, async () => {
  const state = temp(t);
  const { receipt } = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE });
  assert.deepEqual(receipt.dependencies.hermes, { state: 'bound' });
  assert.deepEqual(receipt.dependencies.kev, { state: 'off', reason: 'KEV_RUNTIME_NOT_STAGED' });
  const authority = JSON.parse(readFileSync(join(state, 'studio-website', 'authority.json'), 'utf8'));
  assert.equal(authority.kevPreview, undefined);
  assert.deepEqual(requireStudioBinding(state, 'hermes'), { state: 'bound' });
  assert.throws(() => requireStudioBinding(state, 'kev'), /STUDIO_BINDING_REQUIRED:kev/);
}));

test('a changed Kev runtime file keeps kev off instead of binding it', t => withAnchor(t, async () => {
  const state = temp(t);
  const { dir, kev } = kevRuntime();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(kev.runtime.launcher, 'tampered\n');
  const { receipt } = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE, kev });
  assert.deepEqual(receipt.dependencies.kev, { state: 'off', reason: 'KEV_RUNTIME_PIN_MISMATCH' });
}));

test('good bind: hermes and kev bind, keys stay private, and the receipt verifies against the anchor', t => withAnchor(t, async ({ anchorFile }) => {
  const state = temp(t);
  const { dir, kev } = kevRuntime();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const result = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE, kev,
    tenant: 'owner-tenant', now: () => new Date('2026-12-27T10:00:00.000Z') });
  const { receipt } = result;
  assert.equal(receipt.schema, 'kingmaker.studio-bind/2');
  assert.equal(receipt.tenantId, 'owner-tenant');
  assert.equal(receipt.boundAt, '2026-12-27T10:00:00.000Z');
  assert.deepEqual(receipt.dependencies.hermes, { state: 'bound' });
  assert.deepEqual(receipt.dependencies.kev, { state: 'bound' });
  assert.match(receipt.instanceId, /^local-[a-f0-9]{16}$/);
  assert.equal(receipt.signature.length >= 86, true);

  const website = join(state, 'studio-website');
  for (const key of ['authority.json', 'observer-signing-key.pem', 'renderer-signing-key.pem',
    'native-provider-signing-key.pem', 'kev-intake-signer.json']) {
    assert.equal(statSync(join(website, key)).mode & 0o077, 0, `${key} is private`);
  }
  assert.equal(statSync(website).mode & 0o077, 0, 'the website directory is private');
  assert.equal(statSync(anchorFile).mode & 0o077, 0, 'the anchor key file is private');
  assert.equal(statSync(join(anchorFile, '..')).mode & 0o077, 0, 'the anchor directory is private');
  const authority = JSON.parse(readFileSync(join(website, 'authority.json'), 'utf8'));
  assert.equal(authority.scope, 'website-draft-only');
  assert.equal(authority.tenantId, 'owner-tenant');
  assert.equal(authority.instanceId, receipt.instanceId);
  assert.equal(authority.approvalPublicKey, createPublicKey(readFileSync(anchorFile, 'utf8')).export({ type: 'spki', format: 'pem' }));
  assert.equal(authority.captureHelperSha256, CAPTURE);
  assert.equal(authority.kevPreview.enabled, true);
  assert.equal(authority.kevPreview.scope, 'website-preview-advisory-only');
  assert.deepEqual(authority.kevPreview.runtime, kev.runtime);
  const intake = JSON.parse(readFileSync(join(website, 'kev-intake-signer.json'), 'utf8'));
  assert.equal(typeof intake.privateKey, 'string');

  // The owner private key lives only in the anchor, never in the state folder, receipt or authority.
  const ownerPem = readFileSync(anchorFile, 'utf8');
  assert.match(ownerPem, /^-----BEGIN PRIVATE KEY-----/);
  assert.equal(readFileSync(join(state, 'studio-bind.json'), 'utf8').includes('PRIVATE KEY'), false);
  assert.equal(readFileSync(join(website, 'authority.json'), 'utf8').includes('PRIVATE KEY'), false);
  assert.equal(stateText(state).some(f => f.text.includes(ownerPem.trim().split('\n')[1])), false, 'no copy of the owner key in state');
  assert.equal(existsSync(join(state, 'studio-bind')), false, 'no studio-bind key folder in state');

  assert.deepEqual(readStudioBinding(state), { ok: true, receipt });
  assert.deepEqual(requireStudioBinding(state, 'kev'), { state: 'bound' });
  const again = bindStudio({ state, inspectApplication: HERMES_MISSING, captureHelperSha256: null });
  assert.equal(again.alreadyBound, true);
  assert.deepEqual(again.receipt, receipt, 'a valid receipt is reused, not rebuilt on a weaker check');
}));

test('swapping the receipt or key files inside the state folder does not forge a valid bind', t => withAnchor(t, async ({ anchorFile }) => {
  const state = temp(t);
  bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE });
  const valid = readStudioBinding(state).receipt;
  const receiptPath = join(state, 'studio-bind.json');
  const original = readFileSync(receiptPath, 'utf8');

  // An attacker lifts hermes from bound to off while keeping the anchor's fingerprint: the signature fails.
  const edited = JSON.parse(original);
  edited.dependencies.hermes = { state: 'off', reason: 'FORGED' };
  writeFileSync(receiptPath, JSON.stringify(edited, null, 2));
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_SIGNATURE_INVALID' });

  // An attacker brings their own key pair and a matching receipt, plus matching key files in the state folder.
  const attacker = generateKeyPairSync('ed25519');
  const attackerPubDer = attacker.publicKey.export({ type: 'spki', format: 'der' });
  mkdirSync(join(state, 'studio-bind'), { mode: 0o700 });
  writeFileSync(join(state, 'studio-bind', 'owner.pub'), attacker.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
  writeFileSync(join(state, 'studio-bind', 'owner.key'), attacker.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const { signature: _drop, ...base } = valid;
  const forgedPayload = { ...base, ownerKeySha256: sha(attackerPubDer), dependencies: { ...base.dependencies, hermes: { state: 'bound' } } };
  const forged = { ...forgedPayload, signature: sign(null, Buffer.from(JSON.stringify(forgedPayload)), attacker.privateKey).toString('base64url') };
  writeFileSync(receiptPath, JSON.stringify(forged, null, 2));
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_OWNER_KEY_MISMATCH' });
  assert.throws(() => requireStudioBinding(state, 'hermes'), /STUDIO_BINDING_REQUIRED:hermes/);
  assert.equal(readFileSync(anchorFile, 'utf8') === readFileSync(join(state, 'studio-bind', 'owner.key'), 'utf8'), false, 'the anchor key was not swapped');

  // The real receipt still verifies once put back; removing the anchor makes it unverifiable.
  writeFileSync(receiptPath, original);
  assert.equal(readStudioBinding(state).ok, true);
  rmSync(anchorFile);
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_ANCHOR_MISSING' });
}));

test('the owner key is created once per anchor, and another anchor (another Mac) cannot verify it', t => withAnchor(t, async ({ anchorFile, dir }) => {
  const state = temp(t);
  const first = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE }).receipt;
  const firstKey = readFileSync(anchorFile, 'utf8');
  const firstReceipt = readFileSync(join(state, 'studio-bind.json'), 'utf8');

  // Rebinding on the same Mac keeps the anchored owner key and removes any plaintext key older /1 receipts left.
  rmSync(join(state, 'studio-bind'), { recursive: true, force: true });
  mkdirSync(join(state, 'studio-bind'), { mode: 0o700 });
  writeFileSync(join(state, 'studio-bind', 'owner.key'), 'old plaintext key', { mode: 0o600 });
  const rebound = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE, rebind: true }).receipt;
  assert.equal(rebound.ownerKeySha256, first.ownerKeySha256);
  assert.equal(readFileSync(anchorFile, 'utf8'), firstKey, 'the anchor key is never overwritten');
  assert.equal(existsSync(join(state, 'studio-bind')), false, 'rebind clears the old state key folder');

  // A second Mac (second anchor) has a different owner key and refuses the first Mac's receipt.
  process.env[OWNER_SERVICE_KEY] = join(dir, 'other-mac', 'owner.key');
  writeFileSync(join(state, 'studio-bind.json'), firstReceipt);
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_ANCHOR_MISSING' });
  const other = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE }).receipt;
  assert.notEqual(other.ownerKeySha256, first.ownerKeySha256);
  writeFileSync(join(state, 'studio-bind.json'), firstReceipt);
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_OWNER_KEY_MISMATCH' });
}));

test('a tampered receipt, a changed authority or an older receipt schema is refused', t => withAnchor(t, async () => {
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

  writeFileSync(receiptPath, original.replace('kingmaker.studio-bind/2', 'kingmaker.studio-bind/1'));
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_RECEIPT_INVALID' });
  writeFileSync(receiptPath, original);

  const authorityPath = join(state, 'studio-website', 'authority.json');
  const authority = readFileSync(authorityPath, 'utf8');
  writeFileSync(authorityPath, authority.replace('website-draft-only', 'website-draft-only '));
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_AUTHORITY_CHANGED' });
  writeFileSync(authorityPath, authority);
  assert.equal(readStudioBinding(state).ok, true);
}));

test('the Keychain anchor stores the owner key as a non-overwriting login-Keychain item, read back from stdin only', async () => {
  let item = null;
  const calls = [];
  const fake = {
    run(args, input) {
      calls.push({ args, input });
      if (args[0] === '-i') {
        assert.match(input, /^add-generic-password -s "Kingmaker Studio Owner" -a "owner-key" -l "Kingmaker Studio Owner" -w [A-Za-z0-9+/=]+\n$/);
        assert.equal(args.includes('-U'), false, 'never overwrite an existing owner key');
        item = input.trim().split(' -w ')[1];
        return { status: 0, stdout: '' };
      }
      if (args[0] === 'find-generic-password') return item === null ? { status: 44, stdout: '' } : { status: 0, stdout: `${item}\n` };
      return { status: 1, stdout: '' };
    },
  };
  const anchor = createKeychainAnchor({ run: fake.run });
  assert.equal(anchor.kind, 'keychain');
  assert.equal(anchor.read(), null);
  const pair = generateKeyPairSync('ed25519');
  const keyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
  anchor.write(keyPem);
  assert.equal(anchor.read(), keyPem);
  assert.equal(calls.some(c => JSON.stringify(c.args).includes(keyPem.split('\n')[1])), false, 'the key never goes in argv');
  assert.equal(createKeychainAnchor({ run: () => ({ status: 51, stdout: '' }) }).read.toString().length > 0, true);
  assert.throws(() => createKeychainAnchor({ run: () => ({ status: 51, stdout: '' }) }).read(), /STUDIO_BIND_ANCHOR_UNAVAILABLE/);
  assert.throws(() => createKeychainAnchor({ run: () => ({ status: 0, stdout: 'not base64!\n' }) }).read(), /STUDIO_BIND_ANCHOR_MALFORMED/);
});

test('the default anchor is the login Keychain on macOS, a private home file elsewhere, and the override wins', t => {
  const dir = temp(t);
  assert.equal(defaultOwnerAnchor({ platform: 'darwin', env: {} }).kind, 'keychain');
  assert.equal(defaultOwnerAnchor({ platform: 'linux', env: {} }).kind, 'file');
  const override = defaultOwnerAnchor({ platform: 'darwin', env: { [OWNER_SERVICE_KEY]: join(dir, 'k') } });
  assert.deepEqual([override.kind, override.location], ['file', join(dir, 'k')]);
  const fileAnchor = createFileAnchor(join(dir, 'file-anchor', 'owner.key'));
  assert.equal(fileAnchor.read(), null);
  fileAnchor.write('key-bytes');
  assert.equal(fileAnchor.read(), 'key-bytes');
  assert.throws(() => fileAnchor.write('second'), /EEXIST/, 'a file anchor never overwrites the owner key');
});

test('the run-time gate refuses the inbox and the website roles without a local receipt', t => withAnchor(t, async () => {
  const state = temp(t);
  const inbox = createStudioWebsiteInbox(state);
  await assert.rejects(inbox({ text: 'hello', approval: {} }), /STUDIO_BINDING_REQUIRED:hermes/);

  const website = join(state, 'studio-website');
  mkdirSync(website, { mode: 0o700 });
  writeFileSync(join(website, 'authority.json'), JSON.stringify({ managedWebsiteRoles: true, scope: 'website-draft-only' }), { mode: 0o600 });
  assert.equal(await startStudioWebsiteRoles(state), null, 'roles do not start without the local receipt');

  bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE });
  let failure = null;
  try { await inbox({ text: 'hello', approval: {} }); } catch (error) { failure = error; }
  assert.ok(failure, 'the inbox still fails closed on its missing socket');
  assert.doesNotMatch(String(failure?.message ?? failure), /STUDIO_BINDING_REQUIRED/, 'the receipt gate lets hermes through');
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

test('local method iteration in Kingmaker state is refused until solomon-iteration is bound', t => withAnchor(t, async () => {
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
    bindStudio({ state, inspectApplication: HERMES_MISSING, captureHelperSha256: null });
    const filed = await attempt();
    assert.equal(filed.toVersion, '1.1');
    assert.ok(existsSync(filed.path));
  } finally {
    if (previous === undefined) delete process.env.SOL_GHOST_HOME; else process.env.SOL_GHOST_HOME = previous;
  }
}));

test('the build gate is green, OpenBot is excluded from the payload, and the CLI prints the receipt', t => withAnchor(t, async ({ anchorFile }) => {
  const report = checkStudioDependencies();
  assert.equal(report.ok, true);
  assert.deepEqual(report.results.map(r => [r.id, r.ok, r.excluded === true]),
    [['open-jev', true, false], ['kev', true, false], ['hermes', true, false], ['openbot', true, true], ['solomon-iteration', true, false]]);
  assert.deepEqual(excludedStudioFiles().sort(), ['lib/studio-openbot-website-review.mjs', 'lib/twin-routing.mjs']);

  const state = temp(t);
  const lines = [];
  const code = runStudioBindCommand(['bind', '--json'], { state, out: line => lines.push(line) });
  assert.equal(code, 0);
  const printed = JSON.parse(lines.join('\n'));
  assert.equal(printed.ok, true);
  assert.equal(printed.receipt.ownerKeyAnchor, 'file');
  assert.match(printed.receipt.signature, /^[A-Za-z0-9_-]{86}$/);
  assert.equal(existsSync(anchorFile), true);
  const human = [];
  assert.equal(runStudioBindCommand(['bind'], { state, out: line => human.push(line) }), 0);
  assert.match(human.join('\n'), /already bound on this Mac/);
  assert.match(human.join('\n'), /Owner key fingerprint: [a-f0-9]{64} \(anchor: file\)/);
  assert.equal(runStudioBindCommand(['nonsense'], { state, out: () => {} }), 2);
}));

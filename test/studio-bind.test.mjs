// test/studio-bind.test.mjs — the Studio stack binds on the owner's own Mac.
// Proves: missing app, changed app, missing runtime and a good bind each give the right receipt; the receipt is
// signed and tamper-evident; the owner private key never lands in the receipt or authority; and the run-time gate
// refuses the website inbox, the website roles and local method iteration without a valid local receipt.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { bindStudio, readStudioBinding, requireStudioBinding, runStudioBindCommand } from '../lib/studio-bind.mjs';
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

test('missing app: hermes and kev are off, the rest bind, and the install still succeeds', t => {
  const state = temp(t);
  const result = bindStudio({ state, inspectApplication: HERMES_MISSING, captureHelperSha256: CAPTURE });
  assert.equal(result.ok, true);
  const { dependencies } = result.receipt;
  assert.deepEqual(dependencies['open-jev'], { state: 'bound' });
  assert.deepEqual(dependencies['solomon-iteration'], { state: 'bound' });
  assert.deepEqual(dependencies.hermes, { state: 'off', reason: 'APP_NOT_INSTALLED' });
  assert.deepEqual(dependencies.kev, { state: 'off', reason: 'WEBSITE_ROLES_UNAVAILABLE' });
  assert.deepEqual(dependencies.openbot, { state: 'off', reason: 'OPENBOT_NATIVE_BROKER_MISSING' });
  assert.equal(result.receipt.authoritySha256, null);
  assert.equal(existsSync(join(state, 'studio-website')), false, 'no authority is written when hermes is off');
  assert.equal(readStudioBinding(state).ok, true);
  assert.throws(() => requireStudioBinding(state, 'hermes'), /STUDIO_BINDING_REQUIRED:hermes/);
  assert.deepEqual(requireStudioBinding(state, 'solomon-iteration'), { state: 'bound' });
});

test('changed app: hermes is off with the pin reason and nothing is bound for it', t => {
  const state = temp(t);
  const { receipt } = bindStudio({ state, inspectApplication: HERMES_CHANGED, captureHelperSha256: CAPTURE });
  assert.deepEqual(receipt.dependencies.hermes, { state: 'off', reason: 'APP_PIN_MISMATCH' });
  assert.throws(() => requireStudioBinding(state, 'hermes'), /STUDIO_BINDING_REQUIRED:hermes/);
});

test('missing runtime: hermes binds, kev is off, and the authority carries no kev preview', t => {
  const state = temp(t);
  const { receipt } = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE });
  assert.deepEqual(receipt.dependencies.hermes, { state: 'bound' });
  assert.deepEqual(receipt.dependencies.kev, { state: 'off', reason: 'KEV_RUNTIME_NOT_STAGED' });
  const authority = JSON.parse(readFileSync(join(state, 'studio-website', 'authority.json'), 'utf8'));
  assert.equal(authority.kevPreview, undefined);
  assert.deepEqual(requireStudioBinding(state, 'hermes'), { state: 'bound' });
  assert.throws(() => requireStudioBinding(state, 'kev'), /STUDIO_BINDING_REQUIRED:kev/);
});

test('a changed Kev runtime file keeps kev off instead of binding it', t => {
  const state = temp(t);
  const { dir, kev } = kevRuntime();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(kev.runtime.launcher, 'tampered\n');
  const { receipt } = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE, kev });
  assert.deepEqual(receipt.dependencies.kev, { state: 'off', reason: 'KEV_RUNTIME_PIN_MISMATCH' });
});

test('good bind: hermes and kev bind, keys stay private, and the receipt verifies', t => {
  const state = temp(t);
  const { dir, kev } = kevRuntime();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { receipt } = bindStudio({ state, inspectApplication: HERMES_OK, captureHelperSha256: CAPTURE, kev,
    tenant: 'owner-tenant', now: () => new Date('2026-12-27T10:00:00.000Z') });
  assert.equal(receipt.schema, 'kingmaker.studio-bind/1');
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
  const authority = JSON.parse(readFileSync(join(website, 'authority.json'), 'utf8'));
  assert.equal(authority.scope, 'website-draft-only');
  assert.equal(authority.tenantId, 'owner-tenant');
  assert.equal(authority.instanceId, receipt.instanceId);
  assert.equal(authority.approvalPublicKey, readFileSync(join(state, 'studio-bind', 'owner.pub'), 'utf8'));
  assert.equal(authority.captureHelperSha256, CAPTURE);
  assert.equal(authority.kevPreview.enabled, true);
  assert.equal(authority.kevPreview.scope, 'website-preview-advisory-only');
  assert.deepEqual(authority.kevPreview.runtime, kev.runtime);
  const intake = JSON.parse(readFileSync(join(website, 'kev-intake-signer.json'), 'utf8'));
  assert.equal(receiptText(resultOf(receipt, state), state).includes('PRIVATE KEY'), false, 'no private key in the receipt');
  assert.equal(readFileSync(join(website, 'authority.json'), 'utf8').includes('PRIVATE KEY'), false);
  assert.equal(typeof intake.privateKey, 'string');

  assert.deepEqual(readStudioBinding(state), { ok: true, receipt });
  assert.deepEqual(requireStudioBinding(state, 'kev'), { state: 'bound' });
  const again = bindStudio({ state, inspectApplication: HERMES_MISSING, captureHelperSha256: null });
  assert.equal(again.alreadyBound, true);
  assert.deepEqual(again.receipt, receipt, 'a valid receipt is reused, not rebuilt on a weaker check');
});

function resultOf(receipt, state) { return { ok: true, state, receipt }; }
function receiptText(result, state) { return readFileSync(join(result.state, 'studio-bind.json'), 'utf8'); }

test('a tampered receipt, a swapped owner key, or a changed authority is refused', t => {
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

  const authorityPath = join(state, 'studio-website', 'authority.json');
  const authority = readFileSync(authorityPath, 'utf8');
  writeFileSync(authorityPath, authority.replace('website-draft-only', 'website-draft-only '));
  assert.deepEqual(readStudioBinding(state), { ok: false, reason: 'STUDIO_BIND_AUTHORITY_CHANGED' });
  writeFileSync(authorityPath, authority);

  const ownerPub = join(state, 'studio-bind', 'owner.pub');
  const pub = readFileSync(ownerPub, 'utf8');
  writeFileSync(ownerPub, pub.replace(/^-----BEGIN/, '-----BEGIN '));
  assert.equal(readStudioBinding(state).ok, false);
});

test('the run-time gate refuses the inbox and the website roles without a local receipt', async t => {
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
});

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

test('local method iteration in Kingmaker state is refused until solomon-iteration is bound', async t => {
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
});

test('the build gate is green, OpenBot is excluded from the payload, and the CLI prints the receipt', t => {
  const report = checkStudioDependencies();
  assert.equal(report.ok, true);
  assert.deepEqual(report.results.map(r => [r.id, r.ok, r.excluded === true]),
    [['open-jev', true, false], ['kev', true, false], ['hermes', true, false], ['openbot', true, true], ['solomon-iteration', true, false]]);
  const excluded = excludedStudioFiles();
  assert.deepEqual(excluded.sort(), ['lib/studio-openbot-website-review.mjs', 'lib/twin-routing.mjs']);

  const state = temp(t);
  const lines = [];
  const code = runStudioBindCommand(['bind', '--json'], { state, out: line => lines.push(line) });
  assert.equal(code, 0);
  const printed = JSON.parse(lines.join('\n'));
  assert.equal(printed.ok, true);
  assert.match(printed.receipt.signature, /^[A-Za-z0-9_-]{86}$/);
  assert.equal(runStudioBindCommand(['nonsense'], { state, out: () => {} }), 2);
});

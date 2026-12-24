import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { approvalBytes, createApprovalRequest, createOwnerGate, MAX_APPROVAL_MS, sha256, subjectDigest } from '../studio/gated/owner-gate.mjs';
import { fileRequest, gateStatus, runApproved, writeOnce } from '../studio/gated/gated-runner.mjs';
import { createToolAcquisition } from '../studio/gated/tool-acquisition.mjs';
import { composeWorkflow, createComposedRunner } from '../studio/gated/workflow-composer.mjs';
import { createMaintenanceHandshake, createServiceTransition } from '../studio/gated/service-transition.mjs';

const keys = generateKeyPairSync('ed25519'), other = generateKeyPairSync('ed25519');
const pub = keys.publicKey.export({ type: 'spki', format: 'pem' });
const approve = (request, key = keys.privateKey) => ({ ...request, signature: sign(null, approvalBytes(request), key).toString('base64url') });
const temp = t => { const dir = mkdtempSync(join(tmpdir(), 'km-gate-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const newGate = (extra = {}) => createOwnerGate({ ownerPublicKey: pub, tenant: 'studio', ledgerPath: ':memory:', ...extra });
const ask = (subject, extra = {}) => createApprovalRequest({ tenant: 'studio', action: 'workflow-run', subject, ...extra });

test('one owner signature is spent once, on the exact subject', () => {
  const gate = newGate(), subject = { a: 1, b: [2] }, approval = approve(ask(subject));
  assert.throws(() => gate.require({ action: 'workflow-run', subject: { a: 2, b: [2] }, approval }), /SUBJECT_MISMATCH/);
  assert.equal(gate.spent().length, 0);
  assert.equal(gate.require({ action: 'workflow-run', subject: { b: [2], a: 1 }, approval }).nonce, approval.nonce);
  assert.throws(() => gate.require({ action: 'workflow-run', subject, approval }), /ALREADY_USED/);
});
test('missing, unsigned, forged, altered, cross-action and cross-tenant approvals are refused', () => {
  const gate = newGate(), subject = { a: 1 }, request = ask(subject), good = approve(request);
  const bad = [undefined, null, {}, request, approve(request, other.privateKey), { ...good, expiresAt: good.expiresAt + 1 }, { ...good, nonce: 'another-nonce' },
    { ...good, action: 'maintenance' }, { ...good, tenant: 'other' }, { ...good, approved: true }, { ...good, signature: 'A'.repeat(86) }];
  for (const approval of bad) assert.throws(() => gate.require({ action: 'workflow-run', subject, approval }), /OWNER_APPROVAL_REQUIRED/);
  assert.throws(() => gate.require({ action: 'maintenance', subject, approval: good }), /OWNER_APPROVAL_REQUIRED/);
  assert.equal(gate.spent().length, 0);
});
test('approvals expire and cannot be given a long life', () => {
  const subject = { a: 1 }, approval = approve(ask(subject, { now: () => 1000, ttlMs: 500 }));
  assert.throws(() => newGate({ now: () => 1500 }).require({ action: 'workflow-run', subject, approval }), /EXPIRED/);
  assert.throws(() => newGate({ now: () => 0 }).require({ action: 'workflow-run', subject, approval: approve({ ...approval, signature: undefined, ...{ expiresAt: MAX_APPROVAL_MS + 1 } }) }), /EXPIRED|REQUIRED/);
  assert.throws(() => ask(subject, { ttlMs: MAX_APPROVAL_MS + 1 }), /INVALID/);
});
test('a spent approval stays spent after a restart; a shared ledger folder is refused', t => {
  const dir = temp(t), subject = { a: 1 }, approval = approve(ask(subject)), ledgerPath = join(dir, 'spent.sqlite');
  const first = newGate({ ledgerPath }); first.require({ action: 'workflow-run', subject, approval }); first.close();
  const second = newGate({ ledgerPath });
  assert.throws(() => second.require({ action: 'workflow-run', subject, approval }), /ALREADY_USED/); second.close();
  chmodSync(dir, 0o755);
  assert.throws(() => newGate({ ledgerPath }), /PRIVATE_LEDGER/);
});
test('the runner does nothing until approved, then acts once', async t => {
  const root = temp(t), gate = newGate(); let runs = 0;
  const handlers = { 'workflow-run': async s => { runs += 1; return { saw: s.a }; } };
  const request = fileRequest({ root, tenant: 'studio', action: 'workflow-run', subject: { a: 7 } });
  assert.deepEqual(await runApproved({ root, gate, handlers }), []);
  assert.equal(runs, 0); assert.equal(gateStatus({ root })[0].state, 'waiting-for-owner');
  writeOnce(join(root, 'approvals', `${request.nonce}.json`), approve(request));
  assert.equal((await runApproved({ root, gate, handlers }))[0].outcome, 'completed');
  assert.deepEqual(await runApproved({ root, gate, handlers }), []);
  assert.equal(runs, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'receipts', `${request.nonce}.json`))).result, { saw: 7 });
});
test('the runner refuses a forged approval, an edited request, and never retries an interrupted run', async t => {
  const root = temp(t), gate = newGate(); let runs = 0; const handlers = { 'workflow-run': async () => { runs += 1; } };
  const file = subject => fileRequest({ root, tenant: 'studio', action: 'workflow-run', subject });
  const forged = file({ a: 1 }); writeOnce(join(root, 'approvals', `${forged.nonce}.json`), approve(forged, other.privateKey));
  const edited = file({ a: 2 }); writeOnce(join(root, 'approvals', `${edited.nonce}.json`), approve(edited));
  writeFileSync(join(root, 'requests', `${edited.nonce}.json`), JSON.stringify({ request: edited, subject: { a: 'swapped' } }));
  const cut = file({ a: 3 }); writeOnce(join(root, 'approvals', `${cut.nonce}.json`), approve(cut)); writeOnce(join(root, 'started', `${cut.nonce}.json`), {});
  const out = await runApproved({ root, gate, handlers });
  assert.deepEqual(out.map(o => o.outcome), ['refused', 'refused']); assert.equal(runs, 0);
  assert.equal(gateStatus({ root }).find(r => r.nonce === cut.nonce).state, 'interrupted-needs-owner-review');
});

const bytes = Buffer.from('export const ok = 1;\n');
const tool = { tool: 'demo-tool', version: '1.0.0', source: 'https://tools.invalid/demo.mjs', sha256: sha256(bytes), bytes: bytes.length, purpose: 'Fixture' };
const pass = subject => newGate().require({ action: 'tool-acquire', subject, approval: approve(ask(subject, { action: 'tool-acquire' })) });
test('an approved tool is staged only when bytes and inspection agree', async t => {
  const stageRoot = temp(t), make = (over = {}) => createToolAcquisition({ stageRoot, fetchBytes: async () => bytes, inspect: async () => ({ verdict: 'clean' }), ...over });
  await assert.rejects(make()(tool, undefined), /OWNER_APPROVAL/);
  await assert.rejects(make({ fetchBytes: async () => Buffer.from('other') })(tool, pass(tool)), /DO_NOT_MATCH/);
  await assert.rejects(make({ inspect: async () => ({ verdict: 'sandboxed' }) })(tool, pass(tool)), /INSPECTION_REFUSED/);
  await assert.rejects(make()({ ...tool, source: 'http://tools.invalid/x' }, pass(tool)), /SOURCE_INVALID/);
  assert.deepEqual(readdirSync(stageRoot), []);
  assert.equal((await make()(tool, pass(tool))).state, 'staged-not-registered');
  await assert.rejects(make()(tool, pass(tool)), /ALREADY_STAGED/);
});
const method = (id, input, output, body) => ({ id, version: '1.0.0', sha256: sha256(body), workflow: { input, output, outcome: 'fixture', capabilities: ['read.local'] } });
test('a composition must type-check, and stops if a skill changes after approval', async () => {
  const methods = [method('draft', 'brief', 'page', 'one'), method('check', 'page', 'report', 'two')];
  const { plan, authorityGranted } = composeWorkflow({ methods, steps: ['draft', 'check'], input: 'brief', output: 'report' });
  assert.equal(authorityGranted, false);
  assert.throws(() => composeWorkflow({ methods, steps: ['check', 'draft'], input: 'brief', output: 'report' }), /TYPE_BREAK/);
  assert.throws(() => composeWorkflow({ methods: [{ ...methods[0], sha256: undefined }], steps: ['draft'], input: 'brief', output: 'page' }), /NOT_PINNED/);
  const receipt = () => newGate().require({ action: 'workflow-run', subject: plan, approval: approve(ask(plan)) }), ran = [];
  const run = current => createComposedRunner({ currentMethods: async () => current, runStep: async s => { ran.push(s.id); return s.id; } });
  await assert.rejects(run(methods)(plan, undefined), /OWNER_APPROVAL/);
  await assert.rejects(run([methods[0], method('check', 'page', 'report', 'changed')])(plan, receipt()), /CHANGED_AFTER_APPROVAL/);
  assert.deepEqual(ran, []);
  assert.deepEqual((await run(methods)(plan, receipt())).ran, ['draft', 'check']);
});
const from = 'a'.repeat(40), to = 'b'.repeat(40), move = { service: 'headless', from, to }, moveOk = { action: 'service-transition' };
function fakeHost({ sick, stuckAt } = {}) {
  const state = { live: from, held: false };
  return { state, host: { hold: async () => { state.held = true; }, drain: async () => { if (stuckAt === 'drain') throw Error('drain stuck'); },
    activate: async (_, r) => { if (stuckAt === 'rollback' && r === from) throw Error('no'); state.live = r; }, healthy: async (_, r) => state.live === r && r !== sick, resume: async () => { state.held = false; } } };
}
test('a transition cuts over, rolls back when unhealthy, and holds if rollback fails', async () => {
  const go = f => createServiceTransition({ host: f.host })(move, moveOk);
  await assert.rejects(createServiceTransition({ host: fakeHost().host })(move, undefined), /OWNER_APPROVAL/);
  let f = fakeHost(); assert.equal((await go(f)).outcome, 'cut-over'); assert.deepEqual(f.state, { live: to, held: false });
  f = fakeHost({ sick: to }); assert.equal((await go(f)).outcome, 'rolled-back'); assert.deepEqual(f.state, { live: from, held: false });
  f = fakeHost({ stuckAt: 'drain' }); assert.equal((await go(f)).outcome, 'not-started'); assert.deepEqual(f.state, { live: from, held: false });
  f = fakeHost({ sick: to, stuckAt: 'rollback' }); await assert.rejects(go(f), /HOLDING/); assert.equal(f.state.held, true);
  f = fakeHost(); f.state.live = to; await assert.rejects(go(f), /START_NOT_PROVEN/); assert.equal(f.state.held, false);
});
test('maintenance waits for every acknowledgement and always releases', async () => {
  const log = [], part = (n, ack = true) => ({ pause: async () => { log.push(`pause ${n}`); return ack; }, resume: async () => { log.push(`resume ${n}`); } });
  const subject = { window: 'w1', participants: ['a', 'b'], task: 'tidy' }, ok = { action: 'maintenance' }; let worked = 0;
  const make = (b, work = async () => { worked += 1; }) => createMaintenanceHandshake({ participants: { a: part('a'), b }, work: { tidy: work }, ackTimeoutMs: 30 })(subject, ok);
  await make(part('b')); assert.equal(worked, 1); assert.deepEqual(log, ['pause a', 'pause b', 'resume b', 'resume a']);
  await assert.rejects(make(part('b', false)), /NOT_ACKNOWLEDGED b/);
  await assert.rejects(make({ pause: () => new Promise(() => {}), resume: async () => {} }), /timeout/);
  assert.equal(worked, 1);
  await assert.rejects(make(part('b'), async () => { throw Error('work broke'); }), /work broke/);
  await assert.rejects(make({ pause: async () => true, resume: async () => { throw Error('x'); } }), /CONTAINED.*b/);
});

const cli = fileURLToPath(new URL('../studio/gated/gate.mjs', import.meta.url));
test('the command asks with buttons only: no screen or a plain Return is no approval, a pressed Approve stages a real file', t => {
  const dir = temp(t), root = join(dir, 'gate'), stage = join(dir, 'stage'), put = (n, v, mode = 0o600) => { const p = join(dir, n); writeFileSync(p, v, { mode }); return p; };
  const env = { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '', SSH_TTY: 'test' };   // the terminal's own buttons, never a real dialog
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env });
  const src = put('demo.mjs', bytes), subject = { ...tool, source: pathToFileURL(src).href };
  const key = put('test-owner.key', keys.privateKey.export({ type: 'pkcs8', format: 'pem' })), publicKey = put('owner.pub', pub);
  const { nonce } = JSON.parse(run('request', root, 'studio', 'tool-acquire', put('subject.json', JSON.stringify(subject))).stdout);
  const denied = run('ask', root, nonce, key);
  assert.equal(denied.status, 1); assert.match(denied.stderr, /no screen here/);
  assert.deepEqual(JSON.parse(run('run', root, 'studio', publicKey, stage).stdout), []); assert.deepEqual(readdirSync(stage), []);
  const tty = typed => spawnSync('python3', ['-I', '-c', `import os,pty,sys,time
pid,fd=pty.fork()
if pid==0: os.execv(sys.argv[2],sys.argv[2:])
seen=b''
sent=False
while True:
    try: d=os.read(fd,4096)
    except OSError: break
    if not d: break
    seen+=d
    if not sent and b'or click)' in seen and b'[6n' in seen: [(os.write(fd,k.encode()),time.sleep(.2)) for k in sys.argv[1].encode().decode('unicode_escape').split('|')]; sent=True
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid,0)[1]))`, typed, process.execPath, cli, 'ask', root, nonce, key], { encoding: 'utf8', timeout: 20_000, env });
  if (spawnSync('python3', ['-V']).status !== 0) return t.skip('needs python3 for a terminal');
  assert.equal(tty('yes|\\x03').status, 0); assert.equal(gateStatus({ root })[0].state, 'declined'); assert.equal(existsSync(join(root, 'approvals', `${nonce}.json`)), false);
  rmSync(join(root, 'declined', `${nonce}.json`)); const pressed = tty('\\x1b[D|\\r'); assert.equal(pressed.status, 0, pressed.stdout);
  assert.equal(JSON.parse(run('run', root, 'studio', publicKey, stage).stdout)[0].outcome, 'completed');
  assert.deepEqual(readFileSync(join(stage, 'demo-tool-1.0.0', 'artifact')), bytes);
  assert.deepEqual(JSON.parse(run('run', root, 'studio', publicKey, stage).stdout), []);
});

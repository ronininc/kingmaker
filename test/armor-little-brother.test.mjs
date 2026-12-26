// Kingmaker's Little Brother client (lib/armor-little-brother.mjs). The end-to-end run against a real Armor lb-host/2
// process (test issuer, 127.0.0.1 fixture) is proofs/release-readiness-2026-11-17/repro/kingmaker-lb-e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArmorUnavailableError } from '../lib/armor-connection.mjs';
import {
  LB_EVENTS, LB_INTERFACE, armorBundledNodePath, armorIdentityDir, lbEventToPanel, littleBrotherAccess,
  locateLbHost, runLittleBrother,
} from '../lib/armor-little-brother.mjs';

test('no usable Armor: access reports the refusal; a run throws before anything is spawned', async () => {
  const locate = () => { throw new ArmorUnavailableError('ARMOR_MISSING', 'none'); };
  const a = await littleBrotherAccess({ locate });
  assert.equal(a.allowed, false); assert.equal(a.state, 'armor-unavailable'); assert.equal(a.code, 'ARMOR_MISSING');
  await assert.rejects(runLittleBrother({ locate, scopeId: 's1', plan: [] }), (e) => e.code === 'ARMOR_MISSING');
  await assert.rejects(runLittleBrother({ locate, scopeId: '../x', plan: [] }), /LB_SCOPE_ID_REQUIRED/);
});

test('panel mapping carries only real counts — never a percentage', () => {
  const ev = (type, extra) => ({ schema: LB_EVENTS, runId: 'r', seq: 1, at: 'x', type, ...extra });
  assert.deepEqual(lbEventToPanel(ev('start', { stepsTotal: 2 })), { phase: 'started', steps: { done: 0, total: 2 } });
  const p = lbEventToPanel(ev('progress', { phase: 'tool-stats', stepsCompleted: 1, stepsTotal: 2, counts: { requests: 2, total: 3 }, findingsSoFar: 1 }));
  assert.deepEqual(p, { phase: 'tool-stats', steps: { done: 1, total: 2 }, tool: { requests: 2, total: 3 }, findings: 1 });
  assert.equal(lbEventToPanel({ type: 'progress' }), null, 'foreign events are ignored');
  for (const t of ['start', 'progress', 'output', 'finding', 'error', 'done']) assert.doesNotMatch(JSON.stringify(lbEventToPanel(ev(t, { stepsTotal: 1, stepsCompleted: 1, tool: 'curl', line: 'x', stage: 's', code: 'c', message: 'm', status: 'completed', findings: 0 }))), /percent/i);
});

test('identity folder: Armor standalone default, overridable for tests', () => {
  assert.match(armorIdentityDir({ HOME: '/h' }), /\/h\/\.scripture-armor$/);
  assert.equal(armorIdentityDir({ HOME: '/h', KINGMAKER_ARMOR_IDENTITY_DIR: '/x' }), '/x');
});

function fakeArmorRoot({ withNode = true, dumpEnv = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'km-lb-host-'));
  writeFileSync(join(root, 'lb-host.mjs'), 'export {}\n');
  const node = armorBundledNodePath(root);
  if (withNode) {
    mkdirSync(join(root, 'runtime', 'node', 'bin'), { recursive: true });
    const dump = join(root, 'spawn-env.txt');
    const body = dumpEnv
      ? `#!/bin/sh\nprintf 'PATH=%s\\nNODE_OPTIONS=%s\\nHOME=%s\\n' "\${PATH-UNSET}" "\${NODE_OPTIONS-UNSET}" "\${HOME-UNSET}" > ${JSON.stringify(dump)}\nprintf '%s\\n' '{"interface":"${LB_INTERFACE}","allowed":true}'\n`
      : `#!/bin/sh\nprintf '%s\\n' '{"interface":"${LB_INTERFACE}","allowed":true}'\n`;
    writeFileSync(node, body);
    chmodSync(node, 0o755);
  }
  return { root, node, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('locateLbHost requires Armor bundled Node and refuses Kingmaker Node fallback', () => {
  const missing = fakeArmorRoot({ withNode: false });
  try {
    assert.throws(
      () => locateLbHost({ verify: () => ({ root: missing.root, version: '1.2.4', auth: { method: 'owner-pin' } }) }),
      (e) => e instanceof ArmorUnavailableError && e.code === 'ARMOR_NODE_MISSING' && /bundled Node is missing/.test(e.detail),
    );
  } finally { missing.cleanup(); }

  const present = fakeArmorRoot({ withNode: true });
  try {
    const host = locateLbHost({ verify: () => ({ root: present.root, version: '1.2.4', auth: { method: 'owner-pin' } }) });
    assert.equal(host.node, present.node);
    assert.notEqual(host.node, process.execPath);
    assert.equal(host.entry, join(present.root, 'lb-host.mjs'));
  } finally { present.cleanup(); }
});

test('missing Armor Node: access reports ARMOR_NODE_MISSING; a run throws before spawn', async () => {
  const missing = fakeArmorRoot({ withNode: false });
  const locate = () => locateLbHost({ verify: () => ({ root: missing.root, version: '1.2.4', auth: { method: 'owner-pin' } }) });
  try {
    const a = await littleBrotherAccess({ locate });
    assert.equal(a.allowed, false); assert.equal(a.state, 'armor-unavailable'); assert.equal(a.code, 'ARMOR_NODE_MISSING');
    await assert.rejects(runLittleBrother({ locate, scopeId: 's1', plan: [] }), (e) => e.code === 'ARMOR_NODE_MISSING');
  } finally { missing.cleanup(); }
});

test('lb-host spawn does not receive the host search path or Kingmaker Node', async () => {
  const fake = fakeArmorRoot({ withNode: true, dumpEnv: true });
  const locate = () => locateLbHost({ verify: () => ({ root: fake.root, version: '1.2.4', auth: { method: 'owner-pin' } }) });
  const hostPath = `/km-host-path-must-not-leak:${process.env.PATH ?? '/usr/bin'}`;
  try {
    const a = await littleBrotherAccess({
      locate,
      env: { HOME: fake.root, PATH: hostPath, NODE_OPTIONS: '--inspect', USER: 'tester', LANG: 'C' },
    });
    assert.equal(a.allowed, true, JSON.stringify(a));
    const dumped = readFileSync(join(fake.root, 'spawn-env.txt'), 'utf8');
    assert.equal(dumped.includes('/km-host-path-must-not-leak'), false, 'host search path must not be passed through');
    assert.equal(dumped.includes(hostPath), false, 'host search path value must not appear in the child env');
    assert.match(dumped, /^NODE_OPTIONS=UNSET$/m);
    assert.match(dumped, new RegExp(`^HOME=${fake.root}$`, 'm'));
  } finally { fake.cleanup(); }
});

test('spawn refuses a locate result that points at Kingmaker Node instead of Armor bundled Node', async () => {
  const fake = fakeArmorRoot({ withNode: true });
  const locate = () => ({ root: fake.root, version: '1.2.4', auth: {}, node: process.execPath, entry: join(fake.root, 'lb-host.mjs') });
  try {
    const a = await littleBrotherAccess({ locate });
    assert.equal(a.allowed, false); assert.equal(a.code, 'ARMOR_NODE_MISSING');
  } finally { fake.cleanup(); }
});

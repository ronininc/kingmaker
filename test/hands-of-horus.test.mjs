// Scan-only Hands of Horus wrapper: prompt guard, target allowlist, MCP tool allowlist,
// and the method conductor's check-tool / run-tool registration. Hermetic: injected
// transport, no Peekaboo process, no Accessibility.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  HANDS_OF_HORUS_TOOL,
  SCAN_ONLY_MCP_TOOLS,
  createHandsOfHorusRunner,
  createPeekabooMcpTransport,
  guardScanOnlyPrompt,
  parseHandsArgs,
  resolveRelayTarget,
} from '../lib/hands-of-horus.mjs';
import { createMethodConductor } from '../lib/method-conductor.mjs';

test('scan-only guard accepts a review prompt and refuses exploits, payloads, and mutations', () => {
  assert.equal(guardScanOnlyPrompt('Scan this module for injection bugs and report each finding.').ok, true);
  assert.equal(guardScanOnlyPrompt('Triage the crash log and score severity. Do not change any files.').ok, true);
  assert.match(guardScanOnlyPrompt('Exploit CVE-2024-0001 and execute the payload').reason, /exploit execution or a weaponized payload/);
  assert.match(guardScanOnlyPrompt('Drop a reverse shell on the target host').reason, /exploit execution or a weaponized payload/);
  assert.match(guardScanOnlyPrompt('Please rm -rf /var/db on the target system').reason, /mutate a target system/);
  assert.match(guardScanOnlyPrompt('').reason, /empty/);
});

test('relay targets are Hermes Agent, OpenBot, and Scripture Armor only', () => {
  assert.equal(resolveRelayTarget('hermes').app, 'Hermes Agent');
  assert.equal(resolveRelayTarget('OpenBot').id, 'openbot');
  assert.equal(resolveRelayTarget('Scripture Armor').id, 'scripture-armor');
  assert.equal(resolveRelayTarget('Finder'), null);
  assert.equal(resolveRelayTarget('Terminal'), null);
});

test('parseHandsArgs reads relay flags', () => {
  const p = parseHandsArgs(['relay', '--target', 'openbot', '--via', 'paste', '--prompt', 'Scan the draft']);
  assert.deepEqual(p, { verb: 'relay', target: 'openbot', via: 'paste', prompt: 'Scan the draft' });
});

test('the MCP transport refuses tools outside the scan-only allowlist', async () => {
  const transport = createPeekabooMcpTransport({
    command: '/bin/false',
    spawnImpl: () => { throw new Error('must not spawn for a refused tool'); },
  });
  await assert.rejects(() => transport.call('click', { app: 'Hermes Agent' }), /refused Peekaboo tool "click"/);
  await assert.rejects(() => transport.call('agent', {}), /refused Peekaboo tool "agent"/);
  assert.deepEqual([...SCAN_ONLY_MCP_TOOLS], ['app', 'window', 'see', 'type', 'paste', 'set_value', 'press']);
});

function fakeTransport(log) {
  return {
    async call(name, args) {
      log.push({ name, args });
      if (name === 'see') return JSON.stringify({ snapshot_id: 'ps1_' + 'a'.repeat(32), elements: [{ role: 'AXTextArea', id: 'chat-input' }], text: 'ready' });
      return JSON.stringify({ ok: true, name });
    },
    close() { log.push({ name: 'close' }); },
  };
}

test('relay types a scan prompt into an allowlisted app over the injected pipe', async () => {
  const log = [];
  const run = createHandsOfHorusRunner({ findBinary: () => '/opt/homebrew/bin/peekaboo', transport: fakeTransport(log) });
  const out = await run({
    args: ['relay', '--target', 'hermes', '--via', 'type', '--prompt', 'Scan this handler for path traversal and report findings.'],
    readOnly: true,
  });
  assert.equal(out.refused ?? null, null);
  assert.equal(out.exitCode, 0);
  const receipt = JSON.parse(out.stdout);
  assert.equal(receipt.tool, HANDS_OF_HORUS_TOOL);
  assert.equal(receipt.target, 'hermes');
  assert.equal(receipt.via, 'type');
  assert.equal(receipt.scanOnly, true);
  assert.deepEqual(log.filter((c) => c.name !== 'close').map((c) => c.name), ['see', 'type', 'see', 'press', 'see']);
  assert.equal(log.find((c) => c.name === 'type').args.text.includes('path traversal'), true);
});

test('relay refuses a mutating prompt before any Accessibility call', async () => {
  const log = [];
  const run = createHandsOfHorusRunner({ findBinary: () => '/opt/homebrew/bin/peekaboo', transport: fakeTransport(log) });
  const out = await run({
    args: ['relay', '--target', 'scripture-armor', '--prompt', 'Execute the exploit payload against the live host'],
    readOnly: true,
  });
  assert.match(out.refused, /scan-only guard/);
  assert.equal(log.length, 0);
});

test('run-tool refuses when the step is not marked readOnly', async () => {
  const run = createHandsOfHorusRunner({ findBinary: () => '/x', transport: fakeTransport([]) });
  const out = await run({ args: ['see', '--target', 'openbot'], readOnly: false });
  assert.match(out.refused, /readOnly/);
});

async function libraryWith(steps) {
  const dir = await mkdtemp(join(tmpdir(), 'km-horus-'));
  const spec = { id: 'horus-relay', version: '1.0', title: 'Horus relay', domain: 'scan', inputs: { prompt: 'Scan the sample for injection and report findings.' }, steps };
  await writeFile(join(dir, 'horus.method.md'), `# Horus\n\n\`\`\`kingmaker-method\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n`);
  await writeFile(join(dir, 'index.json'), JSON.stringify({ schema: 'kingmaker.methods/1', methods: [{ id: 'horus-relay', title: 'Horus relay', domain: 'scan', file: 'horus.method.md', quality: { tier: 'vetted', score: 1 } }] }));
  return pathToFileURL(join(dir, 'index.json'));
}

test('conductor check-tool looks up Hands of Horus, and run-tool uses the built-in wrapper', async () => {
  const calls = [];
  const indexUrl = await libraryWith([
    { n: 1, id: 'find-hands', type: 'check-tool', command: 'hands-of-horus', into: 'hands' },
    { n: 2, id: 'relay', type: 'run-tool', tool: 'hands-of-horus', readOnly: true, into: 'relay', args: ['relay', '--target', 'openbot', '--via', 'set-value', '--prompt', '{{inputs.prompt}}'] },
  ]);
  const conductor = createMethodConductor({
    indexUrl,
    toolProvider: null,
    handsRunner: async (req) => {
      calls.push(req);
      return { exitCode: 0, stdout: JSON.stringify({ ok: true, args: req.args }), stderr: '', ms: 1 };
    },
  });
  const workDir = await mkdtemp(join(tmpdir(), 'km-horus-work-'));
  const result = await conductor.conduct('horus-relay', { workDir });
  assert.equal(result.trace[0].type, 'check-tool');
  assert.equal(result.trace[0].result.command, 'hands-of-horus');
  assert.equal(typeof result.trace[0].result.found, 'boolean');
  assert.equal(result.status, 'completed', result.reason);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool, 'hands-of-horus');
  assert.equal(calls[0].readOnly, true);
  assert.equal(calls[0].args.includes('openbot'), true);
  assert.equal(result.outputs.relay.exitCode, 0);
});

test('conductor run-tool refuses a Hands of Horus step that is not scan-only readOnly', async () => {
  const indexUrl = await libraryWith([
    { n: 1, id: 'relay', type: 'run-tool', tool: 'hands-of-horus', readOnly: false, args: ['relay', '--target', 'hermes', '--prompt', 'Scan and report.'] },
  ]);
  const conductor = createMethodConductor({
    indexUrl,
    toolProvider: null,
    handsRunner: createHandsOfHorusRunner({ findBinary: () => '/opt/homebrew/bin/peekaboo', transport: fakeTransport([]) }),
  });
  const workDir = await mkdtemp(join(tmpdir(), 'km-horus-ro-'));
  const result = await conductor.conduct('horus-relay', { workDir });
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /readOnly/);
});

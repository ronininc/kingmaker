// test/light-runtime.test.mjs — the light runtime built in (Robbie's order, 2026-10-28): the windowed
// evidence-wall surface of the lighter runtime (design ruling 2026-10-21) as a WIRED part of the tree,
// not a loose demo. The invariants under test are the wiring and the honesty: the payload carries the
// surface, the CLI's `light` command resolves to the same module the payload ships, the server serves
// the window + the canonical state on loopback only, the state invents nothing for an absent source,
// and the one write (the owner's three switches) holds its shape exactly.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PAYLOAD_PARTS, payloadFiles, checkPayload } from '../lib/payload.mjs';
import {
  LIGHT_STATE_SCHEMA, CONTROL_DEFAULTS, assembleState, readControl, writeControl,
} from '../light-runtime/state-schema.mjs';
import { createLightRuntimeServer, listenLightRuntime, assembleLiveState } from '../light-runtime/server.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LIGHT_DIR = join(ROOT, 'light-runtime');
const tmp = () => mkdtempSync(join(tmpdir(), 'light-runtime-'));

test('payload wiring: light-runtime is a payload part and every surface file is listed', () => {
  assert.ok(PAYLOAD_PARTS.includes('light-runtime'), 'PAYLOAD_PARTS carries light-runtime');
  const files = payloadFiles(ROOT);
  for (const f of ['light-runtime/index.html', 'light-runtime/server.mjs', 'light-runtime/state-schema.mjs']) {
    assert.ok(files.includes(f), `the payload lists ${f}`);
  }
  assert.equal(checkPayload(ROOT).ok, true, 'the checkout still passes its own payload check');
});

test('cli wiring: `kingmaker light` is dispatched to the module the payload ships', () => {
  const cli = readFileSync(join(ROOT, 'lib', 'cli.mjs'), 'utf8');
  assert.match(cli, /case 'light':/, 'the CLI dispatches a light command');
  assert.match(cli, /import\('\.\.\/light-runtime\/server\.mjs'\)/, 'the command imports light-runtime/server.mjs — the shipped module, not a scripts/ orphan');
  const door = readFileSync(join(ROOT, 'scripts', 'light-runtime-server.mjs'), 'utf8');
  assert.match(door, /from '\.\.\/light-runtime\/server\.mjs'/, 'the documented scripts/ door re-exports the same module');
});

test('state schema: full inputs render the pill, the tiles and sourced evidence', () => {
  const s = assembleState({
    meter: { decodeTokS: 61.6, prefillTokS: 900, generated: 123456, prompt: 7890, since: '2026-10-28T00:00:00.000Z' },
    profile: { class: 8, label: '8 GB standard (M1/M2/M3 base)', writer: 'w', router: 'r', coder: 'c', vision: 'v', reasoning: 'w', context: 4096, concurrent: 1, maxResidentGb: 3.3, mac: { chip: 'Apple M3', ramGb: 8, model: 'Mac15,3' }, writerTokSEstimate: 42 },
    seatPlan: { active: true, model: 'laya', seatGb: 0.75, workerGb: 3.3, pairGb: 4.05, budgetGb: 4.8, reason: 'pinned' },
    report: { verdict: { status: 'proven', arithmetic: 'aggregate 212 tok/s ≥ 200 bar' }, finishedAt: '2026-10-28T01:00:00.000Z' },
    verdicts: [{ at: '2026-10-28T02:00:00.000Z', label: 'Router', body: 'Status: PROVEN — the lane held.', source: 'gauntlet run-1', marker: 'Status: PROVEN' }],
    control: { proofRun: true, reflex: true, reflexPin: true },
    reflexOn: true, pinOn: true,
    now: new Date('2026-10-28T03:00:00.000Z'),
  });
  assert.equal(s.schema, LIGHT_STATE_SCHEMA);
  assert.equal(s.status.pill, 'REFLEX ONLINE · LAYA');
  assert.equal(s.tiles[0].value, '62 TOK/S');
  assert.equal(s.tiles[3].value, 'PROVEN');
  assert.equal(s.evidence.length, 2);
  assert.equal(s.evidence[0].label, '10M PROOF · VERDICT');
  assert.equal(s.evidence[1].marker, 'Status: PROVEN', 'a marker survives only when it is verbatim in the body');
  assert.equal(s.control.proofRun, true);
});

test('state schema: absent sources read UNMEASURED — nothing is invented', () => {
  const s = assembleState({});
  assert.equal(s.meter.measured, false);
  assert.equal(s.machine, null);
  assert.equal(s.router, null);
  assert.deepEqual(s.evidence, []);
  assert.equal(s.tiles[0].value, 'UNMEASURED');
  assert.equal(s.tiles[3].value, 'UNRUN');
  assert.equal(s.status.pill, 'REFLEX OFF · GOVERNED PATH');
  assert.deepEqual(s.control, { ...CONTROL_DEFAULTS });
  const s2 = assembleState({ verdicts: [{ body: 'a verdict with a marker that is not in it', marker: 'NOT PRESENT' }] });
  assert.equal(s2.evidence[0].marker, null, 'a marker not verbatim in the body is dropped, never highlighted into existence');
});

test('control: defaults, a patched round-trip, and a held shape', () => {
  const dir = tmp();
  assert.deepEqual(readControl(dir), { ...CONTROL_DEFAULTS });
  assert.deepEqual(writeControl(dir, { reflex: false }), { proofRun: false, reflex: false, reflexPin: true });
  assert.equal(readControl(dir).reflex, false, 'the patch persists to control.json');
  assert.throws(() => writeControl(dir, { reflex: 'off' }), /must be true or false/);
  assert.throws(() => writeControl(dir, { anythingElse: true }), /not a light-runtime switch/);
  assert.equal(readControl(dir).reflex, false, 'a refused patch changed nothing');
});

test('server: the window, the state, the switches — loopback only', async (t) => {
  const stateDir = tmp();
  const server = createLightRuntimeServer({
    assetsDir: LIGHT_DIR, stateDir,
    stateProvider: () => assembleState({ control: readControl(stateDir) }),
  });
  const addr = await listenLightRuntime(server, 0);
  t.after(() => server.close());
  assert.equal(addr.address, '127.0.0.1', 'the surface binds loopback and nothing else');
  const base = `http://127.0.0.1:${addr.port}`;

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  const html = await page.text();
  for (const token of ['#f5c518', '#08080a', 'Evidence Wall', 'Audit Chain', 'KINGMAKER', 'ui-monospace']) {
    assert.ok(html.includes(token), `the window carries the design token ${token}`);
  }

  const st = await (await fetch(`${base}/state`)).json();
  assert.equal(st.schema, LIGHT_STATE_SCHEMA);
  assert.deepEqual(st.control, { ...CONTROL_DEFAULTS });

  const posted = await fetch(`${base}/control`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ proofRun: true }) });
  assert.equal(posted.status, 200);
  assert.equal((await posted.json()).control.proofRun, true);
  assert.equal(readControl(stateDir).proofRun, true, 'the switch landed in the state dir');

  const bad = await fetch(`${base}/control`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reflex: 'yes' }) });
  assert.equal(bad.status, 400, 'a non-boolean switch value is refused');
  assert.equal((await fetch(`${base}/nope`)).status, 404);
});

test('server: live assembly answers with the canonical schema on any machine', async (t) => {
  const server = createLightRuntimeServer({ assetsDir: LIGHT_DIR, stateDir: tmp() });
  const addr = await listenLightRuntime(server, 0);
  t.after(() => server.close());
  const st = await (await fetch(`http://127.0.0.1:${addr.port}/state`)).json();
  assert.equal(st.schema, LIGHT_STATE_SCHEMA);
  assert.ok(Array.isArray(st.evidence) && Array.isArray(st.tiles));
  const live = assembleLiveState({ stateDir: tmp() });
  assert.equal(live.schema, LIGHT_STATE_SCHEMA);
});

test('the window file the server serves is the one in the payload listing', () => {
  assert.ok(existsSync(join(LIGHT_DIR, 'index.html')));
  const html = readFileSync(join(LIGHT_DIR, 'index.html'), 'utf8');
  assert.match(html, /fetch\('\/state'/, 'the window reads the canonical state from the server');
  assert.match(html, /fetch\('\/control'/, 'the gates pane writes through the one sanctioned write');
});

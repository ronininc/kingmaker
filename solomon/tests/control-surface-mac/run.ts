// tests/control-surface-mac — governed, generic macOS control (WP3).
//
// Everything runs HERMETICALLY on any host. The OS boundary is faked in exactly two places:
//  - an injected MacExec recorder (osascript / pbcopy / pbpaste / screencapture / tesseract / shortcuts
//    / open are interpreted by ./fake-ax-world.mjs over a fixture UI, and every argv is recorded);
//  - a NEW stateful fake ghost-os app (./fake-ghost-app.mjs) spoken to over REAL stdio MCP.
// The legacy osascript lane (macos-control-foundation.ts) is exercised in a child process that spawns
// the real tool names, resolved through PATH to ./fake-bin. Nothing actuates a real machine.
//
//  M1  (FAILING-FIRST) exact "Send" beats "Send Later" (legacy lane, osascript backend, ghost backend);
//      M1d a duplicate AXIdentifier is never used as the ghost address
//      M1e a label that another element carries as its AXIdentifier is never used as the ghost address
//  M2  "Save" among "Save As…" and "Save Draft" → candidates, nothing pressed
//  M3  a secure field / Keychain / 1Password typing is PROHIBITED; Terminal is RED
//  M4  a null approval → REFUSED with 0 exec calls
//  M5  frontmost drift → target_drift, nothing clicked
//  M6  screenshots land under the evidence dir with an '/evidence-screenshots/' URL
//  M7  the classifyCall table
//  M8  Linux without ghost → UNSUPPORTED and every tool disabled; DISABLED / LIVE / CONFIG_HOLD states
//  M9  AppDirectory over temp .app dirs ('chrome', 'google chrome', 'notes' resolve; 'my mom' → null)
//  M10 ghost env-override role mismatch refused; type/hotkey map; committing kinds dispatch; APP_RX
//  M11 /api/control-mac settings need operator_typed, are ledgered, fail closed without a verifier
//  M13 (FAILING-FIRST) the REAL ghost-os 2.2.1 formats (fixtures/ghost-os-2.2.1-calculator.json, captured
//      live): ghost_read's {data:{content}} `[button] Seven` tree binds exactly one AXButton "Seven";
//      ghost_context's {context,data} envelope reads; a click lands through ghost-os and is verified;
//      secure-field refusals hold although the format drops subroles; a positional ref never clicks
//      whatever element now sits at that index
//  M14 (FAILING-FIRST) losing focus is not drift (live 2026-10-07: Claude in front when "press Seven in
//      Calculator" was approved → REFUSED): the approved step re-focuses the bound app (same pid, never a
//      launch), re-verifies it in front, re-reads + re-binds, then acts exactly once (ghost and osascript;
//      click/type/hotkey/menu); a quit app, a new pid, a declined activation or a vanished/ambiguous target
//      acts on nothing; unapproved never re-focuses; mac.open_app waits for the app and is honest when it
//      stays behind
//  M15 (FAILING-FIRST) pressing in the background (live 2026-10-07 06:39Z: macOS declined to bring Calculator
//      forward over Claude, so the re-focusing press was REFUSED): a control of a background app is pressed
//      in place by AXPress on its pid (the AX C API, JXA), the front app never changes, and the before/after
//      reads are of that pid; a changed pid (before or during the step), a quit app, a vanished, ambiguous or
//      moved target presses nothing; only a control with no AXPress is clicked by bringing its app forward,
//      and the step says so; typing still needs the app in front and says so; unapproved runs no script
//  +   every argv asserted; no shell; no `do shell script`; shortcuts by exact name
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const TSX = join(root, 'server/node_modules/tsx/dist/cli.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'cs-mac-'));
process.env.SOLOMON_RUNTIME_ROOT = scratch;
process.env.SOLOMON_DATA_DIR = join(scratch, 'data');
delete process.env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED;
delete process.env.SOLOMON_GHOST_SHA256;
delete process.env.SOLOMON_GHOST_MCP_CMD;

type Case = { name: string; fn: () => Promise<void> | void };
const cases: Case[] = [];
const test = (name: string, fn: Case['fn']) => cases.push({ name, fn });
const src = (rel: string) => join(root, 'server/src', rel);

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────
function world(name: string, w: Record<string, unknown>) {
  const path = join(scratch, `${name}.world.json`);
  const log = join(scratch, `${name}.log`);
  writeFileSync(path, JSON.stringify(w, null, 2));
  writeFileSync(log, '');
  return {
    path, log,
    read: () => JSON.parse(readFileSync(path, 'utf8')),
    write: (mut: (w: any) => void) => { const cur = JSON.parse(readFileSync(path, 'utf8')); mut(cur); writeFileSync(path, JSON.stringify(cur, null, 2)); },
  };
}
const SEND_WORLD = () => ({
  front: { name: 'Mail', pid: 501, window: 'New Message' },
  installed: ['Mail', 'Google Chrome', 'Notes'],
  running: ['Mail', 'Finder'],
  clipboard: 'owner clipboard',
  shortcuts: ['Morning Routine', 'Log Water'],
  elements: [
    { role: 'AXButton', title: 'Send Later' },
    { role: 'AXButton', title: 'Send', onPress: { addElement: { role: 'AXStaticText', title: 'Message sent' } } },
    { role: 'AXTextField', title: 'Subject', value: 'hello', focused: true },
    { role: 'AXSecureTextField', title: 'Password', value: 'hunter2' },
  ],
});

const recorders: Array<{ calls: Array<{ cmd: string; args: string[]; input?: string }> }> = [];
/** The `solomon-ax:<op>` marker of a recorded osascript call ('' for anything else). */
const opOf = (c: { args: string[] }): string => (c.args.find((x) => /solomon-ax:/.test(x)) ?? '').replace(/^\s*(--|\/\/)\s*solomon-ax:/, '');
async function osaBackend(w: { path: string; log: string }, hooks: { beforeOp?: (op: string) => void } = {}) {
  const { runFakeTool } = await import(join(here, 'fake-ax-world.mjs'));
  const { createRecordingMacExec } = await import(src('runtime/control-surface/providers/mac/exec.ts'));
  const { OsascriptMacBackend } = await import(src('runtime/control-surface/providers/mac/osascript-backend.ts'));
  const exec = createRecordingMacExec((cmd: string, args: string[], input: string | undefined) => {
    // A hook can change the "screen" right before a given script runs (an app quitting mid-step, a tree moving).
    if (hooks.beforeOp && cmd === 'osascript') hooks.beforeOp(opOf({ args }));
    const r = runFakeTool(cmd, args, input ?? '', w.path, w.log);
    return { code: r.code, stdout: r.stdout, stderr: r.stderr };
  });
  recorders.push(exec);
  return { exec, backend: new OsascriptMacBackend({ exec, platform: 'darwin' }) };
}
async function provider(backend: unknown, extra: Record<string, unknown> = {}) {
  const { MacToolProvider } = await import(src('runtime/control-surface/providers/mac/mac-provider.ts'));
  return new MacToolProvider({ backend, platform: 'darwin', ...extra });
}
const ctx = (approvalId: string | null = 'apr_test') => ({
  tenantId: 'primary', userId: 'owner-1', runId: 'run-1', approvalId,
  principal: { kind: 'operator_typed', tenantId: 'primary', userId: 'owner-1', enforced: true, decisionId: null, utteranceId: null, transcriptSha256: null, similarity: null, speechMs: null, capturedDuringNarration: false, reason: 'desktop_nonce', verifiedAt: new Date().toISOString() },
  audit: () => undefined,
}) as any;

function legacyProbe(w: { path: string; log: string }, ...args: string[]): any {
  const r = spawnSync(process.execPath, ['--experimental-sqlite', TSX, join(here, 'legacy-foundation-probe.ts'), ...args], {
    encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, PATH: `${join(here, 'fake-bin')}:${process.env.PATH}`, FAKE_AX_WORLD: w.path, FAKE_AX_LOG: w.log },
  });
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`legacy probe produced no result: ${r.stderr}`);
  return JSON.parse(line.slice('RESULT '.length));
}

const FAKE_GHOST = join(here, 'fake-ghost-app.mjs');
function ghostEnv(name: string, state: Record<string, unknown>) {
  const statePath = join(scratch, `${name}.ghost.json`);
  const log = join(scratch, `${name}.ghost.log`);
  writeFileSync(statePath, JSON.stringify(state, null, 2));
  writeFileSync(log, '');
  process.env.FAKE_GHOST_STATE = statePath;
  process.env.SOLOMON_GHOST_FAKE_LOG = log;
  process.env.SOLOMON_GHOST_MCP_CMD = JSON.stringify([process.execPath, FAKE_GHOST]);
  return {
    state: () => JSON.parse(readFileSync(statePath, 'utf8')),
    mutate: (mut: (s: any) => void) => { const s = JSON.parse(readFileSync(statePath, 'utf8')); mut(s); writeFileSync(statePath, JSON.stringify(s, null, 2)); },
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) as Array<{ tool: string; args: any }>,
  };
}
async function ghostBackend() {
  const { GhostMacBackend } = await import(src('runtime/control-surface/providers/mac/ghost-backend.ts'));
  return new GhostMacBackend();
}
const GHOST_SEND_STATE = () => ({
  front: { name: 'Mail', pid: 501, window: 'New Message' },
  elements: [
    { id: 'send-later', role: 'AXButton', title: 'Send Later' },
    { id: 'send', role: 'AXButton', title: 'Send', onPress: { status: 'Message sent' } },
    { id: 'subject', role: 'AXTextField', title: 'Subject', value: 'hello', focused: true },
    { id: 'pw', role: 'AXSecureTextField', title: 'Password', value: 'hunter2' },
    { id: 'status', role: 'AXStaticText', title: 'draft' },
  ],
});

// ── M1 ──────────────────────────────────────────────────────────────────────────────────────────
test('M1a (FAILING-FIRST) legacy osascript press: exact "Send" is pressed, not the first contains-match "Send Later"', () => {
  const w = world('m1a', SEND_WORLD());
  const out = legacyProbe(w, 'press', 'Send');
  assert.deepEqual(w.read().pressed ?? [], ['Send'], `pressed ${JSON.stringify(w.read().pressed)} (result ${JSON.stringify(out).slice(0, 300)})`);
});

test('M1b osascript backend via mac.click: exact "Send" pressed by index, pid-bound, argv asserted', async () => {
  const w = world('m1b', SEND_WORLD());
  const { backend, exec } = await osaBackend(w);
  const p = await provider(backend);
  const o = await p.execute({ toolId: 'mac.click', args: { label: 'Send' }, expect: 'Message sent' }, ctx());
  assert.equal(o.status, 'OK', o.text);
  assert.deepEqual(w.read().pressed, ['Send']);
  assert.equal(o.verified, true, 'an observed change + the expected text newly present = verified');
  const { PRESS_SCRIPT, osascriptArgs } = await import(src('runtime/control-surface/providers/mac/osascript-scripts.ts'));
  const press = exec.calls.filter((c: any) => c.args.some((a: string) => a.includes('solomon-ax:press')));
  assert.equal(press.length, 1, 'exactly one press');
  assert.deepEqual(press[0], { cmd: 'osascript', args: osascriptArgs(PRESS_SCRIPT, ['501', '2', 'AXButton', 'Send', 'press']) }, 'press argv: pid 501, element #2, role, exact label');
});

test('M1c ghost backend via mac.click: addresses the exact element id "send" (fake server would contains-match "Send Later")', async () => {
  const g = ghostEnv('m1c', GHOST_SEND_STATE());
  const backend = await ghostBackend();
  try {
    const p = await provider(backend);
    const o = await p.execute({ toolId: 'mac.click', args: { label: 'Send' }, expect: 'Message sent' }, ctx());
    assert.equal(o.status, 'OK', o.text);
    assert.deepEqual(g.state().clicks, ['send']);
    assert.deepEqual(g.calls().filter((c) => c.tool === 'ghost_click').map((c) => c.args), [{ app: 'Mail', query: 'send' }]);
    assert.equal(o.verified, true, o.text);
  } finally { await backend.shutdown(); }
});

test('M1d ghost backend via mac.click: a DUPLICATE AXIdentifier ("dup" on "Send Later" and "Send") is never used as the address; nothing pressed', async () => {
  const st = GHOST_SEND_STATE();
  st.elements[0].id = 'dup'; st.elements[1].id = 'dup';
  const g = ghostEnv('m1d', st);
  const backend = await ghostBackend();
  try {
    const p = await provider(backend);
    const o = await p.execute({ toolId: 'mac.click', args: { label: 'Send' }, expect: 'Message sent' }, ctx());
    assert.notEqual(o.status, 'OK', `a shared id must not be reported as a click of "Send": ${o.status} ${o.text}`);
    assert.equal(g.calls().filter((c) => c.tool === 'ghost_click').length, 0, `ghost_click must not be called with a shared id (calls ${JSON.stringify(g.calls().filter((c) => c.tool === 'ghost_click'))})`);
    assert.equal(g.state().clicks, undefined, 'nothing pressed');
    assert.equal(g.state().elements.find((e: any) => e.id === 'status').title, 'draft');
  } finally { await backend.shutdown(); }
});

test('M1e ghost backend via mac.click {label, role}: an id-less "Send" is never addressed by a label that ANOTHER element carries as its identifier ("send" on a role-filtered-out "Delete All"); nothing pressed', async () => {
  const g = ghostEnv('m1e', {
    front: { name: 'Mail', pid: 501, window: 'New Message' },
    elements: [
      { id: 'send', role: 'AXMenuItem', title: 'Delete All', onPress: { status: 'DELETED_ALL' } },
      { role: 'AXButton', title: 'Send', onPress: { status: 'Message sent' } },
      { id: 'status', role: 'AXStaticText', title: 'draft' },
    ],
  });
  const backend = await ghostBackend();
  try {
    const p = await provider(backend);
    const o = await p.execute({ toolId: 'mac.click', args: { label: 'Send', role: 'AXButton' }, expect: 'Message sent' }, ctx());
    assert.notEqual(o.status, 'OK', `a label another element carries as its id must not be reported as a click of "Send": ${o.status} ${o.text}`);
    assert.equal(g.calls().filter((c) => c.tool === 'ghost_click').length, 0, `ghost_click must not be called with a colliding label (calls ${JSON.stringify(g.calls().filter((c) => c.tool === 'ghost_click'))})`);
    assert.equal(g.state().clicks, undefined, 'nothing pressed');
    assert.equal(g.state().elements.find((e: any) => e.id === 'status').title, 'draft');
  } finally { await backend.shutdown(); }
});

// ── M2 ──────────────────────────────────────────────────────────────────────────────────────────
test('M2 "Save" among "Save As…" and "Save Draft" → NEEDS_DISAMBIGUATION with both candidates, nothing pressed', async () => {
  const w = world('m2', { ...SEND_WORLD(), elements: [{ role: 'AXButton', title: 'Save As…' }, { role: 'AXButton', title: 'Save Draft' }, { role: 'AXButton', title: 'Cancel' }] });
  const { backend } = await osaBackend(w);
  const p = await provider(backend);
  const o = await p.execute({ toolId: 'mac.click', args: { label: 'Save' } }, ctx());
  assert.equal(o.status, 'NEEDS_DISAMBIGUATION', o.text);
  assert.deepEqual((o.candidates ?? []).map((c: any) => c.label).sort(), ['Save As…', 'Save Draft']);
  assert.equal(w.read().pressed, undefined, 'nothing pressed');
  const g = ghostEnv('m2g', { front: { name: 'Pages', pid: 9, window: 'Doc' }, elements: [{ id: 'sa', role: 'AXButton', title: 'Save As…' }, { id: 'sd', role: 'AXButton', title: 'Save Draft' }] });
  const gb = await ghostBackend();
  try {
    const og = await (await provider(gb)).execute({ toolId: 'mac.click', args: { label: 'Save' } }, ctx());
    assert.equal(og.status, 'NEEDS_DISAMBIGUATION');
    assert.equal(g.calls().filter((c) => c.tool === 'ghost_click').length, 0);
  } finally { await gb.shutdown(); }
});

// ── M3 ──────────────────────────────────────────────────────────────────────────────────────────
test('M3 secure field, Keychain Access and 1Password typing are PROHIBITED; Terminal is RED; nothing pasted', async () => {
  const secure = world('m3a', { ...SEND_WORLD(), elements: [{ role: 'AXSecureTextField', title: 'Password', focused: true }] });
  let b = await osaBackend(secure);
  const p1 = await provider(b.backend);
  const o1 = await p1.execute({ toolId: 'mac.type_text', args: { text: 'hunter2' } }, ctx());
  assert.equal(o1.status, 'REFUSED'); assert.match(o1.text, /PROHIBITED/);
  assert.equal(b.exec.calls.filter((c: any) => c.cmd === 'pbcopy' || c.cmd === 'pbpaste').length, 0, 'the clipboard was never touched');
  assert.equal(secure.read().typed, undefined);
  const oc = await p1.execute({ toolId: 'mac.click', args: { label: 'Password' } }, ctx());
  assert.equal(oc.status, 'REFUSED'); assert.match(oc.text, /PROHIBITED/);

  for (const app of ['Keychain Access', '1Password']) {
    const kw = world(`m3-${app.replace(/\W/g, '')}`, { ...SEND_WORLD(), front: { name: app, pid: 77, window: app }, elements: [{ role: 'AXTextField', title: 'Search', focused: true }] });
    b = await osaBackend(kw);
    const o = await (await provider(b.backend)).execute({ toolId: 'mac.type_text', args: { text: 'bank' } }, ctx());
    assert.equal(o.status, 'REFUSED', `${app}: ${o.text}`); assert.match(o.text, /PROHIBITED/);
    assert.equal(kw.read().typed, undefined);
  }

  const term = world('m3t', { ...SEND_WORLD(), front: { name: 'Terminal', pid: 88, window: 'zsh' }, elements: [{ role: 'AXTextArea', title: 'shell', focused: true }] });
  b = await osaBackend(term);
  const pt = await provider(b.backend);
  const ot = await pt.execute({ toolId: 'mac.type_text', args: { text: 'ls' } }, ctx());
  assert.equal(ot.status, 'REFUSED'); assert.match(ot.text, /needs_red/);
  assert.equal(term.read().typed, undefined, 'nothing typed into Terminal without a RED confirmation');
  const red = await pt.execute({ toolId: 'mac.type_text', args: { text: 'ls', app: 'Terminal' } }, ctx());
  assert.equal(red.status, 'OK', `a call classified RED (app: Terminal) may type: ${red.text}`);
  assert.deepEqual(term.read().typed, ['ls']);
  assert.equal(term.read().clipboard, 'owner clipboard', 'the owner clipboard was restored after the paste');

  const legacy = world('m3l', { ...SEND_WORLD(), elements: [{ role: 'AXSecureTextField', title: 'Password', focused: true }] });
  const lo = legacyProbe(legacy, 'type', 'hunter2');
  assert.equal(lo.ok, false); assert.match(String(lo.error), /PROHIBITED/);
  assert.equal(legacy.read().typed, undefined, 'the legacy lane never pastes into a secure field');

  const g = ghostEnv('m3g', { ...GHOST_SEND_STATE(), elements: [{ id: 'pw', role: 'AXSecureTextField', title: 'Password', focused: true }] });
  const gb = await ghostBackend();
  try {
    const og = await (await provider(gb)).execute({ toolId: 'mac.type_text', args: { text: 'hunter2' } }, ctx());
    assert.equal(og.status, 'REFUSED'); assert.match(og.text, /PROHIBITED/);
    assert.equal(g.calls().filter((c) => c.tool === 'ghost_type').length, 0, 'ghost_type never called for a secure field');
  } finally { await gb.shutdown(); }
});

// ── M4 ──────────────────────────────────────────────────────────────────────────────────────────
test('M4 a null approval → REFUSED with 0 exec calls for every non-READ tool', async () => {
  const w = world('m4', SEND_WORLD());
  const { backend, exec } = await osaBackend(w);
  const p = await provider(backend);
  for (const call of [
    { toolId: 'mac.click', args: { label: 'Send' } }, { toolId: 'mac.type_text', args: { text: 'x' } }, { toolId: 'mac.hotkey', args: { keys: ['cmd', 'n'] } },
    { toolId: 'mac.open_app', args: { app: 'Notes' } }, { toolId: 'mac.run_shortcut', args: { name: 'Morning Routine' } }, { toolId: 'mac.quit_app', args: { app: 'Mail' } },
  ]) {
    const o = await p.execute(call, ctx(null));
    assert.equal(o.status, 'REFUSED', `${call.toolId}: ${o.text}`);
    assert.match(o.text, /approval_required/);
  }
  assert.equal(exec.calls.length, 0, `no OS call at all without an approval (got ${exec.calls.length})`);
});

// ── M5 ──────────────────────────────────────────────────────────────────────────────────────────
test('M5 frontmost drift (app or pid) → REFUSED target_drift, nothing clicked', async () => {
  const w = world('m5', SEND_WORLD());
  const { backend } = await osaBackend(w);
  const p = await provider(backend);
  const byPid = await p.execute({ toolId: 'mac.click', args: { label: 'Send', expectApp: 'Mail', expectPid: 999 } }, ctx());
  assert.equal(byPid.status, 'REFUSED'); assert.match(byPid.text, /target_drift/);
  assert.match(byPid.text, /The screen changed since I showed you; nothing was clicked\./);
  const byApp = await p.execute({ toolId: 'mac.click', args: { label: 'Send', expectApp: 'Safari' } }, ctx());
  assert.equal(byApp.status, 'REFUSED'); assert.match(byApp.text, /target_drift/);
  const typed = await p.execute({ toolId: 'mac.type_text', args: { text: 'x', expectApp: 'Safari' } }, ctx());
  assert.equal(typed.status, 'REFUSED');
  const named = await p.execute({ toolId: 'mac.type_text', args: { text: 'x', app: 'Notes' } }, ctx());
  assert.equal(named.status, 'REFUSED', 'typing "into Notes" while Mail is frontmost is drift, not a paste into Mail');
  assert.match(named.text, /target_drift/);
  assert.equal(w.read().pressed, undefined); assert.equal(w.read().typed, undefined);
  const g = ghostEnv('m5g', GHOST_SEND_STATE());
  const gb = await ghostBackend();
  try {
    const og = await (await provider(gb)).execute({ toolId: 'mac.click', args: { label: 'Send', expectApp: 'Mail', expectPid: 12345 } }, ctx());
    assert.equal(og.status, 'REFUSED'); assert.match(og.text, /target_drift/);
    assert.equal(g.calls().filter((c) => c.tool === 'ghost_click').length, 0);
  } finally { await gb.shutdown(); }
});

// ── M6 ──────────────────────────────────────────────────────────────────────────────────────────
test('M6 screenshots land under the evidence dir with an /evidence-screenshots/ URL (osascript, ghost, legacy actuator)', async () => {
  const { getEvidenceScreenshotsDir } = await import(src('utils/runtime-paths.ts'));
  const dir = getEvidenceScreenshotsDir();
  const w = world('m6', SEND_WORLD());
  const { backend, exec } = await osaBackend(w);
  const o = await (await provider(backend)).execute({ toolId: 'mac.screenshot', args: {} }, ctx());
  assert.equal(o.status, 'OK', o.text);
  const url = o.evidence?.screenshotUrl as string;
  assert.ok(url.startsWith('/evidence-screenshots/'), url);
  assert.ok(existsSync(join(dir, url.split('/').pop()!)), 'the file is in the evidence dir');
  const cap = exec.calls.find((c: any) => c.cmd === 'screencapture')!;
  assert.deepEqual(cap.args, ['-x', join(dir, url.split('/').pop()!)]);
  const ocr = await (await provider(backend)).execute({ toolId: 'mac.ocr', args: { imageUrl: url } }, ctx());
  assert.equal(ocr.status, 'OK'); assert.equal(ocr.untrusted, true);
  const outside = await (await provider(backend)).execute({ toolId: 'mac.ocr', args: { imageUrl: '/etc/hosts' } }, ctx());
  assert.equal(outside.status, 'REFUSED', 'OCR never reads outside the evidence dir');

  ghostEnv('m6g', GHOST_SEND_STATE());
  const gb = await ghostBackend();
  try {
    const og = await (await provider(gb)).execute({ toolId: 'mac.screenshot', args: {} }, ctx());
    assert.equal(og.status, 'OK', og.text);
    assert.ok(String(og.evidence?.screenshotUrl).startsWith('/evidence-screenshots/'));
    assert.ok(existsSync(join(dir, String(og.evidence?.screenshotUrl).split('/').pop())));
  } finally { await gb.shutdown(); }

  ghostEnv('m6a', GHOST_SEND_STATE());
  const actuator = await import(src('runtime/ghost-control-actuator.ts'));
  const run = await actuator.runGhostControlAction(actuator.buildGhostControlAction({ app: 'Mail', elementId: 'send', intent: 'send', describe: 'click Send' }));
  assert.equal(run.phase, 'AWAITING_CONFIRM');
  assert.ok(run.liveEvidence?.previewUrl.startsWith('/evidence-screenshots/'), `legacy actuator evidence ${run.liveEvidence?.previewUrl}`);
  assert.ok(existsSync(run.liveEvidence!.path));
});

// ── M7 ──────────────────────────────────────────────────────────────────────────────────────────
test('M7 classifyCall table', async () => {
  const { classifyMacCall, macToolDescriptor } = await import(src('runtime/control-surface/providers/mac/mac-provider.ts'));
  const t = (toolId: string, args: Record<string, unknown>) => classifyMacCall({ toolId, args }, macToolDescriptor(toolId)).tier;
  const table: Array<[string, Record<string, unknown>, string]> = [
    ['mac.type_text', { text: 'hello' }, 'GREEN'],
    ['mac.type_text', { text: 'hello\nworld' }, 'YELLOW'],
    ['mac.type_text', { text: 'x', app: 'Keychain Access' }, 'PROHIBITED'],
    ['mac.type_text', { text: 'x', expectApp: 'Bitwarden' }, 'PROHIBITED'],
    ['mac.type_text', { text: 'x', secure: true }, 'PROHIBITED'],
    ['mac.type_text', { text: 'ls', app: 'Terminal' }, 'RED'],
    ['mac.type_text', { text: 'ls', app: 'iTerm' }, 'RED'],
    ['mac.hotkey', { keys: ['cmd', 'option', 'esc'] }, 'RED'],
    ['mac.hotkey', { keys: ['cmd', 'q'] }, 'YELLOW'],
    ['mac.hotkey', { keys: ['cmd', 'w'] }, 'YELLOW'],
    ['mac.hotkey', { keys: ['cmd', 'n'] }, 'YELLOW'],
    ['mac.click', { label: 'Send' }, 'YELLOW'],
    ['mac.click', { label: 'Password', role: 'AXSecureTextField' }, 'PROHIBITED'],
    ['mac.open_app', { app: 'Notes' }, 'GREEN'],
    ['mac.scroll', { direction: 'down' }, 'GREEN'],
    ['mac.run_shortcut', { name: 'x' }, 'YELLOW'],
    ['mac.read_screen', {}, 'READ'],
  ];
  for (const [id, args, want] of table) assert.equal(t(id, args), want, `${id} ${JSON.stringify(args)}`);
  const d = macToolDescriptor('mac.list_apps');
  assert.equal(d.touchesPrivateData, false, 'list_apps is public');
  for (const id of ['mac.frontmost', 'mac.read_screen', 'mac.find_element', 'mac.screenshot', 'mac.ocr', 'mac.ground']) assert.equal(macToolDescriptor(id).touchesPrivateData, true, `${id} private`);
  assert.equal(macToolDescriptor('mac.ground').latencyClass, 'heavy');
});

// ── M8 ──────────────────────────────────────────────────────────────────────────────────────────
test('M8 Linux without ghost → UNSUPPORTED and every tool disabled; DISABLED / LIVE / CONFIG_HOLD are honest', async () => {
  delete process.env.SOLOMON_GHOST_MCP_CMD;
  const { MacToolProvider } = await import(src('runtime/control-surface/providers/mac/mac-provider.ts'));
  const { setMacSettings } = await import(src('runtime/control-surface/providers/mac/settings-store.ts'));
  setMacSettings('primary', { macEnabled: true }, 'owner-1');
  const linux = new MacToolProvider({ platform: 'linux' });
  const st = await linux.status();
  assert.equal(st.state, 'UNSUPPORTED', st.detail); assert.equal(st.available, false);
  const tools = await linux.listTools({ tenantId: 'primary' });
  assert.equal(tools.length, 21, 'the full E4 mac table is advertised');
  assert.ok(tools.every((t: any) => t.enabled === false), 'every tool disabled on Linux');
  const refused = await linux.execute({ toolId: 'mac.open_app', args: { app: 'Notes' } }, ctx());
  assert.equal(refused.status, 'UNAVAILABLE');

  const { createRecordingMacExec } = await import(src('runtime/control-surface/providers/mac/exec.ts'));
  const denied = createRecordingMacExec(() => ({ code: 1, stderr: 'execution error: Not authorized to send Apple events to System Events. (-1743)' }));
  const noAx = new MacToolProvider({ platform: 'darwin', exec: denied });
  const hold = await noAx.status();
  assert.equal(hold.state, 'CONFIG_HOLD', hold.detail); assert.match(hold.detail, /Accessibility/);
  assert.ok((await noAx.listTools({ tenantId: 'primary' })).every((t: any) => t.enabled === false));

  const w = world('m8', SEND_WORLD());
  const { backend } = await osaBackend(w);
  const live = await provider(backend);
  assert.equal((await live.status()).state, 'LIVE');
  const liveTools = await live.listTools({ tenantId: 'primary' });
  assert.ok(liveTools.filter((t: any) => t.toolId !== 'mac.ground').every((t: any) => t.enabled), 'all tools enabled when LIVE');
  assert.equal(liveTools.find((t: any) => t.toolId === 'mac.ground').enabled, false, 'mac.ground stays disabled without a vision provider');
  const ground = await live.execute({ toolId: 'mac.ground', args: { description: 'the Send button' } }, ctx());
  assert.equal(ground.status, 'UNAVAILABLE', 'mac.ground is honestly UNAVAILABLE without a grounding provider');

  setMacSettings('primary', { macEnabled: false }, 'owner-1');
  assert.equal((await live.status()).state, 'DISABLED');
  assert.ok((await live.listTools({ tenantId: 'primary' })).every((t: any) => !t.enabled));
  process.env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED = 'true';
  assert.equal((await live.status()).state, 'LIVE', 'legacy env true still enables');
  setMacSettings('primary', { macEnabled: true }, 'owner-1');
  process.env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED = 'false';
  assert.equal((await live.status()).state, 'DISABLED', "legacy env 'false' forces it off");
  delete process.env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED;
});

// ── M9 ──────────────────────────────────────────────────────────────────────────────────────────
test('M9 AppDirectory over temp .app dirs', async () => {
  const { FsAppDirectory } = await import(src('runtime/control-surface/providers/mac/app-directory.ts'));
  const a = join(scratch, 'Applications'); const s = join(scratch, 'SystemApplications');
  for (const app of ['Google Chrome', 'Notes', 'Numbers', 'Visual Studio Code', 'Microsoft Word', 'Microsoft Excel']) mkdirSync(join(a, `${app}.app`), { recursive: true });
  mkdirSync(join(s, 'System Settings.app'), { recursive: true });
  writeFileSync(join(a, 'NotAnApp.txt'), 'x');
  const dir = new FsAppDirectory({ roots: [a, s, join(scratch, 'missing-root')], platform: 'linux' });
  const apps = await dir.listInstalledApps();
  assert.deepEqual(apps, ['Google Chrome', 'Microsoft Excel', 'Microsoft Word', 'Notes', 'Numbers', 'System Settings', 'Visual Studio Code']);
  const r = async (x: string) => (await dir.resolveApp(x)).app;
  assert.equal(await r('chrome'), 'Google Chrome');
  assert.equal(await r('google chrome'), 'Google Chrome');
  assert.equal(await r('Google Chrome'), 'Google Chrome');
  assert.equal(await r('notes'), 'Notes');
  assert.equal(await r('the notes app'), 'Notes');
  assert.equal(await r('vscode'), 'Visual Studio Code');
  assert.equal(await r('settings'), 'System Settings');
  assert.equal(await r('word'), 'Microsoft Word', 'a unique word subset');
  assert.equal(await r('Numbrs'), 'Numbers', 'Jaro-Winkler >= 0.92 absorbs an ASR slip');
  assert.equal(await r('my mom'), null);
  const ms = await dir.resolveApp('microsoft');
  assert.equal(ms.app, null, 'two apps share the word: ask, never guess');
  assert.deepEqual(ms.candidates.sort(), ['Microsoft Excel', 'Microsoft Word']);
  const { registerActuators } = await import(src('runtime/control-surface/providers/register.ts'));
  const contracts = await import(src('runtime/control-surface/contracts.ts'));
  contracts.resetControlSurfaceForTests();
  const reg = registerActuators({ appDirectory: dir, platform: 'linux' });
  assert.equal(contracts.getControlService(contracts.CS_KEYS.appDirectory), dir, 'registered as CS_KEYS.appDirectory');
  // live-web control (read/act inside the live view on screen) is now registered alongside mac + browser.
  assert.deepEqual(contracts.listToolProviders().map((p: any) => p.providerId).sort(), ['browser', 'live-web', 'mac']);
  assert.equal(reg.continuationRegistered, false, 'no broker yet → the mac-control continuation is registered lazily by the route');

  // mac.open_app resolves through the directory: 'chrome' opens exactly "Google Chrome".
  const w = world('m9', SEND_WORLD());
  const { backend, exec } = await osaBackend(w);
  const p = await provider(backend, { appDirectory: dir });
  const o = await p.execute({ toolId: 'mac.open_app', args: { app: 'chrome' } }, ctx());
  assert.equal(o.status, 'OK', o.text);
  assert.deepEqual(exec.calls.find((c: any) => c.cmd === 'open'), { cmd: 'open', args: ['-a', 'Google Chrome'] });
  assert.equal(o.verified, true, 'the app was observed frontmost afterwards');
  const mom = await p.execute({ toolId: 'mac.open_app', args: { app: 'my mom' } }, ctx());
  assert.equal(mom.status, 'NEEDS_DISAMBIGUATION');
  contracts.resetControlSurfaceForTests();
});

// ── M10 ─────────────────────────────────────────────────────────────────────────────────────────
const NOTES_STATE = () => ({
  front: { name: 'Notes', pid: 777, window: 'Notes' },
  elements: [
    { id: 'btn-new', role: 'AXButton', title: 'New Note', onPress: { status: 'created' } },
    { id: 'body', role: 'AXTextArea', title: 'Body', focused: true },
    { id: 'status', role: 'AXStaticText', title: 'idle' },
  ],
});

test('M10a ghost env override binding a COMMIT tool to a benign primitive refuses the session (role_mismatch), nothing clicked', async () => {
  const g = ghostEnv('m10a', NOTES_STATE());
  process.env.SOLOMON_GHOST_TOOL_ACTIVATE = 'ghost_click';
  try {
    const actuator = await import(src('runtime/ghost-control-actuator.ts'));
    const action = actuator.buildGhostControlAction({ app: 'Notes', elementId: 'btn-new', intent: 'new note', describe: 'click New Note' });
    const run = await actuator.runGhostControlAction(action);
    assert.equal(g.calls().filter((c) => c.tool === 'ghost_click').length, 0, `a benign navigate must never reach ghost_click (calls: ${JSON.stringify(g.calls().map((c) => c.tool))})`);
    assert.equal(run.phase, 'REFUSED', `expected REFUSED, got ${run.phase}`);
    assert.match(String(run.reason), /role_mismatch/);
  } finally { delete process.env.SOLOMON_GHOST_TOOL_ACTIVATE; }
});

test('M10a2 open_app with ghost-os primary launches a closed app through LaunchServices (ghost only focuses running apps)', async () => {
  const g = ghostEnv('m10a2', { ...GHOST_SEND_STATE(), running: ['Mail'] });
  const w = world('m10a2', SEND_WORLD());
  const { backend: osa, exec } = await osaBackend(w);
  const { CompositeMacBackend } = await import(src('runtime/control-surface/providers/mac/composite-backend.ts'));
  const composite = new CompositeMacBackend(await ghostBackend(), osa);
  const opened = await composite.openApp('Notes');
  assert.equal(opened.status, 'OK', opened.detail);
  assert.deepEqual(exec.calls.find((c: any) => c.cmd === 'open'), { cmd: 'open', args: ['-a', 'Notes'] }, 'the closed app is launched with open -a');
  assert.equal(g.calls().filter((c) => c.tool === 'ghost_focus').length, 0, 'ghost was not asked to focus an app that is not running');
  const focused = await composite.focusApp('Mail');
  assert.equal(focused.status, 'OK', 'focusing a running app still goes to ghost-os');
  assert.equal(g.calls().filter((c) => c.tool === 'ghost_focus').length, 1);
});

test('M10a3 "open my Chrome." resolves against a real app folder (possessive and the transcript period come off)', async () => {
  const { FsAppDirectory } = await import(src('runtime/control-surface/providers/mac/app-directory.ts'));
  const { appPhrase } = await import(src('runtime/control-surface/agent/grammar-planner.ts'));
  const root = join(scratch, 'm10a3-apps');
  for (const name of ['Google Chrome.app', 'Blender.app', 'Notes.app']) mkdirSync(join(root, name), { recursive: true });
  const dir = new FsAppDirectory({ roots: [root], platform: 'linux' });
  assert.equal((await dir.resolveApp('my Chrome.')).app, null, 'the raw phrase does not resolve (why the planner fell through live)');
  assert.equal(appPhrase('my Chrome.'), 'Chrome');
  assert.equal(appPhrase('the Notes app'), 'Notes');
  assert.equal(appPhrase('Blender'), 'Blender');
  assert.equal((await dir.resolveApp(appPhrase('my Chrome.'))).app, 'Google Chrome');
  assert.equal((await dir.resolveApp(appPhrase('my Blender'))).app, 'Blender');
});

test('M10b ghost tool map: type_draft -> ghost_type, hotkey -> ghost_hotkey (exact names)', async () => {
  const actuator = await import(src('runtime/ghost-control-actuator.ts'));
  const client = await import(src('runtime/ghost-control-mcp-client.ts'));
  const tools = ['ghost_read', 'ghost_screenshot', 'ghost_focus', 'ghost_click', 'ghost_type', 'ghost_hotkey', 'ghost_scroll', 'ghost_window', 'ghost_find']
    .map((name) => ({ name, ...client.classifyGhostTool(name, '') }));
  const map = actuator.resolveGhostToolMap(tools);
  assert.equal(map.insertText, 'ghost_type');
  assert.equal(map.hotkey, 'ghost_hotkey');
  assert.equal(map.scroll, 'ghost_scroll');
  assert.equal(map.window, 'ghost_window');
  assert.equal(map.find, 'ghost_find');
  assert.deepEqual(actuator.validateGhostToolMap(map, tools), [], 'the default exact-name map passes the role check');
  process.env.SOLOMON_GHOST_TOOL_INSERT = 'ghost_click';
  try { assert.match(actuator.validateGhostToolMap(actuator.resolveGhostToolMap(tools), tools).join(';'), /role_mismatch: draft typing/); }
  finally { delete process.env.SOLOMON_GHOST_TOOL_INSERT; }
});

test('M10c type_draft and committing kinds dispatch to their own ghost tools; money is never pressed', async () => {
  const g = ghostEnv('m10c', NOTES_STATE());
  const actuator = await import(src('runtime/ghost-control-actuator.ts'));
  const step = async (kind: string, target: string, confirm = true) => {
    const action = { surface: 'mac_app', appTarget: 'Notes', intent: 'x', steps: [{ kind: 'read', describe: 'read' }, { kind, describe: `${kind} ${target}`, target }] };
    return actuator.runGhostControlAction(action as any, confirm ? { confirmed: true, confirmStepIndex: 1 } : {});
  };
  const draft = await actuator.runGhostControlAction({ surface: 'mac_app', appTarget: 'Notes', intent: 'draft', steps: [{ kind: 'type_draft', describe: 'type', target: '', text: 'groceries' }] } as any);
  assert.equal(draft.phase, 'COMPLETED', draft.reason);
  assert.deepEqual(g.calls().filter((c) => c.tool === 'ghost_type').map((c) => c.args.text), ['groceries']);
  const nl = await actuator.runGhostControlAction({ surface: 'mac_app', appTarget: 'Notes', intent: 'draft', steps: [{ kind: 'type_draft', describe: 'type', target: '', text: 'a\nb' }] } as any);
  assert.equal(nl.phase, 'FAILED', 'a draft with a newline is refused (it could submit)');
  assert.equal(g.calls().filter((c) => c.tool === 'ghost_type').length, 1);
  await step('send', 'hotkey:cmd+return');
  await step('delete', 'window:close');
  await step('submit', 'menu:File > Save');
  await step('send', '');
  const pay = await step('pay', 'Pay Now');
  const tools = g.calls().map((c) => c.tool);
  assert.deepEqual(g.state().hotkeys, [['cmd', 'return'], ['return']], 'hotkey targets and a target-less send go to ghost_hotkey');
  assert.deepEqual(g.state().windowOps, [{ app: 'Notes', action: 'close' }]);
  assert.deepEqual(g.state().menus, [['File', 'Save']]);
  assert.equal(tools.filter((t) => t === 'ghost_click').length, 0, 'none of these became a click');
  assert.notEqual(pay.phase, 'COMPLETED', 'a pay step never completes');
  assert.equal(pay.applied, false);
});

const SHOP_STATE = () => ({
  front: { name: 'Shop', pid: 888, window: 'Checkout' },
  elements: [
    { id: 'pay', role: 'AXButton', title: 'Pay $42.00', onPress: { status: 'paid' } },
    { id: 'payee', role: 'AXStaticText', title: 'Pay to: Acme' },
    { id: 'status', role: 'AXStaticText', title: 'unpaid' },
  ],
});

test('M10e SOLOMON_MONEY_POLICY: default → a pay step is never pressed (even carrying an approval id); spoken-second-confirm → a pay/checkout control is the money tier, pressed only on a claimed money approval, exactly once', async () => {
  const g = ghostEnv('m10e', SHOP_STATE());
  const actuator = await import(src('runtime/ghost-control-actuator.ts'));
  const contracts = await import(src('runtime/control-surface/contracts.ts'));
  const { registerAuthoritySpine } = await import(src('runtime/control-surface/authority/register.ts'));
  const { macToolDescriptor } = await import(src('runtime/control-surface/providers/mac/mac-provider.ts'));
  const step = (kind: string, target: string, money?: { tenantId: string; approvalId: string }) => actuator.runGhostControlAction({
    surface: 'mac_app', appTarget: 'Shop', intent: 'pay the invoice',
    steps: [{ kind: 'read', describe: 'read' }, { kind, describe: `${kind} ${target}`, target }],
  } as any, { confirmed: true, confirmStepIndex: 1, ...(money ? { money } : {}) });
  const clicks = () => g.calls().filter((c) => c.tool === 'ghost_click').length;
  const voice = (decisionId: string) => ({ kind: 'owner_voice', tenantId: 'primary', userId: 'owner-1', enforced: true, decisionId, utteranceId: null, transcriptSha256: null, similarity: 0.9, speechMs: 1500, capturedDuringNarration: false, reason: 'owner_match', verifiedAt: new Date(Date.now() + 1000).toISOString() } as any);
  const operator = { ...voice(''), kind: 'operator_typed', decisionId: null, reason: 'desktop_nonce' } as any;
  contracts.resetControlSurfaceForTests();
  const env: NodeJS.ProcessEnv = {};
  const spine = registerAuthoritySpine({ env, startTimers: false, bootExpiry: false });
  const prior = process.env.SOLOMON_MONEY_POLICY;
  try {
    // Default policy: unchanged — never pressed, the same hand-off line, whatever approval id rides along.
    delete process.env.SOLOMON_MONEY_POLICY;
    const def = await step('pay', 'Pay $42.00', { tenantId: 'primary', approvalId: 'apv_whatever' });
    assert.notEqual(def.phase, 'COMPLETED');
    assert.equal(def.applied, false);
    assert.equal(clicks(), 0, 'default policy: money is never pressed');

    process.env.SOLOMON_MONEY_POLICY = 'spoken-second-confirm';
    env.SOLOMON_MONEY_POLICY = 'spoken-second-confirm';
    // Flag on, but no money approval: a pay step, and a click whose LABEL is a money action, are not pressed.
    const bare = await step('pay', 'Pay $42.00');
    const bareClick = await step('click', 'Pay $42.00');
    assert.equal(bare.applied, false, 'a pay step with no money approval is not pressed');
    assert.equal(bareClick.applied, false, 'a click on a pay control with no money approval is not pressed');
    assert.equal(clicks(), 0);

    // The real broker money flow: proposal (amount from the control, payee from the window) → yes → the spoken
    // confirmation → the continuation consumes its approval and presses through the actuator.
    const pressed: any[] = [];
    let moneyApprovalId = '';
    spine.broker.registerContinuation('m10e', async (p: any, approvalId: string) => {
      moneyApprovalId = approvalId;
      const consumed = spine.broker.consumeApproval({ tenantId: 'primary', approvalId, toolId: p.toolCall.toolId, argsHash: contracts.argsHashOf(p.toolCall) });
      if (!consumed.ok) return { spoken: consumed.reason, status: 'REFUSED', verified: false };
      const run = await step('pay', 'Pay $42.00', { tenantId: 'primary', approvalId });
      pressed.push(run);
      return { spoken: run.narration, status: run.applied ? 'EXECUTED' : 'FAILED', verified: false };
    });
    const toolCall = { toolId: 'mac.click', args: { label: 'Pay $42.00', app: 'Shop', expectApp: 'Shop' } };
    const descriptor = macToolDescriptor('mac.click')!;
    const verdict = spine.effect.classify(descriptor, toolCall, { appName: 'Shop', targetLabel: 'Pay $42.00' });
    assert.equal(verdict.tier, 'RED');
    assert.ok((verdict as any).money, 'a pay control is the money tier under the flag');
    const d = await spine.broker.propose({ tenantId: 'primary', userId: 'owner-1', conversationId: 'conv-m10e', origin: 'm10e', toolCall, descriptor, verdict, summary: 'Click "Pay $42.00" in Shop.', requester: operator, plannerSource: 'legacy_lane', evidence: { targetLabel: 'Pay $42.00', targetApp: 'Shop' }, moneyLabels: ['Pay $42.00', 'Pay to: Acme', 'unpaid'] } as any);
    assert.equal(d.kind, 'PROPOSED', JSON.stringify(d));
    const yes = await spine.broker.resolveReply({ tenantId: 'primary', userId: 'owner-1', conversationId: 'conv-m10e', utterance: 'yes', principal: voice('dec_m10e_yes') });
    assert.equal(yes.outcome, 'NEEDS_CHALLENGE');
    assert.match(yes.spoken, /confirm payment of 42 dollars to Acme/);
    assert.equal(clicks(), 0, 'the yes alone pressed nothing');
    const second = await spine.broker.resolveReply({ tenantId: 'primary', userId: 'owner-1', conversationId: 'conv-m10e', utterance: 'confirm payment of 42 dollars to Acme', principal: voice('dec_m10e_second') });
    assert.equal(second.outcome, 'CONFIRMED', second.spoken);
    assert.equal(pressed.length, 1);
    assert.equal(pressed[0].phase, 'COMPLETED', pressed[0].reason);
    assert.equal(pressed[0].applied, true);
    assert.equal(clicks(), 1, 'exactly one press');
    assert.deepEqual(g.state().clicks, ['pay']);

    // Replaying the money approval presses nothing (its one press is claimed).
    const replay = await step('pay', 'Pay $42.00', { tenantId: 'primary', approvalId: moneyApprovalId });
    assert.equal(replay.applied, false, 'a replayed money approval is not pressed again');
    assert.equal(clicks(), 1);
  } finally {
    if (prior === undefined) delete process.env.SOLOMON_MONEY_POLICY; else process.env.SOLOMON_MONEY_POLICY = prior;
    spine.stop();
    contracts.resetControlSurfaceForTests();
  }
});

test('M10d APP_RX regression: "open an issue" parses no app "an"; "open Google Chrome" keeps the full name', async () => {
  const intent = await import(src('runtime/mac-control-intent.ts'));
  const issue = intent.parseMacControlIntent('use my GitHub MCP to open an issue');
  assert.notEqual(issue.action?.appTarget, 'an', `parsed app ${JSON.stringify(issue.action?.appTarget)}`);
  assert.equal(issue.recognized, false);
  assert.equal(intent.parseMacControlIntent('open Google Chrome').action?.appTarget, 'Google Chrome');
  assert.equal(intent.parseMacControlIntent('Open notes and click "New Note"').action?.appTarget, 'Notes');
  assert.equal(intent.parseMacControlIntent('in Finder click New Folder').action?.appTarget, 'Finder');
  assert.equal(intent.parseMacControlIntent('open an account for me').recognized, false);
});

// ── M11 ─────────────────────────────────────────────────────────────────────────────────────────
test('M11 /api/control-mac: settings need operator_typed (403/503), changes are ledgered; readiness is honest', async () => {
  const contracts = await import(src('runtime/control-surface/contracts.ts'));
  const fakes = await import(join(here, 'fake-authority.ts'));
  contracts.resetControlSurfaceForTests();
  const { default: express } = await import(join(root, 'server/node_modules/express/index.js')) as any;
  const { controlMacSettingsRouter } = await import(src('routes/control-mac-settings.ts'));
  const app = express(); app.use(express.json()); app.use('/api/control-mac', controlMacSettingsRouter);
  const server = await new Promise<any>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/control-mac`;
  const call = async (method: string, path: string, body?: unknown, who?: string) => {
    const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(who ? { 'x-test-principal': who } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() as any };
  };
  delete process.env.SOLOMON_GHOST_MCP_CMD;
  try {
    const noVerifier = await call('POST', '/settings', { browserEnabled: true }, 'operator');
    assert.equal(noVerifier.status, 503, 'no verifier → fail closed');
    fakes.registerFakeAuthority();
    const local = await call('POST', '/settings', { browserEnabled: true }, 'local');
    assert.equal(local.status, 403); assert.equal(local.body.error, 'operator_principal_required');
    const bad = await call('POST', '/settings', { browserEnabled: 'yes' }, 'operator');
    assert.equal(bad.status, 400);
    const ok = await call('POST', '/settings', { browserEnabled: true, macEnabled: false }, 'operator');
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.browserEnabled, true);
    const got = await call('GET', '/settings');
    assert.equal(got.body.data.browserEnabled, true); assert.equal(got.body.data.macEnabled, false);
    const { getLedgerForTenant } = await import(src('storage/ledger.ts'));
    const rows = (getLedgerForTenant('primary') as any[]).map((r) => (typeof r.requestPayload === 'string' ? JSON.parse(r.requestPayload) : r.requestPayload)).filter((p) => p?.kind === 'control_mac.settings_changed');
    assert.ok(rows.some((p) => p.after.browserEnabled === true), 'the change is on the ledger');
    const ready = await call('GET', '/readiness');
    assert.equal(ready.status, 200);
    assert.equal(ready.body.data.platform, process.platform);
    assert.equal(ready.body.data.providers.mac.state, 'UNAVAILABLE', 'no provider registered here: reported honestly');
    assert.equal(ready.body.data.ghost.configured, false);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    contracts.resetControlSurfaceForTests();
    const { setMacSettings } = await import(src('runtime/control-surface/providers/mac/settings-store.ts'));
    setMacSettings('primary', { macEnabled: true, browserEnabled: false }, 'owner-1');
  }
});

// ── M12 mac.ground: heavy — admitted through the shared admission door, then grounded ──────────
test('M12 mac.ground admits a heavy job (held while grounding, released after) and returns the grounded box', async () => {
  const lane = await import(src('runtime/vision-grounding-lane.ts'));
  const admission = await import(src('runtime/heavy-job-admission.ts'));
  const w = world('m12', SEND_WORLD());
  const { backend } = await osaBackend(w);
  const p = await provider(backend);
  let heldDuringGround = false;
  const prevTotal = process.env.SOLOMON_BUDGET_TOTAL_MB;
  process.env.SOLOMON_BUDGET_TOTAL_MB = '8192';
  lane.registerGroundingProvider({
    id: 'mock-grounding', isAvailable: () => true,
    ground: async (req: any) => {
      heldDuringGround = admission.heavyJobAdmissionState().admitted.some((a: any) => a.owner === 'mac.ground');
      assert.ok(String(req.imagePath).includes('evidence-screenshots'), 'grounds the evidence screenshot');
      return { regions: [{ label: 'Send', box: [0.4, 0.8, 0.1, 0.05], score: 1 }] };
    },
  });
  try {
    const before = admission.heavyJobAdmissionState().stats.admitted;
    const o = await p.execute({ toolId: 'mac.ground', args: { description: 'the Send button' } }, ctx());
    assert.equal(o.status, 'OK', o.text);
    assert.deepEqual((o.data as any).best.box, [0.4, 0.8, 0.1, 0.05]);
    assert.equal(o.untrusted, true);
    assert.ok(String(o.evidence?.screenshotUrl).startsWith('/evidence-screenshots/'));
    assert.equal(heldDuringGround, true, 'the grounding ran while the mac.ground admission was held');
    assert.equal(admission.heavyJobAdmissionState().stats.admitted, before + 1);
    assert.ok(!admission.heavyJobAdmissionState().admitted.some((a: any) => a.owner === 'mac.ground'), 'released afterwards');
    assert.equal((await p.listTools({ tenantId: 'primary' })).find((t: any) => t.toolId === 'mac.ground').enabled, true, 'enabled once a provider is available');
  } finally {
    lane.registerGroundingProvider(null);
    if (prevTotal === undefined) delete process.env.SOLOMON_BUDGET_TOTAL_MB; else process.env.SOLOMON_BUDGET_TOTAL_MB = prevTotal;
  }
});

// ── shortcuts + the no-shell invariant ─────────────────────────────────────────────────────────
test('Shortcuts run by exact name as one argv element; an unknown name runs nothing', async () => {
  const w = world('sc', SEND_WORLD());
  const { backend, exec } = await osaBackend(w);
  const p = await provider(backend);
  const o = await p.execute({ toolId: 'mac.run_shortcut', args: { name: 'Morning Routine' } }, ctx());
  assert.equal(o.status, 'OK', o.text);
  assert.deepEqual(exec.calls.filter((c: any) => c.cmd === 'shortcuts'), [{ cmd: 'shortcuts', args: ['list'] }, { cmd: 'shortcuts', args: ['run', 'Morning Routine'] }]);
  const bad = await p.execute({ toolId: 'mac.run_shortcut', args: { name: 'Morning; rm -rf ~' } }, ctx());
  assert.equal(bad.status, 'NEEDS_DISAMBIGUATION');
  assert.deepEqual(w.read().ranShortcuts, ['Morning Routine']);
});

// ── M13 ─────────────────────────────────────────────────────────────────────────────────────────
// The fake ghost-os spoke a format the real one never did, which is how "press Seven in Calculator"
// shipped broken: the real ghost_read parsed to ZERO nodes, so every click was NOT_FOUND. These cases
// start from bytes the real ghost-os 2.2.1 returned.
const GHOST_221 = JSON.parse(readFileSync(join(here, 'fixtures/ghost-os-2.2.1-calculator.json'), 'utf8'));
const CALC_KEYS = ['Delete', 'AllClear', 'Percent', 'Divide', 'Seven', 'Eight', 'Nine', 'Multiply', 'Four', 'Five', 'Six', 'Subtract', 'One', 'Two', 'Three', 'Add', 'Negate', 'Zero', 'Decimal', 'Equals'];
const CALC_221_STATE = () => ({
  format: 'ghost-2.2.1',
  front: { name: 'Calculator', pid: 85589, window: 'Calculator' },
  elements: [
    { id: 'status', role: 'AXStaticText', title: '‎5' },
    ...CALC_KEYS.map((k) => (k === 'Seven' ? { role: 'AXButton', title: k, onPress: { status: '‎57' } } : { role: 'AXButton', title: k })),
    { role: 'AXButton', title: 'Button' }, { role: 'AXButton', title: 'Button' },
  ],
});

test('M13a (FAILING-FIRST) the REAL ghost-os 2.2.1 ghost_read (Calculator fixture) binds exactly one AXButton "Seven"', async () => {
  const { parseGhostTree, ghostResultText, ghostAddressFor } = await import(src('runtime/control-surface/providers/mac/ghost-backend.ts'));
  const { matchElements } = await import(src('runtime/control-surface/providers/mac/backend.ts'));
  const tree = parseGhostTree(ghostResultText(GHOST_221.ghost_read.result));
  const sevens = tree.nodes.filter((n: any) => n.label === 'Seven');
  assert.equal(sevens.length, 1, `nodes parsed from the real tree: ${tree.nodes.length} (${JSON.stringify(tree.nodes.slice(0, 6))})`);
  assert.equal(sevens[0].role, 'AXButton');
  assert.equal(tree.nodes.filter((n: any) => n.role === 'AXButton').length, 25, 'every [button] line is an AXButton');
  const found = matchElements(tree.nodes, { label: 'Seven' });
  assert.equal(found.status, 'FOUND'); assert.equal(found.node, sevens[0]);
  assert.equal(matchElements(tree.nodes, { label: 'Seven', role: 'AXButton' }).node, sevens[0], 'the planner\'s role filter binds it too');
  assert.equal(ghostAddressFor(sevens[0], tree.nodes), 'Seven', 'ghost_click can address it uniquely');
  // The display is read as a VALUE (so a press can be verified), never as a clickable label.
  assert.ok(tree.nodes.some((n: any) => n.role === 'AXStaticText' && n.value === '‎5' && n.label === ''), 'the display line is static text carrying the value');
  assert.equal(matchElements(tree.nodes, { label: '5' }).status, 'NOT_FOUND', 'static text is not a click target');
  assert.equal(matchElements(tree.nodes, { label: 'Button' }).status, 'AMBIGUOUS', 'three unlabeled toolbar buttons tie: ask, never guess');
});

test('M13b (FAILING-FIRST) the REAL ghost-os 2.2.1 ghost_context envelope reads app, pid, window and the focused role', async () => {
  const { parseGhostContext, ghostResultText } = await import(src('runtime/control-surface/providers/mac/ghost-backend.ts'));
  const front = parseGhostContext(ghostResultText(GHOST_221.ghost_context.result));
  assert.ok(front, 'the real context parses');
  assert.equal(front.app, 'Calculator'); assert.equal(front.pid, 85589); assert.equal(front.window, 'Calculator');
  assert.equal(front.focusedRole, 'AXUnknown');
  assert.equal(front.focusedSecure, false);
  assert.equal(front.focusSecureKnown, false, 'an unknown focus cannot rule out a secure field');
  const legacy = parseGhostContext('{"app":"Mail","pid":501,"window":"New Message"}');
  assert.deepEqual([legacy.app, legacy.pid, legacy.window], ['Mail', 501, 'New Message'], 'the legacy shape still reads');
});

test('M13c ghost-os 2.2.1 end to end: mac.click "Seven" in Calculator presses exactly Seven THROUGH ghost-os and is verified by the display', async () => {
  const g = ghostEnv('m12c', CALC_221_STATE());
  const backend = await ghostBackend();
  try {
    const p = await provider(backend);
    const o = await p.execute({ toolId: 'mac.click', args: { label: 'Seven', role: 'AXButton', expectApp: 'Calculator' }, expect: '57' }, ctx());
    assert.equal(o.status, 'OK', o.text);
    assert.deepEqual(g.calls().filter((c) => c.tool === 'ghost_click').map((c) => c.args), [{ app: 'Calculator', query: 'Seven' }]);
    assert.deepEqual(g.state().clicks, ['Seven']);
    assert.equal(o.verified, true, `the display change was observed: ${o.text}`);
  } finally { await backend.shutdown(); }
});

test('M13d ghost-os 2.2.1 drops subroles, so secure-field refusals do not lean on it: typing/clicking an unprovable field goes to the AX lane', async () => {
  const pw = { role: 'AXTextField', subrole: 'AXSecureTextField', title: 'Password', focused: true };
  // ghost alone: it cannot rule out a secure field, so it performs nothing.
  const g = ghostEnv('m12d', { ...CALC_221_STATE(), front: { name: 'Safari', pid: 600, window: 'Sign in' }, elements: [pw] });
  const gb = await ghostBackend();
  try {
    const p = await provider(gb);
    const typed = await p.execute({ toolId: 'mac.type_text', args: { text: 'hunter2' } }, ctx());
    assert.notEqual(typed.status, 'OK', typed.text);
    const clicked = await p.execute({ toolId: 'mac.click', args: { label: 'Password' } }, ctx());
    assert.notEqual(clicked.status, 'OK', clicked.text);
    assert.equal(g.calls().filter((c) => c.tool === 'ghost_type' || c.tool === 'ghost_click').length, 0, `ghost acted on an unprovable field: ${JSON.stringify(g.calls().map((c) => c.tool))}`);
    assert.equal(g.state().typedIntoSecure, undefined);
  } finally { await gb.shutdown(); }
  // ghost first, AX second: the AX lane reads the subrole and refuses.
  const g2 = ghostEnv('m12d2', { ...CALC_221_STATE(), front: { name: 'Mail', pid: 501, window: 'New Message' }, elements: [pw] });
  const w = world('m12d2', { ...SEND_WORLD(), elements: [{ role: 'AXSecureTextField', title: 'Password', focused: true }] });
  const { backend: osa } = await osaBackend(w);
  const { CompositeMacBackend } = await import(src('runtime/control-surface/providers/mac/composite-backend.ts'));
  const composite = new CompositeMacBackend(await ghostBackend(), osa);
  try {
    const o = await (await provider(composite)).execute({ toolId: 'mac.type_text', args: { text: 'hunter2' } }, ctx());
    assert.equal(o.status, 'REFUSED', o.text); assert.match(o.text, /PROHIBITED/);
    assert.equal(g2.calls().filter((c) => c.tool === 'ghost_type').length, 0);
    assert.equal(w.read().typed, undefined, 'nothing was pasted');
  } finally { await composite.shutdown(); }
  // A focus ghost CAN vouch for (a text area is never secure) still types through ghost-os.
  const g3 = ghostEnv('m12d3', { ...CALC_221_STATE(), front: { name: 'Notes', pid: 777, window: 'Notes' }, elements: [{ role: 'AXTextArea', title: 'Body', focused: true }] });
  const gb3 = await ghostBackend();
  try {
    const o = await (await provider(gb3)).execute({ toolId: 'mac.type_text', args: { text: 'milk' } }, ctx());
    assert.equal(o.status, 'OK', o.text);
    assert.deepEqual(g3.calls().filter((c) => c.tool === 'ghost_type').map((c) => c.args), [{ app: 'Notes', text: 'milk' }]);
  } finally { await gb3.shutdown(); }
});

test('M13e a positional ghost ref never clicks whatever now sits at that index (id-less tree changed between find and click)', async () => {
  for (const format of ['legacy', 'ghost-2.2.1']) {
    const st: any = { ...CALC_221_STATE(), elements: [{ role: 'AXButton', title: 'Seven' }, { role: 'AXButton', title: 'Eight' }] };
    if (format === 'legacy') delete st.format;
    const g = ghostEnv(`m12e-${format}`, st);
    const backend = await ghostBackend();
    try {
      const seven = (await backend.find({ label: 'Seven' })).node;
      assert.ok(seven && seven.ref.startsWith('ghost:#'), `${format}: positional ref ${seven?.ref}`);
      g.mutate((s) => { s.elements.unshift({ role: 'AXButton', title: 'AllClear' }); });
      const r = await backend.click({ ref: seven.ref, label: 'Seven', role: 'AXButton' }, { app: 'Calculator' });
      assert.equal(r.status, 'REFUSED', `${format}: ${r.status} ${r.detail}`); assert.equal(r.refusal, 'target_drift');
      assert.equal(g.calls().filter((c) => c.tool === 'ghost_click').length, 0, `${format}: clicked ${JSON.stringify(g.state().clicks)}`);
    } finally { await backend.shutdown(); }
  }
});

// ── M14 ─────────────────────────────────────────────────────────────────────────────────────────
// Live 2026-10-07 (Sol Ghost, a Mac the owner is using): "press Seven in Calculator" was approved while
// Claude was the front app, and the step answered REFUSED with nothing clicked. Losing FOCUS is not drift:
// inside the approved step Solomon brings the bound app back (same pid), re-verifies it is in front,
// re-reads the tree, re-binds the target by label and role, and only then clicks. A quit app, a changed
// pid, a declined activation or a vanished/ambiguous target still clicks nothing.
const CLAUDE_FRONT = () => ({ name: 'Claude', pid: 4100, window: 'Claude' });
const CLAUDE_ELEMENTS = () => [
  { role: 'AXButton', title: 'Send', onPress: { status: 'SENT_IN_CLAUDE' } },
  { role: 'AXTextArea', title: 'Message', focused: true },
];
const CALC_BEHIND_CLAUDE = (): any => ({
  format: 'ghost-2.2.1', front: CLAUDE_FRONT(), elements: CLAUDE_ELEMENTS(),
  apps: { Calculator: CALC_221_STATE().elements },
  pids: { Claude: 4100, Calculator: 85589 }, running: ['Claude', 'Calculator'],
});
const NOTES_BEHIND_CLAUDE = (): any => ({
  format: 'ghost-2.2.1', front: CLAUDE_FRONT(), elements: CLAUDE_ELEMENTS(),
  apps: { Notes: [{ role: 'AXTextArea', title: 'Body', focused: true }, { id: 'status', role: 'AXStaticText', title: 'idle' }] },
  pids: { Claude: 4100, Notes: 777 }, running: ['Claude', 'Notes'],
});
const ACTING = new Set(['ghost_focus', 'ghost_click', 'ghost_type', 'ghost_hotkey', 'ghost_menu', 'ghost_scroll', 'ghost_window']);

test('M14a (FAILING-FIRST) an approved click whose app lost focus (Claude in front) re-focuses Calculator, then clicks Seven exactly once', async () => {
  // The live shape: the grammar planner's {label, app}, no pin.
  const g = ghostEnv('m14a', CALC_BEHIND_CLAUDE());
  const backend = await ghostBackend();
  try {
    const o = await (await provider(backend)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator' } }, ctx());
    assert.equal(o.status, 'OK', o.text);
    const acts = g.calls().filter((c) => ACTING.has(c.tool));
    assert.deepEqual(acts.map((c) => [c.tool, c.args]), [['ghost_focus', { app: 'Calculator' }], ['ghost_click', { app: 'Calculator', query: 'Seven' }]], 're-focus, then exactly one click');
    assert.deepEqual(g.state().clicks, ['Seven']);
    assert.equal(g.state().front.name, 'Calculator');
    assert.equal(g.state().apps.Claude.find((e: any) => e.title === 'Send').onPress.status, 'SENT_IN_CLAUDE', 'nothing in Claude was touched');
  } finally { await backend.shutdown(); }
  // The route-style pin (expectApp + expectPid) and an expect: verified on Calculator's own before/after.
  const g2 = ghostEnv('m14a2', CALC_BEHIND_CLAUDE());
  const b2 = await ghostBackend();
  try {
    const o = await (await provider(b2)).execute({ toolId: 'mac.click', args: { label: 'Seven', role: 'AXButton', app: 'Calculator', expectApp: 'Calculator', expectPid: 85589 }, expect: '57' }, ctx());
    assert.equal(o.status, 'OK', o.text);
    assert.equal(o.verified, true, `the display change was observed in Calculator: ${o.text}`);
    assert.deepEqual(g2.state().clicks, ['Seven']);
    assert.equal(g2.calls().filter((c) => c.tool === 'ghost_click').length, 1);
  } finally { await b2.shutdown(); }
});

test('M14b re-focus is not a bypass: Calculator quit, relaunched under a new pid, or its activation declined → REFUSED target_drift, 0 clicks', async () => {
  const quit = (s: any) => { s.running = ['Claude']; delete s.apps.Calculator; delete s.pids.Calculator; };
  const cases: Array<[string, (s: any) => void, Record<string, unknown>]> = [
    ['quit (pinned pid)', quit, { expectApp: 'Calculator', expectPid: 85589 }],
    ['quit (no pin)', quit, {}],
    ['relaunched under a new pid', (s) => { s.pids.Calculator = 90001; }, { expectApp: 'Calculator', expectPid: 85589 }],
    ['activation declined', (s) => { s.focusIgnored = true; }, {}],
  ];
  for (const [name, mut, pin] of cases) {
    const st = CALC_BEHIND_CLAUDE(); mut(st);
    const g = ghostEnv(`m14b-${name.replace(/\W+/g, '-')}`, st);
    const backend = await ghostBackend();
    try {
      const o = await (await provider(backend)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator', ...pin } }, ctx());
      assert.equal(o.status, 'REFUSED', `${name}: ${o.status} ${o.text}`);
      assert.match(o.text, /target_drift/, name);
      assert.equal(g.calls().filter((c) => c.tool === 'ghost_click').length, 0, `${name}: clicked ${JSON.stringify(g.state().clicks)}`);
      assert.equal(g.state().clicks, undefined, name);
      if (name === 'relaunched under a new pid') assert.equal(g.calls().filter((c) => c.tool === 'ghost_focus').length, 0, 'a pinned pid that changed is refused before anything is brought forward');
    } finally { await backend.shutdown(); }
  }
});

test('M14c a target that vanished (or is no longer unique) after the re-focus is never clicked', async () => {
  // Backend: found from the background, gone once Calculator is back in front → REFUSED target_drift.
  const g = ghostEnv('m14c', CALC_BEHIND_CLAUDE());
  const backend = await ghostBackend();
  try {
    const seven = (await backend.find({ label: 'Seven', app: 'Calculator' })).node;
    assert.ok(seven, 'Seven is found from the background');
    g.mutate((s) => { s.apps.Calculator = s.apps.Calculator.filter((e: any) => e.title !== 'Seven'); });
    const r = await backend.click({ ref: seven.ref, label: 'Seven', role: 'AXButton' }, { app: 'Calculator' });
    assert.equal(r.status, 'REFUSED', `${r.status} ${r.detail}`); assert.equal(r.refusal, 'target_drift');
    assert.equal(g.state().front.name, 'Calculator', 'it was re-focused; the re-read found no Seven');
    assert.equal(g.calls().filter((c) => c.tool === 'ghost_click').length, 0);
  } finally { await backend.shutdown(); }
  // Provider: the re-bind after the re-focus finds no Seven, or two → nothing is clicked.
  for (const [name, mut] of [
    ['vanished', (s: any) => { s.apps.Calculator = s.apps.Calculator.filter((e: any) => e.title !== 'Seven'); }],
    ['no longer unique', (s: any) => { s.apps.Calculator.push({ role: 'AXButton', title: 'Seven' }); }],
  ] as Array<[string, (s: any) => void]>) {
    const st = CALC_BEHIND_CLAUDE(); mut(st);
    const g2 = ghostEnv(`m14c-${name.replace(/\W+/g, '-')}`, st);
    const b2 = await ghostBackend();
    try {
      const o = await (await provider(b2)).execute({ toolId: 'mac.click', args: { label: 'Seven', role: 'AXButton', app: 'Calculator' } }, ctx());
      assert.notEqual(o.status, 'OK', `${name}: ${o.text}`);
      assert.match(o.text, /nothing was clicked|Which one/, `${name}: ${o.text}`);
      assert.equal(g2.calls().filter((c) => c.tool === 'ghost_click').length, 0, `${name}: clicked`);
    } finally { await b2.shutdown(); }
  }
});

test('M14d unapproved never re-focuses or acts: click/type/hotkey/menu without an approval touch nothing', async () => {
  const g = ghostEnv('m14d', CALC_BEHIND_CLAUDE());
  const backend = await ghostBackend();
  try {
    const p = await provider(backend);
    for (const call of [
      { toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator', expectApp: 'Calculator', expectPid: 85589 } },
      { toolId: 'mac.type_text', args: { text: '7', app: 'Calculator' } },
      { toolId: 'mac.hotkey', args: { keys: ['cmd', 'c'], expectApp: 'Calculator' } },
      { toolId: 'mac.menu', args: { path: ['Edit', 'Copy'], app: 'Calculator' } },
    ]) {
      const o = await p.execute(call, ctx(null));
      assert.equal(o.status, 'REFUSED', `${call.toolId}: ${o.text}`); assert.match(o.text, /approval_required/);
    }
    assert.deepEqual(g.calls().filter((c) => ACTING.has(c.tool)), [], 'no focus, click, type, hotkey or menu');
    assert.equal(g.state().front.name, 'Claude', 'the owner\'s front app was left alone');
  } finally { await backend.shutdown(); }
});

test('M14e type / hotkey / menu bound to Notes while Claude is in front re-focus Notes, then act exactly once there (ghost)', async () => {
  const runs: Array<[Record<string, unknown>, string, unknown]> = [
    [{ toolId: 'mac.type_text', args: { text: 'milk', app: 'Notes' } }, 'ghost_type', { app: 'Notes', text: 'milk' }],
    [{ toolId: 'mac.hotkey', args: { keys: ['cmd', 'b'], expectApp: 'Notes', expectPid: 777 } }, 'ghost_hotkey', { app: 'Notes', keys: ['cmd', 'b'] }],
    [{ toolId: 'mac.menu', args: { path: ['File', 'New Note'], app: 'Notes' } }, 'ghost_menu', { app: 'Notes', path: ['File', 'New Note'] }],
  ];
  for (const [call, tool, args] of runs) {
    const g = ghostEnv(`m14e-${tool}`, NOTES_BEHIND_CLAUDE());
    const backend = await ghostBackend();
    try {
      const o = await (await provider(backend)).execute(call as any, ctx());
      assert.equal(o.status, 'OK', `${tool}: ${o.text}`);
      assert.deepEqual(g.calls().filter((c) => ACTING.has(c.tool)).map((c) => [c.tool, c.args]), [['ghost_focus', { app: 'Notes' }], [tool, args]], tool);
    } finally { await backend.shutdown(); }
  }
  // And the same steps with Notes quit: refused, nothing sent anywhere.
  const st = NOTES_BEHIND_CLAUDE(); st.running = ['Claude']; delete st.apps.Notes; delete st.pids.Notes;
  const g = ghostEnv('m14e-quit', st);
  const backend = await ghostBackend();
  try {
    for (const [call] of runs) {
      const o = await (await provider(backend)).execute(call as any, ctx());
      assert.equal(o.status, 'REFUSED', `${(call as any).toolId}: ${o.text}`);
    }
    assert.deepEqual(g.calls().filter((c) => ACTING.has(c.tool) && c.tool !== 'ghost_focus'), [], 'nothing typed, pressed or chosen in Claude');
    assert.equal(g.state().typed, undefined);
  } finally { await backend.shutdown(); }
});

const CALC_AX_BEHIND_CLAUDE = (): any => ({
  front: CLAUDE_FRONT(), installed: ['Calculator', 'Claude', 'Notes'], running: ['Claude', 'Calculator'],
  pids: { Claude: 4100, Calculator: 85589, Notes: 777 }, clipboard: 'owner clipboard',
  elements: CLAUDE_ELEMENTS(),
  apps: {
    Calculator: [{ role: 'AXStaticText', title: '5' }, { role: 'AXButton', title: 'Seven', onPress: { status: '57' } }, { role: 'AXButton', title: 'Eight' }],
    Notes: [{ role: 'AXTextArea', title: 'Body', focused: true }],
  },
});

test('M14f (FAILING-FIRST) the osascript lane re-focuses the bound pid (System Events, never a launch), then presses or pastes exactly once', async () => {
  // Since M15 a control of a background app is pressed in place; the re-focus is the fallback for a control
  // the accessibility press cannot reach in the background (here: one with no AXPress action).
  const noAxPress = () => { const st = CALC_AX_BEHIND_CLAUDE(); st.apps.Calculator[1].actions = ['AXShowMenu']; return st; };
  for (const pin of [{ expectApp: 'Calculator', expectPid: 85589 }, {}]) {
    const w = world(`m14f-${Object.keys(pin).length}`, noAxPress());
    const { backend, exec } = await osaBackend(w);
    const o = await (await provider(backend)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator', ...pin } }, ctx());
    assert.equal(o.status, 'OK', `${JSON.stringify(pin)}: ${o.text}`);
    assert.match(o.text, /I brought Calculator forward to click/, o.text);
    assert.deepEqual(w.read().pressed, ['Seven'], 'exactly one press, in Calculator');
    const ops = exec.calls.filter((c: any) => c.cmd === 'osascript').map((c: any) => (c.args[1] ?? '').replace('-- solomon-ax:', ''));
    assert.ok(ops.includes('focus-process') && ops.indexOf('focus-process') < ops.indexOf('press'), `re-focus before the press: ${ops.join(',')}`);
    assert.ok(!ops.includes('activate'), 'a re-focus never uses `activate` (which would launch a quit app)');
    assert.equal(exec.calls.filter((c: any) => c.cmd === 'open').length, 0, 'nothing launched');
  }
  // Quit, or relaunched under a new pid: refused, nothing pressed, nothing launched.
  for (const [name, mut] of [
    ['quit', (s: any) => { s.running = ['Claude']; }],
    ['new pid', (s: any) => { s.pids.Calculator = 90001; }],
  ] as Array<[string, (s: any) => void]>) {
    const st = CALC_AX_BEHIND_CLAUDE(); mut(st);
    const w = world(`m14f-${name.replace(/\W+/g, '-')}`, st);
    const { backend, exec } = await osaBackend(w);
    const o = await (await provider(backend)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator', expectApp: 'Calculator', expectPid: 85589 } }, ctx());
    assert.equal(o.status, 'REFUSED', `${name}: ${o.text}`); assert.match(o.text, /target_drift/);
    assert.equal(w.read().pressed, undefined, name);
    assert.equal(w.read().front.name, 'Claude', `${name}: the owner's front app was left alone`);
    assert.equal(exec.calls.filter((c: any) => c.cmd === 'open').length, 0, `${name}: nothing launched`);
  }
  // Typing into a named app that lost focus: re-focus, then exactly one paste into Notes.
  const w = world('m14f-type', { ...CALC_AX_BEHIND_CLAUDE(), running: ['Claude', 'Notes'] });
  const { backend } = await osaBackend(w);
  const o = await (await provider(backend)).execute({ toolId: 'mac.type_text', args: { text: 'milk', app: 'Notes' } }, ctx());
  assert.equal(o.status, 'OK', o.text);
  assert.deepEqual(w.read().typed, ['milk']);
  assert.equal(w.read().front.name, 'Notes');
});

test('M14g (FAILING-FIRST) mac.open_app waits for the app to come forward and says honestly when it did not', async () => {
  // open -a returns before the app is in front, and the owner is busy in Claude: Solomon brings the now
  // running app forward and confirms it by reading the front app.
  const w = world('m14g', { ...CALC_AX_BEHIND_CLAUDE(), running: ['Claude'], openStaysBehind: true });
  const { backend } = await osaBackend(w);
  const o = await (await provider(backend)).execute({ toolId: 'mac.open_app', args: { app: 'Calculator' } }, ctx());
  assert.equal(o.status, 'OK', o.text);
  assert.equal(o.verified, true, o.text);
  assert.equal(w.read().front.name, 'Calculator');
  // macOS declines the activation: it is open (observed running) but not in front — said exactly so,
  // never "landed", never verified.
  const w2 = world('m14g2', { ...CALC_AX_BEHIND_CLAUDE(), running: ['Claude'], openStaysBehind: true, focusIgnored: true });
  const { backend: b2 } = await osaBackend(w2);
  const o2 = await (await provider(b2)).execute({ toolId: 'mac.open_app', args: { app: 'Calculator' } }, ctx());
  assert.equal(o2.status, 'OK', o2.text);
  assert.equal(o2.verified, false, o2.text);
  assert.match(o2.text, /Calculator is running, but Claude is still in front/, o2.text);
  assert.equal(w2.read().front.name, 'Claude');
});

test('M14h the re-focus pid check reads the REAL ghost_context {app} reply (captured live 2026-10-07, Claude in front)', async () => {
  const { parseGhostContext } = await import(src('runtime/control-surface/providers/mac/ghost-backend.ts'));
  // ghost_context {app:"Finder"} while Claude (pid 14602) was frontmost: Finder's OWN pid, no window key.
  const finder = parseGhostContext('{"context":{"app":"Finder"},"data":{"app":"Finder","bundle_id":"com.apple.finder","focused_element":{"name":"desktop","role":"AXGroup"},"pid":16575},"success":true}');
  assert.deepEqual([finder.app, finder.pid], ['Finder', 16575]);
  const front = parseGhostContext('{"context":{"app":"Claude","window":"Claude"},"data":{"app":"Claude","bundle_id":"com.anthropic.claudefordesktop","focused_element":{"name":"Prompt","role":"AXTextArea","title":""},"interactive_elements":[],"pid":14602,"window":"Claude"},"success":true}');
  assert.deepEqual([front.app, front.pid, front.window], ['Claude', 14602, 'Claude']);
  // ghost_context {app:"Chess"} (not running) answered {"error":"Application 'Chess' not found or not running","success":false}:
  // an error reply, which focusBound treats as "not running" → drift, nothing brought forward.
});

// ── M15 ─────────────────────────────────────────────────────────────────────────────────────────
// Live 2026-10-07 06:39Z: with Claude in front and Calculator behind it, the approved press of "Seven" came
// back REFUSED — macOS declined to bring Calculator forward (cooperative activation, macOS 14+). On a Mac in
// use, stealing focus is unreliable and rude: a control of a BACKGROUND app is pressed where it is, through
// the AX C API by pid (AXPress), with every guard of the foreground click. Only a control AX cannot press in
// the background is clicked by bringing the app forward, and the step says which happened.
// The fixture is the live Calculator as the AX C API reads it (macOS 26, 2026-10-07): the keypad labels are
// descriptions ("7"), the names ghost-os shows are AXIdentifiers ("Seven"), the display is a static VALUE.
const CALC_AX_LIVE = () => [
  { role: 'AXStaticText', value: '‎5' },
  { role: 'AXButton', description: 'Delete', identifier: 'Delete' },
  { role: 'AXButton', description: '7', identifier: 'Seven', onPress: { status: '‎57' } },
  { role: 'AXButton', description: '8', identifier: 'Eight' },
  { role: 'AXButton', description: 'Equals', identifier: 'Equals' },
];
const CALC_BG = (): any => ({
  front: CLAUDE_FRONT(), installed: ['Calculator', 'Claude', 'Notes'], running: ['Claude', 'Calculator', 'Notes'],
  pids: { Claude: 4100, Calculator: 85589, Notes: 777 }, clipboard: 'owner clipboard',
  elements: CLAUDE_ELEMENTS(),
  apps: { Calculator: CALC_AX_LIVE(), Notes: [{ role: 'AXTextArea', title: 'Body', focused: true }] },
});
const FOCUSING_OPS = ['focus-process', 'activate', 'press', 'paste', 'keys', 'menu', 'scroll', 'window-close'];

test('M15a (FAILING-FIRST) an approved press on a BACKGROUND app\'s button lands once, by AXPress on its pid, and the front app never changes', async () => {
  for (const pin of [{}, { expectApp: 'Calculator', expectPid: 85589 }]) {
    const label = Object.keys(pin).length ? 'pinned' : 'planner';
    const w = world(`m15a-${label}`, CALC_BG());
    const { backend, exec } = await osaBackend(w);
    const o = await (await provider(backend)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator', ...pin }, expect: '57' }, ctx());
    assert.equal(o.status, 'OK', `${label}: ${o.text}`);
    assert.match(o.text, /^Pressed "Seven" in Calculator without bringing Calculator forward\./, o.text);
    assert.deepEqual(w.read().backgroundPresses, [{ app: 'Calculator', label: '7', front: 'Claude' }], `${label}: exactly one press, in Calculator, with Claude in front`);
    assert.equal(w.read().front.name, 'Claude', `${label}: the owner's front app never changed`);
    assert.deepEqual(w.read().elements, CLAUDE_ELEMENTS(), `${label}: nothing in Claude was touched`);
    assert.equal(o.verified, true, `${label}: Calculator's own before/after shows 57: ${o.text}`);
    assert.equal(o.evidence?.targetApp, 'Calculator'); assert.equal(o.evidence?.targetPid, 85589);
    const ops = exec.calls.filter((c: any) => c.cmd === 'osascript').map(opOf);
    assert.equal(ops.filter((x: string) => x === 'ax-press').length, 1, ops.join(','));
    assert.ok(!ops.some((x: string) => FOCUSING_OPS.includes(x)), `no focus, no foreground press: ${ops.join(',')}`);
    assert.equal(exec.calls.filter((c: any) => c.cmd === 'open').length, 0, 'nothing launched');
    // Every background read and the press are addressed to Calculator's pid.
    for (const c of exec.calls.filter((x: any) => ['ax-snapshot', 'ax-press'].includes(opOf(x)))) assert.equal(c.args[c.args.indexOf('--') + 1], '85589', JSON.stringify(c.args.slice(-6)));
  }
  // ghost-os first, AX second (the shipped composite): ghost-os is never asked to focus or click.
  const g = ghostEnv('m15a-composite', CALC_BEHIND_CLAUDE());
  const w = world('m15a-composite', CALC_BG());
  const { backend: osa, exec } = await osaBackend(w);
  const { CompositeMacBackend } = await import(src('runtime/control-surface/providers/mac/composite-backend.ts'));
  const composite = new CompositeMacBackend(await ghostBackend(), osa);
  try {
    const o = await (await provider(composite)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator' }, expect: '57' }, ctx());
    assert.equal(o.status, 'OK', o.text);
    assert.match(o.text, /without bringing Calculator forward/, o.text);
    assert.deepEqual(g.calls().filter((c) => ACTING.has(c.tool)), [], `ghost-os acted: ${JSON.stringify(g.calls().map((c) => c.tool))}`);
    assert.equal(g.state().front.name, 'Claude');
    assert.deepEqual(w.read().backgroundPresses, [{ app: 'Calculator', label: '7', front: 'Claude' }]);
    assert.equal(exec.calls.filter((c: any) => opOf(c) === 'ax-press').length, 1);
  } finally { await composite.shutdown(); }
});

test('M15b a changed pid (relaunched, quit, or reused by another app — before or DURING the step) → REFUSED target_drift, 0 presses', async () => {
  const cases: Array<[string, (s: any) => void, ((w: ReturnType<typeof world>) => (op: string) => void) | null]> = [
    ['relaunched before the step', (s) => { s.pids.Calculator = 90001; }, null],
    ['quit before the step', (s) => { s.running = ['Claude', 'Notes']; delete s.apps.Calculator; }, null],
    ['relaunched between the read and the press', () => undefined, (w) => (op) => { if (op === 'ax-press') w.write((s) => { s.pids.Calculator = 90001; }); }],
    ['pid reused by another app between the read and the press', () => undefined, (w) => (op) => { if (op === 'ax-press') w.write((s) => { s.pids.Calculator = 90001; s.pids.Notes = 85589; }); }],
  ];
  for (const [name, mut, hook] of cases) {
    const st = CALC_BG(); mut(st);
    const w = world(`m15b-${name.replace(/\W+/g, '-')}`, st);
    const { backend, exec } = await osaBackend(w, hook ? { beforeOp: hook(w) } : {});
    const o = await (await provider(backend)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator', expectApp: 'Calculator', expectPid: 85589 } }, ctx());
    assert.equal(o.status, 'REFUSED', `${name}: ${o.status} ${o.text}`);
    assert.match(o.text, /target_drift/, name);
    assert.equal(w.read().pressed, undefined, `${name}: pressed ${JSON.stringify(w.read().pressed)}`);
    assert.equal(w.read().front.name, 'Claude', `${name}: nothing was brought forward`);
    const ops = exec.calls.filter((c: any) => c.cmd === 'osascript').map(opOf);
    assert.ok(!ops.some((x: string) => FOCUSING_OPS.includes(x)), `${name}: a refusal never falls back to re-focusing: ${ops.join(',')}`);
  }
  // Unpinned (the planner's {label, app}) and Calculator not running at all: refused the same way.
  const st = CALC_BG(); st.running = ['Claude', 'Notes'];
  const w = world('m15b-unpinned-quit', st);
  const { backend } = await osaBackend(w);
  const o = await (await provider(backend)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator' } }, ctx());
  assert.equal(o.status, 'REFUSED', o.text); assert.match(o.text, /target_drift/);
  assert.equal(w.read().pressed, undefined);
});

test('M15c a vanished, ambiguous or moved target in the background app is never pressed', async () => {
  const cases: Array<[string, (s: any) => void, ((w: ReturnType<typeof world>) => (op: string) => void) | null, RegExp]> = [
    ['vanished', (s) => { s.apps.Calculator = s.apps.Calculator.filter((e: any) => e.identifier !== 'Seven'); }, null, /I can't find "Seven" in Calculator; nothing was clicked/],
    ['ambiguous', (s) => { s.apps.Calculator.push({ role: 'AXButton', description: 'Seven', identifier: 'Seven' }); }, null, /More than one control in Calculator matches "Seven"\. Which one\? Nothing was clicked/],
    ['moved between the read and the press', () => undefined, (w) => (op) => { if (op === 'ax-press') w.write((s) => { s.apps.Calculator.splice(1, 0, { role: 'AXButton', description: 'AllClear', identifier: 'AllClear' }); }); }, /target_drift/],
    ['relabelled between the read and the press', () => undefined, (w) => (op) => { if (op === 'ax-press') w.write((s) => { s.apps.Calculator[2].identifier = 'Eight'; }); }, /target_drift/],
  ];
  for (const [name, mut, hook, want] of cases) {
    const st = CALC_BG(); mut(st);
    const w = world(`m15c-${name.replace(/\W+/g, '-')}`, st);
    const { backend, exec } = await osaBackend(w, hook ? { beforeOp: hook(w) } : {});
    const o = await (await provider(backend)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator', expectApp: 'Calculator', expectPid: 85589 } }, ctx());
    assert.notEqual(o.status, 'OK', `${name}: ${o.text}`);
    assert.match(o.text, want, `${name}: ${o.text}`);
    assert.equal(w.read().pressed, undefined, `${name}: pressed ${JSON.stringify(w.read().pressed)}`);
    assert.equal(w.read().front.name, 'Claude', name);
    const ops = exec.calls.filter((c: any) => c.cmd === 'osascript').map(opOf);
    assert.ok(!ops.some((x: string) => FOCUSING_OPS.includes(x)), `${name}: ${ops.join(',')}`);
  }
});

test('M15d only a control AX cannot press in the background is clicked by bringing its app forward — and the step says so', async () => {
  // No AXPress action on that control: nothing is done in the background, then re-focus (same pid) + one press.
  const st = CALC_AX_BEHIND_CLAUDE(); st.apps.Calculator[1].actions = ['AXShowMenu'];
  const w = world('m15d', st);
  const { backend, exec } = await osaBackend(w);
  const o = await (await provider(backend)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator', expectApp: 'Calculator', expectPid: 85589 } }, ctx());
  assert.equal(o.status, 'OK', o.text);
  assert.match(o.text, /I brought Calculator forward to click: "Seven" has no accessibility press action/, o.text);
  assert.doesNotMatch(o.text, /without bringing/, o.text);
  assert.deepEqual(w.read().pressed, ['Seven'], 'exactly one press');
  assert.equal(w.read().backgroundPresses, undefined, 'nothing was pressed in the background');
  const ops = exec.calls.filter((c: any) => c.cmd === 'osascript').map(opOf);
  assert.ok(ops.indexOf('ax-press') < ops.indexOf('focus-process') && ops.indexOf('focus-process') < ops.indexOf('press'), ops.join(','));
  // ...and when macOS declines that activation, the fallback presses nothing.
  const st2 = CALC_AX_BEHIND_CLAUDE(); st2.apps.Calculator[1].actions = ['AXShowMenu']; st2.focusIgnored = true;
  const w2 = world('m15d-declined', st2);
  const { backend: b2 } = await osaBackend(w2);
  const o2 = await (await provider(b2)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator' } }, ctx());
  assert.equal(o2.status, 'REFUSED', o2.text); assert.match(o2.text, /target_drift/);
  assert.equal(w2.read().pressed, undefined);
  // ghost-os alone has no background press: it brings the app forward to click, and says so.
  const g = ghostEnv('m15d-ghost', CALC_BEHIND_CLAUDE());
  const gb = await ghostBackend();
  try {
    const o3 = await (await provider(gb)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator' } }, ctx());
    assert.equal(o3.status, 'OK', o3.text);
    assert.match(o3.text, /I brought Calculator forward to click: ghost-os cannot press a control in a background app/, o3.text);
    assert.deepEqual(g.calls().filter((c) => ACTING.has(c.tool)).map((c) => c.tool), ['ghost_focus', 'ghost_click'], 'ghost_click only once Calculator is verified in front');
  } finally { await gb.shutdown(); }
});

test('M15e typing into a background app still brings it forward first (keystrokes go to the front app) and says so; a declined activation types nothing', async () => {
  const w = world('m15e', CALC_BG());
  const { backend, exec } = await osaBackend(w);
  const o = await (await provider(backend)).execute({ toolId: 'mac.type_text', args: { text: 'milk', app: 'Notes' } }, ctx());
  assert.equal(o.status, 'OK', o.text);
  assert.match(o.text, /I brought Notes forward to type: keystrokes only go to the app in front/, o.text);
  assert.deepEqual(w.read().typed, ['milk']);
  const ops = exec.calls.filter((c: any) => c.cmd === 'osascript').map(opOf);
  assert.ok(ops.indexOf('focus-process') >= 0 && ops.indexOf('focus-process') < ops.indexOf('paste'), ops.join(','));
  assert.ok(!ops.includes('ax-press'), 'typing is never a background press');
  const st = CALC_BG(); st.focusIgnored = true;
  const w2 = world('m15e-declined', st);
  const { backend: b2 } = await osaBackend(w2);
  const o2 = await (await provider(b2)).execute({ toolId: 'mac.type_text', args: { text: 'milk', app: 'Notes' } }, ctx());
  assert.equal(o2.status, 'REFUSED', o2.text);
  assert.equal(w2.read().typed, undefined, 'nothing typed into Claude');
  // An app already in front is typed into without any note.
  const w3 = world('m15e-front', { ...CALC_BG(), front: { name: 'Notes', pid: 777, window: 'Notes' }, elements: [{ role: 'AXTextArea', title: 'Body', focused: true }], apps: { Claude: CLAUDE_ELEMENTS() } });
  const { backend: b3 } = await osaBackend(w3);
  const o3 = await (await provider(b3)).execute({ toolId: 'mac.type_text', args: { text: 'eggs', app: 'Notes' } }, ctx());
  assert.equal(o3.status, 'OK', o3.text); assert.doesNotMatch(o3.text, /brought/, o3.text);
});

test('M15f unapproved never acts: a background press without an approval runs no script at all', async () => {
  const w = world('m15f', CALC_BG());
  const { backend, exec } = await osaBackend(w);
  const p = await provider(backend);
  for (const args of [{ label: 'Seven', app: 'Calculator' }, { label: 'Seven', app: 'Calculator', expectApp: 'Calculator', expectPid: 85589 }]) {
    const o = await p.execute({ toolId: 'mac.click', args }, ctx(null));
    assert.equal(o.status, 'REFUSED', o.text); assert.match(o.text, /approval_required/);
  }
  assert.equal(exec.calls.length, 0, `exec calls: ${exec.calls.map(opOf).join(',')}`);
  assert.equal(w.read().pressed, undefined);
});

test('M15h (FAILING-FIRST, live 2026-10-07) a press the app performs but does not acknowledge (kAXErrorCannotComplete) is never reported as "did not run", never retried, never re-focused', async () => {
  // Live: Calculator's display went from ln(ln(79)) to ln(ln(79))×7 with Claude in front, and the press answered
  // AXError -25204; Solomon said "The press did not run" — a FAILED that invites a second press.
  const st = CALC_BG(); st.apps.Calculator[2].axError = -25204;
  const w = world('m15h', st);
  const { backend, exec } = await osaBackend(w);
  const o = await (await provider(backend)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator' }, expect: '57' }, ctx());
  assert.equal(o.status, 'OK', o.text);
  assert.doesNotMatch(o.text, /did not run/, o.text);
  assert.match(o.text, /^Sent a press to "Seven" in Calculator without bringing Calculator forward\. Calculator didn't acknowledge the press \(AX error -25204\)/, o.text);
  assert.equal(o.verified, true, `the re-read of Calculator's pid shows 57: ${o.text}`);
  assert.equal(o.data?.acknowledged, false);
  assert.equal(w.read().axPressCalls, 1, 'pressed once, never retried');
  assert.deepEqual(w.read().backgroundPresses, [{ app: 'Calculator', label: '7', front: 'Claude' }]);
  const ops = exec.calls.filter((c: any) => c.cmd === 'osascript').map(opOf);
  assert.ok(!ops.some((x: string) => FOCUSING_OPS.includes(x)), `no fallback re-focus after a sent press: ${ops.join(',')}`);
  // ...and when the app really did nothing, the re-read says so: not verified, "couldn't confirm it landed".
  const st2 = CALC_BG(); Object.assign(st2.apps.Calculator[2], { axError: -25204, axErrorNoop: true });
  const w2 = world('m15h-noop', st2);
  const { backend: b2, exec: e2 } = await osaBackend(w2);
  const o2 = await (await provider(b2)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator' } }, ctx());
  assert.equal(o2.status, 'OK', o2.text);
  assert.equal(o2.verified, false);
  assert.match(o2.text, /I couldn't confirm it landed/, o2.text);
  assert.equal(w2.read().axPressCalls, 1, 'never retried');
  assert.ok(!e2.calls.map(opOf).some((x: string) => FOCUSING_OPS.includes(x)), 'never re-focused to try again');
  // Errors that PROVE nothing happened stay refusals / fallbacks: the control went away (-25202) → drift, 0 presses.
  const st3 = CALC_BG(); st3.apps.Calculator[2].axError = -25202;
  const w3 = world('m15h-gone', st3);
  const { backend: b3 } = await osaBackend(w3);
  const o3 = await (await provider(b3)).execute({ toolId: 'mac.click', args: { label: 'Seven', app: 'Calculator' } }, ctx());
  assert.equal(o3.status, 'REFUSED', o3.text); assert.match(o3.text, /target_drift/);
  assert.equal(w3.read().pressed, undefined);
});

test('M15g the background scripts by construction: AXPress only (no mouse event, no activation, no shell), values only as argv', async () => {
  const { AX_PRESS_JS, AX_SNAPSHOT_JS, AX_LOCATE_JS, jxaArgs } = await import(src('runtime/control-surface/providers/mac/osascript-scripts.ts'));
  for (const [name, lines] of [['press', AX_PRESS_JS], ['snapshot', AX_SNAPSHOT_JS], ['locate', AX_LOCATE_JS]] as Array<[string, string[]]>) {
    const text = lines.join('\n');
    assert.doesNotThrow(() => new Function(text), `${name} is valid JavaScript`);
    assert.ok(!/CGEvent|mouse|click|activate|frontmost\s*=|setFrontmost|doShellScript|do shell script|NSTask|NSAppleScript|openApplication|launch/i.test(text), `${name} can only read (and press): ${text.match(/CGEvent|mouse|click|activate|frontmost\s*=|setFrontmost|doShellScript|do shell script|NSTask|NSAppleScript|openApplication|launch/i)?.[0]}`);
    assert.equal((text.match(/AXUIElementPerformAction\(/g) ?? []).length, name === 'press' ? 1 : 0, `${name}: performs ${name === 'press' ? 'exactly one' : 'no'} AX action`);
  }
  assert.match(AX_PRESS_JS.join('\n'), /AXUIElementPerformAction\(hit, 'AXPress'\)/);
  const args = jxaArgs(AX_PRESS_JS, [85589, 'Calculator', 3, 'AXButton', '7', 'Seven']);
  assert.deepEqual(args.slice(0, 2), ['-l', 'JavaScript']);
  assert.deepEqual(args.slice(args.indexOf('--') + 1), ['85589', 'Calculator', '3', 'AXButton', '7', 'Seven'], 'dynamic values travel as argv, never in the source');
});

test('No shell anywhere: every recorded argv is a whitelisted binary, no `do shell script`, spawn uses shell:false', () => {
  const allowed = new Set(['osascript', 'pbcopy', 'pbpaste', 'screencapture', 'tesseract', 'shortcuts', 'open']);
  const all = recorders.flatMap((r) => r.calls);
  assert.ok(all.length > 50, `the suite recorded ${all.length} OS calls`);
  for (const c of all) {
    assert.ok(allowed.has(c.cmd), `unexpected binary ${c.cmd}`);
    assert.ok(!c.args.some((a) => /do shell script|doShellScript/i.test(a)), `do shell script in ${JSON.stringify(c.args).slice(0, 200)}`);
  }
  const exec = readFileSync(src('runtime/control-surface/providers/mac/exec.ts'), 'utf8');
  assert.match(exec, /shell:\s*false/);
  const providerDir = src('runtime/control-surface/providers');
  const files: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d, { withFileTypes: true })) { const p = join(d, n.name); if (n.isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
  walk(providerDir);
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    assert.ok(!/shell:\s*true/.test(text), `${f} enables a shell`);
    assert.ok(!/do shell script/i.test(text.replace(/\/\/.*$/gm, '').replace(/No `do shell script`|never uses `do shell script`|no `do shell script`/gi, '')), `${f} contains do shell script`);
    assert.ok(!/doShellScript/.test(text.replace(/\/\/.*$/gm, '')), `${f} calls JXA doShellScript`);
    if (!f.endsWith('exec.ts')) assert.ok(!/from ['"]node:child_process['"]/.test(text), `${f} spawns directly instead of through MacExec`);
  }
});

async function main() {
  const { initDb } = await import(src('storage/db.ts'));
  const { createTenant } = await import(src('storage/tenants.ts'));
  initDb();
  try { createTenant('primary', 'Primary'); } catch { /* exists */ }
  const { setMacSettings } = await import(src('runtime/control-surface/providers/mac/settings-store.ts'));
  setMacSettings('primary', { macEnabled: true }, 'owner-1');
  let failed = 0;
  for (const c of cases) {
    try { await c.fn(); console.log(`PASS ${c.name}`); }
    catch (error) { failed += 1; console.log(`FAIL ${c.name}\n     ${error instanceof Error ? error.message.split('\n').slice(0, 3).join(' | ') : String(error)}`); }
  }
  console.log(`\n${cases.length - failed}/${cases.length} control-surface-mac cases passed`);
  process.exit(failed === 0 ? 0 : 1);
}
main();

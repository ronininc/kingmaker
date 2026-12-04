import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the ghost-os native-macOS control server is wired UNDER Solomon's existing device-action
// governance: perception runs live, a committing action HALTS at the evidence square and only fires
// after an explicit confirm, a prohibited act is refused, and the tool classifier fails closed.
// Everything runs against a FAKE ghost-os MCP server (real ghost-os tool names, no Swift binary, no
// TCC) so the governance is observable on any host. The live drive of a real Mac is a separate,
// documented, host-bound step. Tool names mirror ghost-os v2.2.1; the drag/window regression guards
// pin the fail-closed classifier fix that a real-binary probe uncovered.
async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const fake = join(here, 'fake-ghost-os.mjs');
  assert.ok(existsSync(fake), 'fake ghost-os server fixture is present');
  const runtime = mkdtempSync(join(tmpdir(), 'ghost-control-'));
  const logPath = join(runtime, 'ghost-calls.log');
  writeFileSync(logPath, '');
  process.env.SOLOMON_GHOST_FAKE_LOG = logPath;
  process.env.SOLOMON_GHOST_MCP_CMD = JSON.stringify([process.execPath, fake]);

  const root = resolve(here, '../..');
  const client = await import(join(root, 'server/src/runtime/ghost-control-mcp-client.ts'));
  const actuator = await import(join(root, 'server/src/runtime/ghost-control-actuator.ts'));

  const calls = (): Array<{ tool: string; args: Record<string, unknown> }> =>
    existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const countTool = (name: string) => calls().filter((c) => c.tool === name).length;

  // ── 1. Classifier fails closed and — REGRESSION GUARD — commits on drag/window ──
  // A real-binary probe caught ghost_drag and ghost_window being mis-read as safe because \b-regexes
  // broke on snake_case. A mutating verb must win over any read-word in the prose.
  assert.equal(client.classifyGhostTool('ghost_read', 'read text from the screen').role, 'READ');
  assert.equal(client.classifyGhostTool('ghost_click', 'click an element').role, 'COMMIT');
  assert.equal(client.classifyGhostTool('ghost_drag', 'Drag from one point to another. Find source element.').role, 'COMMIT', 'a drag MOVES things — committing, despite "find" in the prose');
  assert.equal(client.classifyGhostTool('ghost_window', 'minimize, maximize, close, move, open').role, 'COMMIT', 'window mgmt can close/move — committing, despite "open" in the prose');
  assert.equal(client.classifyGhostTool('ghost_focus', 'Bring an app to the front').role, 'READ', 'bringing an app to the front is reversible');
  assert.equal(client.classifyGhostTool('ghost_undocumented_verb', '').role, 'COMMIT', 'an unrecognised verb is COMMITTING (fail closed)');
  assert.equal(client.classifyGhostTool('ghost_enter_password', 'type a password').role, 'PROHIBITED');
  console.log('PASS classifier is fail-closed: drag/window commit, focus reads, unknown commits, password prohibited');

  // ── 2. Live probe: handshake + classified catalog through the real stdio session ──
  const probe = await client.probeGhostControl();
  assert.equal(probe.available, true); assert.equal(probe.live, true);
  assert.equal(probe.toolCount, 11);
  assert.equal(probe.readTools, 5, 'read/inspect/screenshot/focus/scroll are read-side');
  assert.equal(probe.committingTools, 5, 'click/type/drag/window/run commit; enter_password is prohibited, in neither');
  console.log('PASS live stdio handshake lists and classifies ghost-os tools');

  const action = actuator.buildGhostControlAction({
    app: 'Notes', elementId: 'btn-new', intent: 'create a new note',
    describe: 'click the New Note button', stepKind: 'click', verifyText: 'SENT_OK',
  });

  // ── 3. THE SAFETY PROOF: an unconfirmed run does perception only and NEVER clicks ──
  const pending = await actuator.runGhostControlAction(action);
  assert.equal(pending.ghostAvailable, true);
  assert.equal(pending.phase, 'AWAITING_CONFIRM', 'the committing step halts for the operator');
  assert.equal(pending.pendingStep, 2, 'the click is step index 2');
  assert.ok(pending.liveEvidence && pending.liveEvidence.path, 'a live screen was pinned for the evidence square');
  assert.ok(pending.diff, 'a before/after diff was built for the confirm checkpoint');
  assert.equal(countTool('ghost_click'), 0, 'NO click fired before the operator confirmed');
  assert.ok(countTool('ghost_read') >= 1 && countTool('ghost_screenshot') >= 1, 'benign perception did run');
  console.log('PASS a committing ghost action stops at the evidence square and clicks nothing before a yes');

  // ── 4. Confirmed run fires the click EXACTLY once and verifies the landing honestly ──
  const before = countTool('ghost_click');
  const done = await actuator.runGhostControlAction(action, { confirmed: true, confirmStepIndex: 2 });
  assert.equal(done.phase, 'COMPLETED');
  assert.equal(done.applied, true, 'the confirmed committing step applied');
  assert.match(done.appliedDetail ?? '', /verified: "SENT_OK"/, 'landing is verified against the live tree, not the tool exit code');
  assert.equal(countTool('ghost_click') - before, 1, 'the click fired exactly once under confirmation');
  // REGRESSION GUARD: real ghost-os addresses an element by {query, app}, not a bare {id} (a real-Mac
  // confirmed click failed with GHOST_TOOL_ERROR until this was fixed). Pin the arg shape.
  const clickCall = calls().find((c) => c.tool === 'ghost_click');
  assert.ok(clickCall && typeof clickCall.args.query === 'string' && typeof clickCall.args.app === 'string', 'ghost_click is addressed by {query, app} — the real ghost-os arg shape');
  console.log('PASS a confirmed ghost action clicks exactly once (by {query,app}) and reports a verified landing');

  // ── 5. A prohibited step is refused before any tool is reached ──
  const prohibited = {
    surface: 'mac_app', appTarget: 'Notes', intent: 'unlock a secure field',
    steps: [
      { kind: 'read', describe: 'inspect' },
      { kind: 'enter_password', describe: 'type the account password', target: 'pw-field', text: 'secret' },
    ],
  };
  const clicksBefore = countTool('ghost_click');
  const refused = await actuator.runGhostControlAction(prohibited as any);
  assert.equal(refused.phase, 'REFUSED', 'a prohibited step refuses the whole action');
  assert.equal(countTool('ghost_click'), clicksBefore, 'nothing was clicked on a refused action');
  assert.equal(countTool('ghost_enter_password'), 0, 'Solomon never called the prohibited tool');
  console.log('PASS a prohibited step (password entry) is refused and no tool is reached');

  // ── 6. Binary pin (SOLOMON_GHOST_SHA256): unpinned is reported; a mismatch never starts the server ──
  const { createHash } = await import('node:crypto');
  const { readFileSync: readBin } = await import('node:fs');
  assert.equal(client.checkGhostBinaryPin().state, 'unpinned', 'no pin configured is reported honestly as unpinned');
  assert.equal((await client.probeGhostControl()).pin, 'unpinned');
  process.env.SOLOMON_GHOST_SHA256 = 'f'.repeat(64);
  const callsBeforePin = calls().length;
  const mismatch = await client.probeGhostControl();
  assert.equal(mismatch.live, false);
  assert.equal(mismatch.error, 'binary_pin_mismatch');
  const pinnedOut = await actuator.runGhostControlAction(action, { confirmed: true, confirmStepIndex: 2 });
  assert.equal(pinnedOut.ghostAvailable, false, 'a pin mismatch leaves ghost-os unavailable');
  assert.match(String(pinnedOut.reason), /binary_pin_mismatch/);
  assert.equal(calls().length, callsBeforePin, 'the mismatched binary was never started: zero tool calls');
  process.env.SOLOMON_GHOST_SHA256 = createHash('sha256').update(readBin(process.execPath)).digest('hex');
  const pinned = await client.probeGhostControl();
  assert.equal(pinned.pin, 'pinned'); assert.equal(pinned.live, true);
  delete process.env.SOLOMON_GHOST_SHA256;
  console.log('PASS SOLOMON_GHOST_SHA256: unpinned is reported, a mismatch never starts ghost-os, a match is pinned');

  // ── 7. Server notifications are kept (and debug-logged), never silently dropped ──
  const appFake = join(root, 'tests/control-surface-mac/fake-ghost-app.mjs');
  const session = new client.GhostControlSession({ command: process.execPath, args: [appFake] });
  try {
    assert.equal(await session.start(), true);
    await session.listTools();
    assert.ok(session.recentNotifications().some((n: { method: string }) => n.method === 'notifications/message'), 'the server notification was recorded');
  } finally { await session.close(); }
  console.log('PASS server-initiated notifications are recorded (debug-logged with SOLOMON_GHOST_DEBUG=1), not dropped');

  console.log('\nALL PASS — ghost-os native Mac control is governed by propose->confirm->commit with fail-closed defaults');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

#!/usr/bin/env tsx
// Proves the last wiring hop: attachDeviceCommsPreview enriches a projected operator plan with the
// before/after preview for a Mac MESSAGE, fails closed on ambiguity/not-found, leaves non-device plans
// untouched, and gates DRIVING the real device (default forecast-only; on → live before-screen). Pure +
// deterministic — injected contact sources + a mock ExecRunner, no real Contacts/Messages.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR ||= mkdtempSync(join(tmpdir(), 'dcob-'));

import { attachDeviceCommsPreview } from '../../server/src/runtime/device-comms-operator-bridge.js';
import { collectingDeviceAuditSink } from '../../server/src/runtime/device-action-ledger.js';
import type { ContactSource, ContactCandidate } from '../../server/src/runtime/contact-resolver.js';
import type { ExecRunner, ExecResult } from '../../server/src/runtime/mac-device-actuator.js';
import type { OperatorPlanView } from '../../contracts/types.js';

const hx = (s: string) => Buffer.from(s, 'utf8').toString('hex');
const staticSource = (candidates: ContactCandidate[]): ContactSource => ({ name: 'test', lookup: async () => candidates });
const sarah = (handle = '+15551230000'): ContactCandidate => ({ contactName: 'Sarah Chen', source: 'test', handles: [{ kind: 'phone', value: handle, raw: handle, label: 'mobile', serviceHint: 'unknown' }] });

// A base MESSAGE plan as the operator brain would project it (pre-enrichment).
const messagePlan = (over: Partial<OperatorPlanView> = {}): OperatorPlanView => ({
  claim: 'Message intent', status: 'PLAN_READY', action: 'MESSAGE', targetSystem: 'messages_sms',
  steps: [{ kind: 'DRAFT', target: 'messages_sms', description: 'send a text', sideEffecting: true, needs: [] }],
  needsConfirmation: true, blocked: false, unknowns: [], confidence: 'MEDIUM', evidence: [], ...over,
});

// A mock actuator runner for the drive-on path (verifies the send against a resolved-handle chat.db row).
function actuatorMock(handle: string, message: string) {
  let lastDraft = ''; let sent = false;
  const runner: ExecRunner = {
    async run(file, args): Promise<ExecResult> {
      const j = args.join(' ');
      if (file === 'sqlite3' && j.includes('MAX(ROWID)')) return { code: 0, stdout: '5', stderr: '' };
      if (file === 'sqlite3' && args.includes('-json')) return { code: 0, stdout: JSON.stringify(sent ? [{ ROWID: 6, is_from_me: 1, is_sent: 1, error: 0, service: 'iMessage', body: hx(message), textcol: '', date_delivered: 0, handle }] : []), stderr: '' };
      if (file === 'sqlite3') return { code: 0, stdout: '', stderr: '' };
      if (file === 'osascript' && j.includes('key code 36')) { sent = true; return { code: 0, stdout: '', stderr: '' }; }
      if (file === 'osascript' && j.includes('set the clipboard to theText')) { const i = args.indexOf('--'); lastDraft = i >= 0 ? args[i + 1] : ''; return { code: 0, stdout: '', stderr: '' }; }
      if (file === 'osascript' && j.includes('get value of')) return { code: 0, stdout: `${lastDraft}\n`, stderr: '' };
      if (file === 'screencapture') { try { writeFileSync(args[args.length - 1], ''); } catch { /* ignore */ } return { code: 0, stdout: '', stderr: '' }; }
      return { code: 0, stdout: '', stderr: '' };
    },
  };
  return runner;
}

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };

async function main() {
  // 1) FORECAST PREVIEW (default, device-drive OFF) — a resolvable Mac MESSAGE gets the before/after.
  {
    const out = await attachDeviceCommsPreview(messagePlan(), 'text Sarah: your order ships today', { sources: [staticSource([sarah()])], driveDevice: false });
    assert.ok(out.beforeAfter, 'a resolvable Mac MESSAGE must carry the before/after preview');
    assert.equal(out.beforeAfter!.after.predicted, true);
    assert.equal(out.beforeAfter!.after.changes[0].after, 'your order ships today');
    assert.equal(out.beforeAfter!.before.screenshotUrl, null, 'forecast-only: no live screen without device drive');
    assert.equal(out.beforeAfter!.reversible, false);
    assert.equal(out.needsConfirmation, true);
    assert.equal(out.blocked, false);
    assert.match(out.claim, /Sarah Chen/);
    // forecast-only preview has NO live evidence, so it must NOT carry a send binding — a BeforeAfterDiff
    // would otherwise treat the binding alone as confirmable and could fire the send with no live screen shown.
    assert.equal(out.deviceSend, undefined, 'forecast-only (no live screen) must NOT expose a send binding');
    ok('DCOB-01 Mac MESSAGE → before/after attached, NO deviceSend binding (forecast-only, device drive off)');
  }

  // 2) AMBIGUOUS recipient → blocked plan asking the operator to pick; no beforeAfter.
  {
    const out = await attachDeviceCommsPreview(messagePlan(), 'text Sarah: hi', { sources: [staticSource([
      { contactName: 'Sarah Chen', source: 't', handles: [{ kind: 'phone', value: '+15551110000', raw: '+15551110000', label: 'mobile', serviceHint: 'unknown' }] },
      { contactName: 'Sarah Miller', source: 't', handles: [{ kind: 'phone', value: '+15552220000', raw: '+15552220000', label: 'mobile', serviceHint: 'unknown' }] },
    ])], driveDevice: false });
    assert.equal(out.blocked, true);
    assert.equal(out.status, 'BLOCKED_NEEDS_INPUT');
    assert.equal(out.beforeAfter, undefined);
    assert.ok(out.unknowns.some((u) => /Sarah/.test(u)));
    ok('DCOB-02 ambiguous recipient → blocked plan, no before/after (fail-closed)');
  }

  // 3) NOT FOUND recipient → blocked plan.
  {
    const out = await attachDeviceCommsPreview(messagePlan(), 'text Nobody: hi', { sources: [staticSource([sarah()])], driveDevice: false });
    assert.equal(out.blocked, true);
    assert.equal(out.beforeAfter, undefined);
    ok('DCOB-03 unknown recipient → blocked plan');
  }

  // 4) NON-MESSAGE plan is untouched.
  {
    const base = messagePlan({ action: 'BUILD', targetSystem: 'website' });
    const out = await attachDeviceCommsPreview(base, 'build me a website', { sources: [staticSource([sarah()])] });
    assert.equal(out, base, 'a non-MESSAGE plan passes through unchanged');
    ok('DCOB-04 non-MESSAGE action → passed through untouched');
  }

  // 5) MESSAGE bound to a NON-Mac surface (email) is left for the browser lane.
  {
    const base = messagePlan({ targetSystem: 'gmail' });
    const out = await attachDeviceCommsPreview(base, 'email sarah@x.com: hi', { sources: [staticSource([sarah()])] });
    assert.equal(out, base, 'a gmail MESSAGE is not the Mac lane');
    assert.equal(out.beforeAfter, undefined);
    ok('DCOB-05 MESSAGE to a non-Mac surface (gmail) → untouched');
  }

  // 6) DEVICE-DRIVE ON (with an audit sink) — runs the real actuator lane to a live before-screen (mock
  //    runner, no real device), records each benign step to the tamper-evident sink, and — only now that a
  //    live screen was pinned — exposes the deviceSend binding.
  {
    const msg = 'your order ships today';
    const { sink, entries } = collectingDeviceAuditSink();
    const out = await attachDeviceCommsPreview(messagePlan(), `text Sarah: ${msg}`, {
      sources: [staticSource([sarah()])], runner: actuatorMock('+15551230000', msg), driveDevice: true, audit: sink,
    });
    assert.ok(out.beforeAfter, 'drive-on still yields a before/after');
    assert.ok(out.beforeAfter!.before.screenshotUrl && out.beforeAfter!.before.screenshotUrl.startsWith('/evidence-screenshots/'), 'drive-on pins a real live before-screen');
    assert.equal(out.beforeAfter!.after.changes[0].after, msg);
    assert.ok(entries().length > 0, 'each driven step is recorded to the tamper-evident audit sink');
    assert.ok(out.deviceSend && out.deviceSend.handle === '+15551230000' && out.deviceSend.message === msg, 'a live-pinned drive DOES expose the send binding');
    ok('DCOB-06 device-drive ON (audited) → live before-screen pinned + deviceSend exposed (still no send)');
  }

  // 6b) DRIVE requested but NO audit sink and no tenant/user → fail-closed to forecast-only: the real device
  //     is never driven unaudited, so there is no live screen and thus no send binding.
  {
    const out = await attachDeviceCommsPreview(messagePlan(), 'text Sarah: hi there', {
      sources: [staticSource([sarah()])], runner: actuatorMock('+15551230000', 'hi there'), driveDevice: true,
    });
    assert.equal(out.beforeAfter!.before.screenshotUrl, null, 'no audit sink → no live drive → no pinned screen');
    assert.equal(out.deviceSend, undefined, 'un-auditable drive stays forecast-only → no send binding');
    ok('DCOB-06b drive requested without an audit sink → forecast-only (never driven unaudited)');
  }

  // 7) FAIL-CLOSED — a throwing source never breaks the turn; the plan returns unchanged.
  {
    const base = messagePlan();
    const boom: ContactSource = { name: 'boom', lookup: async () => { throw new Error('nope'); } };
    // resolver swallows a source throw → not_found → blocked (still no crash); assert it returned a plan.
    const out = await attachDeviceCommsPreview(base, 'text Sarah: hi', { sources: [boom], driveDevice: false });
    assert.ok(out && typeof out.status === 'string', 'a failing source yields a valid plan, never a throw');
    assert.equal(out.beforeAfter, undefined);
    ok('DCOB-07 failing source → valid (blocked) plan, turn never breaks');
  }

  console.log(`DEVICE COMMS OPERATOR BRIDGE: ${passed}/8 PASSED`);
  if (passed !== 8) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });

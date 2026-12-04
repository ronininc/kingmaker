#!/usr/bin/env tsx
// Proves the confirmed-send execute path — the one irreversible tail. Every fail-closed gate REFUSES with
// zero device touch (no confirmation · release switch off · no approver), a non-resolved plan is BLOCKED,
// and only with ALL gates open does an atomic navigate→draft→send run, verify against chat.db, and land —
// with every step on the tamper-evident ledger. Deterministic: injected sources + a mock ExecRunner.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR ||= mkdtempSync(join(tmpdir(), 'dcs-'));

import { executeDeviceCommsSend } from '../../server/src/runtime/device-comms-send.js';
import type { ContactSource, ContactCandidate } from '../../server/src/runtime/contact-resolver.js';
import type { ExecRunner, ExecResult } from '../../server/src/runtime/mac-device-actuator.js';
import { getLedgerForTenant, verifyTenantChain } from '../../server/src/storage/ledger.js';
import { initDb } from '../../server/src/storage/db.js';

initDb();

const hx = (s: string) => Buffer.from(s, 'utf8').toString('hex');
const sarahSource = (handle = '+15551230000'): ContactSource => ({ name: 't', lookup: async (): Promise<ContactCandidate[]> => [{ contactName: 'Sarah Chen', source: 't', handles: [{ kind: 'phone', value: handle, raw: handle, label: 'mobile', serviceHint: 'unknown' }] }] });

// A mock actuator runner that records EVERY call, so a refused send can be proven to have touched nothing.
function tracker(handle: string, message: string) {
  const calls: string[] = [];
  let lastDraft = ''; let sent = false;
  const runner: ExecRunner = {
    async run(file, args): Promise<ExecResult> {
      const j = args.join(' ');
      calls.push(`${file}:${j}`);
      if (file === 'sqlite3' && j.includes('MAX(ROWID)')) return { code: 0, stdout: '5', stderr: '' };
      if (file === 'sqlite3' && args.includes('-json')) return { code: 0, stdout: JSON.stringify(sent ? [{ ROWID: 6, is_from_me: 1, is_sent: 1, error: 0, service: 'iMessage', body: hx(message), textcol: '', date_delivered: 0, handle }] : []), stderr: '' };
      if (file === 'sqlite3') return { code: 0, stdout: '', stderr: '' };
      if (file === 'osascript' && j.includes('key code 36')) { sent = true; return { code: 0, stdout: '', stderr: '' }; }
      if (file === 'osascript' && j.includes('set the clipboard to theText')) { const i = args.indexOf('--'); lastDraft = i >= 0 ? args[i + 1] : ''; return { code: 0, stdout: '', stderr: '' }; }
      if (file === 'osascript' && j.includes('get value of')) return { code: 0, stdout: `${lastDraft}\n`, stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
  };
  return { runner, calls };
}

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };
const base = { intent: 'text Sarah: your order ships today', approverId: 'operator-1', tenantId: 'send-tenant' };

async function main() {
  // 1) GATE 1 — no explicit confirmation → refused, nothing touched.
  {
    const { runner, calls } = tracker('+15551230000', 'your order ships today');
    process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
    const r = await executeDeviceCommsSend({ ...base, confirmed: false, sources: [sarahSource()], runner });
    assert.equal(r.status, 'refused');
    assert.equal(r.landed, false);
    assert.equal(calls.length, 0, 'a refused send must not touch the device');
    ok('DCS-01 no confirmation → refused, zero device calls');
  }

  // 2) GATE 2 — release switch OFF → refused even with confirmation, nothing touched.
  {
    const { runner, calls } = tracker('+15551230000', 'your order ships today');
    process.env.SOLOMON_DEVICE_SEND_ENABLED = 'false';
    const r = await executeDeviceCommsSend({ ...base, confirmed: true, sources: [sarahSource()], runner });
    assert.equal(r.status, 'refused');
    assert.match(r.detail, /SOLOMON_DEVICE_SEND_ENABLED|smoke-test/);
    assert.equal(calls.length, 0, 'the release gate must block before any device touch');
    ok('DCS-02 release switch off → refused (the hard release gate), zero device calls');
  }

  // 3) GATE 3 — no approver identity → refused.
  {
    process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
    const r = await executeDeviceCommsSend({ ...base, approverId: '  ', confirmed: true, sources: [sarahSource()], runner: tracker('+15551230000', 'x').runner });
    assert.equal(r.status, 'refused');
    assert.match(r.detail, /approver/i);
    ok('DCS-03 no authenticated approver → refused');
  }

  // 4) BLOCKED — all gates open but the recipient can't be resolved → blocked, no send.
  {
    const { runner, calls } = tracker('+15551230000', 'x');
    process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
    const r = await executeDeviceCommsSend({ ...base, intent: 'text Nobody: hi', confirmed: true, sources: [sarahSource()], runner });
    assert.equal(r.status, 'blocked');
    assert.ok(!calls.some((c) => c.includes('key code 36')), 'an unresolved plan never presses send');
    ok('DCS-04 unresolved recipient → blocked, never sends');
  }

  // 5) ALL GATES OPEN — atomic navigate→draft→send, verified against the resolved handle, and audited.
  {
    const msg = 'your order ships today';
    const { runner, calls } = tracker('+15551230000', msg);
    process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
    const tenant = `send-ok-${Date.now()}`;
    const r = await executeDeviceCommsSend({ intent: `text Sarah: ${msg}`, approverId: 'operator-1', tenantId: tenant, confirmed: true, sources: [sarahSource()], runner, expectedHandle: '+15551230000', expectedMessage: msg });
    assert.equal(r.status, 'sent', r.detail);
    assert.equal(r.landed, true);
    assert.equal(r.resolvedHandle, '+15551230000');
    // the full atomic sequence ran on one actuator: draft staged, then send pressed exactly once.
    assert.ok(calls.some((c) => c.includes('set the clipboard to theText')), 'the draft was staged');
    assert.equal(calls.filter((c) => c.includes('key code 36')).length, 1, 'send pressed exactly once');
    // every step is on the tamper-evident ledger, and the chain verifies.
    const actions = getLedgerForTenant(tenant, 50).filter((x) => x.recordType === 'ACTION');
    assert.ok(actions.length >= 3, 'navigate + draft + send are all on the ledger');
    assert.equal(verifyTenantChain(tenant).valid, true, 'the send audit chain verifies intact');
    ok('DCS-05 all gates open → atomic verified send, pressed once, fully audited (chain intact)');
  }

  // 6) NOT LANDED — send pressed but chat.db never confirms → not_landed, never a false success.
  {
    process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
    // a runner whose poll never returns a matching row.
    const runner: ExecRunner = {
      async run(file, args): Promise<ExecResult> {
        const j = args.join(' ');
        if (file === 'sqlite3' && j.includes('MAX(ROWID)')) return { code: 0, stdout: '5', stderr: '' };
        if (file === 'sqlite3' && args.includes('-json')) return { code: 0, stdout: '[]', stderr: '' };
        // the PRE-read (occupied-draft guard) sees an EMPTY compose field; the post-paste readback shows the draft.
        if (file === 'osascript' && j.includes('preread active compose field')) return { code: 0, stdout: '\n', stderr: '' };
        if (file === 'osascript' && j.includes('get value of')) { const anySrc = 'your order ships today'; return { code: 0, stdout: `${anySrc}\n`, stderr: '' }; }
        return { code: 0, stdout: '', stderr: '' };
      },
    };
    const r = await executeDeviceCommsSend({ intent: 'text Sarah: your order ships today', approverId: 'operator-1', tenantId: `send-unv-${Date.now()}`, confirmed: true, sources: [sarahSource()], runner, expectedHandle: '+15551230000', expectedMessage: 'your order ships today' });
    assert.equal(r.status, 'not_landed');
    assert.equal(r.landed, false);
    assert.match(r.detail, /UNVERIFIED|not land|FAILED/i);
    ok('DCS-06 send issued but unverified → not_landed (never a false success)');
  }

  // 7) WRONG-PERSON GUARD — the confirm echoes the previewed handle; if re-resolution drifts → blocked.
  {
    process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
    const { runner, calls } = tracker('+15551230000', 'your order ships today');
    const r = await executeDeviceCommsSend({ ...base, confirmed: true, sources: [sarahSource('+15551230000')], runner, expectedHandle: '+19998887777', expectedMessage: 'your order ships today' });
    assert.equal(r.status, 'blocked', 'a resolved handle that differs from what the operator approved must not send');
    assert.ok(!calls.some((c) => c.includes('key code 36')), 'a drifted recipient never presses send');
    // and when the echoed handle matches, it sends.
    const okRun = tracker('+15551230000', 'your order ships today');
    const r2 = await executeDeviceCommsSend({ intent: 'text Sarah: your order ships today', approverId: 'operator-1', tenantId: `send-bind-${Date.now()}`, confirmed: true, sources: [sarahSource('+15551230000')], runner: okRun.runner, expectedHandle: '+1 (555) 123-0000', expectedMessage: 'your order ships today' });
    assert.equal(r2.status, 'sent', r2.detail);
    ok('DCS-07 confirmation binding: drifted handle → blocked; matching handle → sent (wrong-person guard)');
  }

  // 8) IDEMPOTENCY — a duplicate send for the same (tenant, approver, handle, message) is refused.
  {
    process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
    const tenant = `send-idem-${Date.now()}`;
    const send = () => executeDeviceCommsSend({ intent: 'text Sarah: your order ships today', approverId: 'operator-1', tenantId: tenant, confirmed: true, sources: [sarahSource('+15551230000')], runner: tracker('+15551230000', 'your order ships today').runner, expectedHandle: '+15551230000', expectedMessage: 'your order ships today' });
    const first = await send();
    const { runner: r2, calls: c2 } = tracker('+15551230000', 'your order ships today');
    const second = await executeDeviceCommsSend({ intent: 'text Sarah: your order ships today', approverId: 'operator-1', tenantId: tenant, confirmed: true, sources: [sarahSource('+15551230000')], runner: r2, expectedHandle: '+15551230000', expectedMessage: 'your order ships today' });
    assert.equal(first.status, 'sent', first.detail);
    assert.equal(second.status, 'refused', 'a duplicate send within the window is refused');
    assert.match(second.detail, /duplicate|idempotency/i);
    assert.ok(!c2.some((c) => c.includes('key code 36')), 'the duplicate never presses send again');
    ok('DCS-08 idempotency: a duplicate send is refused, never double-sends');
  }

  // 9) UNBOUND SEND GUARD — a confirmed send with no preview binding (expectedHandle + expectedMessage)
  //    is refused before any device touch: confirmed:true alone can't send an unbound, freshly-resolved plan.
  {
    process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
    const { runner, calls } = tracker('+15551230000', 'your order ships today');
    const noBinding = await executeDeviceCommsSend({ ...base, confirmed: true, sources: [sarahSource()], runner });
    assert.equal(noBinding.status, 'blocked', 'a send with no preview binding must be refused');
    assert.match(noBinding.detail, /bound to the approved preview|unbound/i);
    const handleOnly = await executeDeviceCommsSend({ ...base, confirmed: true, sources: [sarahSource()], runner, expectedHandle: '+15551230000' });
    assert.equal(handleOnly.status, 'blocked', 'a send with a handle but no approved message must be refused');
    assert.equal(calls.filter((c) => c.includes('key code 36')).length, 0, 'an unbound send never presses send');
    ok('DCS-09 unbound send (no preview binding) → blocked, never sends');
  }

  delete process.env.SOLOMON_DEVICE_SEND_ENABLED;
  console.log(`DEVICE COMMS SEND: ${passed}/9 PASSED`);
  if (passed !== 9) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });

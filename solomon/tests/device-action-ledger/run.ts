#!/usr/bin/env tsx
// Proves increment 10 — the per-step tamper-evident audit. The executor emits one entry per step
// transition into an injected sink; the in-memory sink asserts the full trail (benign steps → the confirm
// halt with pinned evidence → the committed send with its landed result), plus REFUSED/FAILED. The pure
// mapper shape is checked, and — the point of a tamper-evident ledger — the production sink hash-chains
// real device steps into the governed store, verifyTenantChain confirms it, and a forged record is caught.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR ||= mkdtempSync(join(tmpdir(), 'dal-'));

import {
  collectingDeviceAuditSink, deviceActionLedgerSink, buildDeviceAuditLedgerParams,
  type DeviceActionAuditEntry,
} from '../../server/src/runtime/device-action-ledger.js';
import { executeDeviceAction, type DeviceActuator, type DeviceActuatorScreenshot } from '../../server/src/runtime/device-action-executor.js';
import type { DeviceAction } from '../../server/src/runtime/device-action-governance.js';
import { getLedgerForTenant, verifyTenantChain } from '../../server/src/storage/ledger.js';
import { getDb, initDb } from '../../server/src/storage/db.js';

initDb(); // the governed ledger requires an explicit DB bootstrap

const shot: DeviceActuatorScreenshot = { path: '/x.png', previewUrl: '/evidence-screenshots/x.png' };
class Mock implements DeviceActuator {
  async navigate(): Promise<void> {}
  async read(): Promise<string> { return 'thread'; }
  async typeDraft(): Promise<void> {}
  async screenshot(): Promise<DeviceActuatorScreenshot> { return shot; }
  async commit(): Promise<{ landed: boolean; detail: string }> { return { landed: true, detail: 'verified' }; }
}
const sendAction = (msg: string): DeviceAction => ({ surface: 'mac_app', appTarget: 'Messages', intent: 'text', steps: [
  { kind: 'navigate', describe: 'open Messages to Sarah', target: 'Messages' },
  { kind: 'type_draft', describe: `type: "${msg}"`, target: 'message-field', text: msg },
  { kind: 'send', describe: 'send the iMessage to Sarah', target: 'send-button', verifyText: msg },
] });

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };

async function main() {
  // 1) THE TRAIL — benign steps executed, the confirm halt (with pinned evidence), then the committed send.
  {
    const { sink, entries } = collectingDeviceAuditSink();
    const action = sendAction('your order ships today');
    await executeDeviceAction(action, new Mock(), { audit: sink });          // → navigate, type_draft, halt at send
    await executeDeviceAction(action, new Mock(), { resumeFrom: 2, confirmed: true, audit: sink }); // → committed send
    const phases = entries().map((e) => `${e.phase}:${e.kind}`);
    assert.deepEqual(phases, ['STEP_EXECUTED:navigate', 'STEP_EXECUTED:type_draft', 'AWAITING_CONFIRM:send', 'COMMITTED:send'], JSON.stringify(phases));
    const halt = entries().find((e) => e.phase === 'AWAITING_CONFIRM')!;
    assert.equal(halt.evidenceUrl, shot.previewUrl, 'the confirm entry records the pinned live evidence');
    assert.match(halt.changeSummary ?? '', /Sarah/);
    const committed = entries().find((e) => e.phase === 'COMMITTED')!;
    assert.equal(committed.confirmed, true);
    assert.equal(committed.landed, true);
    assert.match(committed.detail, /verified/);
    ok('DAL-01 per-step trail: benign → AWAITING_CONFIRM(evidence) → COMMITTED(landed) recorded in order');
  }

  // 2) REFUSED — a prohibited step is recorded as a refusal Solomon did NOT perform.
  {
    const { sink, entries } = collectingDeviceAuditSink();
    const action: DeviceAction = { surface: 'web_app', appTarget: 'x', intent: 'login', steps: [
      { kind: 'navigate', describe: 'open', target: 'x' },
      { kind: 'enter_password', describe: 'type the password' },
    ] };
    const s = await executeDeviceAction(action, new Mock(), { audit: sink });
    assert.equal(s.phase, 'REFUSED');
    // A prohibited step refuses the WHOLE plan up front, so the record is a plan-level REFUSED whose detail
    // names the action Solomon would not perform.
    assert.ok(entries().some((e) => e.phase === 'REFUSED' && /password/i.test(e.detail)), 'the refusal (and why) is on the record');
    ok('DAL-02 a prohibited step is audited as REFUSED (proves what Solomon did NOT do)');
  }

  // 3) FAILED — a commit that does not land is recorded as a failure, not a success.
  {
    const { sink, entries } = collectingDeviceAuditSink();
    class NoLand extends Mock { async commit() { return { landed: false, detail: 'UNVERIFIED' }; } }
    await executeDeviceAction(sendAction('hi'), new NoLand(), { resumeFrom: 2, confirmed: true, audit: sink });
    const failed = entries().find((e) => e.phase === 'FAILED');
    assert.ok(failed && failed.landed === false, 'an unlanded commit is FAILED with landed:false');
    ok('DAL-03 an unverified commit is audited as FAILED (never a false success)');
  }

  // 4) The pure mapper produces well-formed ledger params (recordType ACTION, what vs outcome split).
  {
    const entry: DeviceActionAuditEntry = { phase: 'COMMITTED', surface: 'mac_app', appTarget: 'Messages', intent: 'text', stepIndex: 2, kind: 'send', risk: 'COMMITTING', describe: 'send', confirmed: true, landed: true, detail: 'verified', evidenceUrl: null, changeSummary: null };
    const p = buildDeviceAuditLedgerParams(entry, 'tenant-a', 'operator');
    assert.equal(p.recordType, 'ACTION');
    assert.equal(p.tenantId, 'tenant-a');
    assert.equal((p.requestPayload as { stepKind: string }).stepKind, 'send');
    assert.equal((p.responsePayload as { landed: boolean }).landed, true);
    ok('DAL-04 buildDeviceAuditLedgerParams → ACTION record (what vs outcome)');
  }

  // 5) REAL HASH-CHAIN — production sink writes device steps into the governed ledger; the chain verifies,
  //    and a forged record is detected.
  {
    // Unique throwaway tenant per run — the tamper only ever touches this run's own records (the DB tests
    // share the gitignored dev DB by convention; the DB path resolves at import, before the test body runs).
    const tenant = `device-audit-${Date.now()}`;
    await executeDeviceAction(sendAction('ship it'), new Mock(), { resumeFrom: 2, confirmed: true, audit: deviceActionLedgerSink(tenant, 'operator') });
    const rows = getLedgerForTenant(tenant, 50).filter((r) => r.recordType === 'ACTION');
    assert.ok(rows.length >= 1, 'the committed send is on the governed ledger');
    assert.equal(verifyTenantChain(tenant).valid, true, 'the device-action chain verifies intact');
    // Forge: mutate a record's canonical payload without re-hashing → the chain must catch it.
    getDb().prepare('UPDATE ledger SET canonicalPayload = ? WHERE id = ?').run('{"tampered":true}', rows[0].id);
    const after = verifyTenantChain(tenant);
    assert.equal(after.valid, false, 'a forged device-action record breaks chain verification');
    assert.ok(after.brokenAt.includes(rows[0].id));
    ok('DAL-05 production sink hash-chains device steps; forged record is detected (tamper-evident)');
  }

  console.log(`DEVICE ACTION LEDGER: ${passed}/5 PASSED`);
  if (passed !== 5) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });

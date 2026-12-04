#!/usr/bin/env tsx
// Proves increment 7 — the orchestrator that chains intent → plan → resolve → actuator → gated send. The
// headline test drives the WHOLE lane end to end with mocks: "text Sarah: your order ships today" resolves
// Sarah → a handle, builds the recipient-bound actuator, halts the gated executor at the send with a pinned
// screen, and on confirm verifies the send against a chat.db row keyed on the RESOLVED handle. Plus every
// fail-closed branch (unrecognised / unsupported surface / not_found / ambiguous / passthrough).
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR ||= mkdtempSync(join(tmpdir(), 'dco-'));

import { planCommsTurn, type CommsTurnDeps } from '../../server/src/runtime/device-comms-orchestrator.js';
import { executeDeviceAction } from '../../server/src/runtime/device-action-executor.js';
import type { ContactSource, ContactCandidate, ContactHandle } from '../../server/src/runtime/contact-resolver.js';
import type { ExecRunner, ExecResult } from '../../server/src/runtime/mac-device-actuator.js';

const hx = (s: string) => Buffer.from(s, 'utf8').toString('hex');
const handle = (kind: 'phone' | 'email', value: string, label: string | null = null): ContactHandle => ({ kind, value, raw: value, label, serviceHint: kind === 'email' ? 'imessage' : 'unknown' });
const staticSource = (candidates: ContactCandidate[]): ContactSource => ({ name: 'test', lookup: async () => candidates });

// A mock ExecRunner for the constructed actuator: verifies the send against a chat.db row whose handle +
// body it is told to expect, so we can assert the RESOLVED handle actually flows into the send/verify.
function actuatorMock(expectHandle: string, expectMessage: string) {
  const calls: { file: string; args: string[] }[] = [];
  let lastDraft = ''; let sent = false;
  const runner: ExecRunner = {
    async run(file, args): Promise<ExecResult> {
      calls.push({ file, args: [...args] });
      const j = args.join(' ');
      if (file === 'sqlite3' && j.includes('MAX(ROWID)')) return { code: 0, stdout: '5', stderr: '' };
      if (file === 'sqlite3' && args.includes('-json')) {
        const rows = sent ? [{ ROWID: 6, is_from_me: 1, is_sent: 1, error: 0, service: 'iMessage', body: hx(expectMessage), textcol: '', date_delivered: 0, handle: expectHandle }] : [];
        return { code: 0, stdout: JSON.stringify(rows), stderr: '' };
      }
      if (file === 'sqlite3') return { code: 0, stdout: '', stderr: '' };
      if (file === 'osascript' && j.includes('key code 36')) { sent = true; return { code: 0, stdout: '', stderr: '' }; }
      if (file === 'osascript' && j.includes('set the clipboard to theText')) { const i = args.indexOf('--'); lastDraft = i >= 0 ? args[i + 1] : ''; return { code: 0, stdout: '', stderr: '' }; }
      if (file === 'osascript' && j.includes('get value of')) return { code: 0, stdout: `${lastDraft}\n`, stderr: '' };
      if (file === 'screencapture') { try { writeFileSync(args[args.length - 1], ''); } catch { /* ignore */ } return { code: 0, stdout: '', stderr: '' }; }
      return { code: 0, stdout: '', stderr: '' };
    },
  };
  return { runner, calls };
}

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };

async function main() {
  // 1) FULL CHAIN — intent → resolve "Sarah" → build actuator → gated send verified against the resolved handle.
  {
    const RESOLVED = '+15551230000';
    const MSG = 'your order ships today';
    const { runner, calls } = actuatorMock(RESOLVED, MSG);
    const deps: CommsTurnDeps = { sources: [staticSource([{ contactName: 'Sarah Chen', source: 't', handles: [handle('phone', RESOLVED, 'mobile')] }])], runner };
    const turn = await planCommsTurn(`text Sarah: ${MSG}`, deps);
    assert.equal(turn.status, 'ready_to_confirm', turn.reason);
    assert.equal(turn.handle, RESOLVED);
    assert.equal(turn.contactName, 'Sarah Chen');
    assert.equal(turn.service, 'imessage');
    assert.equal(turn.plan!.verdict, 'REQUIRES_CONFIRM');
    // drive the gated executor with the orchestrator's own action + actuator.
    const s1 = await executeDeviceAction(turn.action!, turn.actuator!);
    assert.equal(s1.phase, 'AWAITING_CONFIRM', s1.reason);
    assert.ok(s1.liveEvidence?.previewUrl.startsWith('/evidence-screenshots/'), 'a live screen is pinned at the confirm checkpoint');
    const s2 = await executeDeviceAction(turn.action!, turn.actuator!, { resumeFrom: s1.pendingStep, confirmed: true });
    assert.equal(s2.phase, 'COMPLETED', s2.reason);
    assert.equal(s2.applied, true, s2.reason);
    // the drafted body carried the message, and the verify matched the RESOLVED handle.
    assert.ok(calls.some((c) => c.args.includes('--') && c.args.at(-1) === MSG), 'the parsed message was drafted');
    ok('DCO-01 full chain: "text Sarah: …" → resolve → gated send, verified against the resolved handle');
  }

  // 2) PASSTHROUGH — an explicit number needs no contacts; SMS intent picks the SMS service.
  {
    const { runner } = actuatorMock('+15559998888', 'hi');
    let looked = false;
    const src: ContactSource = { name: 't', lookup: async () => { looked = true; return []; } };
    const turn = await planCommsTurn('sms +1 (555) 999-8888: hi', { sources: [src], runner });
    assert.equal(turn.status, 'ready_to_confirm', turn.reason);
    assert.equal(turn.handle, '+15559998888');
    assert.equal(turn.service, 'sms');
    assert.equal(looked, false, 'an explicit handle skips contact lookup');
    ok('DCO-02 explicit handle → passthrough ready_to_confirm; "sms" selects the SMS service');
  }

  // 3) AMBIGUOUS — two different people match → no actuator, operator must pick.
  {
    const turn = await planCommsTurn('text Sarah: hi', { sources: [staticSource([
      { contactName: 'Sarah Chen', source: 't', handles: [handle('phone', '+15551110000', 'mobile')] },
      { contactName: 'Sarah Miller', source: 't', handles: [handle('phone', '+15552220000', 'mobile')] },
    ])] });
    assert.equal(turn.status, 'ambiguous');
    assert.equal(turn.actuator, undefined, 'an ambiguous recipient must not yield a sendable actuator');
    assert.match(turn.narration, /Sarah Chen|Sarah Miller/);
    ok('DCO-03 ambiguous recipient → status ambiguous, NO actuator (fail-closed)');
  }

  // 4) NOT FOUND — a name that matches nobody.
  {
    const turn = await planCommsTurn('text Nobody: hi', { sources: [staticSource([{ contactName: 'Sarah Chen', source: 't', handles: [handle('phone', '+15551110000')] }])] });
    assert.equal(turn.status, 'not_found');
    assert.equal(turn.actuator, undefined);
    ok('DCO-04 unknown recipient → not_found, no actuator');
  }

  // 5) UNRECOGNISED — a non-comms intent falls through (no actuator).
  {
    const turn = await planCommsTurn('what is the weather today', { sources: [] });
    assert.equal(turn.status, 'unrecognized');
    assert.equal(turn.actuator, undefined);
    ok('DCO-05 non-comms intent → unrecognized (falls through to the general planner)');
  }

  // 6) UNSUPPORTED SURFACE — a web-app intent is not the Mac lane's job.
  {
    const turn = await planCommsTurn('dm @acme on instagram: thanks', { sources: [] });
    assert.equal(turn.status, 'unsupported_surface');
    assert.equal(turn.actuator, undefined);
    assert.equal(turn.parsed?.app, 'instagram');
    ok('DCO-06 web-app intent → unsupported_surface (defers to the browser lane), no Mac actuator');
  }

  // 7) NO-DELIMITER MULTI-WORD NAME — "text Sarah Chen your order ships today" (no colon) must keep the full
  //    name whole and NOT bleed "Chen" into the message (the planner's single-token guess is refined here).
  {
    const RESOLVED = '+15551230000';
    const { runner } = actuatorMock(RESOLVED, 'your order ships today');
    const deps: CommsTurnDeps = { sources: [staticSource([{ contactName: 'Sarah Chen', source: 't', handles: [handle('phone', RESOLVED, 'mobile')] }])], runner };
    const turn = await planCommsTurn('text Sarah Chen your order ships today', deps);
    assert.equal(turn.status, 'ready_to_confirm', turn.reason);
    assert.equal(turn.contactName, 'Sarah Chen');
    assert.equal(turn.parsed?.message, 'your order ships today', 'the multi-word name must not corrupt the message');
    assert.equal(turn.parsed?.recipient, 'Sarah Chen', 'the full name is kept as the recipient');
    ok('DCO-07 no-delimiter multi-word name → name kept whole, message uncorrupted (prefix-resolved)');
  }

  // 8) EXPLICIT SMS resolving ONLY to an email → blocked (never silently switched to iMessage).
  {
    const turn = await planCommsTurn('sms Sarah: hi', { sources: [staticSource([
      { contactName: 'Sarah Chen', source: 't', handles: [handle('email', 'sarah@example.com', 'work')] },
    ])] });
    assert.equal(turn.status, 'not_found', turn.reason);
    assert.equal(turn.actuator, undefined, 'an SMS that only resolves to email must not yield a sendable actuator');
    assert.match(turn.narration, /phone number|mobile/i);
    ok('DCO-08 explicit SMS → email-only recipient → blocked (no silent channel switch to iMessage)');
  }

  // 9) NO-DELIMITER AMBIGUOUS BOUNDARY — "text John Smith the shipment arrived" where John resolves but
  //    "John Smith" does NOT: refuse (ambiguous) rather than sending to John with "Smith the shipment
  //    arrived" as the message. The recipient boundary cannot be established without a delimiter.
  {
    const deps: CommsTurnDeps = { sources: [staticSource([{ contactName: 'John', source: 't', handles: [handle('phone', '+15551239999', 'mobile')] }])] };
    const turn = await planCommsTurn('text John Smith the shipment arrived', deps);
    assert.equal(turn.status, 'ambiguous', turn.reason);
    assert.equal(turn.actuator, undefined, 'an ambiguous recipient boundary must not yield a sendable actuator');
    assert.match(turn.reason ?? '', /boundary is ambiguous/i);
    ok('DCO-09 no-delimiter ambiguous name boundary → refused, never sends the surname as message text');
  }

  // 10) NO-DELIMITER SINGLE-WORD RECIPIENT — "text Mike urgent meeting at 3": Mike resolves and the
  //     continuation is clearly message content, so it stays a send to Mike (not a false ambiguity).
  {
    const { runner } = actuatorMock('+15551237777', 'urgent meeting at 3');
    const deps: CommsTurnDeps = { sources: [staticSource([{ contactName: 'Mike', source: 't', handles: [handle('phone', '+15551237777', 'mobile')] }])], runner };
    const turn = await planCommsTurn('text Mike urgent meeting at 3', deps);
    assert.equal(turn.status, 'ready_to_confirm', turn.reason);
    assert.equal(turn.parsed?.recipient, 'Mike', 'a single-word recipient with message-content continuation is preserved');
    assert.equal(turn.parsed?.message, 'urgent meeting at 3', 'the message is kept whole');
    ok('DCO-10 no-delimiter single-word recipient + message continuation → send preserved (no false ambiguity)');
  }

  console.log(`DEVICE COMMS ORCHESTRATOR: ${passed}/10 PASSED`);
  if (passed !== 10) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });

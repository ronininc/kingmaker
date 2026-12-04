#!/usr/bin/env tsx
// Proves increment 4 (voice/text intent → governed DeviceAction). Pure + deterministic — no LLM, no
// browser, no credentials. Asserts the common comms phrasings parse into the right {app, recipient,
// message, verb} AND produce a DeviceAction whose plan REQUIRES_CONFIRM with the confirm checkpoint at
// the send/post (never at the draft), and that unrecognised intents fall through fail-closed. Also
// confirms the produced action drives the gated executor to a halt at the send (planner → executor seam).
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR ||= mkdtempSync(join(tmpdir(), 'dap-'));

import { parseMessageIntent, planDeviceActionFromIntent } from '../../server/src/runtime/device-action-planner.js';
import { executeDeviceAction, type DeviceActuator, type DeviceActuatorScreenshot } from '../../server/src/runtime/device-action-executor.js';
import type { DeviceActionStep } from '../../server/src/runtime/device-action-governance.js';

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };

// A no-op actuator: never commits, just proves the planner's action halts the executor at the send. It
// implements `select` (open the recipient thread) so the benign recipient-selection step is dispatched, not
// silently skipped — the executor fails closed when a `select` step has no actuator primitive.
class InertActuator implements DeviceActuator {
  selected: string[] = [];
  async navigate(): Promise<void> {}
  async read(): Promise<string> { return ''; }
  async typeDraft(): Promise<void> {}
  async select(step: DeviceActionStep): Promise<void> { this.selected.push(String(step.target ?? '')); }
  async screenshot(): Promise<DeviceActuatorScreenshot> { return { path: '/tmp/x.png', previewUrl: '/x.png' }; }
  async commit(): Promise<{ landed: boolean; detail: string }> { return { landed: true, detail: 'mock' }; }
}

async function main() {
  // 1) Addressed text with a colon-delimited body.
  const p1 = parseMessageIntent('text Sarah: your order ships today');
  assert.deepEqual(p1, { app: 'imessage', recipient: 'Sarah', message: 'your order ships today', verb: 'send' }, JSON.stringify(p1));
  ok('DAP-01 "text Sarah: your order ships today" → imessage / Sarah / body');

  // 2) DM with explicit "on <app>" + @handle.
  const p2 = parseMessageIntent('dm @acme on instagram: thanks for the order');
  assert.deepEqual(p2, { app: 'instagram', recipient: '@acme', message: 'thanks for the order', verb: 'send' }, JSON.stringify(p2));
  ok('DAP-02 "dm @acme on instagram: thanks…" → instagram / @acme / body');

  // 3) Email with a "that" delimiter + address recipient.
  const p3 = parseMessageIntent('email sarah@x.com that the report is ready');
  assert.deepEqual(p3, { app: 'gmail', recipient: 'sarah@x.com', message: 'the report is ready', verb: 'send' }, JSON.stringify(p3));
  ok('DAP-03 "email sarah@x.com that the report is ready" → gmail / addr / body');

  // 4) Broadcast post — no recipient.
  const p4 = parseMessageIntent('post to instagram: new drop is live');
  assert.deepEqual(p4, { app: 'instagram', recipient: null, message: 'new drop is live', verb: 'post' }, JSON.stringify(p4));
  ok('DAP-04 "post to instagram: new drop is live" → instagram / (broadcast) / post');

  // 5) No-delimiter phrasing: first token is the recipient, the rest is the message.
  const p5 = parseMessageIntent('text Mike your table is ready');
  assert.deepEqual(p5, { app: 'imessage', recipient: 'Mike', message: 'your table is ready', verb: 'send' }, JSON.stringify(p5));
  ok('DAP-05 "text Mike your table is ready" (no delimiter) → imessage / Mike / body');

  // 6) A message body that mentions "post"/an app name must NOT hijack the verb or app.
  const p6 = parseMessageIntent('text Sarah: did you see my instagram post');
  assert.deepEqual(p6, { app: 'imessage', recipient: 'Sarah', message: 'did you see my instagram post', verb: 'send' }, JSON.stringify(p6));
  ok('DAP-06 body mentioning "instagram post" stays imessage/send (header-only detection)');

  // 6b) The "sms" verb word must be stripped from the recipient (regression: it leaked into the handle).
  const p6b = parseMessageIntent('sms +1 (555) 999-8888: on my way');
  assert.deepEqual(p6b, { app: 'sms', recipient: '+1 (555) 999-8888', message: 'on my way', verb: 'send' }, JSON.stringify(p6b));
  ok('DAP-06b "sms <number>: …" → sms / clean number / body (sms verb-word stripped)');

  // 7) Unrecognised intents fall through fail-closed (recognized:false) — no guessed device action.
  for (const bad of ['what is the weather', 'summarize my inbox', '', '   ']) {
    assert.equal(parseMessageIntent(bad), null, `expected null for "${bad}"`);
    assert.equal(planDeviceActionFromIntent(bad).recognized, false, `expected unrecognized for "${bad}"`);
  }
  ok('DAP-07 non-comms / empty intents → recognized:false (fail-closed fall-through)');

  // 8) The planned action REQUIRES_CONFIRM and the confirm checkpoint is the SEND, not the draft.
  const r8 = planDeviceActionFromIntent('text Sarah: your order ships today');
  assert.equal(r8.recognized, true);
  assert.equal(r8.plan!.verdict, 'REQUIRES_CONFIRM', r8.reason);
  const sendIdx = r8.action!.steps.findIndex((s) => s.kind === 'send');
  assert.equal(r8.plan!.confirmBeforeStep, sendIdx, 'confirm checkpoint must be the send step');
  assert.ok(r8.action!.steps.some((s) => s.kind === 'type_draft'), 'must draft before sending');
  // The draft precedes the send, and opening the thread is benign (select), so nothing before the send commits.
  assert.ok(sendIdx > 0 && r8.action!.steps.slice(0, sendIdx).every((s) => s.kind === 'navigate' || s.kind === 'select' || s.kind === 'type_draft'), 'no commit before the send');
  ok('DAP-08 planned action REQUIRES_CONFIRM; confirm checkpoint == the send step');

  // 9) The send step carries a verifyText (so the actuator must PROVE it landed, never assume).
  assert.ok(r8.action!.steps[sendIdx].verifyText, 'send step must carry verifyText for landing proof');
  ok('DAP-09 send step carries verifyText (landing must be verified, not assumed)');

  // 10) Planner → executor seam: running the planned action halts at the send awaiting confirm.
  const state = await executeDeviceAction(r8.action!, new InertActuator());
  assert.equal(state.phase, 'AWAITING_CONFIRM', state.reason);
  assert.equal(state.pendingStep, sendIdx, `should halt at the send (step ${sendIdx})`);
  ok('DAP-10 planned action drives the gated executor to a halt at the send (planner→executor seam)');

  console.log(`DEVICE ACTION PLANNER: ${passed}/11 PASSED`);
  if (passed !== 11) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });

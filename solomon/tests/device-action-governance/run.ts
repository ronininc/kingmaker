#!/usr/bin/env tsx
// Proves the device-orchestration safety spine: reversible actions run free, an irreversible step
// (send/post/purchase) stops for a live-screen yes, a prohibited step (password/payment) refuses the
// whole action, and the per-step gate fails closed.
import assert from 'node:assert/strict';
import { planDeviceAction, gateDeviceStep, classifyStep, type DeviceAction, type DeviceStepKind } from '../../server/src/runtime/device-action-governance.js';

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };

// 1) Read-only action (open Instagram, read DMs) → runs without confirmation.
{
  const a: DeviceAction = { surface: 'web_app', appTarget: 'instagram.com', intent: 'check DMs', steps: [
    { kind: 'navigate', describe: 'open Instagram' }, { kind: 'read', describe: 'read the latest DMs' },
  ] };
  const p = planDeviceAction(a);
  assert.equal(p.verdict, 'READY_NO_CONFIRM');
  assert.equal(p.confirmBeforeStep, -1);
  ok('DAG-01 read-only action → READY_NO_CONFIRM (no gate)');
}

// 2) Action that SENDS (draft then send a DM) → stops for confirmation at the send.
{
  const a: DeviceAction = { surface: 'web_app', appTarget: 'instagram.com', intent: 'DM a customer', steps: [
    { kind: 'navigate', describe: 'open the DM thread' },
    { kind: 'type_draft', describe: 'type the reply', text: 'Your order ships today.' },
    { kind: 'send', describe: 'send the message' },
  ] };
  const p = planDeviceAction(a);
  assert.equal(p.verdict, 'REQUIRES_CONFIRM');
  assert.equal(p.confirmBeforeStep, 2, 'confirm must be at the send step, not the draft');
  assert.ok(p.narration.includes('wait for your yes'));
  // The gate: navigate + draft run freely; the send is withheld until confirmed.
  assert.equal(gateDeviceStep(a, 0).allowed, true);
  assert.equal(gateDeviceStep(a, 1).allowed, true, 'typing a draft is reversible and runs freely');
  assert.equal(gateDeviceStep(a, 2).allowed, false, 'send must be withheld without confirmation');
  assert.equal(gateDeviceStep(a, 2, { confirmed: true }).allowed, true, 'send runs once explicitly confirmed');
  ok('DAG-02 draft runs free; send stops for confirmation, then runs on explicit yes');
}

// 3) Action containing a PROHIBITED step (enter password) → the WHOLE action is refused.
{
  const a: DeviceAction = { surface: 'web_app', appTarget: 'some-portal.com', intent: 'log in and post', steps: [
    { kind: 'navigate', describe: 'open the login page' },
    { kind: 'enter_password', describe: 'type the password' },
    { kind: 'post', describe: 'publish the post' },
  ] };
  const p = planDeviceAction(a);
  assert.equal(p.verdict, 'REFUSED');
  assert.equal(p.refusedSteps[0].kind, 'enter_password');
  assert.equal(gateDeviceStep(a, 1).allowed, false, 'password entry never runs');
  ok('DAG-03 a password/payment step refuses the whole action (operator does it)');
}

// 4) A purchase step is committing and gated (protects impulsive "buy it" delegation).
{
  const a: DeviceAction = { surface: 'web_app', appTarget: 'amazon.com', intent: 'buy the stand', steps: [
    { kind: 'navigate', describe: 'open the product' }, { kind: 'purchase', describe: 'place the order' },
  ] };
  const p = planDeviceAction(a);
  assert.equal(p.verdict, 'REQUIRES_CONFIRM');
  assert.equal(gateDeviceStep(a, 1).allowed, false);
  assert.equal(gateDeviceStep(a, 1, { confirmed: true }).allowed, true);
  ok('DAG-04 purchase is committing → gated until confirmed');
}

// 5) FAIL CLOSED: an unrecognised step kind is treated as committing, never benign.
{
  assert.equal(classifyStep('frobnicate' as DeviceStepKind), 'UNKNOWN');
  const a: DeviceAction = { surface: 'mac_app', appTarget: 'Messages', intent: 'do a thing', steps: [
    { kind: 'frobnicate' as DeviceStepKind, describe: 'unknown operation' },
  ] };
  const p = planDeviceAction(a);
  assert.equal(p.verdict, 'REQUIRES_CONFIRM', 'an unknown step must require confirmation, not run free');
  assert.equal(gateDeviceStep(a, 0).allowed, false);
  ok('DAG-05 unrecognised step kind fails closed → treated as committing');
}

console.log(`DEVICE-ACTION GOVERNANCE: ${passed}/5 PASSED`);
if (passed !== 5) process.exit(1);

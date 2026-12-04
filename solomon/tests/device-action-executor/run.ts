#!/usr/bin/env tsx
// Proves the gated device-action executor: benign steps run, the first committing step HALTS for a
// live-screen yes (screenshot pinned, commit NOT called), a resume with confirmed:true commits, a
// prohibited step refuses, and an unverified commit fails — all against a mock actuator (no real browser).
import assert from 'node:assert/strict';
import { executeDeviceAction, type DeviceActuator } from '../../server/src/runtime/device-action-executor.js';
import type { DeviceAction, DeviceActionStep } from '../../server/src/runtime/device-action-governance.js';

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };

class MockActuator implements DeviceActuator {
  calls: string[] = [];
  landed = true;
  async navigate(t: string) { this.calls.push(`navigate:${t}`); }
  async read(t?: string) { this.calls.push(`read:${t ?? ''}`); return 'content'; }
  async typeDraft(t: string, x: string) { this.calls.push(`typeDraft:${x}`); }
  async screenshot() { this.calls.push('screenshot'); return { path: '/tmp/x.png', previewUrl: '/evidence-screenshots/x.png' }; }
  async commit(s: DeviceActionStep) { this.calls.push(`commit:${s.kind}`); return { landed: this.landed, detail: this.landed ? 'verified landed' : 'not verified' }; }
}

const dmAction: DeviceAction = { surface: 'web_app', appTarget: 'instagram.com', intent: 'DM a customer', steps: [
  { kind: 'navigate', describe: 'open the DM thread', target: 'https://instagram.com/direct/t/123' },
  { kind: 'type_draft', describe: 'type the reply', text: 'Your order ships today.' },
  { kind: 'send', describe: 'send the message', target: '#send' },
] };

async function main() {
  // 1) Read-only action runs to completion, no commit, no screenshot.
  {
    const act = new MockActuator();
    const ro: DeviceAction = { surface: 'web_app', appTarget: 'instagram.com', intent: 'read DMs', steps: [
      { kind: 'navigate', describe: 'open IG' }, { kind: 'read', describe: 'read DMs' },
    ] };
    const s = await executeDeviceAction(ro, act);
    assert.equal(s.phase, 'COMPLETED');
    assert.equal(s.applied, false);
    assert.deepEqual(act.calls, ['navigate:instagram.com', 'read:']);
    ok('DAE-01 read-only action → COMPLETED, no commit, no screenshot');
  }

  // 2) First call halts at the send: benign steps ran, screenshot pinned, commit NOT called.
  {
    const act = new MockActuator();
    const s = await executeDeviceAction(dmAction, act);
    assert.equal(s.phase, 'AWAITING_CONFIRM');
    assert.equal(s.pendingStep, 2);
    assert.ok(s.liveEvidence && s.liveEvidence.previewUrl.includes('evidence-screenshots'));
    assert.ok(act.calls.includes('navigate:https://instagram.com/direct/t/123'));
    assert.ok(act.calls.includes('typeDraft:Your order ships today.'));
    assert.ok(!act.calls.some((c) => c.startsWith('commit')), 'the send must NOT run before confirmation');
    assert.ok(act.calls.includes('screenshot'), 'the live screen is pinned for the operator');
    ok('DAE-02 halts at send → AWAITING_CONFIRM, screenshot pinned, commit withheld');
  }

  // 3) Resume with confirmed:true executes exactly the send, verified.
  {
    const act = new MockActuator();
    const s = await executeDeviceAction(dmAction, act, { resumeFrom: 2, confirmed: true });
    assert.equal(s.phase, 'COMPLETED');
    assert.equal(s.applied, true);
    assert.deepEqual(act.calls, ['commit:send']);
    ok('DAE-03 resume { resumeFrom:2, confirmed:true } → send commits, applied:true');
  }

  // 4) Prohibited step (enter_password) refuses the whole action; nothing runs.
  {
    const act = new MockActuator();
    const pw: DeviceAction = { surface: 'web_app', appTarget: 'x.com', intent: 'log in and post', steps: [
      { kind: 'navigate', describe: 'open login' }, { kind: 'enter_password', describe: 'type password' }, { kind: 'post', describe: 'publish' },
    ] };
    const s = await executeDeviceAction(pw, act);
    assert.equal(s.phase, 'REFUSED');
    assert.ok(!act.calls.some((c) => c.startsWith('commit')));
    ok('DAE-04 prohibited step → REFUSED, no commit');
  }

  // 5) A commit the actuator cannot verify → FAILED, applied stays false.
  {
    const act = new MockActuator(); act.landed = false;
    const s = await executeDeviceAction(dmAction, act, { resumeFrom: 2, confirmed: true });
    assert.equal(s.phase, 'FAILED');
    assert.equal(s.applied, false);
    ok('DAE-05 unverified commit → FAILED, never claims applied');
  }

  console.log(`DEVICE-ACTION EXECUTOR: ${passed}/5 PASSED`);
  if (passed !== 5) process.exit(1);
}

main();

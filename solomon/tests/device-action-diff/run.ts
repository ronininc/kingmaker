#!/usr/bin/env tsx
// Proves increment 8 — the LOCKED before/after live diff. The pure builder forecasts the post-commit state
// for send/post/delete/pay/generic, the BEFORE is a real capture (predicted:false) while the AFTER is a
// forecast (predicted:true, badged, never a real screenshot), it's honest that a commit can't be undone,
// and — crucially — the gated EXECUTOR attaches the diff at the confirm checkpoint so it permeates every
// device lane. HTML output is escaped.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR ||= mkdtempSync(join(tmpdir(), 'dad-'));

import { buildDeviceActionDiff, deviceActionDiffToView } from '../../server/src/runtime/device-action-diff.js';
import { executeDeviceAction, type DeviceActuator, type DeviceActuatorScreenshot } from '../../server/src/runtime/device-action-executor.js';
import type { DeviceAction } from '../../server/src/runtime/device-action-governance.js';

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };
const shot: DeviceActuatorScreenshot = { path: '/x.png', previewUrl: '/evidence-screenshots/x.png' };

const sendAction = (msg: string): DeviceAction => ({ surface: 'mac_app', appTarget: 'Messages', intent: 'text', steps: [
  { kind: 'navigate', describe: 'open Messages to Sarah Chen', target: 'Messages' },
  { kind: 'type_draft', describe: 'type', target: 'message-field', text: msg },
  { kind: 'send', describe: 'send the iMessage to Sarah Chen (+15551230000)', target: 'send-button', verifyText: msg },
] });

async function main() {
  // 1) SEND — the after forecasts a new outgoing message pulled from the preceding draft; before is real.
  {
    const d = buildDeviceActionDiff(sendAction('your order ships today'), 2, { screenshot: shot, observedText: 'earlier messages' });
    assert.equal(d.before.predicted, false);
    assert.equal(d.before.screenshot, shot);
    assert.equal(d.after.predicted, true);
    assert.equal(d.after.screenshot, null, 'the after is a forecast, never a real screenshot');
    assert.equal(d.reversible, false);
    assert.equal(d.changes[0].op, 'add');
    assert.equal(d.changes[0].after, 'your order ships today');
    assert.match(d.changeSummary, /Sarah Chen \(\+15551230000\)/);
    assert.match(d.narration, /can't be undone/i);
    ok('DAD-01 send: before(real) vs after(predicted new message from the draft); irreversible');
  }

  // 2) The predicted after is BADGED and HTML-escaped (no injection through the message/target).
  {
    const d = buildDeviceActionDiff(sendAction('<script>alert(1)</script> & "x"'), 2, { screenshot: null, observedText: '<b>hi</b>' });
    assert.match(d.after.render, /PREDICTED|Predicted/i, 'the after render is badged predicted');
    assert.ok(!d.after.render.includes('<script>alert(1)</script>'), 'message content is HTML-escaped in the after render');
    assert.ok(!d.before.render.includes('<b>hi</b>'), 'observed content is HTML-escaped in the before render');
    assert.ok(d.before.render.includes('no screen captured') || d.before.caption.includes('Current state'), 'before honestly notes a missing screen');
    ok('DAD-02 after badged PREDICTED; message + observed content HTML-escaped (no injection)');
  }

  // 3) Non-message commits forecast sensibly (delete removes; pay moves money).
  {
    const del: DeviceAction = { surface: 'web_app', appTarget: 'app', intent: 'x', steps: [{ kind: 'delete', describe: 'delete the invoice #42' }] };
    const dd = buildDeviceActionDiff(del, 0, { screenshot: null });
    assert.equal(dd.changes[0].op, 'remove');
    assert.match(dd.changeSummary, /removed/i);
    const pay: DeviceAction = { surface: 'web_app', appTarget: 'app', intent: 'x', steps: [{ kind: 'pay', describe: 'pay the $51.25 invoice' }] };
    const dp = buildDeviceActionDiff(pay, 0, { screenshot: null });
    assert.match(dp.changeSummary, /moves money/i);
    ok('DAD-03 delete → remove; pay → "moves money" (generic commits forecast honestly)');
  }

  // 4) EXECUTOR INTEGRATION — the diff is attached at AWAITING_CONFIRM (permeates every device lane).
  {
    class Mock implements DeviceActuator {
      async navigate(): Promise<void> {}
      async read(): Promise<string> { return 'thread: hi there'; }
      async typeDraft(): Promise<void> {}
      async screenshot(): Promise<DeviceActuatorScreenshot> { return shot; }
      async commit(): Promise<{ landed: boolean; detail: string }> { return { landed: true, detail: 'ok' }; }
    }
    const s1 = await executeDeviceAction(sendAction('meet at 5'), new Mock());
    assert.equal(s1.phase, 'AWAITING_CONFIRM', s1.reason);
    assert.ok(s1.diff, 'the executor must attach a before/after diff at the confirm checkpoint');
    assert.equal(s1.diff!.before.observedText, 'thread: hi there', 'the before captured the actuator observation');
    assert.equal(s1.diff!.after.predicted, true);
    assert.equal(s1.diff!.changes[0].after, 'meet at 5');
    assert.equal(s1.diff!.reversible, false);
    // and a completed run carries no pending diff.
    const s2 = await executeDeviceAction(sendAction('meet at 5'), new Mock(), { resumeFrom: 2, confirmed: true });
    assert.equal(s2.phase, 'COMPLETED');
    assert.equal(s2.diff, null, 'a committed/terminal state has no pending diff');
    ok('DAD-04 executor attaches the before/after diff at AWAITING_CONFIRM (permeates every lane)');
  }

  // 5) CLIENT VIEW MAPPER — flattens to the evidence-box shape (previewUrl, observed, forecast changes).
  {
    const d = buildDeviceActionDiff(sendAction('ship it'), 2, { screenshot: shot, observedText: 'prior' });
    const v = deviceActionDiffToView(d);
    assert.equal(v.before.predicted, false);
    assert.equal(v.before.screenshotUrl, shot.previewUrl);
    assert.equal(v.before.observedText, 'prior');
    assert.equal(v.after.predicted, true);
    assert.equal(v.after.changes[0].after, 'ship it');
    assert.equal(v.reversible, false);
    assert.ok(!('screenshot' in (v.before as object)), 'the server-only screenshot path is stripped from the client view');
    ok('DAD-05 deviceActionDiffToView → evidence-box shape (previewUrl + forecast changes, no server internals)');
  }

  console.log(`DEVICE ACTION DIFF: ${passed}/5 PASSED`);
  if (passed !== 5) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });

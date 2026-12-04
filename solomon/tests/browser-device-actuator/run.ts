#!/usr/bin/env tsx
// Proves the concrete browser actuator drives a REAL Chromium through the gated executor, end to end,
// against a local data: page (no external site, no credentials, zero risk): navigate + type a draft,
// halt at the commit with a REAL pinned screenshot, then on confirm click Send and VERIFY the page
// actually changed — landing is only claimed when verifyText appears. Requires Playwright Chromium.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR ||= mkdtempSync(join(tmpdir(), 'bda-'));

import { BrowserDeviceActuator } from '../../server/src/runtime/browser-device-actuator.js';
import { executeDeviceAction } from '../../server/src/runtime/device-action-executor.js';
import type { DeviceAction } from '../../server/src/runtime/device-action-governance.js';

// The commit (Send) writes the typed value into #out, so verifyText only appears if navigate + typeDraft
// + click all actually worked on the real browser.
const HTML = `<!doctype html><meta charset="utf-8"><body>
<input id="msg" />
<button id="send" onclick="document.getElementById('out').innerText=('sent:'+document.getElementById('msg').value)">Send</button>
<div id="out"></div></body>`;
const DATA_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(HTML);

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };

async function main() {
  const actuator = new BrowserDeviceActuator({ headless: true, timeoutMs: 15_000 });
  try {
    const action: DeviceAction = { surface: 'web_app', appTarget: DATA_URL, intent: 'send a message', steps: [
      { kind: 'navigate', describe: 'open the page', target: DATA_URL },
      { kind: 'type_draft', describe: 'type the message', target: '#msg', text: 'hello' },
      { kind: 'send', describe: 'click Send', target: '#send', verifyText: 'sent:hello' },
    ] };

    // Call 1: real Chromium runs navigate + draft, halts at the send, pins a REAL screenshot file.
    const s1 = await executeDeviceAction(action, actuator);
    assert.equal(s1.phase, 'AWAITING_CONFIRM', s1.reason);
    assert.equal(s1.pendingStep, 2);
    assert.ok(s1.liveEvidence && existsSync(s1.liveEvidence.path), 'a real screenshot must be pinned at the confirm checkpoint');
    ok('BDA-01 real Chromium: navigate + draft ran, halted at send, real screenshot pinned');

    // Call 2: resume with confirmed → clicks Send → verifies "sent:hello" appeared → applied.
    const s2 = await executeDeviceAction(action, actuator, { resumeFrom: 2, confirmed: true });
    assert.equal(s2.phase, 'COMPLETED', s2.reason);
    assert.equal(s2.applied, true, s2.reason);
    ok('BDA-02 real Chromium: confirmed send clicked + verified landed → applied:true');

    // The real DOM actually changed — proving navigate + typeDraft + click all executed for real.
    const out = await actuator.read('#out');
    assert.ok(out.includes('sent:hello'), `expected the real page to show "sent:hello", got "${out}"`);
    ok('BDA-03 the real page state changed (#out = "sent:hello") — the whole chain executed for real');
  } finally {
    await actuator.close();
  }
  console.log(`BROWSER DEVICE ACTUATOR: ${passed}/3 PASSED`);
  if (passed !== 3) process.exit(1);
}

main();

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeCadScriptAsync } from '../../server/src/runtime/fabrication/cad-fabrication.js';

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'solomon-cad-interrupt-'));
  try {
    const controller = new AbortController();
    let timerFiredAt = 0;
    const started = Date.now();
    setTimeout(() => { timerFiredAt = Date.now(); controller.abort(); }, 120);
    const result = await executeCadScriptAsync('/usr/bin/python3', 'import time\ntime.sleep(20)', dir, 25_000, controller.signal);
    assert.equal(result.ok, false);
    assert.equal(result.detail, 'LIVE_TASK_INTERRUPTED');
    // The interrupted child was the contained one: scrubbed environment, static check passed, OS sandbox on macOS.
    assert.ok(result.containment?.envScrubbed && result.containment.staticCheck, 'CAD child ran without the containment receipt');
    if (process.platform === 'darwin') assert.equal(result.containment?.osSandbox, 'macos-sandbox-exec');
    assert.ok(timerFiredAt - started < 1_000, `event loop was blocked for ${timerFiredAt - started}ms`);
    assert.ok(Date.now() - started < 5_000, 'aborted CAD child did not stop promptly');
    console.log(`CAD_LIVE_INTERRUPT_PASS · CAD child stays off the event loop and an operator interrupt stops it promptly (contained: ${result.containment?.osSandbox ?? 'env scrub + static check only'})`);
  } finally {
    rmSync(dir, { recursive:true, force:true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capturedPageFailure, runBrowserCapture } from '../../server/src/runtime/evidence-screenshot-capture.js';

// Codex review (PR #210): runBrowserCapture's file watcher SIGKILLed headless Chrome as soon as the
// screenshot PNG was size-stable — but --dump-dom streams the DOM on stdout independently, and Chrome
// can write the PNG first. The kill then raced the dump: stdout came back empty/truncated and
// capturedPageFailure() rejected a good capture as 'page unverified' (or judged half a page).
// Hermetic: a stub "browser" (node script) that writes the PNG at once, dumps the DOM LATER, and —
// like real headless Chrome — never exits on its own.

const HTML = '<html><head><title>Fixture article</title></head><body><article>A real source article.</article></body></html>';

function stubBrowser(dir: string, name: string, domDelayMs: number | null, chunks = 1): string {
  const path = join(dir, `${name}.cjs`);
  writeFileSync(path, `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const flag = process.argv.find((a) => a.startsWith('--screenshot='));
if (flag) writeFileSync(flag.slice('--screenshot='.length), Buffer.from('89504e470d0a1a0a0000', 'hex'));
const html = ${JSON.stringify(HTML)};
const delay = ${JSON.stringify(domDelayMs)};
const chunks = ${chunks};
if (delay !== null) {
  const size = Math.ceil(html.length / chunks);
  for (let i = 0; i < chunks; i += 1) {
    setTimeout(() => process.stdout.write(html.slice(i * size, (i + 1) * size) + (i === chunks - 1 ? '\\n' : '')), delay + i * 700);
  }
}
setInterval(() => {}, 1000); // headless Chrome frequently never exits after --screenshot
`, 'utf8');
  chmodSync(path, 0o755);
  return path;
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'ev-dom-wait-'));
  let passed = 0;
  const ok = (name: string) => { passed += 1; console.log(`  ok  ${name}`); };
  try {
    // ESD-01: PNG stable at ~0.8s, DOM only at 2s. The capture must wait for the DOM, then end
    // early (well before the timeout) with the full page in hand — and accept it.
    {
      const png = join(dir, 'a.png');
      const t0 = Date.now();
      const r = await runBrowserCapture(stubBrowser(dir, 'late-dom', 2000), [`--screenshot=${png}`, '--dump-dom', 'https://example.test/'], 15_000, png);
      const ms = Date.now() - t0;
      assert.equal(r.timedOut, false, 'must end on DOM+PNG readiness, not the timeout');
      assert.ok(ms >= 1900, `must not kill before the DOM arrives (ended at ${ms}ms)`);
      assert.ok(ms < 6000, `must still end early once both are in (ended at ${ms}ms)`);
      assert.equal(r.domComplete, true);
      assert.match(r.stdout, /<\/html>/);
      assert.equal(capturedPageFailure(r.stdout), null, 'a fully dumped real page is accepted');
      ok(`ESD-01 waits for the late DOM, then ends early (${ms}ms)`);
    }

    // ESD-02: DOM arriving in pieces — a partial dump (no </html> yet) never triggers the kill.
    {
      const png = join(dir, 'b.png');
      const r = await runBrowserCapture(stubBrowser(dir, 'chunked-dom', 900, 3), [`--screenshot=${png}`, '--dump-dom', 'https://example.test/'], 15_000, png);
      assert.equal(r.timedOut, false);
      assert.equal(r.domComplete, true);
      assert.equal(r.stdout.trim(), HTML, 'the whole DOM, not the first chunk');
      ok('ESD-02 partial DOM chunks do not end the capture early');
    }

    // ESD-03: DOM never arrives → no early kill on "PNG stable"; the capture runs to its timeout
    // and the caller rejects it honestly as unverified.
    {
      const png = join(dir, 'c.png');
      const r = await runBrowserCapture(stubBrowser(dir, 'no-dom', null), [`--screenshot=${png}`, '--dump-dom', 'https://example.test/'], 2500, png);
      assert.equal(r.timedOut, true, 'without a DOM the watcher must not decide');
      assert.equal(r.domComplete, false);
      assert.equal(capturedPageFailure(r.stdout), 'page unverified');
      ok('ESD-03 missing DOM → timeout → page unverified');
    }

    // ESD-04: without --dump-dom (the Titan media producer path) the watcher keeps its fast
    // PNG-stable exit — no regression to always burning the timeout.
    {
      const png = join(dir, 'd.png');
      const t0 = Date.now();
      const r = await runBrowserCapture(stubBrowser(dir, 'png-only', null), [`--screenshot=${png}`, 'https://example.test/'], 15_000, png);
      assert.equal(r.timedOut, false);
      assert.ok(Date.now() - t0 < 4000, 'PNG-only capture still exits as soon as the file is stable');
      ok('ESD-04 PNG-only capture keeps the fast exit');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\nevidence-screenshot-dom-wait: ${passed} checks passed`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });

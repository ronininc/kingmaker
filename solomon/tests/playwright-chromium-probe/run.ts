// PLAYWRIGHT CHROMIUM PROBE — the shared test-support probe (tests/_support/playwright-chromium.ts) that
// CODEGEN and CODEGEN-FLAGSHIP-FUNCTIONAL use to SKIP their real-browser proof honestly when Playwright's
// pinned headless Chromium is not installed. It must decide WITHOUT launching a browser (a probe launch
// sits outside launchWithSlot and the admission ledger), and it may only report "absent" when that is
// positively established — never a SKIP that could hide a real defect.
//   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/playwright-chromium-probe/run.ts
// Hermetic: synthetic browser trees under a temp dir, plus one live read-only consistency check.
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createResultsHarness } from '../meta-governance/setup.js';
import { pinnedHeadlessShellInstalled, probePlaywrightChromium } from '../_support/playwright-chromium.js';

const h = createResultsHarness('PLAYWRIGHT CHROMIUM PROBE');
h.start();

const root = mkdtempSync(join(tmpdir(), 'solomon-pw-probe-'));
function exe(path: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '#!/bin/sh\nexit 0\n');
  chmodSync(path, 0o755);
}

// A pinned full build path like the one Playwright 1.61 reports on Linux.
const pinned = (rev: number, r = root) => join(r, `chromium-${rev}`, 'chrome-linux64', 'chrome');

h.check('PROBE-01 an unrecognised executable layout is "unknown" (null), never "absent"',
  pinnedHeadlessShellInstalled('/usr/bin/chromium-browser') === null && pinnedHeadlessShellInstalled('') === null,
  'custom paths fall through to the real, governed runtime launch');

h.check('PROBE-02 no headless-shell directory for the pinned revision ⇒ absent',
  pinnedHeadlessShellInstalled(pinned(1228)) === false, `${root}/chromium_headless_shell-1228 missing`);

mkdirSync(join(root, 'chromium_headless_shell-1228', 'chrome-headless-shell-linux64'), { recursive: true });
h.check('PROBE-03 a headless-shell directory with no executable in it ⇒ absent (an empty folder is not an install)',
  pinnedHeadlessShellInstalled(pinned(1228)) === false, 'directory present, executable missing');

// Another revision installed (this container's real situation: 1194 present, 1228 pinned) must not count.
exe(join(root, 'chromium_headless_shell-1194', 'chrome-linux', 'headless_shell'));
h.check('PROBE-04 a DIFFERENT revision\'s headless shell does not satisfy the pinned one',
  pinnedHeadlessShellInstalled(pinned(1228)) === false && pinnedHeadlessShellInstalled(pinned(1194)) === true,
  'Playwright only launches the build it pins');

exe(join(root, 'chromium_headless_shell-1228', 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
h.check('PROBE-05 the pinned revision\'s headless shell (current layout) ⇒ installed',
  pinnedHeadlessShellInstalled(pinned(1228)) === true, 'chrome-headless-shell-linux64/chrome-headless-shell');

const macRoot = mkdtempSync(join(tmpdir(), 'solomon-pw-probe-mac-'));
exe(join(macRoot, 'chromium_headless_shell-1300', 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'));
const winRoot = mkdtempSync(join(tmpdir(), 'solomon-pw-probe-win-'));
exe(join(winRoot, 'chromium_headless_shell-1300', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'));
h.check('PROBE-06 macOS and Windows headless-shell layouts are recognised',
  pinnedHeadlessShellInstalled(join(macRoot, 'chromium-1300', 'chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium')) === true
    && pinnedHeadlessShellInstalled(join(winRoot, 'chromium-1300', 'chrome-win64', 'chrome.exe')) === true,
  'mac-arm64 + win64');

// Live, read-only: the probe's verdict on THIS host is exactly the filesystem truth for Playwright's own
// pinned path, and it is reached without launching a browser (GUARD-08 in heavy-spawn-admission-guard
// proves the helper contains no launch call at all).
async function liveCheck(): Promise<void> {
  const live = await probePlaywrightChromium();
  let livePinned = '';
  try {
    const mod = await import('../../server/node_modules/playwright/index.js') as Record<string, any>;
    livePinned = (mod.chromium ?? mod.default?.chromium).executablePath();
  } catch { /* playwright absent: the probe must then say so */ }
  // Available when the pinned headless shell is installed OR the runtime's own verification launch can
  // discover an installed Playwright Chromium build (codegen-render-verify's executablePath fallback).
  const { discoverChromiumExecutables } = await import('../../server/src/runtime/codegen-render-verify.js');
  const discovered = discoverChromiumExecutables();
  const pinnedOk = livePinned ? pinnedHeadlessShellInstalled(livePinned) !== false : false;
  const expectedAvailable = discovered.length > 0 || pinnedOk;
  h.check('PROBE-07 on this host the probe agrees with the disk: pinned headless shell or a runtime-discoverable Chromium',
    live.available === expectedAvailable,
    live.available ? `available (pinned installed: ${pinnedOk}; discovered: ${discovered[0] ?? 'none'})` : `absent — ${live.reason}`);
}

liveCheck().then(() => h.finish(), (error) => { console.error(error); process.exit(1); });

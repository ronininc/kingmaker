/**
 * Is Playwright's own headless Chromium installed on this host?
 *
 * The CodeGen static-site proof opens the generated site in isolated Chromium through the SAME
 * `playwright` package the runtime imports (server/node_modules/playwright), via
 * `launchWithSlot(() => chromium.launch({ headless: true }))`. Playwright only launches the browser build
 * it pins, and a `headless: true` launch runs the pinned HEADLESS SHELL (chromium_headless_shell-<revision>);
 * when that build is not installed — e.g. an older revision sits under PLAYWRIGHT_BROWSERS_PATH and the
 * Playwright CDN is unreachable — the runtime correctly refuses to promote the site to TESTED. That is a
 * missing prerequisite, not a CodeGen defect, so suites use this probe to SKIP that part honestly instead
 * of failing.
 *
 * The probe NEVER launches a browser. A Chromium started here would sit outside launchWithSlot and the
 * unified admission ledger (an extra, ungoverned ~250MB browser on an 8GB box, before the runtime's own
 * admitted launch). It reads the filesystem instead: Playwright's own pinned executable path names the
 * browsers root and the pinned revision, and the headless shell for that revision is either there or not.
 *
 * Only a POSITIVELY established "the pinned headless shell is not installed" counts as absent. An
 * unrecognised layout or any other uncertainty reports available, so the real assertions run through the
 * runtime's governed launch and fail loudly with the real error — never a SKIP that hides a defect.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type PlaywrightChromiumProbe = { available: true } | { available: false; reason: string };

/** The executable a Playwright headless-shell build ships, across the layouts it has used
 *  (chrome-linux/headless_shell; chrome-headless-shell-<platform>/chrome-headless-shell[.exe]). */
const HEADLESS_SHELL_EXECUTABLES = ['chrome-headless-shell', 'headless_shell', 'chrome-headless-shell.exe', 'headless_shell.exe'];

function isFile(p: string): boolean {
  try { return statSync(p).isFile(); } catch { return false; }
}

/**
 * Given Playwright's pinned full-Chromium executable path (`chromium.executablePath()`, e.g.
 * `<root>/chromium-1228/chrome-linux64/chrome`), is the headless shell of the SAME revision installed
 * under the same root? true / false when the layout is recognised; null when it is not (caller must not
 * treat null as absent).
 */
export function pinnedHeadlessShellInstalled(fullChromiumExecutablePath: string): boolean | null {
  const match = /^(.*)[\\/]chromium-(\d+)(?:[\\/]|$)/.exec(String(fullChromiumExecutablePath ?? ''));
  if (!match) return null;
  const shellDir = join(match[1], `chromium_headless_shell-${match[2]}`);
  if (!existsSync(shellDir)) return false;
  let entries: string[];
  try { entries = readdirSync(shellDir); } catch { return null; }
  for (const entry of entries) {
    for (const name of HEADLESS_SHELL_EXECUTABLES) {
      if (isFile(join(shellDir, entry, name))) return true;
    }
  }
  return false;
}

export async function probePlaywrightChromium(): Promise<PlaywrightChromiumProbe> {
  // The CodeGen runtime's verification launch (codegen-render-verify.launchVerificationChromium) also uses
  // any installed Playwright Chromium build it can discover (an executablePath fallback), not only the
  // pinned revision. When that discovery finds a browser, the runtime really verifies the site, so the
  // Chromium half runs. Filesystem only: nothing is launched here.
  try {
    const { discoverChromiumExecutables } = await import('../../server/src/runtime/codegen-render-verify.js');
    if (discoverChromiumExecutables().length > 0) return { available: true };
  } catch { /* fall through to the pinned-revision check */ }
  let chromium: { executablePath: () => string } | undefined;
  try {
    const mod = await import('../../server/node_modules/playwright/index.js') as Record<string, any>;
    chromium = mod.chromium ?? mod.default?.chromium;
  } catch (error) {
    return { available: false, reason: `the playwright package is not installed (${error instanceof Error ? error.message.split('\n')[0] : String(error)})` };
  }
  if (!chromium) return { available: false, reason: 'the playwright package exposes no chromium launcher' };
  let pinned: string;
  try {
    pinned = chromium.executablePath();
  } catch {
    return { available: true };
  }
  if (pinnedHeadlessShellInstalled(pinned) === false) {
    const revision = /chromium-(\d+)/.exec(pinned)?.[1] ?? '?';
    return { available: false, reason: `Playwright's pinned headless Chromium build (chromium_headless_shell-${revision}) is not installed on this host (pinned full build path: ${pinned})` };
  }
  return { available: true };
}

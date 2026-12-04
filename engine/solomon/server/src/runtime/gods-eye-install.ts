// ── GOD'S EYE INSTALL CHECK (the one both the provider and the host use) ─────────────────────────
// Ronin Atlas is this program's name on screen and in speech (operator, 2026-10-07); the code keeps the God's Eye identifiers.
//
// Before this module there were two answers to "is God's Eye installed?":
//   • gods-eye-provider.ts looked at SOLOMON_GODS_EYE_ROOT or upstream-tools/gods-eye for
//     src/voice/gevActions.js, and
//   • gods-eye-host.ts looked at SOLOMON_GODS_EYE_APP_ROOT or upstream-tools/gods-eye-full for the
//     patched, npm-installed checkout.
// scripts/gods-eye-setup.mjs only ever builds the second one, so a finished setup could still read as
// "not installed" to engine presence detection, and the router had nothing to ask at all.
//
// Now there is ONE root resolution and ONE "can it actually run" check:
//   root      = SOLOMON_GODS_EYE_APP_ROOT, else SOLOMON_GODS_EYE_ROOT (the older variable, still
//               honoured), else ~/Library/Caches/Solomon/upstream-tools/gods-eye-full
//   installed = package.json + node_modules + src/solomon/bridge.js (the Solomon patch) at that root
//   outdated  = installed, but its bridge carries an older SOLOMON_PATCH_VERSION than this app speaks
// scripts/gods-eye-setup.mjs resolves its target the same way. isGodsEyeInstalled is pure and
// synchronous (three existsSync calls), so the voice router can ask it on every turn.

import { existsSync, readFileSync } from './artifact-read-tracker.js';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** Where scripts/gods-eye-setup.mjs puts the checkout when no env var names one. */
export function defaultGodsEyeAppRoot(): string {
  return join(homedir(), 'Library', 'Caches', 'Solomon', 'upstream-tools', 'gods-eye-full');
}

/** The pre-2026-09-25 provider-only location (raw, unpatched checkout). Read-only backward compat. */
export function legacyGodsEyeRoot(): string {
  return join(homedir(), 'Library', 'Caches', 'Solomon', 'upstream-tools', 'gods-eye');
}

/** The single God's Eye root. Setup writes here; the host starts from here; the router checks here. */
export function godsEyeInstallRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.SOLOMON_GODS_EYE_APP_ROOT ?? '').trim() || String(env.SOLOMON_GODS_EYE_ROOT ?? '').trim();
  return configured ? resolve(configured) : defaultGodsEyeAppRoot();
}

/**
 * Where to look for a checkout to INSPECT (licence / seams): the install root first, then — only when
 * no env var pins a root — the legacy raw-checkout location, so an older setup is still recognised.
 */
export function godsEyeInspectionCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const pinned = String(env.SOLOMON_GODS_EYE_APP_ROOT ?? '').trim() || String(env.SOLOMON_GODS_EYE_ROOT ?? '').trim();
  const list = [godsEyeInstallRoot(env)];
  if (!pinned) list.push(legacyGodsEyeRoot());
  return [...new Set(list)];
}

/**
 * The Solomon patch revision this app speaks. tools/gods-eye/solomon-gods-eye.patch writes the same
 * number into src/solomon/bridge.js as SOLOMON_PATCH_VERSION; bump both together whenever the app
 * depends on a patch change. 2 = the per-load handshake nonce: an install carrying an older bridge
 * still starts, but never answers the app's handshake, so it is reported outdated and the host
 * re-applies the patch before opening it (gods-eye-host.ts).
 */
export const GODS_EYE_PATCH_VERSION = 2;

export interface GodsEyeInstallStatus {
  installed: boolean;
  root: string;
  /** Which of the required pieces are missing (empty when installed). */
  missing: string[];
  /** SOLOMON_PATCH_VERSION of the bridge on disk (1 = a bridge from before the marker; null = no bridge). */
  patchVersion: number | null;
  /** Installed, but the Solomon patch is older than GODS_EYE_PATCH_VERSION. */
  outdated: boolean;
}

const REQUIRED: Array<[string, string[]]> = [
  ['package.json', ['package.json']],
  // The dev server binary, not just a node_modules folder: an empty one left by an interrupted install
  // made every start fail with "vite: command not found".
  ['the vite dev server (node_modules/.bin/vite)', ['node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite']],
  ['Solomon bridge patch (src/solomon/bridge.js)', ['src', 'solomon', 'bridge.js']],
];

function missingPieces(root: string): string[] {
  return REQUIRED.filter(([, parts]) => !existsSync(join(root, ...parts))).map(([label]) => label);
}

/** The Solomon patch revision on disk: SOLOMON_PATCH_VERSION from its bridge, 1 before the marker existed, null without a bridge. */
export function godsEyePatchVersion(root: string = godsEyeInstallRoot()): number | null {
  let bridge: string;
  try { bridge = String(readFileSync(join(root, 'src', 'solomon', 'bridge.js'), 'utf8')); } catch { return null; }
  const marker = /\bSOLOMON_PATCH_VERSION\s*=\s*(\d+)/.exec(bridge);
  return marker ? Number(marker[1]) : 1;
}

export function godsEyeInstallStatus(root: string = godsEyeInstallRoot()): GodsEyeInstallStatus {
  const missing = missingPieces(root);
  const installed = missing.length === 0;
  const patchVersion = godsEyePatchVersion(root);
  return { installed, root, missing, patchVersion, outdated: installed && (patchVersion ?? 0) < GODS_EYE_PATCH_VERSION };
}

/** The one yes/no the router, the host and engine presence all ask. An outdated patch is still installed. */
export function isGodsEyeInstalled(root: string = godsEyeInstallRoot()): boolean {
  return missingPieces(root).length === 0;
}

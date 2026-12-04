// THE Godot resolver. Every lane that asks "is Godot here?" — the render lane, the export lane, the city
// flythrough, the build loop, the sovereign worker, the Twin Renderer toolchain doctor (godot/godot-toolchain.ts)
// and the engine inventory (engine-installation.ts) — calls this one function, so they can never disagree (the
// Blender equivalent is blender-resolver.ts resolveBlenderBin). godot-render-lane.ts re-exports it, so existing
// imports of `resolveGodot` from there keep working. A leaf module on purpose: it imports nothing from the runtime,
// so the toolchain doctor and the inventory can use it without pulling in the render lane's heavy-slot machinery.
//
// Order: the SOLOMON_GODOT_BIN override, then the macOS install locations, then `godot` / `godot4` on the PATH of
// `env` (Linux distro, Flatpak export and snap installs such as /usr/bin/godot). A Linux host with Godot installed
// must not be reported as without it by one lane while another lane runs it. Pure filesystem lookup: nothing is
// spawned to answer.

import { existsSync, statSync } from './artifact-read-tracker.js';
import { delimiter, join } from 'node:path';

const GODOT_INSTALL_LOCATIONS: readonly string[] = [
  '/Applications/Godot.app/Contents/MacOS/Godot',
  '/opt/homebrew/bin/godot',
  '/usr/local/bin/godot',
];

/** Executable names a Godot install goes by on PATH (distro packages ship `godot` or `godot4`). */
export const GODOT_PATH_NAMES: readonly string[] = ['godot', 'godot4'];

let installLocations: readonly string[] = GODOT_INSTALL_LOCATIONS;

/**
 * Test seam: replace the fixed install locations (e.g. with [] or a temp fake) so the override → install
 * locations → PATH order can be proven hermetically on a host that has Godot installed. `null` restores them.
 */
export function setGodotInstallLocationsForTest(paths: readonly string[] | null): void {
  installLocations = paths ?? GODOT_INSTALL_LOCATIONS;
}

/** The fixed install locations currently consulted (after the override, before PATH). */
export function godotInstallLocations(): readonly string[] {
  return installLocations;
}

function isFile(p: string): boolean {
  try { return statSync(p).isFile(); } catch { return false; }
}

/** Override, then the fixed install locations, then `godot` / `godot4` on PATH. */
export function resolveGodot(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = String(env.SOLOMON_GODOT_BIN ?? '').trim();
  if (configured && existsSync(configured)) return configured;
  const fixed = installLocations.find((p) => existsSync(p));
  if (fixed) return fixed;
  const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of String(env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const name of GODOT_PATH_NAMES) {
      for (const suffix of suffixes) {
        const candidate = join(dir, `${name}${suffix}`);
        if (isFile(candidate)) return candidate;
      }
    }
  }
  return null;
}

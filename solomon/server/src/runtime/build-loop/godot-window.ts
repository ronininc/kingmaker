// The build loop's OPERATOR WINDOW: "play it" opens the finished game in an interactive Godot window.
//
// Kept in its own file on purpose. Every bounded Godot job in the build loop (the headless content check in
// build-loop.ts) walks through the unified admission door; this window does not, and the static
// heavy-spawn-admission-guard judges admission per FILE. Living next to the admitted check, this unadmitted
// spawn would be invisible to the guard; here it is a named allowlist entry (OPERATOR_WINDOW) with its reason.
//
// Why it holds no admission lease: it is an interactive, operator-owned window (detached, closed by the
// operator whenever they like), not a bounded background job. A lease would either leak for the window's
// whole lifetime or be released while it still runs.
import { spawn } from 'node:child_process';
import { resolveGodot } from '../godot-render-lane.js';

/** The Godot binary (SOLOMON_GODOT_BIN, fixed install locations, then PATH), or null. */
export function godotBin(): string | null {
  // The render lane's resolver (SOLOMON_GODOT_BIN, fixed install paths, then PATH) so the build loop,
  // this window and the render/export lanes always agree on whether Godot exists.
  return resolveGodot(process.env);
}

/** Opens the finished game in a Godot window for the operator (detached; the operator closes it). */
export function launchGodotProject(projectDir: string): { ok: boolean; detail: string } {
  const bin = godotBin();
  if (!bin) return { ok: false, detail: 'Godot is not installed.' };
  const child = spawn(bin, ['--path', projectDir], { detached: true, stdio: 'ignore' });
  child.unref();
  return { ok: true, detail: `launched ${projectDir}` };
}

// SHORTCUTS — the macOS `shortcuts` CLI as a generic lane (WP3). The owner's own Shortcuts become
// callable by NAME (mac.run_shortcut, YELLOW: a Shortcut can do anything, so it is always confirmed).
// The name travels as ONE argv element (`shortcuts run <name>`), never through a shell, and must be an
// exact name from `shortcuts list` — no fuzzy guess ever runs a different Shortcut.
import type { MacActionResult } from './backend.js';
import type { MacExec } from './exec.js';

const clean = (s: string): string => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();

export async function listShortcuts(exec: MacExec): Promise<{ ok: boolean; names: string[]; detail: string }> {
  const r = await exec.run('shortcuts', ['list'], { timeoutMs: 15_000 });
  if (r.code !== 0) return { ok: false, names: [], detail: `shortcuts_unavailable: ${clean(r.stderr || r.error || `exit ${r.code}`).slice(0, 200)}` };
  const names = r.stdout.replace(/\r/g, '').split('\n').map(clean).filter(Boolean).slice(0, 500);
  return { ok: true, names, detail: `${names.length} shortcut(s)` };
}

export async function runShortcut(exec: MacExec, name: string): Promise<MacActionResult> {
  const want = clean(name).slice(0, 200);
  if (!want) return { status: 'FAILED', detail: 'Say the name of the Shortcut to run.' };
  const listed = await listShortcuts(exec);
  if (!listed.ok) return { status: 'UNAVAILABLE', detail: listed.detail };
  const exact = listed.names.find((n) => n === want) ?? listed.names.find((n) => n.toLowerCase() === want.toLowerCase());
  if (!exact) {
    const near = listed.names.filter((n) => n.toLowerCase().includes(want.toLowerCase())).slice(0, 5);
    return { status: 'NEEDS_DISAMBIGUATION', detail: `There is no Shortcut named "${want}".`, candidates: near.map((n) => ({ ref: `shortcut:${n}`, role: 'shortcut', label: n, value: null, focused: false, secure: false })) };
  }
  const r = await exec.run('shortcuts', ['run', exact], { timeoutMs: 120_000 });
  return r.code === 0
    ? { status: 'OK', detail: `Ran the Shortcut "${exact}".`, data: { output: clean(r.stdout).slice(0, 2000) } }
    : { status: 'FAILED', detail: `The Shortcut "${exact}" failed: ${clean(r.stderr || `exit ${r.code}`).slice(0, 200)}` };
}

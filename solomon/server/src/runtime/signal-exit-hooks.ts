// ── SIGTERM / SIGINT RUN THE BACKEND'S EXIT CLEANUPS ────────────────────────────────────────────
//
// Node's default action for SIGTERM/SIGINT ends the process WITHOUT emitting 'exit', and the desktop
// shell stops the backend with a plain SIGTERM (desktop/main.mjs stopBackend → child.kill()). The one
// handler always loaded (vision-grounding-florence.ts) re-raises the signal to that default action. So
// every process.once('exit', …) cleanup in the backend never ran on quit: God's Eye's detached Vite
// group, the resident TTS child, live Playwright portal contexts, MCP stdio children. The detached ones
// outlived Solomon — a God's Eye Vite sat at ~0.5 GB for four days on the 8 GB Mac (2026-10-05).
//
// process.exit() emits 'exit' synchronously, so every registered cleanup runs. Exit codes follow the
// shell convention (128 + signal number). Other modules' own signal handlers still run first: this
// listener keeps the count above zero, so the Florence handler disposes its daemon and does not re-raise.

const SIGNAL_EXIT_CODES: Readonly<Record<'SIGINT' | 'SIGTERM', number>> = { SIGINT: 130, SIGTERM: 143 };

type SignalProcess = Pick<NodeJS.Process, 'once' | 'exit'>;

let installed = false;

export function installSignalExitHooks(proc: SignalProcess = process): boolean {
  if (installed) return false;
  installed = true;
  for (const [signal, code] of Object.entries(SIGNAL_EXIT_CODES)) {
    proc.once(signal as NodeJS.Signals, () => { proc.exit(code); });
  }
  return true;
}

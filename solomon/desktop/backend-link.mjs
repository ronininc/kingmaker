// What the Solomon window is told about its local core (the backend on 127.0.0.1:<port>), and when the
// shell may start it. Pure and Electron-free: desktop/main.mjs supplies the facts it holds (the child
// process, the supervision state, one health probe) and tests/backend-link drives every case.
//
// Why it exists (2026-10-06): the window's only view of a dead core was a fetch that never answered,
// so a typed question sat for two minutes and then read "Stopped — it took too long to settle", which
// the owner took for broken research. Main knows the truth (is the child alive, is it listening, is a
// respawn already scheduled, did supervision give up) — the window asks main and says THAT, plainly.

/** @typedef {'up' | 'starting' | 'stopped' | 'quitting'} BackendLinkState */

/**
 * @param {{ processAlive?: boolean, listening?: boolean | null, respawnPending?: boolean,
 *           gaveUp?: boolean, quitting?: boolean, startRequested?: boolean }} facts
 *   listening: true/false from a health probe, null when not probed (a push between probes).
 *   startRequested: the shell has just been asked to start a core that was not running.
 * @returns {{ state: BackendLinkState, line: string }}
 */
export function describeBackendLink(facts = {}) {
  const { processAlive = false, listening = null, respawnPending = false, gaveUp = false, quitting = false, startRequested = false } = facts;
  if (quitting) return { state: 'quitting', line: "Solomon is quitting — its backend is shutting down." };
  // A core that answers its health probe is up, whoever owns it (an adopted core has no child handle here).
  if (listening === true) return { state: 'up', line: "Solomon's backend is running." };
  if (gaveUp) {
    return { state: 'stopped', line: "Solomon's backend isn't running and could not be restarted — quit Solomon and open it again." };
  }
  if (processAlive && listening === null) return { state: 'up', line: "Solomon's backend is running." };
  if (processAlive || respawnPending || startRequested) return { state: 'starting', line: "Solomon's backend isn't running — starting it." };
  return { state: 'stopped', line: "Solomon's backend isn't running." };
}

/**
 * The shell starts the core on the window's behalf only when nothing else will: no live child, no
 * respawn already scheduled by supervision, supervision has not given up (that needs the owner's
 * relaunch), the app is not quitting, and nothing answers on the port.
 */
export function shouldStartBackend(facts = {}) {
  const { processAlive = false, listening = null, respawnPending = false, gaveUp = false, quitting = false } = facts;
  return !processAlive && listening !== true && !respawnPending && !gaveUp && !quitting;
}

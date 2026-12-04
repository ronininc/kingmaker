#!/usr/bin/env tsx
// Engine PROCESS lifecycle proof — the real compute layer under the UI store.
//
// The existing engine-startstop proof exercises the in-memory UI signal
// (activeEnginesStore): "parking" there deletes a Map entry so the orb lamp goes
// dark. That is honest for the UI but starts/stops nothing real. THIS proof drives
// server/src/runtime/engine-process-lifecycle.ts, which spawns and terminates REAL
// OS child processes with real accounting, and it verifies the OS state
// INDEPENDENTLY (process.kill(pid, 0) and `ps`) rather than trusting the module's
// own bookkeeping — so "parking releases compute" is a proven fact, not a claim.
//
// Everything spawned here is a harmless managed node stub (an idle timer) that this
// proof owns and kills itself. It never touches ollama/godot/blender/ffmpeg or any
// real heavy engine or the running backend.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  startEngineProcess,
  parkEngineProcess,
  parkAllEngineProcesses,
  getManagedEngineProcess,
  listManagedEngineProcesses,
  engineComputeReservationMb,
  resolveEngineBudgetMb,
  sampleRssKb,
  isEngineProcessAlive,
  applyEngineProcessEvent,
} from '../../server/src/runtime/engine-process-lifecycle.js';

let n = 0;
function check(id: string, cond: boolean, detail: string): void {
  if (!cond) throw new Error(`${id} FAILED: ${detail}`);
  n += 1;
  console.log(`PASS ${id} ${detail}`);
}

// Independent OS liveness probe — does NOT go through the module under test.
function osPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
// Independent OS presence probe via ps — empty output means the OS has no such pid.
function osPsPresent(pid: number): boolean {
  try {
    const out = execFileSync('ps', ['-o', 'pid=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.trim().length > 0;
  } catch { return false; }
}

// A harmless long-lived child: an idle interval that keeps the process resident.
const IDLE_STUB = ['-e', 'setInterval(() => {}, 1e9);'];
// A stub that ignores SIGTERM, to force the SIGKILL-escalation path.
const STUBBORN_STUB = ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1e9);'];

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON ENGINE PROCESS LIFECYCLE (REAL COMPUTE) PROOF');
  console.log('============================================================\n');

  // ---- Grounded resource budget (from the shared engine catalog) --------------
  check('EPL-01', resolveEngineBudgetMb('reasoning.ollama') === 8 * 1024, `ollama budget resolves to catalog minimum 8GB (${resolveEngineBudgetMb('reasoning.ollama')}MB)`);
  check('EPL-02', resolveEngineBudgetMb('godot') === 8 * 1024, `UI store id 'godot' maps to spatial.godot 8GB budget (${resolveEngineBudgetMb('godot')}MB)`);
  check('EPL-03', resolveEngineBudgetMb('unknown.engine') === 512, `an unknown engine falls back to a conservative default (${resolveEngineBudgetMb('unknown.engine')}MB)`);

  // ---- Start: a real OS process with real accounting --------------------------
  const started = await startEngineProcess('proof.idle', { command: process.execPath, args: IDLE_STUB, memoryBudgetMb: 128 });
  const pid = started.pid!;
  check('EPL-04', typeof pid === 'number' && pid > 0, `startEngineProcess spawned a real child (pid=${pid})`);
  check('EPL-05', started.state === 'running', `the child reached 'running' after the OS confirmed exec (state=${started.state})`);
  check('EPL-06', osPidAlive(pid), 'the OS independently confirms the pid is alive (process.kill(pid,0) succeeds)');
  check('EPL-07', osPsPresent(pid), '`ps` independently lists the pid as a live process');
  check('EPL-08', isEngineProcessAlive('proof.idle'), "the supervisor's own liveness check agrees the engine is alive");

  // ---- Real resident-memory accounting (read from the OS, not invented) -------
  const rss = sampleRssKb(pid);
  check('EPL-09', typeof rss === 'number' && (rss as number) > 0, `a real resident-set sample was read from the OS for the pid (rss=${rss}KB)`);
  check('EPL-10', started.memoryBudgetMb === 128, `the reserved memory budget is accounted (budget=${started.memoryBudgetMb}MB)`);
  check('EPL-11', engineComputeReservationMb() === 128, `compute reservation reflects the live engine (${engineComputeReservationMb()}MB reserved)`);

  // ---- Ordered state-transition log -------------------------------------------
  const phases = started.transitions.map((t) => t.state).join(' -> ');
  check('EPL-12', started.transitions[0].state === 'started' && started.transitions.some((t) => t.state === 'running'), `state transitions are logged in order (${phases})`);

  // ---- Park: the OS process is ACTUALLY gone, compute released ----------------
  const parked = await parkEngineProcess('proof.idle');
  check('EPL-13', parked.parked && parked.pid === pid, `parkEngineProcess terminated the managed process (pid=${parked.pid})`);
  check('EPL-14', !osPidAlive(pid), 'the OS process is ACTUALLY gone after park (process.kill(pid,0) now throws ESRCH)');
  check('EPL-15', !osPsPresent(pid), '`ps` independently confirms the pid no longer exists');
  const afterPark = getManagedEngineProcess('proof.idle');
  check('EPL-16', afterPark?.state === 'parked' && afterPark?.alive === false && afterPark?.rssKb === null, `snapshot shows parked, not alive, no RSS (state=${afterPark?.state}, alive=${afterPark?.alive}, rss=${afterPark?.rssKb})`);
  check('EPL-17', engineComputeReservationMb() === 0, `parking released the reserved compute back to the pool (${engineComputeReservationMb()}MB reserved)`);
  check('EPL-18', parked.releasedBudgetMb === 128, `park reports the released budget (${parked.releasedBudgetMb}MB)`);

  // ---- Idempotent park (safe from any exit path) ------------------------------
  const parkAgain = await parkEngineProcess('proof.idle');
  check('EPL-19', parkAgain.alreadyParked && osPidAlive(pid) === false, 'parking an already-parked engine is a safe no-op');

  // ---- SIGKILL escalation for a process that ignores SIGTERM ------------------
  const stubborn = await startEngineProcess('proof.stubborn', { command: process.execPath, args: STUBBORN_STUB, memoryBudgetMb: 64 });
  const stubbornPid = stubborn.pid!;
  // startEngineProcess resolves on the OS 'spawn' event, which can precede the child's
  // JS installing its SIGTERM handler. Wait for readiness so the escalation path is a
  // genuine "ignores SIGTERM" case and not a startup race.
  await delay(500);
  check('EPL-20', osPidAlive(stubbornPid), `a SIGTERM-ignoring child is running (pid=${stubbornPid})`);
  const killed = await parkEngineProcess('proof.stubborn', { graceMs: 250 });
  check('EPL-21', killed.escalatedToKill === true, 'park escalated to SIGKILL when SIGTERM was ignored');
  check('EPL-22', !osPidAlive(stubbornPid), 'the SIGTERM-ignoring process was still actually terminated (OS confirms gone)');

  // ---- parkAll: the real analogue of resetEngineRuntimeGraph() ----------------
  const a = await startEngineProcess('proof.a', { command: process.execPath, args: IDLE_STUB, memoryBudgetMb: 32 });
  const b = await startEngineProcess('proof.b', { command: process.execPath, args: IDLE_STUB, memoryBudgetMb: 48 });
  check('EPL-23', engineComputeReservationMb() === 80 && osPidAlive(a.pid!) && osPidAlive(b.pid!), `two engines running reserve their combined budget (${engineComputeReservationMb()}MB)`);
  const parkedAll = await parkAllEngineProcesses();
  check('EPL-24', parkedAll.length === 2 && !osPidAlive(a.pid!) && !osPidAlive(b.pid!), 'parkAllEngineProcesses terminated every live process at once');
  check('EPL-25', engineComputeReservationMb() === 0, `after parkAll the whole compute pool is released (${engineComputeReservationMb()}MB reserved)`);

  // ---- Contract bridge: UI-store-shaped runtime phases drive real processes ---
  const viaEvent = await applyEngineProcessEvent({ engine: 'proof.event', phase: 'executing', spec: { command: process.execPath, args: IDLE_STUB, memoryBudgetMb: 16 } }) as { pid: number | null };
  const eventPid = viaEvent.pid!;
  check('EPL-26', osPidAlive(eventPid), `an 'executing' runtime event started a real process via the store-shaped bridge (pid=${eventPid})`);
  await applyEngineProcessEvent({ engine: 'proof.event', phase: 'executed' });
  check('EPL-27', !osPidAlive(eventPid), "a terminal 'executed' event parked it — the OS process is gone");

  // No live engine may leak out of this proof.
  const leaked = listManagedEngineProcesses().filter((p) => p.alive);
  check('EPL-28', leaked.length === 0, `no managed process leaked past the proof (${leaked.length} alive)`);
  assert.equal(engineComputeReservationMb(), 0);

  console.log(`\nENGINE PROCESS LIFECYCLE: ${n}/${n} passed`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

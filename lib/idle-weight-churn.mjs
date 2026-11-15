// Idle scheduling, NOT training/admission. An admitted cancellable local-only worker must be supplied.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { statfs } from 'node:fs/promises';
import { platform, freemem } from 'node:os';
export const WEIGHT_IDLE_MS = 2 * 60 * 60_000;
const MiB = 1024 * 1024;
export function parseHidIdle(text) {
  const m = /"HIDIdleTime"\s*=\s*(\d+)/.exec(String(text));
  const value = m ? Number(m[1]) / 1e6 : NaN;
  return Number.isFinite(value) && value >= 0 ? value : null;
}
// No permission prompt, OS setting modification, network or weight access.
export function createMacIdleObserver({ directory, read = promisify(execFile), disk = statfs,
  hostPlatform = platform, freeMemory = freemem } = {}) {
  return async () => {
    if (hostPlatform() !== 'darwin' || !directory) return null;
    try {
      const opts = { timeout: 1500, maxBuffer: 1024 * 1024, encoding: 'utf8' };
      const [hid, power, pressure, space] = await Promise.all([
        read('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-r', '-d', '1'], opts),
        read('/usr/bin/pmset', ['-g', 'batt'], opts),
        read('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], opts), disk(directory),
      ]);
      return { idleMs: parseHidIdle(hid.stdout), acPower: /Now drawing from 'AC Power'/.test(power.stdout),
        pressureNormal: String(pressure.stdout).trim() === '1',
        diskFreeBytes: Number(space.bavail) * Number(space.bsize), memoryFreeBytes: freeMemory() };
    } catch { return null; }
  };
}
export function idleChurnBlock(s, { minDiskBytes = 512 * MiB, minMemoryBytes = 256 * MiB } = {}) {
  if (!s || !Number.isFinite(s.idleMs) || s.idleMs < 0) return 'activity-unknown';
  if (s.acPower !== true) return 'power-unavailable';
  if (s.pressureNormal !== true) return 'memory-pressure';
  if (!Number.isFinite(s.diskFreeBytes) || s.diskFreeBytes < minDiskBytes) return 'disk-reserve';
  if (!Number.isFinite(s.memoryFreeBytes) || s.memoryFreeBytes < minMemoryBytes) return 'memory-reserve';
  return null;
}
/** Polls actual OS input idle, not app requests. Never schedules before two hours observed
 * in this process. Unknown activity/suspend/clock discontinuity resets that observation.
 * At most one attempt per idle episode (also on failure); no automatic retry storm.
 * Worker MUST honor signal before each bounded operation and kill its subprocess on abort.
 * stop() requests cancellation; settled() confirms worker exit, not merely signal dispatch.
 */
export function createIdleWeightChurn({ observe, run, busy = () => false, log = () => {},
  now = () => performance.now(), idleMs = WEIGHT_IDLE_MS, pollMs = 5000,
  maxRunMs = 15 * 60_000, limits = {}, setIntervalImpl = setInterval, clearIntervalImpl = clearInterval } = {}) {
  if (typeof observe !== 'function' || typeof run !== 'function') throw Error('idle churn requires observer and cancellable local worker');
  if (![idleMs,pollMs,maxRunMs].every(n => Number.isFinite(n) && n > 0) || idleMs < WEIGHT_IDLE_MS) throw Error('invalid idle churn timing');
  let timer, checking = false, stopped = false, previous = null, idleSince = now(), attempted = false;
  let active = null, pending = Promise.resolve(), lastBlock = 'observing';
  const emit = (event, detail) => { try { log(event, detail); } catch {} };
  const cancel = reason => { if (active && !active.controller.signal.aborted) { active.controller.abort(new Error(reason)); emit('idle_weight_churn_cancel', { reason }); } };
  const reset = at => { idleSince = at; attempted = false; };
  const tick = async () => {
    if (checking || stopped) return false;
    checking = true;
    try {
      let s; try { s = await observe(); } catch { s = null; }
      const at = now(); if (stopped) return false;
      const gap = previous && (at < previous.at || at - previous.at > pollMs * 3);
      const returned = previous && Number.isFinite(s?.idleMs) && s.idleMs < previous.idleMs;
      const unknown = !s || !Number.isFinite(s.idleMs) || s.idleMs < 0;
      if (gap || returned || unknown) reset(at);
      previous = unknown ? null : { at, idleMs: s.idleMs };
      lastBlock = gap ? 'observation-gap' : unknown ? 'activity-unknown' : returned ? 'user-returned' : idleChurnBlock(s, limits);
      if (!lastBlock && busy()) lastBlock = 'foreground-busy';
      if (!lastBlock && (s.idleMs < idleMs || at - idleSince < idleMs)) lastBlock = 'not-idle-two-hours';
      if (active && at - active.started >= maxRunMs) lastBlock = 'run-deadline';
      if (lastBlock) { cancel(lastBlock); return false; }
      if (active || attempted) return false;
      attempted = true;
      const job = { controller: new AbortController(), started: at }; active = job;
      pending = Promise.resolve().then(() => {
        job.controller.signal.throwIfAborted();
        return run({ signal: job.controller.signal, localOnly: true, allowDownloads: false });
      }).then(result => emit('idle_weight_churn_result', { cancelled: job.controller.signal.aborted, result }),
        error => emit('idle_weight_churn_error', { cancelled: job.controller.signal.aborted, error: String(error?.message || error) }))
        .finally(() => { if (active === job) active = null; });
      return true;
    } finally { checking = false; }
  };
  return { tick, start() { if (!timer && !stopped) { timer = setIntervalImpl(() => { void tick().catch(e => { cancel('observer-error'); emit('idle_weight_churn_error', { error: String(e) }); }); }, pollMs); timer?.unref?.(); } },
    stop() { stopped = true; if (timer) clearIntervalImpl(timer); timer = null; cancel('stopped'); },
    settled: () => pending, status: () => ({ running: Boolean(active), attempted, blocked: lastBlock, downloadPolicy: 'local-only' }) };
}

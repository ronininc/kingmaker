// Pure, Electron-free pieces of the desktop's background-task delivery (main.mjs owns the wiring).
//
// QUEUED, NOT DROPPED. A finished task's "It's ready — …" line that arrives while a voice turn is in flight,
// voice is degraded, or voice output is re-warming waits here and is spoken once voice is idle again
// (2026-09-28 10:23: `background_task_ready_not_spoken reason:busy state:DEGRADED` — the line was lost).
// Bounded: at most TASK_LINE_QUEUE_MAX lines, each dropped once older than TASK_LINE_MAX_AGE_MS.
export const TASK_LINE_QUEUE_MAX = 10;
export const TASK_LINE_MAX_AGE_MS = 10 * 60_000;
/**
 * @param {object} [o]
 * @param {number} [o.max]
 * @param {number} [o.maxAgeMs]
 * @param {() => number} [o.now]
 * @param {(event: object) => void} [o.log]
 */
export function createTaskLineQueue(o = {}) {
  const max = Number(o.max) > 0 ? Number(o.max) : TASK_LINE_QUEUE_MAX;
  const maxAgeMs = Number(o.maxAgeMs) > 0 ? Number(o.maxAgeMs) : TASK_LINE_MAX_AGE_MS;
  const now = o.now || (() => Date.now());
  const log = (e) => { try { o.log?.(e); } catch { /* diagnostics only */ } };
  let announced = new Set();
  let items = [];
  return {
    get length() { return items.length; },
    /**
     * Queue a finished task's line once. `armedAtMs`: a task that finished before voice was armed is on the
     * board already and is not announced. Returns true when queued.
     */
    enqueue(task, { armedAtMs = 0 } = {}) {
      const id = String(task?.id || '').slice(0, 120);
      const line = String(task?.readyLine || '').slice(0, 600);
      if (!id || !line || announced.has(id)) return false;
      const finishedAt = Date.parse(String(task?.finishedAt || ''));
      if (Number.isFinite(finishedAt) && armedAtMs && finishedAt < armedAtMs - 1_000) return false;
      announced.add(id);
      if (announced.size > 500) announced = new Set([...announced].slice(-200));
      items.push({ id, line, at: now(), deferredLogged: false });
      while (items.length > max) {
        const dropped = items.shift();
        log({ event: 'background_task_ready_not_spoken', taskId: dropped.id, reason: 'queue_full' });
      }
      return true;
    },
    /** The next line still worth speaking (expired lines are dropped and logged), or null. */
    peek() {
      while (items.length && now() - items[0].at > maxAgeMs) {
        const expired = items.shift();
        log({ event: 'background_task_ready_not_spoken', taskId: expired.id, reason: 'expired' });
      }
      return items[0] || null;
    },
    shift() { return items.shift() || null; },
    clear() { items = []; },
  };
}

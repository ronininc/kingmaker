// Correlation belongs to the open UI/CLI transport, not to engine internals.
import { AsyncLocalStorage } from 'node:async_hooks';
const turns = new AsyncLocalStorage();
export const validRequestId = (id) => typeof id === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(id) ? id : null;
export function barEvent(event) {
  const turn = turns.getStore();
  return { ...event, requestId: turn?.open ? turn.id : null };
}
export const barTurnSignal = () => turns.getStore()?.controller.signal;
export function createBarTurnQueue({ write, work = { queued: 0, running: 0 } }) {
  let tail = Promise.resolve();
  const requests = new Map();
  const enqueue = (fn, requestId = null) => {
    const id = validRequestId(requestId);
    const controller = new AbortController();
    if (id) requests.set(id, controller);
    work.queued++;
    const run = () => turns.run({ id, controller, open: true }, async () => {
      work.queued--; work.running++;
      try { if (!controller.signal.aborted) return await fn(); }
      finally {
        const turn = turns.getStore();
        turn.open = false; work.running--;
        if (id) {
          requests.delete(id);
          if (controller.signal.aborted) write({ said: "Request cancelled.", requestId: id });
          write({ turnComplete: true, requestId: id });
        }
      }
    });
    const result = tail.then(run);
    tail = result.catch(() => {}); // one failed request cannot poison subsequent requests
    return result;
  };
  enqueue.cancel = id => requests.get(validRequestId(id))?.abort();
  return enqueue;
}

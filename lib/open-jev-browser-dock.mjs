// Open JEV broker for a browser-side task-and-reply endpoint. The endpoint owns
// the displayed window. The broker carries no browser storage handles or CDP console.
import { createHash, randomUUID } from 'node:crypto';

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,79}$/;
const validId = value => typeof value === 'string' && identifier.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const boundedText = (text, limit) => typeof text === 'string' && text.trim() && Buffer.byteLength(text) <= limit;

export function createOpenJevBrowserDock({ record, authorizeOwnerTask, timeoutMs = 90_000 }) {
  if (typeof record !== 'function' || typeof authorizeOwnerTask !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw Error('BROWSER_DOCK_CONFIGURATION_INVALID');
  }
  const bindings = new Map();
  const busy = new Map();

  function bind({ declaration, window, session, endpoint }) {
    const { seat, origin, taskKinds } = declaration ?? {};
    const url = typeof origin === 'string' ? URL.parse(origin) : null;
    if (!validId(seat) || !validId(window) || !validId(session) ||
        url?.protocol !== 'https:' || origin !== url.origin ||
        !Array.isArray(taskKinds) || !taskKinds.length || !taskKinds.every(validId) ||
        typeof endpoint?.submitTask !== 'function' || bindings.has(seat) ||
        [...bindings.values()].some(binding => binding.window === window)) {
      throw Error('BROWSER_DOCK_DECLARATION_INVALID');
    }
    const pinned = Object.freeze({ seat, origin, taskKinds: Object.freeze([...new Set(taskKinds)].sort()) });
    const declarationHash = hash(JSON.stringify(pinned));
    bindings.set(seat, { declaration: pinned, declarationHash, window, session, submitTask: endpoint.submitTask.bind(endpoint) });
    return pinned;
  }

  async function dispatch({ seat, window, session, taskKind, text, ownerOrder } = {}) {
    const id = randomUUID();
    const binding = bindings.get(seat);
    const route = {
      id, class: 'order', dock: 'k-browser',
      seat: validId(seat) ? seat : null,
      window: validId(window) ? window : null,
      session: validId(session) ? session : null,
      scope: validId(taskKind) ? taskKind : null,
      declarationHash: binding?.declarationHash ?? null,
    };
    // The journal receives the route and result, never the authority proof or
    // task text. If the first write fails, no submission is possible.
    await record({ ...route, stage: 'route' });
    const finish = async (state, reason, answer) => {
      await record({ ...route, stage: 'outcome', state, ...(reason ? { reason } : {}),
        ...(answer ? { answerHash: hash(answer), answerBytes: Buffer.byteLength(answer) } : {}) });
      return { ...route, state, ...(reason ? { reason } : {}), ...(answer ? { answer } : {}) };
    };
    if (!binding || binding.window !== window || binding.session !== session)
      return finish('refused', 'window-or-session-not-bound');
    if (!boundedText(text, 8000) || !binding.declaration.taskKinds.includes(taskKind))
      return finish('refused', 'outside-declared-scope');
    const envelope = Object.freeze({ ...route, origin: binding.declaration.origin, text });
    let approved = false;
    try { approved = await authorizeOwnerTask(ownerOrder, envelope) === true; } catch { /* Fail closed. */ }
    if (!approved) return finish('refused', 'owner-order-not-authorized');
    if (bindings.get(seat) !== binding) return finish('refused', 'binding-changed');
    if (busy.has(window)) return finish('refused', 'window-busy');
    const controller = new AbortController();
    busy.set(window, controller);
    let expired = false;
    let timer;
    const submission = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return binding.submitTask(envelope, controller.signal);
    });
    // Keep the window leased until its endpoint settles, even after the caller
    // receives a timeout. That prevents an overlapping send on a slow endpoint.
    void submission.then(() => busy.delete(window), () => busy.delete(window));
    let reply;
    try {
      reply = await Promise.race([submission, new Promise(resolve => {
        timer = setTimeout(() => {
          expired = true;
          controller.abort();
          resolve(null);
        }, timeoutMs);
      })]);
    } catch {
      return finish('refused', 'endpoint-failed');
    } finally {
      clearTimeout(timer);
    }
    if (expired) return finish('timed-out', 'reply-deadline');
    if (bindings.get(seat) !== binding) return finish('refused', 'binding-changed');
    if (reply?.id !== id || reply.window !== window || reply.session !== session || !boundedText(reply.answer, 24000))
      return finish('refused', 'invalid-or-uncorrelated-reply');
    return finish('answered', null, reply.answer);
  }

  function forget(seat) {
    const binding = bindings.get(seat);
    if (!binding) return false;
    bindings.delete(seat);
    busy.get(binding.window)?.abort();
    return true;
  }
  return Object.freeze({ bind, dispatch, forget });
}

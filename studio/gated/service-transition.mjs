// Orderly hold, cutover and rollback, plus the maintenance handshake. The host
// supplies the real operations; this file owns the order and the failure path.
import { exactKeys } from './owner-gate.mjs';

const release = value => typeof value === 'string' && /^[a-f0-9]{40,64}$/.test(value);
const ops = ['hold', 'drain', 'activate', 'healthy', 'resume'];
export function createServiceTransition({ host, healthChecks = 3 }) {
  if (!ops.every(name => typeof host?.[name] === 'function') || !Number.isInteger(healthChecks) || healthChecks < 1 || healthChecks > 30)
    throw Error('TRANSITION_HOST_INCOMPLETE');
  return async (subject, gateReceipt) => {
    if (gateReceipt?.action !== 'service-transition') throw Error('OWNER_APPROVAL_REQUIRED');
    if (!exactKeys(subject, ['service', 'from', 'to']) || !/^[a-z][a-z0-9-]{1,40}$/.test(subject.service) ||
        !release(subject.from) || !release(subject.to) || subject.from === subject.to) throw Error('TRANSITION_SUBJECT_INVALID');
    const { service, from, to } = subject, trail = [];
    const step = async (name, ...args) => { trail.push(name); return host[name](service, ...args); };
    const settled = async want => { for (let i = 0; i < healthChecks; i += 1) if (await step('healthy', want) !== true) return false; return true; };
    // The recorded starting release must really be the one running, or rollback would restore the wrong thing.
    if (await step('healthy', from) !== true) throw Error('TRANSITION_START_NOT_PROVEN');
    let activated = false;
    try {
      await step('hold'); await step('drain');
      activated = true;
      await step('activate', to);
      if (!await settled(to)) throw Error('TRANSITION_UNHEALTHY');
      await step('resume');
      return { service, release: to, outcome: 'cut-over', trail };
    } catch (cause) {
      try {
        if (activated) { await step('activate', from); if (!await settled(from)) throw Error('unhealthy'); }
        await step('resume');
      } catch { throw Error(`TRANSITION_ROLLBACK_FAILED_HOLDING after ${cause.message}`); }
      return { service, release: from, outcome: activated ? 'rolled-back' : 'not-started', reason: cause.message, trail };
    }
  };
}
/** Maintenance: approve -> every named participant acknowledges -> work -> always release what was acquired. */
export function createMaintenanceHandshake({ participants, work, ackTimeoutMs = 5000 }) {
  return async (subject, gateReceipt) => {
    if (gateReceipt?.action !== 'maintenance') throw Error('OWNER_APPROVAL_REQUIRED');
    if (!exactKeys(subject, ['window', 'participants', 'task']) || !Array.isArray(subject.participants) || !subject.participants.length ||
        new Set(subject.participants).size !== subject.participants.length || !Object.hasOwn(work, subject.task) ||
        subject.participants.some(name => !Object.hasOwn(participants, name))) throw Error('MAINTENANCE_SUBJECT_INVALID');
    const attempted = [], stuck = []; let result, failure;
    const timed = promise => { let timer; return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(Error('timeout')), ackTimeoutMs); })]).finally(() => clearTimeout(timer)); };
    try {
      for (const name of subject.participants) {
        attempted.push(name); // recorded first: a late acknowledgement still gets released
        if (await timed(Promise.resolve().then(() => participants[name].pause(subject.window))) !== true) throw Error(`MAINTENANCE_NOT_ACKNOWLEDGED ${name}`);
      }
      result = await work[subject.task]();
    } catch (error) { failure = error.message; }
    for (const name of attempted.reverse()) try { await timed(Promise.resolve().then(() => participants[name].resume(subject.window))); } catch { stuck.push(name); }
    if (stuck.length) throw Error(`MAINTENANCE_CONTAINED participants still paused: ${stuck.join(', ')}`);
    if (failure) throw Error(failure);
    return { task: subject.task, result: result ?? null, resumed: subject.participants.length };
  };
}

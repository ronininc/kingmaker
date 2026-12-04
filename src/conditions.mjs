// src/conditions.mjs — the condition engine.
//
// Conditions are DATA. A daemon's declared condition set is evaluated against a
// context snapshot; the engine has no side effects and knows nothing about any
// individual daemon. Supported condition types:
//
//   schedule        { type:'schedule', everyMs }                 — fires when the
//                   elapsed time since the baseline/last fire reaches everyMs.
//   pipeline-state  { type:'pipeline-state', stage, op, count }  — fires when the
//                   number of job files in a pipeline stage dir satisfies op/count.
//                   Stage vocabulary is the K Office runner's (see box.mjs).
//   report-arrival  { type:'report-arrival', fromPipeline? }     — fires when a
//                   conclusion report is sitting in the daemon's report inbox.
//   chat-summon     { type:'chat-summon' }                       — fires when this
//                   daemon was explicitly summoned in chat.
//
// CHAT SUMMON IS STRUCTURAL: normalizeConditions() appends a chat-summon
// condition to EVERY daemon's effective set, whether or not the registry entry
// declares one, and a registry entry that tries to disable it is refused at
// validation time (registry.mjs). There is no per-daemon opt-in and no opt-out.

export const CONDITION_TYPES = Object.freeze(['schedule', 'pipeline-state', 'report-arrival', 'chat-summon']);

const OPS = Object.freeze({
  '>=': (a, b) => a >= b,
  '>': (a, b) => a > b,
  '==': (a, b) => a === b,
  '<=': (a, b) => a <= b,
  '<': (a, b) => a < b,
});

/** Validate one declared condition. Throws on anything malformed or unknown. */
export function validateCondition(cond, where = 'condition') {
  if (!cond || typeof cond !== 'object' || Array.isArray(cond)) throw new Error(`${where}: a condition is an object`);
  if (!CONDITION_TYPES.includes(cond.type)) throw new Error(`${where}: unknown condition type: ${cond.type}`);
  if (cond.type === 'chat-summon' && cond.enabled === false) {
    throw new Error(`${where}: chat-summon cannot be disabled — being called in chat always wakes a daemon`);
  }
  if (cond.type === 'schedule' && (!Number.isFinite(cond.everyMs) || cond.everyMs <= 0)) {
    throw new Error(`${where}: a schedule condition names a positive everyMs`);
  }
  if (cond.type === 'pipeline-state') {
    if (typeof cond.stage !== 'string' || !cond.stage) throw new Error(`${where}: a pipeline-state condition names a stage`);
    if (!OPS[cond.op ?? '>=']) throw new Error(`${where}: unknown pipeline-state op: ${cond.op}`);
    if (!Number.isFinite(cond.count) || cond.count < 0) throw new Error(`${where}: a pipeline-state condition names a count >= 0`);
  }
  if (cond.type === 'report-arrival' && cond.fromPipeline !== undefined && typeof cond.fromPipeline !== 'string') {
    throw new Error(`${where}: report-arrival fromPipeline is a pipeline id string`);
  }
  return cond;
}

/**
 * The effective condition set for a daemon: its declared conditions plus the
 * chat-summon condition, added by construction if it was not declared.
 */
export function normalizeConditions(declared = []) {
  if (!Array.isArray(declared)) throw new Error('conditions must be an array');
  const out = declared.map((c, i) => validateCondition(c, `conditions[${i}]`));
  if (!out.some((c) => c.type === 'chat-summon')) out.push({ type: 'chat-summon' });
  return out;
}

/**
 * Evaluate ONE condition against a context:
 *   ctx = {
 *     now,                 // ms epoch for schedule conditions
 *     baselineAt,          // when this daemon's schedule clock started / last fired
 *     pipelineCounts,      // { [stage]: number } for the daemon's own pipeline
 *     inboxReports,        // report objects currently in the daemon's report inbox
 *     summoned,            // true if this daemon was summoned in chat
 *     summonDetail,        // optional { by, message } provenance for a summon
 *   }
 * Returns { type, fired, detail }.
 */
export function evaluateCondition(cond, ctx = {}) {
  switch (cond.type) {
    case 'chat-summon': {
      const fired = ctx.summoned === true;
      return { type: cond.type, fired, detail: fired ? { by: ctx.summonDetail?.by ?? 'chat', message: ctx.summonDetail?.message ?? null } : { reason: 'not summoned' } };
    }
    case 'schedule': {
      const baseline = Number.isFinite(ctx.baselineAt) ? ctx.baselineAt : null;
      const now = Number.isFinite(ctx.now) ? ctx.now : Date.now();
      const elapsed = baseline === null ? 0 : now - baseline;
      const fired = baseline !== null && elapsed >= cond.everyMs;
      return { type: cond.type, fired, detail: { everyMs: cond.everyMs, elapsedMs: elapsed } };
    }
    case 'pipeline-state': {
      const op = cond.op ?? '>=';
      const actual = ctx.pipelineCounts?.[cond.stage] ?? 0;
      const fired = OPS[op](actual, cond.count);
      return { type: cond.type, fired, detail: { stage: cond.stage, op, wanted: cond.count, actual } };
    }
    case 'report-arrival': {
      const reports = Array.isArray(ctx.inboxReports) ? ctx.inboxReports : [];
      const matching = cond.fromPipeline ? reports.filter((r) => r.pipeline === cond.fromPipeline) : reports;
      return { type: cond.type, fired: matching.length > 0, detail: { arrivals: matching.length, from: matching.map((r) => r.pipeline) } };
    }
    default:
      throw new Error(`unknown condition type: ${cond.type}`);
  }
}

/** Evaluate a whole condition set. Returns { fired, evaluations } — fired if ANY condition fired. */
export function evaluateConditions(conditions, ctx = {}) {
  const evaluations = normalizeConditions(conditions).map((c) => evaluateCondition(c, ctx));
  return { fired: evaluations.some((e) => e.fired), evaluations };
}

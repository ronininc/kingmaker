// lib/request-path.mjs — THE REQUEST PATH (sockets spec §7): the layer that decides
// whether to draw at all. The brain socket (lib/brain-socket.mjs) is the draw mechanism;
// this module sits where the routing decision is made, in front of it:
//
//   1. TASK IDENTITY (lib/task-identity.mjs): the incoming task is fingerprinted and
//      looked up in the local corpus BEFORE anything is hunted or dispatched.
//        • SAME by fingerprint → the corpus serves its filed result warm. No hunt fires,
//          no brain is drawn — the hunt-once law: after a hunt, Kingmaker already knows.
//        • SAME by similarity → the task is a rephrasing of a filed one: its method and
//          synthesized set already exist, so the filed method re-executes locally through
//          the socket (pinned to the recorded brain) with NO hunt. A rephrasing gets a
//          fresh answer from the filed method, never a replayed one.
//        • DIFFERENT → the task is new: the hunter seam fires (weights hunter — portions
//          pulled via lib/brain-puller.mjs by the hunter daemon in production), then the
//          socket dispatches through its one selection path.
//   2. WRITE-BACK: a successful dispatch is filed into the corpus (spec §7.4) with the
//      method that served it, so the next occurrence of the task is a corpus hit.
//      Failures are never filed.
//
// The hunter is a seam (`hunt`), not a hard dependency: the request path's contract with
// it is "given a new task and its identity, prepare what the task needs". THE PRODUCTION
// BINDING of that seam is lib/production-hunter.mjs (createProductionHunter /
// createProductionRequestPath): a DIFFERENT verdict pulls a real portion of the serving
// brain through lib/brain-puller.mjs's pullPortion and the authenticated access layer —
// the same code path proven live against the real private repo (commit 5251d1f).
// Absent a hunter, a DIFFERENT task still dispatches (the socket's brains may already
// be installed) and the envelope says huntFired: false.
//
// Tool registration (the wiring doctrine — a capability is not done until the tool-calling
// layer can call it): requestPathTools() registers kingmaker_task_identity (read a task's
// identity verdict) and kingmaker_run_task (run one task through this path) in the same
// lib/tool-call.mjs descriptor shape as the socket's tools, and runRequestPathTool()
// executes them behind the registered-schema check, exactly like runSocketTool().

import { createTaskCorpus } from './task-identity.mjs';

/**
 * Build the request path.
 *   socket:  a brain socket (lib/brain-socket.mjs createBrainSocket result).
 *   corpus:  a task corpus (lib/task-identity.mjs createTaskCorpus result); a persisted
 *            default corpus is created when not given.
 *   hunt:    optional async (task, identity) => prep — the weights-hunter seam, fired
 *            ONLY on a DIFFERENT verdict, before dispatch.
 *   sessionId: passed through to socket dispatch governance.
 */
export function createRequestPath({ socket, corpus = null, hunt = null, sessionId = 'request-path' } = {}) {
  if (!socket || typeof socket.dispatch !== 'function') throw new Error('request-path: a brain socket is required');
  const theCorpus = corpus ?? createTaskCorpus();

  /**
   * Run one task: { text, role?, lane?, inputs? } (the task-identity task shape; `role`
   * selects the socket dispatch role, default 'writer' — the text-power role).
   * Envelope: { ok, servedFrom: 'corpus'|'corpus-method'|'dispatch', identity, huntFired,
   * hunt?, result | reason, via?, kind?, model? }.
   */
  async function run(taskInput) {
    // One normalized task throughout: the role the identity signature signs is the role
    // the socket actually dispatches under (default 'writer', the text-power role).
    const task = { ...taskInput, role: taskInput?.role ?? 'writer' };
    const role = task.role;
    const identity = theCorpus.lookup(task);
    if (identity.verdict === 'SAME' && identity.via === 'fingerprint') {
      theCorpus.noteServed(identity.entry);
      return {
        ok: true, servedFrom: 'corpus', identity: brief(identity), huntFired: false,
        via: identity.entry.method.via, kind: identity.entry.method.kind, model: identity.entry.method.model,
        result: identity.entry.result,
      };
    }
    if (identity.verdict === 'SAME' && identity.via === 'similarity') {
      // Re-execute the filed method locally: pinned to the brain that served the filed
      // task when it is a library brain (a battery method is not re-drawn warm — a pack
      // draw is metered money and egress; the socket selects locally instead).
      const method = identity.entry.method;
      const pin = method.kind === 'library' && method.via ? { id: method.via } : {};
      const r = await socket.dispatch({ ...pin, role, sessionId, messages: [{ role: 'user', content: task.text }] });
      if (!r.ok) return { ok: false, servedFrom: 'corpus-method', identity: brief(identity), huntFired: false, via: r.via ?? method.via, kind: r.kind ?? method.kind, stage: r.stage, reason: r.reason };
      theCorpus.noteServed(identity.entry);
      return { ok: true, servedFrom: 'corpus-method', identity: brief(identity), huntFired: false, via: r.via, kind: r.kind, model: r.model, result: { text: r.text, usage: r.usage } };
    }
    // DIFFERENT — the task is new. The hunter fires first (fresh pull path), then the
    // socket dispatches through its one selection path; a success is written back.
    let huntResult = null;
    if (hunt) huntResult = await hunt(task, brief(identity));
    const r = await socket.dispatch({ role, sessionId, messages: [{ role: 'user', content: task.text }] });
    if (!r.ok) return { ok: false, servedFrom: 'dispatch', identity: brief(identity), huntFired: Boolean(hunt), hunt: huntResult, via: r.via, kind: r.kind, stage: r.stage, reason: r.reason };
    const entry = theCorpus.record(task, r);
    return {
      ok: true, servedFrom: 'dispatch', identity: brief(identity), huntFired: Boolean(hunt), hunt: huntResult,
      via: r.via, kind: r.kind, model: r.model, result: { text: r.text, usage: r.usage }, filedAs: entry.fingerprint,
    };
  }

  return { run, corpus: theCorpus, socket };
}

/** The identity verdict as the envelope carries it (no corpus entry body — its fingerprint says which). */
const brief = (identity) => ({
  verdict: identity.verdict, via: identity.via, score: identity.score,
  fingerprint: identity.fingerprint, matchedFingerprint: identity.entry?.fingerprint ?? null,
  signature: identity.signature,
});

/** The request path's registration with the tool-calling layer (lib/tool-call.mjs shape). */
export function requestPathTools() {
  return [
    {
      type: 'function',
      function: {
        name: 'kingmaker_task_identity',
        description: 'Read the router\'s task-identity verdict for a task: SAME (the local corpus already holds this task — by exact fingerprint or by near-match similarity) or DIFFERENT (a fresh hunt/pull is required). Read-only: fires no hunt and dispatches nothing.',
        parameters: {
          type: 'object',
          properties: {
            task: { type: 'string', description: 'the task text to fingerprint' },
            role: { type: 'string', description: 'the role the task would be dispatched under, when known' },
          },
          required: ['task'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'kingmaker_run_task',
        description: 'Run one task through the Kingmaker request path: task identity first (a corpus hit is served warm with no hunt), the weights-hunter seam and the brain socket only for a task the corpus does not hold. A successful fresh run is filed into the corpus.',
        parameters: {
          type: 'object',
          properties: {
            task: { type: 'string', description: 'the task text to run' },
            role: { type: 'string', description: 'the role to select a brain for (default writer)' },
          },
          required: ['task'],
        },
      },
    },
  ];
}

/** Execute a registered request-path tool by name, behind the registered-schema check. */
export async function runRequestPathTool(path, name, args = {}) {
  const { fitsSchema } = await import('./tool-call.mjs');
  const tool = requestPathTools().find((t) => t.function.name === name);
  if (!tool) return { ok: false, reason: `unknown request-path tool: ${name}` };
  if (!fitsSchema(args, tool.function.parameters)) return { ok: false, reason: `arguments do not fit the registered schema of ${name}` };
  const task = { text: String(args.task ?? ''), role: args.role ?? undefined };
  if (name === 'kingmaker_task_identity') {
    const identity = path.corpus.lookup(task);
    return { ok: true, identity: brief(identity) };
  }
  return path.run(task);
}

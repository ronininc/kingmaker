// lib/runner.mjs — K Office: the daemon runner. Job one of the autonomy loop (docs/AUTONOMY-LOOP-SPEC.md
// §5, build order #1): the first piece of the office that WORKS a pipeline instead of only staffing it.
//
// A daemon here is not a cloud agent. It is a local file pipeline: job files land in an inbox folder, the
// runner claims one by moving it, does the stage's work, and moves the same file to its outcome folder.
// The job file is the item's ONE representation — it is never copied between folders, only moved, and it
// accumulates its own record (claimed by which token, what it produced, how it failed) as it travels.
//
// The rules baked in here, none of them optional:
//   • The token IS the permission. Before a job runs, the runner re-verifies its seat token against the
//     office store for the job's declared capability AND the job's seat — every job, every time, so a
//     token revoked or expired mid-flight stops the floor at the next job (revocation is the brake).
//     Verification fails closed: expired, revoked, forged, mis-scoped, or addressed to another seat —
//     all the same answer: the job is refused, the refusal is ledgered, the job file moves to refused/.
//   • Proposals only. No handler in this module sends anything, buys anything, or reaches the network:
//     the built-in handlers are local read-only probes. A job declaring an *:execute capability is
//     refused on sight — no token can hold one (minting one throws), so no job may ask for one. A job
//     whose work hits a reserved item does not improvise: its handler returns a proposal, the runner
//     ledgers it and parks the job; the escalation loop (spec §3) is a later build on this record.
//   • The adopted brain manifest bounds the floor (Slice 2, lib/brain-manifest.mjs). Once Kingmaker's
//     signed manifest is adopted, a job whose capability the manifest does not declare is refused at
//     the gate with the manifest cited — the manifest is the brain's published word on what the
//     office may be asked to do. Before any adoption the gate is the token alone, exactly as Slice 1
//     left it; adoption is a state the office enters, and re-adoption replaces it wholesale.
//   • Asked once, never twice. Before an instruction-class proposal parks, the runner consults the
//     standing-rule record (lib/standing-rules.mjs, spec §4): a case the owner already answered —
//     scope + subject — proceeds under that recorded decision through the handler's own proceed path,
//     and the application is ledgered with the rule's id. Reserved classes never take this path: the
//     §2 list escalates every time, standing rule or no standing rule.
//   • Every outcome is ledgered in the office's one append-only ledger (the store's own writer, the
//     existing event style): job-claimed / job-completed / job-failed / job-refused / job-parked, plus
//     the proposal / proposal-outcome event classes the autonomy spec calls for (its §5, gap 2).
//
// Pipeline layout (one folder tree under the office store's dir, created lazily):
//   pipeline/inbox/    queued job files, <id>.json
//   pipeline/claimed/  claimed by a runner, work in flight (a crash leaves the job here, visible)
//   pipeline/done/     completed, result recorded in the file
//   pipeline/failed/   failed, error recorded in the file
//   pipeline/refused/  refused before running (bad token, wrong seat, execute capability), reason recorded
//   pipeline/parked/   parked on a ledgered proposal, waiting on the owner's word

import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSeat } from './k-office.mjs';
import { loadAdoptedManifest } from './brain-manifest.mjs';
import { findStandingRule, recordStandingRule } from './standing-rules.mjs';

export const K_OFFICE_JOB_SCHEMA = 'kingmaker.k-office/job/1';

/** The pipeline's folders, in pipeline order. */
export const PIPELINE_STATES = Object.freeze(['inbox', 'claimed', 'done', 'failed', 'refused', 'parked']);

/**
 * The reserved classes a proposal can name (docs/AUTONOMY-LOOP-SPEC.md §2 — Robbie's list), plus
 * 'instruction' for the §4 case where no standing rule covers the work, plus 'money-offer' for the
 * Addendum 1 monetization proposals the daily money call carries (permission to turn something into
 * money — an offer asking for his yes, not a spend asking for release). A proposal names exactly one.
 */
export const PROPOSAL_CLASSES = Object.freeze([
  'money-out', 'key-lifecycle', 'public-publishing', 'denylist', 'irreversible', 'instruction', 'money-offer',
]);

/** The outcomes a proposal can be resolved with on the owner's word (spec §3, step 4). */
export const PROPOSAL_OUTCOMES = Object.freeze(['consented', 'denied', 'deferred', 'instructed']);

/** The pipeline folder tree under `root`. */
export function pipelineDirs(root) {
  return Object.freeze(Object.fromEntries(['root', ...PIPELINE_STATES].map((s) => [s, s === 'root' ? root : join(root, s)])));
}

/** The default pipeline root: the `pipeline/` folder beside the office store's own state. */
export const defaultPipelineRoot = (store) => join(store.dir, 'pipeline');

const writeJob = (dir, name, job) => writeFileSync(join(dir, name), `${JSON.stringify(job, null, 2)}\n`);

/**
 * Queue a job into the pipeline inbox. The job names the seat that must do it, the ONE capability the
 * runner's token must hold for it, and a handler kind. Returns the queued job record (its file is the
 * one representation; the id and filename are how the office refers to it from here on).
 */
export function enqueueJob(root, { seat, capability, kind, params = {} } = {}, { now = Date.now } = {}) {
  if (!getSeat(seat)) throw new Error(`unknown seat: ${seat}`);
  if (typeof capability !== 'string' || !capability) throw new Error('a job declares the capability it runs under');
  if (typeof kind !== 'string' || !kind) throw new Error('a job names its handler kind');
  const dirs = pipelineDirs(root);
  mkdirSync(dirs.inbox, { recursive: true });
  const id = `job-${randomBytes(9).toString('base64url')}`;
  const job = { schema: K_OFFICE_JOB_SCHEMA, id, seat, capability, kind, params, state: 'queued', queuedAt: now() };
  const tmp = join(dirs.inbox, `.${id}.tmp`);
  writeJob(dirs.inbox, `.${id}.tmp`, job);
  renameSync(tmp, join(dirs.inbox, `${id}.json`)); // atomic arrival: the runner never reads a half-written job
  return job;
}

/**
 * Write a proposal to the office ledger (spec §3, step 1): what it is, which reserved class it falls
 * in, the evidence behind it, and which pipeline stage waits on it. An instruction-class proposal
 * (spec §4) also names its `case` — { scope, subject } — the key a standing rule covers; without it,
 * the owner's answer can resolve the proposal but can never become a rule. Returns the proposal id —
 * the one representation of the pending decision; outcomes are written against it with
 * recordProposalOutcome, and instruction answers land as rules through recordInstruction.
 */
export function recordProposal(store, { job = null, seat = null, reservedClass, summary, evidence = null, stage = null, case: caseKey = null } = {}) {
  if (!store || typeof store.ledger !== 'function') throw new Error('recordProposal needs an office store');
  if (!PROPOSAL_CLASSES.includes(reservedClass)) throw new Error(`unknown proposal class: ${reservedClass}`);
  if (typeof summary !== 'string' || !summary) throw new Error('a proposal says what it is');
  if (caseKey !== null && (typeof caseKey !== 'object' || typeof caseKey.scope !== 'string' || !caseKey.scope || typeof caseKey.subject !== 'string' || !caseKey.subject)) {
    throw new Error('a proposal case names its scope and its subject');
  }
  const proposal = `prop-${randomBytes(9).toString('base64url')}`;
  store.ledger({ type: 'proposal', proposal, job, seat, class: reservedClass, summary, evidence, stage, case: caseKey });
  return proposal;
}

/**
 * Write the owner's spoken outcome back against a proposal (spec §3, step 4): consented, denied,
 * deferred, or instructed. The write-back is a ledger event like everything else the office does.
 */
export function recordProposalOutcome(store, { proposal, outcome, note = null } = {}) {
  if (!store || typeof store.ledger !== 'function') throw new Error('recordProposalOutcome needs an office store');
  if (typeof proposal !== 'string' || !proposal) throw new Error('an outcome names its proposal');
  if (!PROPOSAL_OUTCOMES.includes(outcome)) throw new Error(`unknown proposal outcome: ${outcome}`);
  store.ledger({ type: 'proposal-outcome', proposal, outcome, note });
}

/**
 * Relay the owner's spoken answer to an instruction-class proposal (spec §4): Kingmaker hears the
 * answer on the call and hands it here. The outcome is written back against the proposal
 * ('instructed'), and the answer becomes a standing rule in the one record (lib/standing-rules.mjs),
 * its scope and subject taken from the proposal's own case — so provenance is structural, not
 * re-typed: the rule names the proposal that produced it, and the call when the relay names one.
 * Only an instruction proposal carrying a case can be answered this way; anything else throws.
 * Returns the recorded rule.
 */
export function recordInstruction(store, { proposal, decision, call = null, note = null } = {}) {
  if (!store || typeof store.ledger !== 'function' || !store.dir) throw new Error('recordInstruction needs an office store');
  if (typeof proposal !== 'string' || !proposal) throw new Error('an instruction names its proposal');
  let asked = null;
  try {
    for (const line of readFileSync(join(store.dir, 'office-ledger.jsonl'), 'utf8').trim().split('\n')) {
      const event = JSON.parse(line);
      if (event.type === 'proposal' && event.proposal === proposal) asked = event;
    }
  } catch { /* no ledger yet — the proposal cannot be found in it either way */ }
  if (!asked) throw new Error(`unknown proposal: ${proposal}`);
  if (asked.class !== 'instruction') throw new Error(`proposal ${proposal} is ${asked.class}, not instruction — its outcome is consent, denial, or deferral, never a standing rule`);
  if (!asked.case) throw new Error(`proposal ${proposal} names no case — its answer resolves it but cannot become a standing rule`);
  recordProposalOutcome(store, { proposal, outcome: 'instructed', note });
  return recordStandingRule(store, {
    scope: asked.case.scope, subject: asked.case.subject, decision,
    provenance: { proposal, call },
  });
}

/**
 * The proof job: a read-only inventory of one local directory (top level only — names, kinds, sizes).
 * It exists to prove the loop, token to ledger, and it is the shape every future probe follows:
 * local files in, a record out, nothing sent anywhere.
 */
async function directoryInventory(job) {
  const path = job.params?.path;
  if (typeof path !== 'string' || !path) throw new Error('directory-inventory needs params.path');
  const entries = readdirSync(path, { withFileTypes: true })
    .map((d) => {
      const type = d.isDirectory() ? 'directory' : d.isSymbolicLink() ? 'symlink' : d.isFile() ? 'file' : 'other';
      return { name: d.name, type, size: type === 'directory' ? null : lstatSync(join(path, d.name)).size };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { result: { path, entries }, summary: { path, count: entries.length } };
}

export const BUILTIN_HANDLERS = Object.freeze({ 'directory-inventory': directoryInventory });

/**
 * Create a runner: one daemon, holding ONE seat token, working the pipeline at `root` (default: the
 * store's pipeline folder). `handlers` extends/replaces the built-ins by kind. The runner never mints —
 * Kingmaker hands it the token, once, and the store's verification is re-checked before every job.
 */
export function createRunner({ store, token, root = null, handlers = {}, now = Date.now } = {}) {
  if (!store || typeof store.verify !== 'function') throw new Error('createRunner needs an office store');
  const dirs = pipelineDirs(root ?? defaultPipelineRoot(store));
  const allHandlers = { ...BUILTIN_HANDLERS, ...handlers };
  const ensureDirs = () => { for (const s of PIPELINE_STATES) mkdirSync(dirs[s], { recursive: true }); };

  const settle = (name, job, state, patch, event) => {
    const settled = { ...job, ...patch, state, settledAt: now() };
    writeJob(dirs.claimed, name, settled);
    renameSync(join(dirs.claimed, name), join(dirs[state], name));
    store.ledger(event);
    return { job: job.id, outcome: state };
  };

  const refuse = (name, job, reason) => {
    writeJob(dirs.inbox, name, { ...job, state: 'refused', refusal: reason, settledAt: now() });
    renameSync(join(dirs.inbox, name), join(dirs.refused, name));
    store.ledger({ type: 'job-refused', job: job.id, seat: job.seat ?? null, kind: job.kind ?? null, reason });
    return { job: job.id, outcome: 'refused', reason };
  };

  async function processOne(name) {
    const inboxPath = join(dirs.inbox, name);
    let job;
    try {
      job = JSON.parse(readFileSync(inboxPath, 'utf8'));
      if (!job || typeof job !== 'object' || !job.id || !job.seat || !job.capability || !job.kind) throw new Error('job file is missing id/seat/capability/kind');
      if (!getSeat(job.seat)) throw new Error(`unknown seat: ${job.seat}`);
    } catch (err) {
      // A malformed job can never run, but it is still the office's record: file it under failed/.
      const stub = { id: name.replace(/\.json$/, ''), state: 'failed', error: `malformed job file: ${err.message}` };
      try { writeJob(dirs.inbox, name, stub); renameSync(inboxPath, join(dirs.failed, name)); } catch { /* already gone */ }
      store.ledger({ type: 'job-failed', job: stub.id, error: stub.error });
      return { job: stub.id, outcome: 'failed', reason: stub.error };
    }

    // Proposals only, enforced before any verification: no token can hold an execute capability, so
    // a job asking for one is refused on sight rather than run through a check that cannot pass.
    if (String(job.capability).endsWith(':execute')) {
      return refuse(name, job, `capability ${job.capability} refused: no seat executes — proposals only`);
    }

    // The token is the permission, re-verified for THIS job: scope, expiry, revocation, and the seat
    // the job is addressed to. Any failure refuses the job and ledgers the refusal.
    const v = store.verify(token, { capability: job.capability });
    if (!v.ok) return refuse(name, job, v.reason);
    if (v.claims.seat !== job.seat) {
      return refuse(name, job, `job is addressed to seat ${job.seat}; this runner holds ${v.claims.seat}`);
    }

    // The adopted brain manifest's say (Slice 2): a capability Kingmaker's published manifest does
    // not declare is not the office's to run, however good the token is. The refusal cites the
    // manifest so the record shows WHICH published word the gate enforced.
    const adopted = loadAdoptedManifest(store.dir);
    if (adopted && !adopted.tools.some((t) => t.capability === job.capability)) {
      return refuse(name, job, `capability ${job.capability} is not declared in the adopted brain manifest ${adopted.manifestId} (v${adopted.version}) — the gate runs on the manifest Kingmaker published`);
    }

    // Claim by moving the file. If it vanished, another runner took it — not an error, not ours.
    try { renameSync(inboxPath, join(dirs.claimed, name)); } catch { return { job: job.id, outcome: 'skipped' }; }
    const claimed = { ...job, state: 'claimed', claimedAt: now(), jti: v.claims.jti };
    writeJob(dirs.claimed, name, claimed);
    store.ledger({ type: 'job-claimed', job: job.id, seat: job.seat, kind: job.kind, jti: v.claims.jti });

    const handler = allHandlers[job.kind];
    if (!handler) {
      return settle(name, claimed, 'failed', { error: `no handler for job kind: ${job.kind}` },
        { type: 'job-failed', job: job.id, seat: job.seat, kind: job.kind, error: `no handler for job kind: ${job.kind}` });
    }

    try {
      let out = await handler(job, { store, claims: v.claims, now });
      let appliedRule = null;
      if (out && typeof out === 'object' && out.proposal && out.proposal.reservedClass === 'instruction'
        && out.proposal.case && typeof out.proceed === 'function') {
        // Before this becomes a question for the owner, the standing-rule record gets its say
        // (spec §4): a case a live rule covers is not a question anymore. The handler's own proceed
        // path does the work under the recorded decision; if it comes back still holding a proposal,
        // the case is parked on that instead. Reserved classes never reach this check — they park.
        const rule = findStandingRule(store.dir, out.proposal.case);
        if (rule) {
          const resumed = await out.proceed(rule.decision, { rule, store, claims: v.claims, now });
          if (!(resumed && typeof resumed === 'object' && resumed.proposal)) {
            appliedRule = rule;
            out = resumed;
            store.ledger({ type: 'rule-applied', rule: rule.id, job: job.id, seat: job.seat, subject: rule.subject });
          } else {
            out = resumed;
          }
        }
      }
      if (out && typeof out === 'object' && out.proposal) {
        // The work hit a reserved item (or an instruction case no rule covers): ledger the proposal,
        // park the job, keep the floor moving.
        const proposal = recordProposal(store, { job: job.id, seat: job.seat, stage: job.kind, ...out.proposal });
        return settle(name, claimed, 'parked', { proposal, proposalDetail: out.proposal },
          { type: 'job-parked', job: job.id, seat: job.seat, kind: job.kind, proposal });
      }
      const result = out && typeof out === 'object' && 'result' in out ? out.result : out ?? null;
      const summary = out && typeof out === 'object' && 'summary' in out ? out.summary : null;
      return settle(name, claimed, 'done', appliedRule ? { result, standingRule: appliedRule.id } : { result },
        { type: 'job-completed', job: job.id, seat: job.seat, kind: job.kind, summary, ...(appliedRule ? { rule: appliedRule.id } : {}) });
    } catch (err) {
      return settle(name, claimed, 'failed', { error: err.message },
        { type: 'job-failed', job: job.id, seat: job.seat, kind: job.kind, error: err.message });
    }
  }

  /** One poll pass: work every job currently in the inbox, in filename order. Returns the outcomes. */
  async function tick() {
    ensureDirs();
    const outcomes = [];
    for (const name of readdirSync(dirs.inbox).filter((n) => n.endsWith('.json')).sort()) {
      outcomes.push(await processOne(name));
    }
    return outcomes;
  }

  let timer = null;
  return Object.freeze({
    dirs,
    tick,
    /** Poll on an interval until stop()ed. The first pass runs immediately. */
    start({ intervalMs = 1000 } = {}) {
      if (timer) return;
      void tick();
      timer = setInterval(() => { void tick(); }, intervalMs);
      timer.unref?.();
    },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    get running() { return timer !== null; },
  });
}

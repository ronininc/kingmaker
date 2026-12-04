// src/box.mjs — the Box: Pandora's box, as a runtime.
//
//   - Every pipeline has exactly ONE daemon (registry.mjs refuses a second).
//   - Daemons idle on their background task descriptor under standing authority
//     and ACT only when a condition fires (conditions.mjs evaluates the data).
//   - Chat summon is a condition of every daemon by construction.
//   - A job wakes ONLY the daemons for the pipelines it names. Every wake — and
//     every daemon that was checked and NOT woken — lands in the run receipt,
//     so selective wake is provable, not asserted.
//   - Multi-stage jobs chain by REPORTS: a stage writes a conclusion report
//     into the next daemon's report inbox; the next daemon may run only when
//     its report-arrival condition actually fires on that report, and its
//     handler receives the report ONLY — never the previous stage's input.
//   - Reserved-set actions are never executed. A job requesting one is parked
//     (its job file moves to the pipeline's parked/ dir) and reported.
//   - Surface: an instant job returns ONLY { jobId, status, result }. A long
//     job returns { jobId, status, handle }; its real state is read back with
//     jobState() / evidenceFeed(), both derived from the filesystem and the
//     ledger — no theater, no simulated progress.
//
// Pipeline stage vocabulary is the K Office runner's, verbatim
// (~/workspace/k-office/lib/runner.mjs, PIPELINE_STATES):
//   inbox / claimed / done / failed / refused / parked
// Each pipeline gets that stage-dir tree under stateRoot/pipelines/<pipeline>/,
// and a job file is moved — never copied — between stage dirs as it travels.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { evaluateCondition, evaluateConditions } from './conditions.mjs';
import { validateRegistry, withDaemon } from './registry.mjs';
import { readReports, writeReport } from './reports.mjs';

export const PIPELINE_STATES = Object.freeze(['inbox', 'claimed', 'done', 'failed', 'refused', 'parked']);
export const JOB_SCHEMA = 'kingmaker.box/job/1';

/** Reserved set (SPEC standing bounds + K Office PROPOSAL_CLASSES): never executed by a daemon. */
export const RESERVED_ACTIONS = Object.freeze({
  'money': 'money-out', 'money-out': 'money-out', 'pay': 'money-out', 'payment': 'money-out', 'spend': 'money-out',
  'keys': 'key-lifecycle', 'key-lifecycle': 'key-lifecycle', 'signing': 'key-lifecycle', 'mint-key': 'key-lifecycle', 'rotate-key': 'key-lifecycle',
  'publishing': 'public-publishing', 'publish': 'public-publishing', 'public-publishing': 'public-publishing', 'post-public': 'public-publishing',
  'denylist': 'denylist', 'deny': 'denylist', 'ban': 'denylist',
  'destructive': 'irreversible', 'irreversible': 'irreversible', 'wipe': 'irreversible', 'delete-permanent': 'irreversible',
});

export function reservedClassFor(job) {
  const action = job?.action ?? job?.input?.action ?? job?.input?.requestedAction ?? null;
  if (typeof action !== 'string') return null;
  return RESERVED_ACTIONS[action.trim().toLowerCase()] ?? null;
}

const id = (prefix) => `${prefix}-${randomBytes(9).toString('base64url')}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Box {
  constructor({ stateRoot, registry, now = Date.now } = {}) {
    if (typeof stateRoot !== 'string' || !stateRoot) throw new Error('Box needs a stateRoot directory');
    this.stateRoot = stateRoot;
    this.now = now;
    this.registry = validateRegistry(registry);
    this.handlers = new Map();       // pipeline -> async (ctx) => { conclusions, artifacts?, result, verdict? }
    this.jobs = new Map();           // jobId -> job record
    this.receipts = [];              // in-memory mirror of the ledger
    this.activations = new Map();    // daemon -> activation record
    mkdirSync(join(stateRoot, 'pipelines'), { recursive: true });
    mkdirSync(join(stateRoot, 'inboxes'), { recursive: true });
    this.ledgerPath = join(stateRoot, 'ledger.jsonl');
    for (const entry of this.registry.daemons) this.#initDaemon(entry);
  }

  #initDaemon(entry) {
    for (const stage of PIPELINE_STATES) mkdirSync(join(this.stateRoot, 'pipelines', entry.pipeline, stage), { recursive: true });
    mkdirSync(this.inboxDir(entry.daemon), { recursive: true });
    mkdirSync(join(this.inboxDir(entry.daemon), 'consumed'), { recursive: true });
    this.activations.set(entry.daemon, {
      daemon: entry.daemon, pipeline: entry.pipeline,
      started: false, wakeCount: 0, backgroundRuns: 0, handlerRuns: 0,
      lastWakeCause: null, lastWakeAt: null, registeredAt: this.now(), scheduleBaselineAt: this.now(),
    });
  }

  inboxDir(daemon) { return join(this.stateRoot, 'inboxes', daemon); }
  stageDir(pipeline, stage) { return join(this.stateRoot, 'pipelines', pipeline, stage); }
  daemonFor(pipeline) { return this.registry.daemons.find((d) => d.pipeline === pipeline) ?? null; }
  entryFor(ref) { return this.registry.daemons.find((d) => d.daemon === ref || d.pipeline === ref) ?? null; }

  ledger(event) {
    const stamped = { at: this.now(), ...event };
    this.receipts.push(stamped);
    appendFileSync(this.ledgerPath, `${JSON.stringify(stamped)}\n`);
    return stamped;
  }

  /** Register a work handler for a pipeline. Handlers are code; the registry is data. */
  setHandler(pipeline, fn) {
    if (!this.daemonFor(pipeline)) throw new Error(`no daemon owns pipeline "${pipeline}"`);
    if (typeof fn !== 'function') throw new Error('a handler is a function');
    this.handlers.set(pipeline, fn);
    return this;
  }

  /** register_daemon tool backing: validated by the registry — a second daemon for a pipeline is refused. */
  registerDaemon(entry) {
    this.registry = withDaemon(this.registry, entry); // throws on duplicate pipeline/daemon
    const frozen = this.daemonFor(entry.pipeline);
    this.#initDaemon(frozen);
    this.ledger({ type: 'daemon-registered', daemon: frozen.daemon, pipeline: frozen.pipeline, via: 'register_daemon' });
    return { daemon: frozen.daemon, pipeline: frozen.pipeline, conditions: frozen.conditions.map((c) => c.type) };
  }

  pipelineCounts(pipeline) {
    const counts = {};
    for (const stage of PIPELINE_STATES) {
      try { counts[stage] = readdirSync(this.stageDir(pipeline, stage)).filter((n) => n.endsWith('.json')).length; }
      catch { counts[stage] = 0; }
    }
    return counts;
  }

  #wake(entry, cause, detail = {}) {
    const act = this.activations.get(entry.daemon);
    act.started = true; act.wakeCount += 1; act.lastWakeCause = cause; act.lastWakeAt = this.now();
    this.ledger({ type: 'daemon-woken', daemon: entry.daemon, pipeline: entry.pipeline, cause, ...detail });
    return act;
  }

  /**
   * Evaluate every daemon's conditions against real state (schedule clock,
   * pipeline stage-dir counts, report inboxes). Daemons whose conditions fire
   * are woken for their BACKGROUND task only — no job handler runs here.
   * Daemons whose conditions do not fire are recorded as checked-and-idle in
   * the receipt: that record is the idle half of the selective-wake proof.
   */
  tick({ summoned = [] } = {}) {
    const outcomes = [];
    for (const entry of this.registry.daemons) {
      const act = this.activations.get(entry.daemon);
      const ctx = {
        now: this.now(), baselineAt: act.scheduleBaselineAt,
        pipelineCounts: this.pipelineCounts(entry.pipeline),
        inboxReports: readReports(this.inboxDir(entry.daemon)).map((r) => r.report),
        summoned: summoned.includes(entry.daemon) || summoned.includes(entry.pipeline),
      };
      const { fired, evaluations } = evaluateConditions(entry.conditions, ctx);
      if (fired) {
        const causes = evaluations.filter((e) => e.fired).map((e) => e.type);
        // A pure schedule wake re-bases that daemon's schedule clock.
        if (causes.includes('schedule')) act.scheduleBaselineAt = this.now();
        this.#wake(entry, `condition:${causes.join('+')}`, { mode: 'background' });
        act.backgroundRuns += 1;
        this.ledger({ type: 'daemon-background-run', daemon: entry.daemon, pipeline: entry.pipeline, task: entry.background.kind, causes });
        outcomes.push({ daemon: entry.daemon, pipeline: entry.pipeline, fired: true, causes });
      } else {
        this.ledger({ type: 'daemon-checked-idle', daemon: entry.daemon, pipeline: entry.pipeline, evaluations });
        outcomes.push({ daemon: entry.daemon, pipeline: entry.pipeline, fired: false, causes: [] });
      }
    }
    return outcomes;
  }

  /**
   * summon tool backing: a chat summon. The chat-summon condition exists on
   * every daemon by construction; this evaluates it explicitly and refuses to
   * proceed if it somehow does not fire. With an input, the daemon runs one
   * instant single-stage job and ONLY the finished result crosses the surface.
   */
  async summon(ref, { by = 'chat', message = null, input = null } = {}) {
    const entry = this.entryFor(ref);
    if (!entry) throw new Error(`summon: no daemon or pipeline named "${ref}"`);
    const cond = entry.conditions.find((c) => c.type === 'chat-summon');
    const verdict = evaluateCondition(cond, { summoned: true, summonDetail: { by, message } });
    if (!verdict.fired) throw new Error(`summon: chat-summon condition did not fire for "${entry.daemon}" — this should be impossible`);
    this.ledger({ type: 'chat-summon', daemon: entry.daemon, pipeline: entry.pipeline, by, message });
    if (input === null) {
      this.#wake(entry, 'chat-summon', { mode: 'background' });
      const act = this.activations.get(entry.daemon);
      act.backgroundRuns += 1;
      return { daemon: entry.daemon, pipeline: entry.pipeline, woken: true, cause: 'chat-summon' };
    }
    return this.#runJob({ pipelines: [entry.pipeline], input, via: 'chat-summon', mode: 'instant', summonedEntry: entry });
  }

  /** submit_job tool backing. Instant jobs run to completion; long jobs return a live state handle at once. */
  async submitJob({ pipelines, input = {}, action = null, mode = 'instant', stepDelayMs = 0 } = {}) {
    if (!Array.isArray(pipelines) || pipelines.length === 0) throw new Error('submit_job names at least one pipeline');
    for (const p of pipelines) if (!this.daemonFor(p)) throw new Error(`submit_job: no daemon owns pipeline "${p}"`);
    if (mode === 'long') {
      const jobId = id('job');
      const record = { id: jobId, pipelines: [...pipelines], status: 'running', mode, result: null, error: null, stages: [], createdAt: this.now(), promise: null };
      this.jobs.set(jobId, record);
      record.promise = this.#execute(record, { input, action, stepDelayMs, via: 'submit_job' })
        .catch((err) => { record.status = 'failed'; record.error = err.message; });
      // The handle is data: it names the two read tools that expose real state.
      return { jobId, status: 'running', handle: { jobId, stateTool: 'job_state', evidenceTool: 'evidence_feed' } };
    }
    return this.#runJob({ pipelines, input, action, mode: 'instant', stepDelayMs, via: 'submit_job' });
  }

  async #runJob(args) {
    const jobId = id('job');
    const record = { id: jobId, pipelines: [...args.pipelines], status: 'running', mode: 'instant', result: null, error: null, stages: [], createdAt: this.now(), promise: null };
    this.jobs.set(jobId, record);
    await this.#execute(record, args);
    // Instant surface: ONLY the finished result crosses. No stages, no feed, no theater.
    return { jobId, status: record.status, result: record.result };
  }

  async #execute(record, { input, action = null, stepDelayMs = 0, via, summonedEntry = null }) {
    const jobId = record.id;
    const jobDoc = { schema: JOB_SCHEMA, id: jobId, pipelines: record.pipelines, action: action ?? input?.action ?? null, via, queuedAt: this.now() };
    this.ledger({ type: 'job-submitted', job: jobId, pipelines: record.pipelines, via, mode: record.mode });

    // Reserved set: park before any daemon wakes or any handler runs.
    const reserved = reservedClassFor({ action, input });
    if (reserved) {
      const first = this.daemonFor(record.pipelines[0]);
      this.#writeJobFile(first.pipeline, 'inbox', jobId, { ...jobDoc, state: 'inbox' });
      this.#moveJobFile(first.pipeline, 'inbox', 'parked', jobId, { state: 'parked', parkedReason: `reserved-set action (${reserved}) — never executed by a daemon; waits on the owner's word` });
      record.status = 'parked';
      record.result = { parked: true, reservedClass: reserved, requires: 'owner-word' };
      this.ledger({ type: 'job-parked', job: jobId, pipeline: first.pipeline, daemon: first.daemon, reservedClass: reserved });
      return record;
    }

    let incomingReport = null; // the report the NEXT stage will consume — conclusions only
    for (let stage = 0; stage < record.pipelines.length; stage++) {
      const pipeline = record.pipelines[stage];
      const entry = this.daemonFor(pipeline);
      const stageState = { pipeline, daemon: entry.daemon, stage, state: 'inbox', wakeCause: null };
      record.stages.push(stageState);
      this.#writeJobFile(pipeline, 'inbox', jobId, { ...jobDoc, state: 'inbox', stage });

      // --- Wake gate: this daemon may act only on a fired condition. ---
      let wakeCause;
      if (stage > 0) {
        // Report chaining: the previous stage's report is already in this
        // daemon's inbox (written at the end of that stage). Evaluate for real.
        const arrivals = readReports(this.inboxDir(entry.daemon)).filter((r) => r.report.jobId === jobId);
        const cond = entry.conditions.find((c) => c.type === 'report-arrival');
        const verdict = evaluateCondition(cond, { inboxReports: arrivals.map((r) => r.report) });
        if (!verdict.fired) {
          this.#moveJobFile(pipeline, 'inbox', 'failed', jobId, { state: 'failed', error: 'report-arrival condition did not fire' });
          record.status = 'failed'; record.error = `stage ${stage} (${pipeline}): report-arrival condition did not fire`;
          this.ledger({ type: 'job-failed', job: jobId, pipeline, stage, error: record.error });
          return record;
        }
        const consumed = arrivals[0];
        incomingReport = consumed.report;
        renameSync(join(this.inboxDir(entry.daemon), consumed.file), join(this.inboxDir(entry.daemon), 'consumed', consumed.file));
        this.ledger({ type: 'report-consumed', job: jobId, pipeline, daemon: entry.daemon, stage, fromPipeline: consumed.report.pipeline, file: consumed.file });
        wakeCause = 'report-arrival';
      } else if (via === 'chat-summon' && summonedEntry?.daemon === entry.daemon) {
        wakeCause = 'chat-summon';
      } else {
        wakeCause = 'job-selective-wake'; // submit_job names this pipeline; only named pipelines wake
      }
      stageState.wakeCause = wakeCause;
      this.#wake(entry, wakeCause, { mode: 'job', job: jobId, stage });

      // --- Claim, run, settle. ---
      this.#moveJobFile(pipeline, 'inbox', 'claimed', jobId, { state: 'claimed', stage, claimedBy: entry.daemon });
      stageState.state = 'claimed';
      if (stepDelayMs > 0) await sleep(stepDelayMs); // long jobs: real elapsed stage time, visible via evidence_feed
      const handler = this.handlers.get(pipeline);
      const act = this.activations.get(entry.daemon);
      try {
        if (!handler) throw new Error(`no handler registered for pipeline "${pipeline}"`);
        act.handlerRuns += 1;
        // Stage 0 sees the job input. Later stages see ONLY the incoming
        // report — conclusions + artifact refs; the input never crosses.
        const out = stage === 0
          ? await handler({ jobId, stage, pipeline, daemon: entry.daemon, input })
          : await handler({ jobId, stage, pipeline, daemon: entry.daemon, report: incomingReport });
        const conclusions = Array.isArray(out?.conclusions) ? out.conclusions : [];
        const artifacts = Array.isArray(out?.artifacts) ? out.artifacts : [];
        const isLast = stage === record.pipelines.length - 1;
        if (!isLast) {
          const next = this.daemonFor(record.pipelines[stage + 1]);
          const { file } = writeReport(this.inboxDir(next.daemon), {
            jobId, pipeline, daemon: entry.daemon, stage, verdict: out?.verdict ?? 'pass', conclusions, artifacts,
          }, { now: this.now });
          this.ledger({ type: 'report-written', job: jobId, pipeline, daemon: entry.daemon, stage, toDaemon: next.daemon, toPipeline: next.pipeline, file, conclusionCount: conclusions.length });
        } else {
          record.result = out?.result ?? { conclusions, artifacts };
        }
        this.#moveJobFile(pipeline, 'claimed', 'done', jobId, { state: 'done', stage, conclusions });
        stageState.state = 'done';
        this.ledger({ type: 'stage-done', job: jobId, pipeline, daemon: entry.daemon, stage });
      } catch (err) {
        try { this.#moveJobFile(pipeline, 'claimed', 'failed', jobId, { state: 'failed', stage, error: err.message }); } catch { /* file already settled */ }
        stageState.state = 'failed'; stageState.error = err.message;
        record.status = 'failed'; record.error = err.message;
        this.ledger({ type: 'job-failed', job: jobId, pipeline, daemon: entry.daemon, stage, error: err.message });
        return record;
      }
    }
    record.status = 'done';
    this.ledger({ type: 'job-done', job: jobId, pipelines: record.pipelines });
    return record;
  }

  #writeJobFile(pipeline, stage, jobId, doc) {
    writeFileSync(join(this.stageDir(pipeline, stage), `${jobId}.json`), `${JSON.stringify(doc, null, 2)}\n`);
  }

  #moveJobFile(pipeline, from, to, jobId, patch = {}) {
    const src = join(this.stageDir(pipeline, from), `${jobId}.json`);
    let doc = {};
    try { doc = JSON.parse(readFileSync(src, 'utf8')); } catch { /* moving a file we just wrote */ }
    writeFileSync(src, `${JSON.stringify({ ...doc, ...patch }, null, 2)}\n`);
    renameSync(src, join(this.stageDir(pipeline, to), `${jobId}.json`));
  }

  /** job_state tool backing: real record + where the job file physically sits per pipeline. */
  jobState(jobId) {
    const record = this.jobs.get(jobId);
    if (!record) throw new Error(`job_state: unknown job "${jobId}"`);
    const locations = {};
    for (const pipeline of record.pipelines) {
      locations[pipeline] = PIPELINE_STATES.find((s) => existsSync(join(this.stageDir(pipeline, s), `${jobId}.json`))) ?? null;
    }
    return { jobId, status: record.status, mode: record.mode, locations, stages: record.stages.map((s) => ({ ...s })), error: record.error };
  }

  /** evidence_feed tool backing: the long-job surface — ledger events for this job + live stage-dir counts. */
  evidenceFeed(jobId) {
    const record = this.jobs.get(jobId);
    if (!record) throw new Error(`evidence_feed: unknown job "${jobId}"`);
    const feed = this.receipts.filter((e) => e.job === jobId || e.jobId === jobId);
    const stageCounts = Object.fromEntries(record.pipelines.map((p) => [p, this.pipelineCounts(p)]));
    return { jobId, status: record.status, feed, stageCounts };
  }

  /** Await a long job's completion (test/e2e helper; not a tool). */
  async whenDone(jobId) {
    const record = this.jobs.get(jobId);
    if (!record) throw new Error(`whenDone: unknown job "${jobId}"`);
    if (record.promise) await record.promise;
    return this.jobState(jobId);
  }

  /** Run receipt: per-daemon activation proof — who started, who never did. */
  snapshot() {
    return {
      stateRoot: this.stateRoot,
      daemons: [...this.activations.values()].map((a) => ({ ...a })),
      events: this.receipts.length,
    };
  }
}

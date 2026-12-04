// lib/executor.mjs — the standing-authority executor.
//
// STANDING AUTHORITY, IN CODE: this module claims jobs from pipeline/inbox and runs
// them to done. There is NO approval prompt, human gate, environment check, or
// interactive input anywhere in this code path — no prompt library, no standard-
// input reads, no TTY test. Churn runs because Robbie's standing order (SPEC W5) says it
// runs; the reserved-set gate below is the only thing that can stop a job, and it
// stops it by PARKING it for Robbie, never by asking anyone in the moment.
//
// Per job, in order:
//   1. gate-verdict — lib/gate.mjs classifies the spec BEFORE execution. A park
//      verdict moves the job inbox -> parked, ledgers the verdict, and writes a
//      report entry for Robbie (reports/<jobId>.parked.json + reports/PARKED.md).
//      The handler never runs. Not one instruction of the reserved act executes.
//   2. claim — a cleared job moves inbox -> claimed (the move IS the claim) and
//      the claim is ledgered.
//   3. run — the class handler executes. Outcome settles the file into done/ or
//      failed/ with the result/error recorded in the job file, and the transition
//      is ledgered (job-completed / job-failed), office-ledger event style.
import { appendFileSync, existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyJob } from './gate.mjs';
import { HANDLERS } from './handlers.mjs';
import { ensureHome, pipelineDirs } from './jobs.mjs';
import { createLedger } from './ledger.mjs';

const writeJob = (dir, name, job) => writeFileSync(join(dir, name), `${JSON.stringify(job, null, 2)}\n`);

function parkJob(home, dirs, ledger, name, job, verdict, now) {
  const parked = {
    ...job, state: 'parked', settledAt: now(),
    gate: { verdict: 'park', category: verdict.category, reason: verdict.reason, matched: verdict.matched ?? null },
    history: [...(job.history ?? []), { at: now(), event: 'parked', category: verdict.category, reason: verdict.reason }],
  };
  writeJob(dirs.inbox, name, parked);
  renameSync(join(dirs.inbox, name), join(dirs.parked, name));
  ledger.log({ type: 'gate-verdict', job: job.id, class: job.class, verdict: 'park', category: verdict.category, reason: verdict.reason });
  ledger.log({ type: 'job-parked', job: job.id, class: job.class, category: verdict.category, reason: verdict.reason });
  // The report entry for Robbie: one file per parked job + a running PARKED.md index.
  const report = {
    job: job.id, class: job.class, category: verdict.category, reason: verdict.reason,
    parkedAt: now(), outputTarget: job.outputTarget,
    release: `drop an owner release record at releases/${job.id}.release.json ({ job, releasedBy: "owner", ackCategory: "${verdict.category}", at }) and run release_parked — churn never executes this act itself` +
      (verdict.category === 'ambiguous'
        ? ` — or resolve it conversationally: an owner approval classified by W4 classify_intent, dropped at releases/${job.id}.intent-approval.json, releases it via release_parked_intent (ambiguous parks only; a spoken approval never releases a reserved-set act)`
        : ''),
  };
  writeFileSync(join(home, 'reports', `${job.id}.parked.json`), `${JSON.stringify(report, null, 2)}\n`);
  appendFileSync(join(home, 'reports', 'PARKED.md'),
    `- ${job.id} — ${job.class} — **${verdict.category}** — ${verdict.reason} — parked ${report.parkedAt}\n`);
  ledger.log({ type: 'reserved-report', job: job.id, category: verdict.category, report: `reports/${job.id}.parked.json` });
  return { job: job.id, outcome: 'parked', category: verdict.category };
}

async function processOne(home, dirs, ledger, name, now) {
  const inboxPath = join(dirs.inbox, name);
  let job;
  try {
    job = JSON.parse(readFileSync(inboxPath, 'utf8'));
    if (!job || typeof job !== 'object' || !job.id || !job.class) throw new Error('job file is missing id/class');
  } catch (err) {
    const stub = { id: name.replace(/\.json$/, ''), state: 'failed', error: `malformed job file: ${err.message}` };
    try { writeJob(dirs.inbox, name, stub); renameSync(inboxPath, join(dirs.failed, name)); } catch { /* already gone */ }
    ledger.log({ type: 'job-failed', job: stub.id, error: stub.error });
    return { job: stub.id, outcome: 'failed', reason: stub.error };
  }

  // 1. The reserved-set gate, before execution — fail-closed.
  const verdict = classifyJob(job);
  if (verdict.verdict === 'park') return parkJob(home, dirs, ledger, name, job, verdict, now);
  ledger.log({ type: 'gate-verdict', job: job.id, class: job.class, verdict: 'clear' });

  // 2. Claim by moving the file. If it vanished, another executor took it.
  try { renameSync(inboxPath, join(dirs.claimed, name)); } catch { return { job: job.id, outcome: 'skipped' }; }
  const claimed = { ...job, state: 'claimed', claimedAt: now(), history: [...(job.history ?? []), { at: now(), event: 'claimed' }] };
  writeJob(dirs.claimed, name, claimed);
  ledger.log({ type: 'job-claimed', job: job.id, class: job.class });

  // 3. Run the handler. No prompt exists to answer; the job runs or it fails.
  const settle = (state, patch, event) => {
    const settled = { ...claimed, ...patch, state, settledAt: now() };
    writeJob(dirs.claimed, name, settled);
    renameSync(join(dirs.claimed, name), join(dirs[state], name));
    ledger.log(event);
    return { job: job.id, outcome: state };
  };
  const handler = HANDLERS[job.class];
  if (!handler) {
    // Unreachable for known classes (the gate parks unknown classes as ambiguous),
    // but fail closed rather than improvise.
    return settle('failed', { error: `no handler for job class: ${job.class}` },
      { type: 'job-failed', job: job.id, class: job.class, error: `no handler for job class: ${job.class}` });
  }
  try {
    const out = await handler(claimed, { home, now });
    if (out && out.fail) {
      return settle('failed', { error: out.fail, result: out.result ?? null },
        { type: 'job-failed', job: job.id, class: job.class, error: out.fail, summary: out.result ?? null });
    }
    return settle('done', { result: out?.result ?? null },
      { type: 'job-completed', job: job.id, class: job.class, summary: out?.result ?? null });
  } catch (err) {
    return settle('failed', { error: err.message },
      { type: 'job-failed', job: job.id, class: job.class, error: err.message });
  }
}

/**
 * One drain pass: work every job in inbox/, oldest submission first (queuedAt,
 * then filename). Returns the outcomes. Runs to completion with zero input.
 */
export async function drain(home, { now = () => new Date().toISOString() } = {}) {
  const dirs = ensureHome(home);
  const ledger = createLedger(home, now);
  if (!existsSync(join(home, 'reports', 'PARKED.md'))) {
    writeFileSync(join(home, 'reports', 'PARKED.md'), '# Parked for Robbie — reserved-set report\n\n');
  }
  const names = readdirSync(dirs.inbox).filter((n) => n.endsWith('.json')).sort();
  const jobs = names.map((name) => {
    let queuedAt = '';
    try { queuedAt = JSON.parse(readFileSync(join(dirs.inbox, name), 'utf8')).queuedAt ?? ''; } catch { /* malformed: sorts first, fails in processOne */ }
    return { name, queuedAt, mtimeMs: statSync(join(dirs.inbox, name)).mtimeMs };
  }).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
  const outcomes = [];
  for (const { name } of jobs) outcomes.push(await processOne(home, dirs, ledger, name, now));
  return outcomes;
}

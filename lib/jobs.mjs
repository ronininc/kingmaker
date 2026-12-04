// lib/jobs.mjs — the churn job model and the pipeline stage dirs.
// Stage vocabulary mirrors ~/workspace/k-office/lib/runner.mjs exactly:
//   pipeline/{inbox,claimed,done,failed,refused,parked}
// The job file is the job's ONE representation: it is moved between stage dirs,
// never copied, and accumulates its own record (gate verdict, claim, result) as it travels.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLedger } from './ledger.mjs';

export const CHURN_JOB_SCHEMA = 'kingmaker.churn/job/1';
export const PIPELINE_STATES = Object.freeze(['inbox', 'claimed', 'done', 'failed', 'refused', 'parked']);

export function pipelineDirs(home) {
  const root = join(home, 'pipeline');
  return Object.freeze(Object.fromEntries(['root', ...PIPELINE_STATES].map(
    (s) => [s, s === 'root' ? root : join(root, s)],
  )));
}

export function ensureHome(home) {
  const dirs = pipelineDirs(home);
  for (const s of PIPELINE_STATES) mkdirSync(dirs[s], { recursive: true });
  mkdirSync(join(home, 'library'), { recursive: true });
  mkdirSync(join(home, 'reports'), { recursive: true });
  mkdirSync(join(home, 'releases'), { recursive: true });
  return dirs;
}

const writeJob = (dir, name, job) => writeFileSync(join(dir, name), `${JSON.stringify(job, null, 2)}\n`);
export const readJobFile = (path) => JSON.parse(readFileSync(path, 'utf8'));

/**
 * Submit a job: { class, spec, inputs, outputTarget }. Lands atomically in inbox/
 * (tmp file + rename, the k-office arrival pattern) and is ledgered. Submission is
 * not approval — there is no approval step anywhere in churn; the reserved-set
 * gate at claim time is the only gate.
 */
export function submitJob(home, { class: cls, spec = {}, inputs = {}, outputTarget = null } = {}, { now = () => new Date().toISOString() } = {}) {
  if (typeof cls !== 'string' || !cls) throw new Error('a churn job names its class');
  const dirs = ensureHome(home);
  const id = `job-${randomBytes(9).toString('base64url')}`;
  const job = {
    schema: CHURN_JOB_SCHEMA, id, class: cls, spec, inputs,
    outputTarget, state: 'queued', queuedAt: now(), history: [],
  };
  const tmp = join(dirs.inbox, `.${id}.tmp`);
  writeJob(dirs.inbox, `.${id}.tmp`, job);
  renameSync(tmp, join(dirs.inbox, `${id}.json`));
  createLedger(home, now).log({ type: 'job-submitted', job: id, class: cls, outputTarget });
  return job;
}

/** Locate a job file across the stage dirs. Returns { stage, name, path, job } or null. */
export function findJob(home, id) {
  const dirs = pipelineDirs(home);
  for (const stage of PIPELINE_STATES) {
    const name = `${id}.json`;
    const path = join(dirs[stage], name);
    if (existsSync(path)) return { stage, name, path, job: readJobFile(path) };
  }
  return null;
}

export function listJobs(home, stage = null) {
  const dirs = pipelineDirs(home);
  const stages = stage ? [stage] : PIPELINE_STATES;
  const out = [];
  for (const s of stages) {
    if (!existsSync(dirs[s])) continue;
    for (const name of readdirSync(dirs[s]).filter((n) => n.endsWith('.json')).sort()) {
      out.push({ stage: s, name, job: readJobFile(join(dirs[s], name)) });
    }
  }
  return out;
}

/**
 * Release a parked job. The ONLY release path: an explicit owner release record —
 * a file the owner drops (default home/releases/<jobId>.release.json) carrying
 * { job, releasedBy: 'owner', ackCategory, at }. Editing the parked job file does
 * nothing: the executor never re-reads parked/, and this function validates the
 * record against the parked job's recorded gate verdict.
 *
 * Release semantics: churn NEVER executes a reserved act, even released. Release
 * closes the job as done with `executedByChurn: false` — the owner takes the act
 * through their own channel. The record's sha256 is ledgered as the receipt.
 */
export function releaseParked(home, id, { recordPath = null, now = () => new Date().toISOString() } = {}) {
  const dirs = ensureHome(home);
  const ledger = createLedger(home, now);
  const found = findJob(home, id);
  if (!found) throw new Error(`unknown job: ${id}`);
  if (found.stage !== 'parked') throw new Error(`job ${id} is in ${found.stage}, not parked — only parked jobs release`);
  const path = recordPath ?? join(home, 'releases', `${id}.release.json`);
  if (!existsSync(path)) throw new Error(`no owner release record at ${path} — a parked job releases only on an explicit owner record`);
  const record = JSON.parse(readFileSync(path, 'utf8'));
  if (record.job !== id) throw new Error(`release record names job ${record.job}, not ${id}`);
  if (record.releasedBy !== 'owner') throw new Error('release record must carry releasedBy: "owner"');
  const parkedCategory = found.job.gate?.category ?? null;
  if (record.ackCategory !== parkedCategory) {
    throw new Error(`release record ackCategory ${JSON.stringify(record.ackCategory)} does not match the parked category ${JSON.stringify(parkedCategory)} — the owner must name the category they are taking`);
  }
  const recordSha256 = createHash('sha256').update(readFileSync(path)).digest('hex');
  const released = {
    ...found.job, state: 'released', settledAt: now(),
    result: { executedByChurn: false, handedTo: 'owner', category: parkedCategory, releaseRecord: path, releaseRecordSha256: recordSha256 },
    history: [...(found.job.history ?? []), { at: now(), event: 'released-by-owner-record' }],
  };
  writeJob(dirs.parked, found.name, released);
  renameSync(join(dirs.parked, found.name), join(dirs.done, found.name));
  ledger.log({ type: 'job-released', job: id, category: parkedCategory, releaseRecord: path, releaseRecordSha256: recordSha256, executedByChurn: false });
  return released;
}

export const INTENT_APPROVAL_KIND = 'kingmaker.intent-approval/1';

/**
 * Release an 'ambiguous' parked job on an owner INTENT-APPROVAL record — the
 * conversational release path, sitting alongside releaseParked. The record
 * (default home/releases/<jobId>.intent-approval.json) is minted by the W4
 * intent layer from a classified owner approval and carries
 * { job, kind: 'kingmaker.intent-approval/1', releasedBy: 'owner',
 *   channel: 'intent-approval', ackCategory: 'ambiguous', utterance,
 *   evidence: [...], at }.
 *
 * The reserved-set line is preserved EXACTLY: this path refuses any park
 * whose category is not 'ambiguous'. A reserved-set act (money-out,
 * key-lifecycle, public-publishing, denylist, irreversible) releases only
 * on the file-drop owner release record above — a spoken approval never
 * releases it. And as with every release here, churn never executes the
 * act: the job closes released with executedByChurn: false and the owner
 * takes it through their own channel. The record's sha256 is ledgered.
 */
export function releaseByIntentApproval(home, id, { recordPath = null, now = () => new Date().toISOString() } = {}) {
  const dirs = ensureHome(home);
  const ledger = createLedger(home, now);
  const found = findJob(home, id);
  if (!found) throw new Error(`unknown job: ${id}`);
  if (found.stage !== 'parked') throw new Error(`job ${id} is in ${found.stage}, not parked — only parked jobs release`);
  const parkedCategory = found.job.gate?.category ?? null;
  if (parkedCategory !== 'ambiguous') {
    throw new Error(`intent approval cannot release a ${parkedCategory} park — reserved-set acts release only on an owner release record (release_parked); a spoken approval resolves only what the gate could not classify ('ambiguous')`);
  }
  const path = recordPath ?? join(home, 'releases', `${id}.intent-approval.json`);
  if (!existsSync(path)) throw new Error(`no intent-approval record at ${path} — an ambiguous park releases conversationally only on a classified owner approval record`);
  const record = JSON.parse(readFileSync(path, 'utf8'));
  if (record.job !== id) throw new Error(`intent-approval record names job ${record.job}, not ${id}`);
  if (record.kind !== INTENT_APPROVAL_KIND) throw new Error(`record kind ${JSON.stringify(record.kind)} is not ${INTENT_APPROVAL_KIND}`);
  if (record.releasedBy !== 'owner') throw new Error('intent-approval record must carry releasedBy: "owner"');
  if (record.channel !== 'intent-approval') throw new Error('intent-approval record must carry channel: "intent-approval"');
  if (record.ackCategory !== parkedCategory) {
    throw new Error(`intent-approval record ackCategory ${JSON.stringify(record.ackCategory)} does not match the parked category ${JSON.stringify(parkedCategory)}`);
  }
  if (typeof record.utterance !== 'string' || !record.utterance.trim()) {
    throw new Error('intent-approval record carries no utterance — a release must rest on words the owner actually said');
  }
  if (!Array.isArray(record.evidence) || record.evidence.length === 0) {
    throw new Error('intent-approval record carries no classification evidence — an unclassified utterance is not an approval');
  }
  const recordSha256 = createHash('sha256').update(readFileSync(path)).digest('hex');
  const released = {
    ...found.job, state: 'released', settledAt: now(),
    result: {
      executedByChurn: false, handedTo: 'owner', category: parkedCategory,
      releaseChannel: 'intent-approval', releaseRecord: path, releaseRecordSha256: recordSha256,
    },
    history: [...(found.job.history ?? []), { at: now(), event: 'released-by-intent-approval', utterance: record.utterance }],
  };
  writeJob(dirs.parked, found.name, released);
  renameSync(join(dirs.parked, found.name), join(dirs.done, found.name));
  ledger.log({ type: 'job-released', job: id, category: parkedCategory, channel: 'intent-approval', releaseRecord: path, releaseRecordSha256: recordSha256, executedByChurn: false });
  return released;
}

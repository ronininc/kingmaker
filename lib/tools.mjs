// lib/tools.mjs — the churn tool surface: manifest (name, purpose, parameter schema)
// registered for the brain's tool-calling layer, with the implementations behind it.
// A tool is wired when it is in TOOL_MANIFEST *and* implemented here *and* reachable
// from bin/churn.mjs. See WIRING.md for the inventory.
import { drain } from './executor.mjs';
import { findJob, listJobs, releaseByIntentApproval, releaseParked, submitJob } from './jobs.mjs';

export const TOOL_MANIFEST = Object.freeze([
  {
    name: 'submit_job',
    purpose: 'Queue a churn job ({ class, spec, inputs, outputTarget }) into the churn home inbox under standing authority. No approval is requested or required; the reserved-set gate runs at claim time and parks reserved work for the owner.',
    parameters: {
      type: 'object',
      required: ['class', 'outputTarget'],
      properties: {
        class: { type: 'string', enum: ['skill-mint', 'agent-mint', 'library-index', 'format-gate'] },
        spec: { type: 'object', description: 'The job brief: mint specs carry name/title/brief (skill) or name/description/purpose (agent).' },
        inputs: { type: 'object' },
        outputTarget: { type: 'string', description: 'Target inside the churn home (relative path or library name).' },
      },
    },
  },
  {
    name: 'job_state',
    purpose: 'Read churn state: with a job id, that job and its pipeline stage; without one, every job grouped by stage (inbox/claimed/done/failed/refused/parked). Read-only.',
    parameters: {
      type: 'object',
      properties: { job: { type: 'string', description: 'Optional job id.' } },
    },
  },
  {
    name: 'run_churn',
    purpose: 'Run one executor drain pass over the churn home inbox: gate, claim, execute cleared jobs to done/failed, park reserved or ambiguous jobs with a report for the owner. Takes no approval input; runs unattended.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'release_parked',
    purpose: 'Release a parked job on an explicit owner release record (a file the owner drops at releases/<jobId>.release.json naming the job, releasedBy "owner", and the parked category). Release closes the job as owner-taken; churn never executes the reserved act itself.',
    parameters: {
      type: 'object',
      required: ['job'],
      properties: {
        job: { type: 'string' },
        recordPath: { type: 'string', description: 'Optional explicit path to the owner release record.' },
      },
    },
  },
  {
    name: 'release_parked_intent',
    purpose: 'Release an AMBIGUOUS parked job on an owner intent-approval record (releases/<jobId>.intent-approval.json, minted by the W4 intent layer from a classified owner approval — any wording that means go-ahead, no hardcoded phrase). Refuses every reserved-set category: a spoken approval never releases a reserved act; those release only via release_parked. Release closes the job as owner-taken; churn never executes the act itself.',
    parameters: {
      type: 'object',
      required: ['job'],
      properties: {
        job: { type: 'string' },
        recordPath: { type: 'string', description: 'Optional explicit path to the intent-approval record.' },
      },
    },
  },
]);

export const tools = Object.freeze({
  submit_job: (home, args) => submitJob(home, args),
  job_state: (home, { job = null } = {}) => {
    if (job) {
      const found = findJob(home, job);
      return found ? { job: found.job.id, stage: found.stage, record: found.job } : { job, stage: null, record: null };
    }
    return { jobs: listJobs(home).map(({ stage, job: j }) => ({ job: j.id, stage, class: j.class, state: j.state })) };
  },
  run_churn: (home) => drain(home),
  release_parked: (home, { job, recordPath = null }) => releaseParked(home, job, { recordPath }),
  release_parked_intent: (home, { job, recordPath = null }) => releaseByIntentApproval(home, job, { recordPath }),
});

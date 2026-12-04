// OUTBOUND DAILY TICK — the production clock for the morning batch (slice 2, plan §5).
//
// OFF unless SOLOMON_OUTBOUND_DAILY=1: anything else registers no handler and starts no timer. When on, it
// registers the outbound daily job once (with the tenant's own config and a per-tenant CRM deliverability
// read), then every minute (first run 2 min after launch, so voice comes first; unref'd timers):
//   1. for each tenant that has saved a complete outbound config AND is ARMED, make sure one recurring job
//      exists at the next 05:45 local in the tenant's business zone (the config's timezone, else the device's;
//      never a hard-coded zone), scheduleKey 'outbound.daily-stage'; a re-tick never duplicates it;
//   2. reclaim any outbound job LEASED for over 2 h: a run that died mid-way (a crash during the Lead Engine
//      run) leaves its job LEASED, and a LEASED job is never leased again. The job is idempotent (a second run
//      the same day is ALREADY_STAGED), so it is completed with its next 05:45 local, and the reclaim is
//      recorded (outbound.daily-job.reclaimed) and shown to the owner on the pill and the board (job-health.ts);
//   3. run one handler cycle. A tick that arrives while a cycle is still running is skipped.
//
// It still TRANSMITS NOTHING: the job finds, screens, drafts and stages; approval stays "approved, not sent".
// The only CRM call is the read-only revenueReadiness() deliverability readout, and a missing CRM, a throwing
// read, a timeout or a CRM that reports no deliverability all read as null, which trips the stop. A STOPPED
// or TRIPPED tenant is never scheduled and its CRM is never read (daily-job.ts checks ARMED first).
//
// Slice 3 (§5): the daily job's verifier is the CRM's verify_emails (outbound-crm-verify.ts), built fresh per run, only
// when SOLOMON_OUTBOUND_VERIFY=crm AND the owner set verifier.maxChecksPerRun above 0. Otherwise there is no verifier:
// every address reads 'unknown' and nothing becomes eligible (nothing is paid for either).
//
// This file lives OUTSIDE runtime/outbound/ on purpose: it imports ronin-crm-mcp, which nothing under
// runtime/outbound/ may import.
import { completeScheduledJob, scheduleDeterministicJob, listScheduledJobs } from './control-plane/scheduler.js';
import { runScheduledHandlerCycle } from './control-plane/scheduled-job-handlers.js';
import { getOutboundConfig, listConfiguredTenants } from './outbound/config.js';
import { getOutboundControl } from './outbound/control.js';
import { OUTBOUND_DAILY_JOB_TYPE, nextOutboundDailyRunAt, registerOutboundJobs, type ComposeDraft, type FindLeads, type OutboundRunConfig, type VerifyEmail } from './outbound/daily-job.js';
import { OUTBOUND_JOB_STUCK_AFTER_MS, recordOutboundJobReclaimed } from './outbound/job-health.js';
import { outboundLedger } from './outbound/store.js';
import { crmVerifierFor } from './outbound-crm-verify.js';
import type { RevenueReadiness } from './revenue-operator.js';
import { resolveRoninCrm } from './ronin-crm-mcp.js';
import { logger } from '../utils/logging.js';

export const OUTBOUND_DAILY_SCHEDULE_KEY = 'outbound.daily-stage';
export const OUTBOUND_TICK_DEFAULTS = { intervalMs: 60_000, firstDelayMs: 120_000, minIntervalMs: 15_000, crmReadTimeoutMs: 20_000, stuckAfterMs: OUTBOUND_JOB_STUCK_AFTER_MS } as const;

type Deliverability = RevenueReadiness['deliverability'];

export interface OutboundTickDeps {
  readCrmDeliverability?: (tenantId: string) => Promise<Deliverability | undefined> | Deliverability | undefined;
  findLeads?: FindLeads;
  /** A static verifier (tests). Absent → the CRM verifier per run (crmVerifierFor), when the env and config allow it. */
  verifyEmail?: VerifyEmail;
  /** Override the per-run verifier factory (tests). */
  verifierFor?: (tenantId: string) => { verifyEmail: VerifyEmail; cap: number } | null;
  composeDraft?: ComposeDraft;
}

export interface OutboundTickResult {
  skipped: 'OFF' | 'CYCLE_RUNNING' | null;
  scheduled: string[];
  /** Jobs found LEASED for over 2 h and rescheduled to their next 05:45 this tick. */
  reclaimed: string[];
  handled: string[];
  failed: Array<{ jobId: string; error: string }>;
}

export interface OutboundDailyTick {
  started: boolean;
  reason: string | null;
  tick(now?: string): Promise<OutboundTickResult>;
  stop(): void;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`CRM_READ_TIMEOUT after ${ms} ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([work, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

/** The tenant's CRM deliverability, read-only. No CRM, a failed or slow read, or none reported → null (trips). */
export async function defaultReadCrmDeliverability(tenantId: string): Promise<Deliverability> {
  const crm = resolveRoninCrm(tenantId);
  if (!crm) return null;
  try {
    return (await withTimeout(crm.revenueReadiness(), OUTBOUND_TICK_DEFAULTS.crmReadTimeoutMs))?.deliverability ?? null;
  } catch (error) {
    logger.warn('outbound-tick', 'CRM deliverability read failed; outbound will hold', { tenantId, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/** The owner's saved config as run settings (with the zone in force), or null while anything arming needs is missing. */
export function loadOutboundRunConfig(tenantId: string): OutboundRunConfig | null {
  const { config, missing, timezone } = getOutboundConfig(tenantId);
  if (!config || missing.length || !timezone) return null;
  return { yourBusiness: config.yourBusiness, segments: config.segments, mailboxes: config.mailboxes, senderIdentity: config.senderIdentity, timezone, unsubscribeBaseUrl: config.unsubscribeBaseUrl };
}

const OFF_REASON = 'SOLOMON_OUTBOUND_DAILY is not 1';
let cycleRunning = false;
let active: { stop(): void } | null = null;
const blockedReported = new Set<string>();

/** Complete every outbound job LEASED for over 2 h with its next 05:45, and record it. Never throws. */
function reclaimStuckJobs(jobs: ReturnType<typeof listScheduledJobs>, now: string): string[] {
  const reclaimed: string[] = [];
  const nowMs = Date.parse(now);
  for (const job of jobs) {
    if (job.jobType !== OUTBOUND_DAILY_JOB_TYPE || job.status !== 'LEASED') continue;
    const leasedMs = Date.parse(String(job.leasedAt ?? ''));
    if (!Number.isFinite(leasedMs) || nowMs - leasedMs < OUTBOUND_JOB_STUCK_AFTER_MS) continue;
    try {
      const next = nextOutboundDailyRunAt(now, loadOutboundRunConfig(job.tenantId)?.timezone ?? job.timezone);
      completeScheduledJob(job.id, next);
      recordOutboundJobReclaimed({ tenantId: job.tenantId, jobId: job.id, leasedAt: String(job.leasedAt), reclaimedAt: now, nextRunAt: next });
      reclaimed.push(job.id);
      logger.warn('outbound-tick', 'Outbound daily job was LEASED for over 2 h (the run died); rescheduled to its next run', { tenantId: job.tenantId, jobId: job.id, nextRunAt: next });
    } catch (error) {
      logger.warn('outbound-tick', 'Could not reclaim a stuck outbound daily job', { tenantId: job.tenantId, jobId: job.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return reclaimed;
}

async function runTick(now: string): Promise<OutboundTickResult> {
  if (cycleRunning) return { skipped: 'CYCLE_RUNNING', scheduled: [], reclaimed: [], handled: [], failed: [] };
  cycleRunning = true;
  try {
    const scheduled: string[] = [];
    // A LEASED job seen here belongs to no running cycle (cycleRunning guards ours), so one leased this long died.
    const reclaimed = reclaimStuckJobs(listScheduledJobs(), now);
    const jobs = listScheduledJobs();
    const live = new Set(jobs.filter((j) => j.scheduleKey === OUTBOUND_DAILY_SCHEDULE_KEY && j.status !== 'COMPLETED' && j.status !== 'CANCELLED').map((j) => j.tenantId));
    for (const tenantId of listConfiguredTenants()) {
      if (getOutboundControl(tenantId).state !== 'ARMED' || live.has(tenantId)) continue;
      // An incomplete config (no zone included) is never scheduled: the job would only fail OUTBOUND_NOT_CONFIGURED.
      const run = loadOutboundRunConfig(tenantId);
      if (!run) continue;
      try {
        const runAt = nextOutboundDailyRunAt(now, run.timezone);
        const job = scheduleDeterministicJob({
          tenantId, jobType: OUTBOUND_DAILY_JOB_TYPE, scheduleKey: OUTBOUND_DAILY_SCHEDULE_KEY, dedupeKey: OUTBOUND_DAILY_SCHEDULE_KEY,
          timezone: run.timezone, runAt, nextRunAt: runAt, payload: {},
        });
        scheduled.push(tenantId);
        outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.daily-job.scheduled', detail: { jobId: job.id, runAt, timezone: run.timezone } });
      } catch (error) {
        // A finished (COMPLETED) row still holds the unique (tenant, scheduleKey) slot, so it cannot be created
        // again. Logged once per tenant per process, then skipped: never retried in a loop.
        if (!blockedReported.has(tenantId)) {
          blockedReported.add(tenantId);
          logger.warn('outbound-tick', 'Could not schedule the outbound daily job', { tenantId, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    const cycle = await runScheduledHandlerCycle(now);
    return { skipped: null, scheduled, reclaimed, handled: cycle.handled, failed: cycle.failed };
  } finally {
    cycleRunning = false;
  }
}

/**
 * Start the tick. Gated on env.SOLOMON_OUTBOUND_DAILY === '1'. autoStart:false registers the job but starts no
 * timer (tests drive tick() directly). A second start replaces the first's timers; registration happens once.
 */
export function startOutboundDailyTick(options: { env?: NodeJS.ProcessEnv; intervalMs?: number; firstDelayMs?: number; autoStart?: boolean; deps?: OutboundTickDeps } = {}): OutboundDailyTick {
  const env = options.env ?? process.env;
  if (env.SOLOMON_OUTBOUND_DAILY !== '1') {
    return { started: false, reason: OFF_REASON, tick: async () => ({ skipped: 'OFF', scheduled: [], reclaimed: [], handled: [], failed: [] }), stop: () => {} };
  }
  const deps = options.deps ?? {};
  // A static test verifier wins; otherwise the CRM's, per run, only when SOLOMON_OUTBOUND_VERIFY=crm and the cap > 0.
  const verifierFor = deps.verifyEmail ? undefined : deps.verifierFor ?? ((tenantId: string) => crmVerifierFor(tenantId, env));
  try {
    registerOutboundJobs({
      loadRunConfig: loadOutboundRunConfig,
      readCrmDeliverability: deps.readCrmDeliverability ?? defaultReadCrmDeliverability,
      ...(deps.findLeads ? { findLeads: deps.findLeads } : {}),
      ...(deps.verifyEmail ? { verifyEmail: deps.verifyEmail } : {}),
      ...(verifierFor ? { verifierFor } : {}),
      ...(deps.composeDraft ? { composeDraft: deps.composeDraft } : {}),
    });
  } catch (error) {
    if (!(error instanceof Error && /HANDLER_ALREADY_REGISTERED/.test(error.message))) throw error;
  }

  active?.stop();
  const envInterval = Number(env.SOLOMON_OUTBOUND_TICK_MS);
  const every = Math.max(OUTBOUND_TICK_DEFAULTS.minIntervalMs, Number.isFinite(envInterval) && envInterval > 0 ? envInterval : options.intervalMs ?? OUTBOUND_TICK_DEFAULTS.intervalMs);
  const firstDelay = Math.max(0, options.firstDelayMs ?? OUTBOUND_TICK_DEFAULTS.firstDelayMs);
  let first: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;
  const loop = (): void => {
    void runTick(new Date().toISOString()).catch((error) => {
      logger.warn('outbound-tick', 'Outbound tick failed', { error: error instanceof Error ? error.message : String(error) });
    });
  };
  const stop = (): void => {
    if (first) clearTimeout(first);
    if (interval) clearInterval(interval);
    first = null;
    interval = null;
  };
  if (options.autoStart !== false) {
    first = setTimeout(() => {
      first = null;
      loop();
      interval = setInterval(loop, every);
      interval.unref?.();
    }, firstDelay);
    first.unref?.();
  }
  const handle = { stop };
  active = handle;
  logger.info('outbound-tick', 'Outbound daily tick is on', { everyMs: every, firstDelayMs: firstDelay, autoStart: options.autoStart !== false });
  return {
    started: true,
    reason: null,
    tick: (now?: string) => runTick(now === undefined ? new Date().toISOString() : new Date(Date.parse(now)).toISOString()),
    stop: () => { stop(); if (active === handle) active = null; },
  };
}

/** Test seam: forget the per-process "already reported" sets. */
export function __resetOutboundTickForTests(): void { blockedReported.clear(); cycleRunning = false; active?.stop(); active = null; }

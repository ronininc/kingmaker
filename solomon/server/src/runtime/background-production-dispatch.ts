// THE COMMS→BUILD BRIDGE'S COMMIT STEP.
//
// When the operator confirms a website/CRM build during a conversation (typically off a
// lead they were just reading), the build must NOT run inline: that blocks the turn and —
// because the /turn is itself the interactive control plane — spins an engine up in tandem
// with the operator's voice/MCP and thrashes the 8GB box. Instead it is ACCEPTED here into
// the durable BACKGROUND production lane that yields to the interactive control plane
// (yieldToInteractive): it waits for a quiet moment before claiming the one heavy slot, runs
// as long as it needs, survives restart, and lands on the durable production inbox when done.
//
// Returns immediately with the job id — the conversation stays responsive; the result is
// surfaced through the production notifications, not by blocking this turn.

import { randomUUID } from 'node:crypto';
import { createProductionJob, type EngineExecutor, type ProductionEngine } from './production-jobs.js';
import { saveQueuedProductionJob, runSavedProductionJob } from './production-job-store.js';
import { productionExecutors } from './production-engine-executors.js';
import { logger } from '../utils/logging.js';

export interface EnqueueBackgroundBuildOptions {
  /** Starvation bound for the interactive yield (see interactive-lane.ts). */
  interactiveMaxHoldMs?: number;
  /** Injected so the dispatch is testable without loading a real engine/model. */
  executors?: Record<ProductionEngine, EngineExecutor>;
  /** Injected so a test can await the dispatched run instead of racing the detached promise. */
  onSettled?: (jobId: string) => void;
}

/** Accept a build request into the durable background lane and return its job id immediately.
 * The run is detached and yields to the interactive control plane before touching an engine. */
export function enqueueBackgroundProductionJob(
  tenantId: string,
  request: string,
  opts: EnqueueBackgroundBuildOptions = {},
): { jobId: string } {
  const jobId = `prod_${randomUUID()}`;
  const job = createProductionJob({ id: jobId, request, tenantId, createdAt: new Date().toISOString() });
  saveQueuedProductionJob(job, { source: 'source-runtime' });
  void runSavedProductionJob(tenantId, jobId, opts.executors ?? productionExecutors, undefined, undefined, {
    repairPolicy: {},
    yieldToInteractive: true,
    interactiveMaxHoldMs: opts.interactiveMaxHoldMs,
  })
    .catch((error) => logger.error('productions', 'Background build dispatch threw', { jobId, reason: error instanceof Error ? error.message : 'unknown' }))
    .finally(() => { try { opts.onSettled?.(jobId); } catch { /* test hook only */ } });
  return { jobId };
}

// AUTONOMOUS CAPABILITY SEARCH — the event that starts steps 1–5 without the owner asking, and only under the
// owner's standing permission.
//
// Two kinds of gap signal start work:
//   • a NEED (capability-gap-needs.ts — a turn asked for something Solomon has no engine for): its first signal
//     starts ONE GitHub discovery search and ONE shortlist ask to the owner (capability-gap-discovery.ts). No
//     research, trial, build or install follows from it; the owner's answer on the card decides the next step.
//   • a CURATED gap with an acceptance test, once its signals cross the threshold: one pipeline run (search →
//     research → contained trial → proposal), which re-checks the standing permission for every step and
//     always stops at the owner's tap.
// Runs are serialised process-wide (an 8 GB host runs one search or contained trial at a time). This module
// adds no authority of its own. Nothing here polls: it runs only when a gap signal is recorded.

import { logger } from '../utils/logging.js';
import { detectCapabilityGaps } from './capability-gap-trigger.js';
import { gapSpecForKey, matchGapKey } from './capability-gap-specs.js';
import { autonomousCapabilitySearchAllowed } from './capability-search-permission.js';
import { runCapabilitySearchPipeline } from './capability-search-pipeline.js';
import { capabilityNeedForKey } from './capability-gap-needs.js';
import { runCapabilityNeedDiscovery } from './capability-gap-discovery.js';

export const AUTORUN_ACTOR_ID = 'capability-search-standing-permission';

let queue: Promise<void> = Promise.resolve();
const queued = new Set<string>();

/** Start (or join the queue for) an autonomous run for this gap. Null when nothing should run. */
export function autorunCapabilitySearch(tenantId: string, capabilityKey: string, needKey: string | null = null): Promise<void> | null {
  if (!autonomousCapabilitySearchAllowed(tenantId, 'search')) return null;
  const need = capabilityNeedForKey(needKey);
  if (need) return enqueueDiscovery(tenantId, need.key);
  const gap = detectCapabilityGaps({ tenantId }).find((detected) => detected.capabilityKey === capabilityKey);
  if (!gap) return null; // below its threshold, or already proposed
  const spec = gapSpecForKey(capabilityKey) ?? gapSpecForKey(matchGapKey(gap.capability) ?? '');
  if (!spec) return null; // no curated spec with an acceptance test: never searched
  const key = `${tenantId}␟${spec.key}`;
  if (queued.has(key)) return null;
  queued.add(key);
  const run = queue.then(async () => {
    try {
      const result = await runCapabilitySearchPipeline({ tenantId, gapKey: spec.key, actorId: AUTORUN_ACTOR_ID, operatorRequested: false });
      logger.info('capability-search-autorun', 'Autonomous capability search run finished', { gapKey: spec.key, status: result.status, reached: result.reached, why: result.why });
    } catch (error) {
      logger.warn('capability-search-autorun', 'Autonomous capability search run failed', { gapKey: spec.key, error: error instanceof Error ? error.message : String(error) });
    } finally {
      queued.delete(key);
    }
  });
  queue = run;
  return run;
}

/** Resolves when every queued autonomous run has finished (for callers that must wait, e.g. a proof). */
export function whenCapabilitySearchIdle(): Promise<void> {
  return queue;
}

/** A need's discovery: once per need (the discovery itself refuses a need that was already asked). */
function enqueueDiscovery(tenantId: string, needKey: string): Promise<void> | null {
  const key = `${tenantId}␟need:${needKey}`;
  if (queued.has(key)) return null;
  queued.add(key);
  const run = queue.then(async () => {
    try {
      const result = await runCapabilityNeedDiscovery({ tenantId, needKey, operatorRequested: false });
      logger.info('capability-search-autorun', 'Capability discovery finished', { needKey, status: result.status, why: result.why });
    } catch (error) {
      logger.warn('capability-search-autorun', 'Capability discovery failed', { needKey, error: error instanceof Error ? error.message : String(error) });
    } finally {
      queued.delete(key);
    }
  });
  queue = run;
  return run;
}

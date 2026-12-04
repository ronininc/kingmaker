// ENGINE KNOT — one spoken intent, every engine that can help, on the board.
//
// The pieces all existed and none of them had a door:
//
//   decomposeProduction    decides which engines a request needs
//   runProductionJob       runs them by dependency, concurrently where it can
//   the executors          hand artefacts between each other
//   the console observer   draws it
//   the twin binding       renders it
//
// There was no single call that took what the operator SAID and set that chain
// going, so every part was reachable only from a test or an internal route. This
// is that call.
//
// ── VOICE ALTERS WHAT IS DISPLAYED, NOT ONLY WHAT IS BUILT ───────────────────
//
// Two kinds of thing arrive by voice and they must not be confused:
//
//   PRODUCE   "build me a walkthrough of the showroom"  → start a job
//   DISPLAY   "show me the render" / "back to the orb"  → change the surface
//
// A display command must never start an engine. Saying "show me the render"
// after a render finished should reveal it instantly, not spend four minutes
// producing a second one — and an operator who gets a new job every time they
// ask to look at something learns not to ask.
//
// So intent is classified before anything runs, and the display verbs are
// matched FIRST because they are the cheap, reversible, high-frequency case.

import { randomUUID } from 'node:crypto';
import { createProductionJob, buildNotification, type ProductionJob, type ProductionNotification } from './production-jobs.js';
import { saveQueuedProductionJob, runSavedProductionJob, getSavedProductionJob } from './production-job-store.js';
import { productionExecutors } from './production-engine-executors.js';
import { consoleObserver } from './production-console-observer.js';
import { getPane, wallForViewer } from './evidence-feed.js';
import { registerTurnConversation } from './turn-feed.js';

export type KnotIntent = 'PRODUCE' | 'DISPLAY' | 'DISMISS' | 'NONE';

export interface IntentReading {
  intent: KnotIntent;
  /** For DISPLAY: which pane the operator wants foregrounded, if it exists. */
  targetPaneId?: string;
  /** What the console should be told, verbatim, for its own command seam. */
  consoleCommand?: string;
  reason: string;
}

/** Cheap, reversible, and asked constantly — matched before anything expensive. */
const DISPLAY_VERB = /\b(?:show|display|pull up|bring up|open|let me see|look at|go to|switch to)\b/i;
const DISMISS_VERB = /\b(?:dismiss|hide|close|clear|back to (?:the )?orb|never mind|stand down)\b/i;
/** Language that commits real compute. */
const PRODUCE_VERB = /\b(?:build|make|create|render|produce|generate|design|put together|film|animate)\b/i;

/** What the operator might be pointing at, in the words they would use. */
const PANE_NOUN: Array<{ match: RegExp; kinds: string[] }> = [
  { match: /\b(?:render|video|footage|animation|film|walkthrough|scene)\b/i, kinds: ['RENDER'] },
  { match: /\b(?:code|site|website|page|surface|storefront)\b/i, kinds: ['CODEGEN'] },
  { match: /\b(?:source|research|evidence|lookup|search)\b/i, kinds: ['RETRIEVAL', 'SOURCE_CAPTURE', 'INQUIRY'] },
  { match: /\b(?:geometry|mesh|part|model|cad)\b/i, kinds: ['RENDER'] },
  { match: /\b(?:project|build|job|checklist)\b/i, kinds: ['PROJECT'] },
];

/**
 * Read what the operator wants.
 *
 * DISMISS, then DISPLAY, then PRODUCE. The order is the safety property: a
 * sentence containing both a display verb and a build noun ("show me the render
 * you built") is a request to LOOK, and treating it as a request to build would
 * spend minutes of GPU on a misreading that the operator cannot easily undo.
 *
 * A DISPLAY target is chosen from the wall AS THIS VIEWER SEES IT (wallForViewer):
 * the wall is one per process and a tenant-owned pane (a Titan scene) belongs to
 * its tenant, so another tenant is never told that pane exists nor pointed at it
 * instead of its own. `viewerTenantId` must be the SERVER-BOUND viewer; null (the
 * default) sees shared panes only.
 */
export function readIntent(text: string, viewerTenantId: string | null = null): IntentReading {
  const t = String(text ?? '').trim();
  if (!t) return { intent: 'NONE', reason: 'Nothing was said.' };

  if (DISMISS_VERB.test(t)) {
    return { intent: 'DISMISS', consoleCommand: 'dismiss evidence', reason: 'Asked to put it away.' };
  }

  if (DISPLAY_VERB.test(t)) {
    const wanted = PANE_NOUN.find((n) => n.match.test(t));
    const target = wanted
      ? wallForViewer(viewerTenantId).find((p) => wanted.kinds.includes(p.kind))
      : undefined;
    return {
      intent: 'DISPLAY',
      targetPaneId: target?.paneId,
      consoleCommand: 'show me the evidence',
      reason: target
        ? `Showing the ${target.kind.toLowerCase().replace(/_/g, ' ')} already on the wall.`
        : wanted
          ? 'Nothing of that kind is on the wall yet.'
          : 'Showing the board.',
    };
  }

  if (PRODUCE_VERB.test(t)) {
    return { intent: 'PRODUCE', reason: 'This asks for something to be made.' };
  }

  return { intent: 'NONE', reason: 'Not a console or production request.' };
}

export interface KnotResult {
  intent: KnotIntent;
  reason: string;
  /** Set for PRODUCE. */
  jobId?: string;
  jobPaneId?: string;
  engines?: string[];
  /** Set for DISPLAY when something matched. */
  targetPaneId?: string;
  consoleCommand?: string;
  /** Present once a production settles. */
  notification?: ProductionNotification;
}

export interface RunKnotInput {
  text: string;
  tenantId: string;
  /**
   * The server-bound viewer a DISPLAY target is chosen for (see readIntent). An HTTP route MUST pass the tenant
   * it bound from the session (null for a caller it could not bind); omitted, an in-process caller's own
   * tenantId is used.
   */
  viewerTenantId?: string | null;
  sessionId?: string;
  /** Test seam. */
  executors?: typeof productionExecutors;
  jobId?: string;
  /** Await the production instead of returning as soon as it is on the board. */
  wait?: boolean;
}

/**
 * Take an intent and set the whole thing going.
 *
 * A PRODUCE returns as soon as the job is ON THE BOARD, not when it finishes.
 * A three-engine production is minutes of work, and a request that blocks for
 * minutes is a request that times out — the board is the progress report, which
 * is the entire reason the panes exist.
 */
export async function runKnot(input: RunKnotInput): Promise<KnotResult> {
  const reading = readIntent(input.text, input.viewerTenantId === undefined ? input.tenantId : input.viewerTenantId);
  if (input.sessionId) registerTurnConversation(input.sessionId, input.tenantId);

  if (reading.intent !== 'PRODUCE') {
    return {
      intent: reading.intent,
      reason: reading.reason,
      targetPaneId: reading.targetPaneId,
      consoleCommand: reading.consoleCommand,
    };
  }

  const jobId = input.jobId ?? `job-${randomUUID()}`;
  const job = createProductionJob({
    id: jobId,
    request: input.text,
    tenantId: input.tenantId,
    createdAt: new Date().toISOString(),
  });

  const observer = consoleObserver(input.sessionId, input.tenantId);
  const engines = [...new Set(job.stages.map((s) => s.engine))];
  const executors = input.executors ?? productionExecutors;

  saveQueuedProductionJob(job, { source: 'engine-knot', sessionId: input.sessionId });
  const run = runSavedProductionJob(input.tenantId, jobId, executors, () => new Date().toISOString(), observer);

  if (input.wait) {
    const settled = await run;
    return {
      intent: 'PRODUCE', reason: reading.reason, jobId, jobPaneId: observer.jobPaneId(),
      engines, notification: buildNotification(settled),
    };
  }

  // Fire and forget. The observer settles every pane on every exit path, so a
  // production that throws still resolves visibly on the board rather than
  // leaving a screen spinning forever.
  void run.catch(() => {
    let recovery = { ...job, status: 'RECOVERY_REQUIRED' as const };
    try { recovery = { ...(getSavedProductionJob(input.tenantId, jobId) ?? job), status: 'RECOVERY_REQUIRED' }; } catch { /* storage failure */ }
    try { observer.jobFinished(recovery); } catch { /* durable status remains pollable */ }
  });

  return {
    intent: 'PRODUCE',
    reason: `${engines.join(' + ')} working on this — watch the board.`,
    jobId,
    jobPaneId: observer.jobPaneId(),
    engines,
  };
}

/** Is this pane still on the wall? Used by the display path. */
export function paneExists(paneId: string): boolean {
  return Boolean(getPane(paneId));
}

export type { ProductionJob };

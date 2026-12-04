// PRODUCTION → CONSOLE — the knot, drawn.
//
// production-jobs.ts already runs the engines as a knot rather than a pipeline:
// Fabrication's geometry ENHANCES Titan's render without blocking it, both
// enhance CodeGen's surface, and a stage whose hard dependency failed is SKIPPED
// with a reason rather than run against missing input. The structure has been
// right for a while.
//
// What it never did was say any of this out loud. This observer is the only
// thing between "the engines cooperate" and "you can watch the engines
// cooperate", and those turned out to be very different products.
//
// ── WHAT EACH LINE ON THE PANE IS FOR ────────────────────────────────────────
//
// A stage does not just report RUNNING and DONE. It reports WHAT IT TOOK FROM
// THE OTHERS —
//
//     "Filming the geometry Fabrication produced."
//     "Embedding what Titan and Fabrication made."
//     "Fabrication failed, so this is being built without geometry."
//
// — because that sentence IS the cooperation. Without it a three-engine
// production looks like three unrelated jobs that happened to run at the same
// time, which is precisely how it has looked from the outside until now.
//
// The degraded case matters most. A soft enhancer failing means the work
// continues with less, and an operator who is not told that will accept a
// thinner artifact believing it was the intended one.

import type { ProductionJob, ProductionObserver, ProductionStage } from './production-jobs.js';
import { openEngineReporter, openJobReporter, type EngineReporter, type ReportableEngine } from './engine-pane-reporter.js';
import { publishTurnEvent } from './turn-feed.js';
import { beginManagedProductionStage, finishManagedProductionStage } from './production-engine-supervisor.js';

const ENGINE_LABEL: Record<string, string> = {
  TITAN: 'Titan', FABRICATION: 'Fabrication', CODEGEN: 'CodeGen',
};

/**
 * Build the observer for one production.
 *
 * Holds its reporters in a Map keyed by stage id, because stages run
 * CONCURRENTLY — a single "current reporter" would interleave two engines' feeds
 * onto one pane and produce a transcript that reads like one confused engine.
 */
export function consoleObserver(sessionId?: string, tenantId?: string): ProductionObserver & { jobPaneId(): string } {
  const stagePanes = new Map<string, EngineReporter>();
  let job: EngineReporter | null = null;

  const upstreamOf = (stage: ProductionStage, all: ProductionJob): ProductionStage[] => {
    const byId = new Map(all.stages.map((s) => [s.id, s]));
    return [...stage.dependsOn, ...(stage.enhancedBy ?? [])]
      .map((id) => byId.get(id))
      .filter((s): s is ProductionStage => Boolean(s));
  };

  return {
    jobPaneId: () => job?.paneId ?? '',

    jobStarted(j) {
      job = openJobReporter({ jobId: j.id, title: j.request.slice(0, 90), sessionId });
      const engines = [...new Set(j.stages.map((s) => ENGINE_LABEL[s.engine] ?? s.engine))];
      job.frame(
        engines.length > 1
          ? `${engines.join(', ')} working together on this — ${j.stages.length} stages.`
          : `${engines[0]} working on this.`,
        { engines, stages: j.stages.length },
      );
    },

    stageStarted(stage, j) {
      // A configured out-of-process engine now follows the SAME real stage event that
      // lights the console. Configuration is an operator-owned allow-list; absent a
      // declaration this is a no-op for bundled/in-process engines.
      void beginManagedProductionStage(stage.engine, stage.id).catch((error) => {
        const reason = error instanceof Error ? error.message : String(error);
        if (sessionId) publishTurnEvent(sessionId, 'failed', `${ENGINE_LABEL[stage.engine] ?? stage.engine} process failed to start: ${reason}`, { engine: stage.engine, tenantId, meta: { stageId: stage.id, jobId: j.id, processLifecycle: true } });
      });
      if (sessionId) publishTurnEvent(sessionId, 'executing', `${ENGINE_LABEL[stage.engine] ?? stage.engine} started: ${stage.label}`, { engine: stage.engine, tenantId, meta: { stageId: stage.id, jobId: j.id } });
      const reporter = openEngineReporter({
        engine: stage.engine as ReportableEngine,
        title: stage.label,
        parentPaneId: job?.paneId,
        sessionId,
        suffix: stage.id.replace(/[^a-z0-9]+/gi, '-'),
      });
      stagePanes.set(stage.id, reporter);

      // WHAT THIS STAGE IS STANDING ON. The line the whole observer exists for.
      const upstream = upstreamOf(stage, j);
      const usable = upstream.filter((u) => u.status === 'COMPLETE' && u.artifact);
      const lost = upstream.filter((u) => u.status === 'FAILED' || u.status === 'SKIPPED');

      for (const source of usable) {
        reporter.fedBy(ENGINE_LABEL[source.engine] ?? source.engine, source.artifact!);
      }
      if (lost.length > 0) {
        // The degraded case, stated. An operator not told this accepts a thinner
        // artifact believing it was the intended one.
        reporter.frame(
          `${lost.map((l) => ENGINE_LABEL[l.engine] ?? l.engine).join(' and ')} did not deliver, so this is being built without it.`,
          { degraded: true, missing: lost.map((l) => l.engine) },
        );
      }
      if (usable.length === 0 && lost.length === 0) reporter.frame('Starting.');
    },

    stageFinished(stage) {
      // Reference-counted by stage: two concurrent Titan stages keep one Titan
      // process alive until both settle, then the supervisor reaps it for real.
      void finishManagedProductionStage(stage.engine, stage.id).catch(() => { /* lifecycle state records the failure */ });
      if (sessionId) publishTurnEvent(sessionId, stage.status === 'COMPLETE' ? 'executed' : 'failed', stage.status === 'COMPLETE' ? `${ENGINE_LABEL[stage.engine] ?? stage.engine} completed: ${stage.label}` : `${ENGINE_LABEL[stage.engine] ?? stage.engine} failed: ${stage.reason ?? 'unknown reason'}`, { engine: stage.engine, tenantId, meta: { stageId: stage.id, status: stage.status } });
      const reporter = stagePanes.get(stage.id);
      if (!reporter) return;
      if (stage.status === 'COMPLETE' && stage.artifact) {
        // Bind the artefact to the screen so a render PLAYS on the board rather
        // than being described in a line of text.
        if (/\.(?:mp4|webm|mov|png|jpe?g|webp|gif)$/i.test(stage.artifact)) {
          reporter.media(stage.artifact, 'Produced.');
        } else {
          reporter.frame(`Produced: ${stage.artifact}`, { artifact: stage.artifact });
        }
        reporter.settle(true);
        // Lower-casing the label produced "Titan finished render the high-quality
        // visual production" — the labels are imperative phrases, not noun
        // phrases, so they cannot be slotted into a sentence. Kept verbatim
        // after a colon instead.
        job?.frame(`${ENGINE_LABEL[stage.engine] ?? stage.engine} finished — ${stage.label}.`, { artifact: stage.artifact });
      } else {
        reporter.settle(false, stage.reason ?? 'The stage did not complete.');
        job?.frame(`${ENGINE_LABEL[stage.engine] ?? stage.engine} could not finish: ${stage.reason ?? 'no reason given'}.`);
      }
    },

    jobFinished(j) {
      if (!job) return;
      if (j.status === 'RECOVERY_REQUIRED') {
        const reason = j.recoveryReason ?? 'Production interrupted. Saved work needs reconciliation before retrying.';
        job.frame(reason);
        for (const [id, reporter] of stagePanes) {
          const stage = j.stages.find(s => s.id === id);
          if (stage?.status === 'RUNNING') {
            reporter.settle(false, reason);
            void finishManagedProductionStage(stage.engine, stage.id).catch(() => {});
          }
        }
        job.settle(false, reason);
        return;
      }
      const done = j.stages.filter((s) => s.status === 'COMPLETE');
      const failed = j.stages.filter((s) => s.status === 'FAILED' || s.status === 'SKIPPED');
      // PARTIAL settles as FAILED on the board rather than DONE. A production
      // that lost a stage is not a success with a footnote, and a green pane over
      // a partial result is the exact thing this runtime keeps rooting out.
      const clean = j.status === 'COMPLETE';
      job.frame(
        clean
          ? `All ${done.length} stages landed.`
          : `${done.length} of ${j.stages.length} landed; ${failed.length} did not.`,
      );
      job.settle(clean, clean ? undefined : failed.map((s) => `${s.label}: ${s.reason ?? 'no reason'}`).join(' · '));
    },
  };
}

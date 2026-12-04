// ENGINE PANE REPORTER — the one thing every engine was missing.
//
// ── WHY NOTHING LOOKED LIKE IT WAS WORKING TOGETHER ──────────────────────────
//
// The engines already support each other. production-engine-executors.ts has
// Titan filming Fabrication's geometry through upstream.FABRICATION, CodeGen
// embedding whatever the others actually produced, and production-jobs.ts
// ordering the whole thing by dependency and refusing to build on a stage that
// failed. The knot is real and it has been real for a while.
//
// What was missing is that NONE OF IT EMITTED A PANE. Three files in the entire
// server opened one: the feed itself, the inquiry engine, and the elicitation
// route. So a production could run all three engines, hand artefacts between
// them, and finish — and the console would show nothing, because nobody told it
// anything. Cooperation you cannot see is indistinguishable from no cooperation,
// which is exactly what it looked like.
//
// This is the seam that fixes that, and it is deliberately tiny: an engine
// should not have to know what a pane is to appear on the wall.
//
// ── THE PARENT/CHILD SHAPE IS THE KNOT MADE VISIBLE ──────────────────────────
//
// A production opens ONE pane for the job and a CHILD pane per engine stage.
// The console already draws children as second screens off the first, which is
// exactly the relationship: this render belongs to that job, and it is being fed
// by the stage next to it.
//
// The dependency is carried on the frame too, so a stage that consumed another
// engine's artefact says so on screen — "filming the geometry Fabrication
// produced" rather than a bare "rendering". That sentence is the whole point of
// the knot, and it was previously visible only in a log nobody reads.
//
// ── IT NEVER BREAKS THE WORK IT REPORTS ON ───────────────────────────────────
//
// Every call is wrapped. A reporting failure must never fail a render: the feed
// is a view of the job, never a participant in it. An engine that crashed
// because its progress bar broke would be a worse outcome than no progress bar.

import { openPane, pushFrame, settlePane, type PaneKind } from './evidence-feed.js';

export type ReportableEngine = 'TITAN' | 'FABRICATION' | 'CODEGEN' | 'GODOT' | 'DECISION' | 'RESEARCH';

/** Which pane kind an engine's work shows up as. */
const ENGINE_PANE_KIND: Record<ReportableEngine, PaneKind> = {
  TITAN: 'RENDER',
  GODOT: 'RENDER',
  FABRICATION: 'RENDER',
  CODEGEN: 'CODEGEN',
  DECISION: 'DECISION',
  RESEARCH: 'RETRIEVAL',
};

export interface EngineReporter {
  paneId: string;
  /** A line on the feed. Present tense — this is what it is doing now. */
  frame(text: string, detail?: Record<string, unknown>): void;
  /** Media produced — binds into the screen itself. */
  media(path: string, text?: string): void;
  /** Finished. ok:false settles FAILED with the reason the operator reads. */
  settle(ok: boolean, reason?: string): void;
  /** What this stage consumed from another engine, said out loud on the pane. */
  fedBy(engine: string, artifact: string): void;
}

/** A reporter that does nothing, so a caller with no session still runs. */
export const SILENT_REPORTER: EngineReporter = {
  paneId: '',
  frame: () => {},
  media: () => {},
  settle: () => {},
  fedBy: () => {},
};

export interface OpenReporterInput {
  engine: ReportableEngine;
  title: string;
  /** The job this belongs to — becomes the parent pane, drawing the knot. */
  parentPaneId?: string;
  sessionId?: string;
  /** Distinguishes concurrent stages of the same engine. */
  suffix?: string;
  /** The tenant whose work this is — the pane is then shown only to that tenant (evidence-feed wallForViewer). */
  tenantId?: string;
}

let sequence = 0;

/**
 * Open a pane for a piece of engine work.
 *
 * Monotonic id rather than a timestamp: two stages starting in the same
 * millisecond would otherwise collide on one pane and the second would silently
 * overwrite the first's feed.
 */
export function openEngineReporter(input: OpenReporterInput): EngineReporter {
  sequence += 1;
  const paneId = `${input.engine.toLowerCase()}:${input.suffix ?? 'stage'}:${sequence}`;

  const guard = (fn: () => void): void => {
    try { fn(); } catch { /* the feed never breaks the job it reports on */ }
  };

  guard(() => {
    openPane({
      paneId,
      kind: ENGINE_PANE_KIND[input.engine] ?? 'RENDER',
      title: input.title,
      sessionId: input.sessionId,
      parentPaneId: input.parentPaneId,
      tenantId: input.tenantId,
    });
  });

  return {
    paneId,
    frame(text, detail) {
      guard(() => { pushFrame(paneId, text, detail); });
    },
    media(path, text) {
      // The screen binds the artefact itself. A render that produced a video
      // should PLAY on the board, not be described in a line of text.
      guard(() => { pushFrame(paneId, text ?? 'Produced.', { imagePath: path }); });
    },
    settle(ok, reason) {
      guard(() => { settlePane(paneId, ok ? 'DONE' : 'FAILED', reason); });
    },
    fedBy(engine, artifact) {
      // THE KNOT, ON SCREEN. This is the line that makes cooperation visible
      // rather than merely true.
      guard(() => {
        pushFrame(paneId, `Using what ${engine} produced.`, { fedBy: engine, artifact });
      });
    },
  };
}

/** The job-level pane every stage hangs off. */
export function openJobReporter(input: { title: string; sessionId?: string; jobId: string }): EngineReporter {
  const paneId = `production:${input.jobId}`;
  try {
    openPane({ paneId, kind: 'PROJECT', title: input.title, sessionId: input.sessionId });
  } catch { /* ignore */ }
  const guard = (fn: () => void): void => { try { fn(); } catch { /* ignore */ } };
  return {
    paneId,
    frame: (text, detail) => guard(() => { pushFrame(paneId, text, detail); }),
    media: (path, text) => guard(() => { pushFrame(paneId, text ?? 'Produced.', { imagePath: path }); }),
    settle: (ok, reason) => guard(() => { settlePane(paneId, ok ? 'DONE' : 'FAILED', reason); }),
    fedBy: (engine, artifact) => guard(() => { pushFrame(paneId, `${engine} handed on its output.`, { fedBy: engine, artifact }); }),
  };
}

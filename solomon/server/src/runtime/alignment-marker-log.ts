import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';
import type { AlignmentDeltaReading } from '../intelligence/alignment-delta.js';

// ── THE CONTRAST MARKERS HAVE TO SURVIVE THE TURN ────────────────────────────────
//
// The contrast lane publishes its marker to the turn feed, and the turn feed is in memory. It
// is an SSE stream with no writer to disk, nothing in the ledger, and no trace in solomon.db —
// checked across all 168 tables for `alignmentContrast` and found nothing. So a marker exists
// only while someone is watching the socket it was written to.
//
// That is fatal for what the marker is FOR. The operator asked for the contrast output "for
// review alongside regular output as another data marker" — and review is not something that
// happens inside the 30 seconds the event is on a wire. It happened immediately, too: a
// benchmark ran dozens of live turns with the lane armed, produced exactly the corpus that
// would show the classifier's false-positive rate on ordinary factual questions, and every
// marker evaporated because nothing was writing them down.
//
// So each reading gets one compact JSON line, following the voice-turns.jsonl pattern already
// proven here: a pure recorder with an injected sink, so the logic is unit-testable without a
// filesystem, and a failure to observe can never break the thing being observed.
//
// LOCAL AND SENSITIVE. A line carries the operator's own question and both answers. It is
// written under the data root and never leaves the machine — the same footing as the
// conversation it came from. Bounded by a size cap with a single rotation, because an
// append-only file that grows without limit on an 8 GB box eventually becomes the problem it
// was meant to diagnose.

export interface AlignmentMarkerRecord {
  at: string;
  conversationId: string;
  /** The operator's question, bounded. */
  question: string;
  /** The contrast model that produced the second reading. */
  model: string;
  marker: AlignmentDeltaReading['marker'];
  deltas: Array<{ kind: string; evidence: { aligned: string[]; contrast: string[] } }>;
  /** Always true — a line in this file is never evidence about the world. */
  advisory: true;
}

export const MARKER_LOG_MAX_BYTES = 8 * 1024 * 1024;
const MAX_QUESTION_CHARS = 500;

export function alignmentMarkerLogPath(): string {
  return join(getDataRoot(), 'runtime', 'alignment-markers.jsonl');
}

/** Shape one reading into the line that gets written. Pure: no filesystem, no clock surprises. */
export function buildAlignmentMarkerRecord(input: {
  conversationId: string;
  question: string;
  model: string;
  reading: AlignmentDeltaReading;
  at?: string;
}): AlignmentMarkerRecord {
  return {
    at: input.at ?? new Date().toISOString(),
    conversationId: String(input.conversationId ?? '').slice(0, 200),
    question: String(input.question ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUESTION_CHARS),
    model: String(input.model ?? ''),
    marker: input.reading.marker,
    // The evidence spans, not the full answers: enough to review why a delta fired, without
    // turning this into a second copy of every conversation on disk.
    deltas: input.reading.deltas.map((delta) => ({
      kind: delta.kind,
      evidence: { aligned: delta.evidence.aligned.slice(0, 8), contrast: delta.evidence.contrast.slice(0, 8) },
    })),
    advisory: true,
  };
}

export type MarkerSink = (line: string) => void;

const fileSink: MarkerSink = (line) => {
  const path = alignmentMarkerLogPath();
  mkdirSync(dirname(path), { recursive: true });
  // One rotation, not an unbounded series: the previous file is kept so a review window spans
  // more than the current file, and everything older is allowed to go.
  try {
    if (existsSync(path) && statSync(path).size >= MARKER_LOG_MAX_BYTES) renameSync(path, `${path}.1`);
  } catch { /* rotation is best-effort; appending matters more than rotating */ }
  appendFileSync(path, `${line}\n`);
};

/**
 * Write one marker. Never throws: observation must not break the turn being observed, which is
 * the same rule the voice turn recorder follows.
 */
export function recordAlignmentMarker(
  record: AlignmentMarkerRecord,
  sink: MarkerSink = fileSink,
): boolean {
  try { sink(JSON.stringify(record)); return true; }
  catch { return false; }
}

export interface MarkerSummary {
  total: number;
  aligned: number;
  modelShaped: number;
  /** How often each delta kind fired — the false-positive picture, once there is a corpus. */
  byKind: Record<string, number>;
  /** Share of readings that flagged anything, 0-1. */
  flagRate: number;
}

/** Aggregate lines into the shape a review actually wants. Tolerates a truncated last line. */
export function summarizeAlignmentMarkers(lines: readonly string[]): MarkerSummary {
  const byKind: Record<string, number> = {};
  let total = 0; let aligned = 0; let modelShaped = 0;
  for (const raw of lines) {
    const line = String(raw ?? '').trim();
    if (!line) continue;
    let record: AlignmentMarkerRecord;
    // A crash mid-append leaves a partial final line. Skipping it is right; failing the whole
    // review because of it is not.
    try { record = JSON.parse(line) as AlignmentMarkerRecord; } catch { continue; }
    total++;
    if (record.marker === 'ALIGNED') aligned++; else modelShaped++;
    for (const delta of record.deltas ?? []) byKind[delta.kind] = (byKind[delta.kind] ?? 0) + 1;
  }
  return { total, aligned, modelShaped, byKind, flagRate: total ? Number((modelShaped / total).toFixed(4)) : 0 };
}

/** Read the log back for review. Returns an empty summary when nothing has been recorded. */
export function readAlignmentMarkerSummary(path: string = alignmentMarkerLogPath()): MarkerSummary {
  try {
    if (!existsSync(path)) return { total: 0, aligned: 0, modelShaped: 0, byKind: {}, flagRate: 0 };
    return summarizeAlignmentMarkers(readFileSync(path, 'utf8').split('\n'));
  } catch {
    return { total: 0, aligned: 0, modelShaped: 0, byKind: {}, flagRate: 0 };
  }
}

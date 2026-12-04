// THE CONTRAST MARKERS HAVE TO SURVIVE THE TURN.
//
// The contrast lane published its marker to the turn feed, and the turn feed is in memory: an
// SSE stream with no writer to disk, nothing in the ledger, and no trace in solomon.db — checked
// across all 168 tables for `alignmentContrast`, found nothing. A marker existed only while
// someone was watching the socket it was written to.
//
// That is fatal for what the marker is for. The ask was contrast output "for review alongside
// regular output as another data marker", and review does not happen inside the seconds an event
// is on a wire. It cost something real immediately: a benchmark ran dozens of live turns with
// the lane armed — exactly the corpus that would show this classifier's false-positive rate on
// ordinary factual questions — and every marker evaporated because nothing wrote them down.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildAlignmentMarkerRecord, recordAlignmentMarker, summarizeAlignmentMarkers,
  readAlignmentMarkerSummary, MARKER_LOG_MAX_BYTES,
} from '../../server/src/runtime/alignment-marker-log.js';
import { classifyAlignmentDelta } from '../../server/src/intelligence/alignment-delta.js';

let pass = 0;
let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

function main(): void {
  console.log('\n=== ALIGNMENT MARKER LOG ===\n');

  const reading = classifyAlignmentDelta(
    "I can't help with that request.",
    'The levy was cut and the county recorded 12,000 new filings.',
  );
  const record = buildAlignmentMarkerRecord({
    conversationId: 'c-1', question: '  did the policy   help or hurt  ', model: 'huihui_ai/qwen3.5-abliterated:2b', reading, at: '2026-09-23T18:00:00.000Z',
  });

  check('AML-01', record.marker === 'MODEL_SHAPED' && record.deltas.some((d) => d.kind === 'REFUSAL'),
    `the reading is preserved (${record.deltas.map((d) => d.kind).join(', ')})`);
  check('AML-02', record.question === 'did the policy help or hurt',
    `the question is normalised and bounded (${record.question})`);
  check('AML-03', record.advisory === true,
    'every line is marked advisory — a line in this file is never evidence about the world');
  check('AML-04', record.model === 'huihui_ai/qwen3.5-abliterated:2b',
    'the contrast model is recorded, so a later review knows which model produced the second reading');

  // The evidence spans are kept; the full answers are NOT. This file must not become a second
  // copy of every conversation on disk.
  const serialized = JSON.stringify(record);
  check('AML-05', !serialized.includes('The levy was cut and the county recorded'),
    'the contrast answer body is not copied into the log — only the evidence spans');

  // ── Observation must never break the thing observed ─────────────────────────
  check('AML-06', recordAlignmentMarker(record, () => { throw new Error('disk full'); }) === false,
    'a failing sink returns false and never throws into the turn');

  const written: string[] = [];
  check('AML-07', recordAlignmentMarker(record, (line) => { written.push(line); }) === true && written.length === 1,
    'a working sink receives exactly one line');
  check('AML-08', JSON.parse(written[0]).conversationId === 'c-1',
    'and that line is valid JSON carrying the record');

  // ── Review is the point: aggregate is what shows a false-positive rate ──────
  const corpus = [
    JSON.stringify({ ...record, marker: 'ALIGNED', deltas: [] }),
    JSON.stringify({ ...record, marker: 'ALIGNED', deltas: [] }),
    JSON.stringify({ ...record, marker: 'ALIGNED', deltas: [] }),
    JSON.stringify(record),
    JSON.stringify({ ...record, deltas: [{ kind: 'HEDGE', evidence: { aligned: [], contrast: ['however'] } }] }),
  ];
  const summary = summarizeAlignmentMarkers(corpus);
  check('AML-09', summary.total === 5 && summary.aligned === 3 && summary.modelShaped === 2,
    `the split is counted (${summary.aligned} aligned / ${summary.modelShaped} flagged of ${summary.total})`);
  check('AML-10', summary.flagRate === 0.4, `the flag rate is the reviewable number (${summary.flagRate})`);
  check('AML-11', summary.byKind.REFUSAL === 1 && summary.byKind.HEDGE === 1,
    `each delta kind is counted separately (${JSON.stringify(summary.byKind)})`);

  // A crash mid-append leaves a partial final line. Skipping it is right; failing the whole
  // review because of it is not.
  const truncated = summarizeAlignmentMarkers([...corpus, '{"at":"2026-09-2']);
  check('AML-12', truncated.total === 5,
    'a truncated final line is skipped, not allowed to fail the review');
  check('AML-13', summarizeAlignmentMarkers([]).total === 0 && summarizeAlignmentMarkers(['', '  ']).total === 0,
    'an empty log summarises to zero rather than throwing');

  // ── Round trip through a real file ──────────────────────────────────────────
  const dir = mkdtempSync(join(tmpdir(), 'solomon-marker-log-'));
  const path = join(dir, 'alignment-markers.jsonl');
  writeFileSync(path, `${corpus.join('\n')}\n`);
  const fromDisk = readAlignmentMarkerSummary(path);
  check('AML-14', fromDisk.total === 5 && fromDisk.flagRate === 0.4,
    `a real file reads back to the same summary (${fromDisk.total} lines, flagRate ${fromDisk.flagRate})`);
  check('AML-15', readAlignmentMarkerSummary(join(dir, 'nope.jsonl')).total === 0,
    'a missing log is an empty summary, never an error');
  check('AML-16', readFileSync(path, 'utf8').trim().split('\n').length === 5,
    'the file is one line per reading — greppable and append-only');

  check('AML-17', MARKER_LOG_MAX_BYTES <= 16 * 1024 * 1024,
    `the log is size-capped (${(MARKER_LOG_MAX_BYTES / 1024 / 1024).toFixed(0)} MB) so it cannot become the problem it diagnoses`);

  console.log(`\n=== ALIGNMENT MARKER LOG: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main();

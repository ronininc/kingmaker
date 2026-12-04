// PROCESS RECORD — Solomon's own thought process for one project, kept as governed training material.
//
// Operator (2026-10-07): "not their outputs, i want the thought process under solomons governance". So what
// Solomon learns from is ITS OWN run: how it read the goal, which route it took and why, how it broke the goal
// down, which tool it chose for each step and why, each step's inputs, outputs and timing, what it checked,
// what failed and how it recovered, what the operator approved, declined or corrected, and the graded outcome.
//
// External brains (the Claude or OpenAI APIs) may help inside a step as subordinate helpers. Their text and
// reasoning are that vendor's output under that vendor's terms, which forbid using it to build competing
// models. A record notes THAT a helper was used and what Solomon decided from it; the helper's text is never
// written here (only its sha256, for audit), and the record carries `helper_output: 'excluded_from_training'`.
//
// Integrity: one append-only JSONL file per project; every line carries the previous line's hash, so an edit
// or a dropped line breaks the chain and the training export refuses it.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type ProcessRecordKind =
  | 'goal' | 'route' | 'plan' | 'discovery' | 'host' | 'step' | 'verify' | 'proposal' | 'approval'
  | 'correction' | 'failure' | 'recovery' | 'helper' | 'outcome' | 'grade';

export interface ProcessRecord {
  v: 1;
  projectId: string;
  seq: number;
  at: string;
  kind: ProcessRecordKind;
  /** Who produced the content: Solomon's own runtime, the operator's word, or a subordinate helper. */
  author: 'solomon' | 'operator' | 'helper';
  data: Record<string, unknown>;
  /** A helper record never carries the helper's text, and says so. */
  helper_output?: 'excluded_from_training';
  prevHash: string;
  hash: string;
}

const GENESIS = '0'.repeat(64);
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

function recordHash(r: Omit<ProcessRecord, 'hash'>): string {
  return sha256(JSON.stringify([r.v, r.projectId, r.seq, r.at, r.kind, r.author, r.data, r.helper_output ?? null, r.prevHash]));
}

export function readProcessRecords(file: string): ProcessRecord[] {
  if (!existsSync(file)) return [];
  const out: ProcessRecord[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as ProcessRecord); } catch { out.push({ v: 1, projectId: '', seq: -1, at: '', kind: 'failure', author: 'solomon', data: { unreadable: true }, prevHash: '', hash: '' }); }
  }
  return out;
}

export function verifyProcessChain(records: ProcessRecord[]): { ok: boolean; brokenAt: number | null } {
  let prev = GENESIS;
  for (let i = 0; i < records.length; i += 1) {
    const r = records[i];
    const { hash, ...rest } = r;
    if (r.seq !== i || r.prevHash !== prev || recordHash(rest) !== hash) return { ok: false, brokenAt: i };
    prev = hash;
  }
  return { ok: true, brokenAt: null };
}

export interface ProcessRecorder {
  append(kind: ProcessRecordKind, data: Record<string, unknown>, author?: ProcessRecord['author']): ProcessRecord;
  /** A subordinate helper ran inside a step: record that it ran, what it was for and what Solomon decided.
   *  The helper's text goes in as a hash only. */
  helper(input: { helper: string; purpose: string; decision: string; outputText?: string | null }): ProcessRecord;
  records(): ProcessRecord[];
}

export function createProcessRecorder(projectId: string, file: string, now: () => number = Date.now): ProcessRecorder {
  mkdirSync(dirname(file), { recursive: true });
  const existing = readProcessRecords(file);
  let seq = existing.length;
  let prevHash = existing.length ? existing[existing.length - 1].hash : GENESIS;
  const write = (kind: ProcessRecordKind, data: Record<string, unknown>, author: ProcessRecord['author'], helperOutput?: 'excluded_from_training'): ProcessRecord => {
    const base: Omit<ProcessRecord, 'hash'> = { v: 1, projectId, seq, at: new Date(now()).toISOString(), kind, author, data, ...(helperOutput ? { helper_output: helperOutput } : {}), prevHash };
    const rec: ProcessRecord = { ...base, hash: recordHash(base) };
    appendFileSync(file, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
    seq += 1;
    prevHash = rec.hash;
    return rec;
  };
  return {
    append: (kind, data, author = 'solomon') => write(kind, data, author),
    helper: ({ helper, purpose, decision, outputText }) => write('helper', {
      helper, purpose, decision, outputSha256: outputText ? sha256(outputText) : null,
    }, 'helper', 'excluded_from_training'),
    records: () => readProcessRecords(file),
  };
}

/**
 * A grade. The owner's own grade is training material (their judgement of Solomon's work). A grade written by an
 * external brain (Claude grading a bench run) is that vendor's output: it is kept for audit as a helper record,
 * its verdict and words as a hash only, and never reaches a training example.
 */
export function recordGrade(rec: ProcessRecorder, input: { verdict: string; why: string; grader: string; benchId?: string | null }): ProcessRecord {
  if (input.grader === 'operator' || input.grader === 'owner') {
    return rec.append('grade', { verdict: input.verdict, why: input.why, grader: 'operator', benchId: input.benchId ?? null }, 'operator');
  }
  return rec.helper({ helper: input.grader, purpose: 'grade (kept for the owner, not for training)', decision: 'not used by Solomon', outputText: `${input.verdict}: ${input.why}` });
}

export interface TrainingExample {
  kind: 'solomon-process';
  projectId: string;
  /** Chain verified at export time; an unverifiable record is never exported. */
  chainVerified: true;
  goal: unknown;
  steps: Array<Pick<ProcessRecord, 'seq' | 'at' | 'kind' | 'author' | 'data'>>;
  /** Helper records kept as Solomon's decisions only; their text was never stored. */
  helpersUsed: number;
  helper_output: 'excluded_from_training';
  provenance: { source: 'solomon-runtime'; records: number; headHash: string };
}

/** The project's process as one training example: Solomon's own records, verified, helpers reduced to the
 *  decision Solomon made. Null when the chain does not verify. */
export function trainingExampleFromRecords(projectId: string, records: ProcessRecord[]): TrainingExample | null {
  if (!records.length || !verifyProcessChain(records).ok) return null;
  const steps = records.map((r) => (r.author === 'helper'
    ? { seq: r.seq, at: r.at, kind: r.kind, author: r.author, data: { helper: r.data.helper, purpose: r.data.purpose, decision: r.data.decision, helper_output: 'excluded_from_training' } }
    : { seq: r.seq, at: r.at, kind: r.kind, author: r.author, data: r.data }));
  return {
    kind: 'solomon-process',
    projectId,
    chainVerified: true,
    goal: records.find((r) => r.kind === 'goal')?.data ?? null,
    steps,
    helpersUsed: records.filter((r) => r.author === 'helper').length,
    helper_output: 'excluded_from_training',
    provenance: { source: 'solomon-runtime', records: records.length, headHash: records[records.length - 1].hash },
  };
}

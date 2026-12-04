// SELF-FAILURE REPORT — "give a breakdown of your most recent failures".
//
// Records before tools: a question about Solomon's OWN failures is answered from Solomon's OWN records, never the
// web (live 2026-10-07 the question above went to web research and came back "5 candidate pages, 5 discarded").
// The records, all local and read-only:
//   • the governed turn ledger (conversation_turns): answers it could not ground, research that timed out,
//     requests it did not understand or has no lane for, owner-voice refusals, lane errors;
//   • the voice-turn ledger (voice-turns.jsonl, SOLOMON_VOICE_TURNS_PATH): spoken turns that failed or stalled
//     after a command was heard;
//   • the background-task registry: heavy tasks (codegen / decision / create) that failed;
//   • runtime traces: retrievals that recorded a failure;
//   • the live self-assessment: what is still broken right now.
// Deterministic: no model narrates it, so it cannot claim more than the records show.
//
// PRIVACY. What the operator SAID on a turn is the owner's private conversation. The report always gives the
// counts, kinds and times (Solomon's own record); the words asked and answered are included only when the
// caller says the turn may see private recall (the verified owner). An unverified voice hears the shape of the
// failures, never their content.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { getGovernanceStorage } from '../storage/db.js';
import { listBackgroundTasks, type BackgroundTask } from './background-task-registry.js';
import { voiceTurnsPath } from './voice-turn-ledger.js';
import type { SolomonSelfAssessment, Weakness } from './self-assessment-engine.js';

export type FailureKind =
  | 'owner-gate'
  | 'research-timeout'
  | 'ungrounded'
  | 'not-understood'
  | 'capability-gap'
  | 'lane-error'
  | 'voice-turn'
  | 'background-task'
  | 'retrieval';

export const FAILURE_LABELS: Record<FailureKind, { one: string; many: string }> = {
  'owner-gate': { one: 'turn refused at the owner-voice gate', many: 'turns refused at the owner-voice gate' },
  'research-timeout': { one: 'research that ran out of time', many: 'research runs that ran out of time' },
  ungrounded: { one: "answer I couldn't ground", many: "answers I couldn't ground" },
  'not-understood': { one: 'request I had no lane for', many: 'requests I had no lane for' },
  'capability-gap': { one: "thing I can't do yet", many: "things I can't do yet" },
  'lane-error': { one: 'lane error', many: 'lane errors' },
  'voice-turn': { one: 'voice turn that failed after I heard it', many: 'voice turns that failed after I heard them' },
  'background-task': { one: 'background task that failed', many: 'background tasks that failed' },
  retrieval: { one: 'source retrieval that failed', many: 'source retrievals that failed' },
};

export interface FailureRecord {
  at: string;
  kind: FailureKind;
  /** Where it was read from. */
  record: 'conversation_turns' | 'voice-turns.jsonl' | 'background-tasks' | 'runtime_execution_traces';
  /** Stable handle for the evidence box. */
  ref: string;
  /** Solomon's own words for what happened (never the operator's). */
  what: string;
  /** What was asked — PRIVATE; present only when the caller may include it. */
  asked?: string;
  /** What Solomon answered — PRIVATE; present only when the caller may include it. */
  answered?: string;
}

export interface TurnRow { turnId: string; timestamp: string; mode: string; userText: string; solomonResponse: string; governanceFlagsJson: string }

const OWNER_GATE_RESPONSE = /^(?:I can only do that for my owner's verified voice|Only the owner can confirm or run that|I heard a yes, but I couldn't verify)/i;
// TIMEOUT and LANE ERROR read Solomon's OWN phrasing (first person, or its research/lane as the subject): a grounded
// answer that QUOTES the world ("investigators still don't know what went wrong", "the talks timed out", "rescuers
// could not reach the village") is an answer, not a failure.
const TIMEOUT_RESPONSE = /\bdid not settle quickly enough\b|\b(?:research|search|lookup|request|reading|lane|render|turn)\s+(?:has\s+|had\s+)?timed out\b|\bI (?:ran out of time|took too long)\b/i;
const UNGROUNDED_RESPONSE = /\b(?:couldn'?t ground|could not ground|do not have a grounded answer|could not retrieve dated|could not find anything that actually names|so they cannot answer|No search provider returned results|nothing in them addressed the question)\b/i;
const NOT_UNDERSTOOD_RESPONSE = /\b(?:I didn'?t catch|I did not catch|which workflow did you mean|No lane handled that yet)\b/i;
const CAPABILITY_GAP_RESPONSE = /\bI can'?t (?:\w+\s+){0,3}(?:that|this|it) yet\b|\b(?:is|are) not installed\b|\bisn'?t installed\b/i;
const LANE_ERROR_RESPONSE = /\bI (?:could not|couldn'?t) (?:complete|finish|put|reach)\b|\bsomething went wrong\b|\b(?:threw an error|unexpected error)\b/i;

/** Classify one governed turn from its own recorded answer + flags. null = not a failure. */
export function classifyTurnFailure(turn: { solomonResponse: string; governanceFlags: string[] }): FailureKind | null {
  const text = String(turn.solomonResponse ?? '').trim();
  const flags = Array.isArray(turn.governanceFlags) ? turn.governanceFlags : [];
  if (flags.includes('UNVERIFIED_VOICE_OWNER_REQUIRED') || OWNER_GATE_RESPONSE.test(text)) return 'owner-gate';
  if (TIMEOUT_RESPONSE.test(text)) return 'research-timeout';
  if (UNGROUNDED_RESPONSE.test(text)) return 'ungrounded';
  if (NOT_UNDERSTOOD_RESPONSE.test(text)) return 'not-understood';
  if (CAPABILITY_GAP_RESPONSE.test(text)) return 'capability-gap';
  if (LANE_ERROR_RESPONSE.test(text)) return 'lane-error';
  return null;
}

function parseFlags(json: string): string[] {
  try { const v = JSON.parse(String(json ?? '[]')); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
}

function clip(text: string, max: number): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Governed turns since `sinceIso`, newest first. [] when the ledger table does not exist yet. */
export function readRecentTurns(tenantId: string, sinceIso: string, limit = 200): TurnRow[] {
  try {
    return getGovernanceStorage().read('selfFailureReport.turns', (db) => db.prepare(
      `SELECT turnId, timestamp, mode, userText, solomonResponse, governanceFlagsJson FROM conversation_turns
       WHERE tenantId = ? AND timestamp >= ? ORDER BY timestamp DESC LIMIT ?`,
    ).all(tenantId, sinceIso, limit) as unknown as TurnRow[]);
  } catch (error) {
    return missingTable(error);
  }
}

/** A ledger table not created yet holds no records; any other read failure is rethrown so the report says it. */
function missingTable(error: unknown): never[] {
  if (/no such table/i.test(String((error as Error)?.message ?? error))) return [];
  throw error;
}

/** Failed retrievals recorded on runtime traces since `sinceIso`. */
export function readTraceFailures(tenantId: string, sinceIso: string, limit = 60): Array<{ id: string; at: string; failures: number }> {
  try {
    const rows = getGovernanceStorage().read('selfFailureReport.traces', (db) => db.prepare(
      `SELECT id, createdAt, traceJson FROM runtime_execution_traces WHERE tenantId = ? AND createdAt >= ? ORDER BY createdAt DESC LIMIT ?`,
    ).all(tenantId, sinceIso, limit) as unknown as Array<{ id: string; createdAt: string; traceJson: string }>);
    const out: Array<{ id: string; at: string; failures: number }> = [];
    for (const row of rows) {
      try {
        const trace = JSON.parse(row.traceJson) as { workspace_updates?: Array<{ retrieval_failures?: unknown[] }>; events?: Array<{ stage?: string }> };
        const failures = (trace.workspace_updates ?? []).reduce((n, u) => n + (Array.isArray(u.retrieval_failures) ? u.retrieval_failures.length : 0), 0)
          + (trace.events ?? []).filter((e) => /retrieval_failed|fetch_failed/.test(String(e.stage ?? ''))).length;
        if (failures > 0) out.push({ id: row.id, at: row.createdAt, failures });
      } catch { /* a torn trace is skipped */ }
    }
    return out;
  } catch (error) {
    return missingTable(error);
  }
}

export interface VoiceTurnRecord { startedAt: string; outcome: string; reason: string | null; stalledAt: string | null; transcriptChars: number }

/** Spoken turns that failed AFTER a command was heard. A wake with no command (room noise) is not a failure. */
export function voiceTurnFailures(text: string, sinceMs: number): VoiceTurnRecord[] {
  const out: VoiceTurnRecord[] = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let r: Record<string, unknown>;
    try { r = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    const startedMs = Number(r.startedAtMs) || Date.parse(String(r.startedAt ?? ''));
    if (!Number.isFinite(startedMs) || startedMs < sinceMs) continue;
    const outcome = String(r.outcome ?? '').toLowerCase();
    const reason = typeof r.reason === 'string' ? r.reason : null;
    const chars = Number(r.transcriptChars) || 0;
    const failedAfterHeard = outcome === 'failed' || outcome === 'stalled'
      || (outcome === 'aborted' && chars > 0 && /fail|error|timeout|stall/i.test(String(reason ?? '')));
    if (!failedAfterHeard) continue;
    out.push({ startedAt: new Date(startedMs).toISOString(), outcome, reason, stalledAt: typeof r.stalledAt === 'string' ? r.stalledAt : null, transcriptChars: chars });
  }
  return out;
}

function readVoiceLedger(env: NodeJS.ProcessEnv): string {
  const path = voiceTurnsPath(env);
  if (!path || !existsSync(path)) return '';
  // The ledger grows one short line per turn; the recent window is at the end. An absent ledger is no voice turns
  // yet; an unreadable one throws, so the report lists it as unread instead of "no failures".
  const size = statSync(path).size;
  const text = readFileSync(path, 'utf8');
  return size > 2_000_000 ? text.slice(-2_000_000) : text;
}

export interface SelfFailureReportDeps {
  turns?: (tenantId: string, sinceIso: string) => TurnRow[];
  voiceLedger?: () => string;
  backgroundTasks?: (tenantId: string, sinceIso: string) => BackgroundTask[];
  traces?: (tenantId: string, sinceIso: string) => Array<{ id: string; at: string; failures: number }>;
  assessment?: () => Promise<Pick<SolomonSelfAssessment, 'posture' | 'weaknesses'> | null>;
  /** Skip a turn that was itself a question about Solomon (its answer describes failures; it is not one). */
  isSelfQuestion?: (userText: string) => boolean;
  now?: () => number;
  timeZone?: string;
}

export interface SelfFailureReportInput {
  tenantId: string;
  transcript: string;
  /** True only when this turn may see the owner's private conversation (the verified owner / console). */
  includePrivate: boolean;
  env?: NodeJS.ProcessEnv;
  deps?: SelfFailureReportDeps;
}

export interface SelfFailureReport {
  spoken: string;
  windowHours: number;
  turnsConsidered: number;
  counts: Partial<Record<FailureKind, number>>;
  failures: FailureRecord[];
  openIssues: Array<Pick<Weakness, 'id' | 'label' | 'weakness' | 'severity'>>;
  posture: SolomonSelfAssessment['posture'] | null;
  /** Records that could not be read this time (never treated as "no failures"). */
  unread: string[];
  sources: Array<{ title: string; url: string; domain: string; relevantPassage: string; proofId: string; origin: 'local' }>;
}

/** "this week" / "lately" widen the window; otherwise the last 24 hours. */
export function failureWindowHours(transcript: string): number {
  const s = String(transcript || '').toLowerCase();
  if (/\b(?:this|past|last)\s+week\b|\blast\s+7\s+days\b|\blately\b|\bthis\s+month\b/.test(s)) return 7 * 24;
  return 24;
}

function timeLabel(iso: string, timeZone?: string): string {
  try {
    return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
  } catch {
    return iso.slice(11, 16);
  }
}

function plural(n: number, kind: FailureKind): string {
  return `${n} ${n === 1 ? FAILURE_LABELS[kind].one : FAILURE_LABELS[kind].many}`;
}

export async function buildSelfFailureReport(input: SelfFailureReportInput): Promise<SelfFailureReport> {
  const deps = input.deps ?? {};
  const env = input.env ?? process.env;
  const now = deps.now?.() ?? Date.now();
  const windowHours = failureWindowHours(input.transcript);
  const sinceIso = new Date(now - windowHours * 3_600_000).toISOString();
  const unread: string[] = [];
  const failures: FailureRecord[] = [];

  // 1. The governed turn ledger.
  let turns: TurnRow[] = [];
  try { turns = (deps.turns ?? ((t: string, s: string) => readRecentTurns(t, s)))(input.tenantId, sinceIso); } catch { unread.push('conversation_turns'); }
  const considered = turns.filter((t) => !(deps.isSelfQuestion?.(t.userText) ?? false));
  for (const turn of considered) {
    const kind = classifyTurnFailure({ solomonResponse: turn.solomonResponse, governanceFlags: parseFlags(turn.governanceFlagsJson) });
    if (!kind) continue;
    failures.push({
      at: turn.timestamp, kind, record: 'conversation_turns', ref: `failure:turn:${turn.turnId}`,
      what: `${turn.mode === 'voice' ? 'Voice' : 'Typed'} turn — ${FAILURE_LABELS[kind].one}`,
      ...(input.includePrivate ? { asked: clip(turn.userText, 140), answered: clip(turn.solomonResponse, 200) } : {}),
    });
  }

  // 2. The voice-turn ledger.
  try {
    const ledger = (deps.voiceLedger ?? (() => readVoiceLedger(env)))();
    for (const v of voiceTurnFailures(ledger, Date.parse(sinceIso))) {
      failures.push({
        at: v.startedAt, kind: 'voice-turn', record: 'voice-turns.jsonl', ref: `failure:voice:${v.startedAt}`,
        what: `Voice turn ${v.outcome}${v.stalledAt ? ` at ${v.stalledAt}` : ''}${v.reason ? ` (${v.reason})` : ''}`,
      });
    }
  } catch { unread.push('voice-turns.jsonl'); }

  // 3. The background-task registry.
  try {
    const tasks = (deps.backgroundTasks ?? ((t: string, s: string) => listBackgroundTasks(t, { since: s, limit: 100 })))(input.tenantId, sinceIso);
    for (const task of tasks.filter((t) => t.status === 'failed')) {
      failures.push({
        at: task.finishedAt ?? task.updatedAt, kind: 'background-task', record: 'background-tasks', ref: `failure:task:${task.id}`,
        // A lane's error text can name what the task was about, so it is private like the title.
        what: `Background ${task.kind} task failed${input.includePrivate && task.error ? `: ${clip(task.error, 120)}` : ''}`,
        ...(input.includePrivate ? { asked: clip(task.title, 140) } : {}),
      });
    }
  } catch { unread.push('background-tasks'); }

  // 4. Runtime traces.
  try {
    for (const t of (deps.traces ?? ((tenant: string, s: string) => readTraceFailures(tenant, s)))(input.tenantId, sinceIso)) {
      failures.push({ at: t.at, kind: 'retrieval', record: 'runtime_execution_traces', ref: `failure:trace:${t.id}`, what: `${t.failures} source retrieval(s) failed on one turn` });
    }
  } catch { unread.push('runtime_execution_traces'); }

  failures.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const counts: Partial<Record<FailureKind, number>> = {};
  for (const f of failures) counts[f.kind] = (counts[f.kind] ?? 0) + 1;

  // 5. What is still broken right now.
  let posture: SolomonSelfAssessment['posture'] | null = null;
  let openIssues: SelfFailureReport['openIssues'] = [];
  if (deps.assessment) {
    try {
      const a = await deps.assessment();
      if (a) {
        posture = a.posture;
        openIssues = a.weaknesses.filter((w) => w.severity !== 'INFO').map((w) => ({ id: w.id, label: w.label, weakness: w.weakness, severity: w.severity }));
      } else unread.push('self-assessment');
    } catch { unread.push('self-assessment'); }
  }

  // ── the spoken breakdown ──
  const span = windowHours === 24 ? 'the last 24 hours' : 'the last 7 days';
  const parts: string[] = [];
  if (failures.length === 0) {
    parts.push(`In ${span} my records show no failed turns across ${considered.length} turn${considered.length === 1 ? '' : 's'}.`);
  } else {
    const order: FailureKind[] = ['owner-gate', 'ungrounded', 'research-timeout', 'not-understood', 'capability-gap', 'lane-error', 'voice-turn', 'background-task', 'retrieval'];
    const breakdown = order.filter((k) => counts[k]).map((k) => plural(counts[k]!, k));
    parts.push(`In ${span} I logged ${failures.length} failure${failures.length === 1 ? '' : 's'} (${considered.length} turn${considered.length === 1 ? '' : 's'} on record): ${breakdown.join(', ')}.`);
    const recent = failures.slice(0, 3).map((f) => {
      const base = `${timeLabel(f.at, deps.timeZone)}, ${FAILURE_LABELS[f.kind].one}`;
      return f.asked ? `${base} on "${clip(f.asked, 70)}"` : base;
    });
    parts.push(`Most recent: ${recent.join('; ')}.`);
    if (counts['owner-gate']) parts.push('The owner-voice refusals mean the voice was not verified as yours; enrolling your voice in Settings clears them.');
    if (!input.includePrivate) parts.push('Type the question, or enroll your voice, to hear what each turn asked.');
  }
  if (posture) {
    parts.push(openIssues.length
      ? `Right now my posture is ${posture} with ${openIssues.length} open issue${openIssues.length === 1 ? '' : 's'}; the top one: ${clip(openIssues[0]!.weakness, 140)}`
      : `Right now my posture is ${posture} with no open issues.`);
  }
  if (unread.length) parts.push(`I could not read ${unread.join(', ')} this time, so this may be incomplete.`);

  const sources: SelfFailureReport['sources'] = [
    ...failures.slice(0, 8).map((f) => ({
      title: `${FAILURE_LABELS[f.kind].one[0]!.toUpperCase()}${FAILURE_LABELS[f.kind].one.slice(1)} · ${timeLabel(f.at, deps.timeZone)}`,
      url: '',
      domain: `solomon:${f.record}`,
      relevantPassage: [f.what, f.asked ? `Asked: "${f.asked}"` : '', f.answered ? `Answered: "${f.answered}"` : ''].filter(Boolean).join(' · '),
      proofId: f.ref,
      origin: 'local' as const,
    })),
    ...openIssues.slice(0, 3).map((w) => ({
      title: `Open issue: ${w.label}`,
      url: '',
      domain: 'solomon:self-assessment',
      relevantPassage: `[${w.severity}] ${w.weakness}`,
      proofId: `failure:open:${w.id}`,
      origin: 'local' as const,
    })),
  ];

  return { spoken: parts.join(' '), windowHours, turnsConsidered: considered.length, counts, failures, openIssues, posture, unread, sources };
}

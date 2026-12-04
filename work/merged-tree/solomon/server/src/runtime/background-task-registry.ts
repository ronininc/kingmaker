// ANSWER FAST, DELIVER LATER — the background task registry.
//
// Operator (2026-09-28): "Code writing, decisions and poster/logo making reply within about 3 seconds with
// a short spoken line … The work continues in the background and appears when done, with a spoken 'it's
// ready.' … it gets a feed on the workflow board as an active task … like the map where I can ask about its
// status and the board shifts showing that."
//
// Measured before this existed (turn-timing logs): every governed turn over 50 s was a heavy lane —
// codegen 51-69 s, the decision reasoner 25-57 s, create/poster 47 s — so the voice client's 45 s budget
// expired and the DEFERRED middleware spoke a "still working" line with nothing to point at.
//
// This registry is the thing to point at. Each heavy lane that overruns the acknowledgement budget becomes
// ONE task here: tenant + conversation scoped, with a status the operator can ask about and the board can
// show. The lane itself is unchanged — the same governed code path runs to completion; only the waiting
// moved off the turn. Completion is announced on the conversation's turn feed (the renderer and the desktop
// already read it) and kept for GET /api/tasks polling.
//
// Persistence follows the build-loop store: a small JSON file under the data root, bounded. A task that was
// still running when the server stopped is reloaded as FAILED with that reason — never left "running"
// forever, never claimed done.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';
import { displaySurfaceAttached } from './turn-feed.js';
import { writeEvidenceReport } from './evidence-report.js';

export type BackgroundTaskKind = 'codegen' | 'decision' | 'create' | 'model-trial' | 'kingmaker';
export type BackgroundTaskStatus = 'queued' | 'running' | 'done' | 'failed';

/** The finished lane's result, in the shape the governed turn would have returned it. */
export interface BackgroundTaskResult {
  spoken: string;
  spokenKind: 'engine-report' | 'reasoned';
  executed: boolean;
  artifactId: string | null;
  /** A follow-up question the finished lane armed (build first, ask as you go), or a proposal's confirm gate. */
  awaitingSlotId: string | null;
  /** True when the lane came back as a proposal waiting for "go ahead" (the normal confirm flow). */
  awaitingConfirmation: boolean;
  /** A renderable URL of what was produced (image / video / preview), when the lane returned one. */
  outputUrl?: string | null;
  /** Small allowlisted render metadata, also available in reconnect snapshots. */
  output?: Record<string, unknown> | null;
  /** The lane settled with an honest best effort: why part of the result could not be produced (said aloud). */
  partial?: string | null;
}

export interface BackgroundTask {
  id: string;
  tenantId: string;
  conversationId: string;
  kind: BackgroundTaskKind;
  /** Short, from the operator's request ("poster for Sweet Spot"). */
  title: string;
  /** The governed route that runs it (codegen / decision / create). */
  route: string;
  transcript: string;
  status: BackgroundTaskStatus;
  /** Latest phase text reported by the lane, if any. */
  phase: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  result: BackgroundTaskResult | null;
  error: string | null;
  /** The one line spoken on completion ("It's ready — …"). */
  readyLine: string | null;
}

export type BackgroundTaskListener = (task: BackgroundTask) => void;

const MAX_TASKS = 200;
const listeners = new Set<BackgroundTaskListener>();
let cache: BackgroundTask[] | null = null;
let seq = 0;

const storeDir = () => join(getDataRoot(), 'background-tasks');
const storeFile = () => join(storeDir(), 'tasks.json');

function load(): BackgroundTask[] {
  if (cache) return cache;
  let loaded: BackgroundTask[] = [];
  try { loaded = existsSync(storeFile()) ? JSON.parse(readFileSync(storeFile(), 'utf8')) : []; } catch { loaded = []; }
  if (!Array.isArray(loaded)) loaded = [];
  // A task that was mid-flight when the process stopped did not finish. Say so; never leave it "running".
  const now = new Date().toISOString();
  cache = loaded.map((task) => task.status === 'running' || task.status === 'queued'
    ? { ...task, status: 'failed' as const, error: 'Solomon restarted before this finished.', finishedAt: now, updatedAt: now }
    : task);
  return cache;
}

function persist(): void {
  try {
    mkdirSync(storeDir(), { recursive: true });
    writeFileSync(storeFile(), JSON.stringify(load(), null, 2));
  } catch { /* the in-memory registry stays authoritative for this process */ }
}

function emit(task: BackgroundTask): void {
  for (const listener of listeners) {
    try { listener({ ...task }); } catch { /* a broken observer never breaks the task */ }
  }
}

function update(id: string, patch: Partial<BackgroundTask>): BackgroundTask | null {
  const all = load();
  const index = all.findIndex((task) => task.id === id);
  if (index < 0) return null;
  const next = { ...all[index], ...patch, updatedAt: new Date().toISOString() };
  all[index] = next;
  persist();
  emit(next);
  return next;
}

// ── Titles & lines ──────────────────────────────────────────────────────────────────────────────

const KIND_NOUN: Record<BackgroundTaskKind, string> = { codegen: 'code', decision: 'decision', create: 'design', 'model-trial': 'model test', kingmaker: 'CRM run' };

/**
 * The part of a request that asks. Context first, question after ("My wake word spotter is sherpa-onnx KWS. A
 * short name … wakes 0 of 3. Should I lower the threshold, raise the boost, or add keyword lines?") is titled by
 * its question — measured 2026-10-06, the first 64 characters were spoken back as "my read on your wake word
 * spotter is sherpa-onnx KWS. A short 2-token is on the board". A single sentence, or one that opens with the
 * question, is unchanged. DECISIONS ONLY: a build request's trailing question is a detail of the thing being
 * made ("Make a poster for Sweet Spot. Can you make it pink?" is a poster, never "it pink").
 */
function askedPart(transcript: string): string {
  const text = String(transcript || '').trim();
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z"'(\u2018\u201c])/);
  if (sentences.length < 2 || /\?\s*$/.test(sentences[0]!)) return text;
  return sentences.find((sentence) => /\?\s*$/.test(sentence)) ?? text;
}

/** The thing being made, in the operator's own words, short: "a poster for Sweet Spot". */
export function backgroundTaskTitle(kind: BackgroundTaskKind, transcript: string): string {
  let text = (kind === 'decision' ? askedPart(transcript) : String(transcript || '').trim()).replace(/[?.!]+$/, '');
  text = text
    .replace(/^(?:(?:hey|ok(?:ay)?|alright|so|now|um+|uh+|well)[,.!\s]+|(?:hey\s+)?solomon[,.!\s]+)+/i, '')
    .replace(/^(?:please[,\s]+)?(?:(?:can|could|would|will)\s+you(?:\s+please)?|i(?:\s+want|\s+need|\s+would like|'d like)\s+(?:you\s+)?to|let'?s|help me)\s+/i, '')
    .replace(/^(?:go\s+ahead\s+and\s+)?(?:add|build|create|design|develop|draw|generate|make|produce|render|write|code|program)\s+(?:me\s+|us\s+)?/i, '')
    // "should I raise prices" is a decision about WHETHER to — said back to the operator in their terms.
    .replace(/^(?:should|shall|do|would)\s+(?:i|we)\s+/i, 'whether to ')
    .trim()
    // Solomon says the title back: the operator's "my taco truck" is "your taco truck". Contractions first:
    // "\bi\b" also matches the I in "I'm", which turned "I'm adding…" into "you'm adding…" (2026-10-01).
    .replace(/\b(?:i'm|we're)\b/gi, "you're").replace(/\b(?:i've|we've)\b/gi, "you've")
    .replace(/\b(?:i'd|we'd)\b/gi, "you'd").replace(/\b(?:i'll|we'll)\b/gi, "you'll")
    .replace(/\b(?:i|we)\s+am\b/gi, 'you are').replace(/\b(?:i|we)\s+was\b/gi, 'you were')
    .replace(/\b(?:mine|ours)\b/gi, 'yours').replace(/\b(?:myself|ourselves)\b/gi, 'yourself')
    .replace(/\b(?:my|our)\b/gi, 'your')
    .replace(/\b(?:i|we)\b/gi, 'you')
    .replace(/\bme\b/gi, 'you');
  if (!text) return KIND_NOUN[kind];
  return text.length > 64 ? `${text.slice(0, 61).replace(/\s+\S*$/, '')}…` : text;
}

/**
 * A title as Solomon SAYS it (operator, 2026-10-01: "why is Solomon speaking in tongues?" — he read
 * "my read on you'm adding upvote/downvote buttons to your ronininc.org… is on the board" to the voice
 * verbatim). Slashes between words are "or", a domain is "name dot org", the truncation ellipsis is dropped.
 * The board keeps the written title; only speech uses this.
 */
export function spokenTitle(title: string): string {
  return String(title || '')
    .replace(/\b([a-z0-9][a-z0-9-]*)\.(com|org|net|io|ai|co|app|dev|us)\b/gi, '$1 dot $2')
    .replace(/(\w)\/(\w)/g, '$1 or $2')
    .replace(/[…]+$|\.{3,}$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** What the thing is called in speech: "that function", "that poster", "that decision". */
export function backgroundTaskNoun(kind: BackgroundTaskKind, transcript: string): string {
  const t = String(transcript || '').toLowerCase();
  if (kind === 'decision') return 'that decision';
  if (kind === 'model-trial') return 'that model test';
  if (kind === 'kingmaker') return 'the CRM run';
  if (kind === 'create') {
    const m = /\b(poster|logo|flyer|banner|graphic|design|icon|emblem|image|render|still)\b/.exec(t);
    return `that ${m?.[1] ?? 'design'}`;
  }
  const m = /\b(function|regex|script|snippet|class|component|website|site|landing page|app|page|program|tool)\b/.exec(t);
  return `that ${m?.[1] ?? 'code'}`;
}

/** The short, honest acknowledgement spoken while the work continues. Claims nothing about the result. */
export function backgroundAckLine(kind: BackgroundTaskKind, transcript: string): string {
  const noun = backgroundTaskNoun(kind, transcript);
  if (kind === 'decision') return "Thinking that decision through — I'll tell you when I have it.";
  if (kind === 'model-trial') return "Testing those models one at a time — I'll tell you what works on this Mac.";
  if (kind === 'kingmaker') return "Running your CRM by hand — the morning batch waits for your yes.";
  if (kind === 'create') return `Making ${noun} now — it'll show up when it's ready.`;
  return `Writing ${noun} now — I'll show you when it's ready.`;
}

/** The first sentence of a finished answer, bounded — the "one line" after "It's ready". */
function oneLine(text: string): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const first = /^(.{12,220}?[.!?])(?:\s|$)/.exec(clean)?.[1] ?? clean.slice(0, 220);
  return first.length < clean.length && !/[.!?]$/.test(first) ? `${first}…` : first;
}

/** The question a finished lane asked alongside its result (build first, ask as you go), if any. */
function trailingQuestion(text: string): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const m = /([^.!?]*\?)\s*$/.exec(clean);
  return m ? m[1].trim().slice(0, 240) : '';
}

/** Where a finished task's full result can be seen: the board (a window), a written report (a headless Solomon,
 *  runtime/evidence-report.ts), or nowhere (headless and the report could not be written). */
export type BackgroundResultPlace = 'board' | 'report' | 'none';
const RESULT_PLACE: Record<BackgroundResultPlace, string> = { board: 'on the board', report: 'in your reports folder', none: '' };

export function backgroundReadyLine(task: Pick<BackgroundTask, 'kind' | 'transcript' | 'title'>, result: BackgroundTaskResult, place: BackgroundResultPlace = 'board'): string {
  const where = RESULT_PLACE[place];
  const noun = backgroundTaskNoun(task.kind, task.transcript);
  const Noun = `${noun.charAt(0).toUpperCase()}${noun.slice(1)}`;
  const line = oneLine(result.spoken);
  // A proposal must be heard whole — it carries the "say go ahead" the confirm flow is waiting on.
  if (result.awaitingConfirmation) return `${Noun} is ready for your go-ahead — ${String(result.spoken).replace(/\s+/g, ' ').trim().slice(0, 300)}`;
  // An honest best effort is never announced as the finished thing: say what could not be done, and why.
  const partial = String(result.partial ?? '').replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '').slice(0, 160);
  if (partial) {
    return task.kind === 'decision'
      ? `I couldn't finish my read on ${spokenTitle(task.title) || 'that decision'}: ${partial}.${where ? ` What I could work out without it is ${where}.` : ''}`
      : `${Noun} is only partly done: ${partial}.${where ? ` What I have is ${where}.` : ''}`;
  }
  // MODEL prose (the decision reasoner's read) is advisory and is railed before it is ever spoken on a
  // normal turn. This line is spoken outside that rail, so it quotes none of it — the read is on the board.
  if (result.spokenKind === 'reasoned') {
    return where
      ? `It's ready — my read on ${spokenTitle(task.title) || 'that decision'} is ${where}.`
      : `My read on ${spokenTitle(task.title) || 'that decision'} is finished, but I could not write it up anywhere you can see it.`;
  }
  if (!result.executed && task.kind !== 'decision' && !result.awaitingSlotId) return `${Noun} finished, but it did not produce what you asked — ${line}`;
  const base = line ? `It's ready — ${line}` : "It's ready.";
  // The follow-up question armed alongside the result is spoken too, so the operator's next words answer it.
  const question = result.awaitingSlotId ? trailingQuestion(result.spoken) : '';
  return question && !base.includes(question) ? `${base} ${question}` : base;
}

export function backgroundFailedLine(task: Pick<BackgroundTask, 'kind' | 'transcript'>, error: string): string {
  const noun = backgroundTaskNoun(task.kind, task.transcript);
  return `${noun.charAt(0).toUpperCase()}${noun.slice(1)} did not finish: ${String(error || 'unknown error').slice(0, 160)}. Nothing was changed.`;
}

// ── Lifecycle ───────────────────────────────────────────────────────────────────────────────────

export function createBackgroundTask(input: {
  tenantId: string; conversationId: string; kind: BackgroundTaskKind; route: string; transcript: string; title?: string;
}): BackgroundTask {
  const now = new Date().toISOString();
  seq += 1;
  const task: BackgroundTask = {
    id: `task_${Date.now().toString(36)}_${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    tenantId: input.tenantId,
    conversationId: input.conversationId,
    kind: input.kind,
    title: input.title ?? backgroundTaskTitle(input.kind, input.transcript),
    route: input.route,
    transcript: String(input.transcript || '').slice(0, 1000),
    status: 'queued',
    phase: null,
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    result: null,
    error: null,
    readyLine: null,
  };
  const all = load();
  all.push(task);
  // Bounded: drop the oldest FINISHED tasks first; a running task is never evicted.
  while (all.length > MAX_TASKS) {
    const idx = all.findIndex((t) => t.status === 'done' || t.status === 'failed');
    if (idx < 0) break;
    all.splice(idx, 1);
  }
  persist();
  emit(task);
  return { ...task };
}

export function markBackgroundTaskRunning(id: string, phase?: string): BackgroundTask | null {
  return update(id, { status: 'running', ...(phase ? { phase } : {}) });
}

export function setBackgroundTaskPhase(id: string, phase: string): BackgroundTask | null {
  const task = getBackgroundTask(id);
  if (!task || task.status === 'done' || task.status === 'failed') return task;
  return update(id, { phase: String(phase).slice(0, 200) });
}

/** With a window, the board shows the result. Without one, a read or a partial result is written up as a report. */
function resultPlace(task: BackgroundTask, result: BackgroundTaskResult): BackgroundResultPlace {
  if (displaySurfaceAttached(task.tenantId)) return 'board';
  if (result.spokenKind !== 'reasoned' && !String(result.partial ?? '').trim()) return 'board';
  const report = writeEvidenceReport({
    title: task.title || task.transcript || 'Background task',
    question: task.transcript,
    synopsis: [String(result.partial ?? '').trim() ? `Not finished: ${String(result.partial).trim()}` : '', String(result.spoken ?? '').trim()].filter(Boolean).join('\n\n'),
    advisory: result.spokenKind === 'reasoned',
  });
  return report ? 'report' : 'none';
}

export function completeBackgroundTask(id: string, result: BackgroundTaskResult): BackgroundTask | null {
  const task = getBackgroundTask(id);
  if (!task) return null;
  const readyLine = backgroundReadyLine(task, result, resultPlace(task, result));
  return update(id, { status: 'done', result, readyLine, phase: 'Finished', finishedAt: new Date().toISOString() });
}

export function failBackgroundTask(id: string, error: string): BackgroundTask | null {
  const task = getBackgroundTask(id);
  if (!task) return null;
  const readyLine = backgroundFailedLine(task, error);
  return update(id, { status: 'failed', error: String(error || 'unknown error').slice(0, 400), readyLine, phase: 'Failed', finishedAt: new Date().toISOString() });
}

// ── Reads ───────────────────────────────────────────────────────────────────────────────────────

export function getBackgroundTask(id: string): BackgroundTask | null {
  const hit = load().find((task) => task.id === id);
  return hit ? { ...hit } : null;
}

/** Newest first. Tenant-scoped always; conversation-scoped when given. */
export function listBackgroundTasks(tenantId: string, options: { conversationId?: string; since?: string; limit?: number } = {}): BackgroundTask[] {
  const sinceMs = options.since ? Date.parse(options.since) : NaN;
  return load()
    .filter((task) => task.tenantId === tenantId)
    .filter((task) => !options.conversationId || task.conversationId === options.conversationId)
    .filter((task) => !Number.isFinite(sinceMs) || Date.parse(task.updatedAt) > sinceMs)
    .slice()
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt) || b.id.localeCompare(a.id))
    .slice(0, Math.max(1, Math.min(200, options.limit ?? 50)))
    .map((task) => ({ ...task }));
}

export function activeBackgroundTasks(tenantId: string, conversationId?: string): BackgroundTask[] {
  return listBackgroundTasks(tenantId, { conversationId }).filter((task) => task.status === 'queued' || task.status === 'running');
}

export function onBackgroundTaskChange(listener: BackgroundTaskListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function elapsedLabel(task: Pick<BackgroundTask, 'startedAt' | 'finishedAt'>, now = Date.now()): string {
  const end = task.finishedAt ? Date.parse(task.finishedAt) : now;
  const seconds = Math.max(0, Math.round((end - Date.parse(task.startedAt)) / 1000));
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} minute${minutes === 1 ? '' : 's'} ${rest} second${rest === 1 ? '' : 's'}` : `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/** Test seam: drop the in-memory copy so the next read reloads from disk (simulates a restart). */
export function __reloadBackgroundTasksFromDiskForTests(): void {
  cache = null;
}

/** Test seam: forget every task (memory + disk). */
export function __resetBackgroundTasksForTests(): void {
  cache = [];
  listeners.clear();
  persist();
}

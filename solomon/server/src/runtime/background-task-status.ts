// TASK STATUS BY VOICE — "how's that function coming", "what's the status of my poster", "what are you
// working on", "is it done yet". Deterministic: a regex grammar + a registry read, no model call, so it
// answers in well under a second. Like the map, the answer also moves the board: the result carries a
// directive that shows the task view focused on the task being asked about.
//
// THE GRAMMAR MUST NOT STEAL NORMAL QUESTIONS. Three guards:
//   1. Only three shapes claim: a LIST question ("what are you working on"), a NOUN status question
//      about a thing Solomon makes ("how's the poster coming"), and a REFERENTIAL one ("is it done yet").
//   2. A noun or referential question claims ONLY when the registry actually holds a matching task —
//      "what's the status of my order", "is the pizza done yet", "how's the build going" (with no codegen
//      task) all fall through to their own lanes exactly as before.
//   3. Anything that is itself a build/make command is never a status question.
import {
  activeBackgroundTasks,
  elapsedLabel,
  listBackgroundTasks,
  spokenTitle,
  type BackgroundTask,
  type BackgroundTaskKind,
} from './background-task-registry.js';
import { displaySurfaceAttached } from './turn-feed.js';

export type TaskStatusQuestion =
  | { kind: 'list' }
  | { kind: 'about'; noun: string; taskKind: BackgroundTaskKind | null }
  | { kind: 'referential' };

const NOUN_KIND: Array<[RegExp, BackgroundTaskKind | null]> = [
  [/^(?:function|code|script|snippet|regex|class|component|website|web ?site|site|landing page|app|program|tool)$/, 'codegen'],
  [/^(?:poster|logo|flyer|banner|graphic|design|icon|emblem|image|render|picture)$/, 'create'],
  [/^(?:decision|analysis|recommendation|advice|choice)$/, 'decision'],
  [/^(?:task|tasks|job|jobs|work|thing|request)$/, null],
];
const NOUN = '(function|code|script|snippet|regex|class|component|website|web ?site|site|landing page|app|program|tool|poster|logo|flyer|banner|graphic|design|icon|emblem|image|render|picture|decision|analysis|recommendation|advice|choice|task|job|work|thing|request)';
const DET = '(?:that|the|my|this|your|our)';

const LIST = [
  /^(?:so\s+|and\s+|ok(?:ay)?\s+|hey\s+solomon[,\s]+)?what(?:'s|\s+is|\s+are)?\s+(?:are\s+)?you\s+working\s+on(?:\s+(?:right\s+now|now|at the moment))?$/,
  /^what\s+are\s+you\s+doing\s+in\s+the\s+background$/,
  // "Solomon, what are you doing right now" (asked three times, live 2026-10-05, while an 81 s codegen and a
  // 70 s create turn ran) is the same question: answer it from the registry, not from the model queue.
  /^what\s+are\s+you\s+(?:doing|up\s+to)(?:\s+(?:right\s+now|now|at\s+the\s+moment))?$/,
  /^are\s+you\s+(?:busy|still\s+working)(?:\s+(?:right\s+now|now|at\s+the\s+moment))?$/,
  /^what(?:'s|\s+is)\s+(?:still\s+)?(?:running|in\s+progress|cooking)(?:\s+in\s+the\s+background)?(?:\s+right\s+now)?$/,
  /^(?:show|list)\s+(?:me\s+)?(?:my\s+|the\s+|your\s+)?(?:background\s+|active\s+|running\s+)?(?:tasks|jobs)$/,
  /^(?:what|which)\s+(?:background\s+)?(?:tasks|jobs)\s+(?:are\s+)?(?:running|active|in progress|going)(?:\s+right\s+now)?$/,
  /^(?:any|are\s+there\s+any)\s+(?:background\s+)?(?:tasks|jobs)\s+(?:running|going|in progress)$/,
];

const ABOUT = [
  new RegExp(`^how(?:'s|\\s+is|\\s+are)\\s+${DET}\\s+${NOUN}\\s+(?:coming|going|doing|looking)(?:\\s+along)?$`),
  new RegExp(`^what(?:'s|\\s+is)\\s+the\\s+(?:status|progress)\\s+(?:of|on)\\s+${DET}\\s+${NOUN}$`),
  new RegExp(`^(?:any\\s+)?(?:status|progress|updates?)\\s+on\\s+${DET}\\s+${NOUN}$`),
  new RegExp(`^(?:is|are)\\s+${DET}\\s+${NOUN}\\s+(?:done|ready|finished|complete)(?:\\s+yet)?$`),
  new RegExp(`^how\\s+(?:far\\s+along|close)\\s+is\\s+${DET}\\s+${NOUN}$`),
  new RegExp(`^(?:did|have)\\s+you\\s+finish(?:ed)?\\s+${DET}\\s+${NOUN}(?:\\s+yet)?$`),
];

const REFERENTIAL = [
  /^(?:is|are)\s+(?:it|that|they)\s+(?:done|ready|finished|complete)(?:\s+yet)?$/,
  /^(?:is|are)\s+(?:it|that|they)\s+(?:done|ready|finished)\s+yet$/,
  /^are\s+you\s+(?:done|finished)(?:\s+(?:yet|with\s+(?:it|that)))?$/,
  /^how(?:'s|\s+is)\s+(?:it|that)\s+(?:coming|going)(?:\s+along)?$/,
  /^how\s+much\s+longer(?:\s+(?:on\s+(?:it|that)|will\s+it\s+(?:be|take)))?$/,
  /^(?:any\s+)?(?:status|progress)\s+(?:update\s+)?(?:on\s+(?:it|that))?$/,
  /^(?:any\s+)?updates?\s+on\s+(?:it|that)$/,
  /^(?:what(?:'s|\s+is)\s+the\s+)?status\s+(?:of|on)\s+(?:it|that)$/,
];

function normalize(transcript: string): string {
  return String(transcript || '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/^(?:(?:hey|ok(?:ay)?|alright|so|and|um+|uh+|well|yo)[,.!\s]+|(?:hey\s+)?solomon[,.!\s]+)+/, '')
    .replace(/[,]?\s*solomon$/, '')
    .replace(/[?.!\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function kindForNoun(noun: string): BackgroundTaskKind | null {
  for (const [re, kind] of NOUN_KIND) if (re.test(noun)) return kind;
  return null;
}

/** Parse the SHAPE of a task-status question (pure — no registry read). Null when it is not one. */
export function parseTaskStatusQuestion(transcript: string): TaskStatusQuestion | null {
  const text = normalize(transcript);
  if (!text || text.length > 90) return null;
  if (LIST.some((re) => re.test(text))) return { kind: 'list' };
  for (const re of ABOUT) {
    const m = re.exec(text);
    if (m) {
      const noun = m[1].replace(/\s+/g, ' ');
      return { kind: 'about', noun, taskKind: kindForNoun(noun) };
    }
  }
  if (REFERENTIAL.some((re) => re.test(text))) return { kind: 'referential' };
  return null;
}

const RECENT_REFERENTIAL_MS = 60 * 60_000;
const RECENT_NOUN_MS = 6 * 60 * 60_000;

function nounMatches(task: BackgroundTask, question: Extract<TaskStatusQuestion, { kind: 'about' }>): boolean {
  if (question.taskKind && task.kind !== question.taskKind) return false;
  // A generic noun ("the task", "the job") matches any task; a specific one prefers tasks that say it.
  return true;
}

function preferConversation(tasks: BackgroundTask[], conversationId: string): BackgroundTask[] {
  const running = (t: BackgroundTask) => t.status === 'queued' || t.status === 'running';
  return tasks.slice().sort((a, b) =>
    Number(b.conversationId === conversationId) - Number(a.conversationId === conversationId)
    || Number(running(b)) - Number(running(a))
    || Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/**
 * Resolve a status question against the registry. Returns null when the grammar should NOT claim the
 * turn (not a status question, or a noun/referential question with no matching task).
 */
export function resolveTaskStatusQuestion(
  tenantId: string,
  conversationId: string,
  transcript: string,
  now = Date.now(),
): { question: TaskStatusQuestion; focus: BackgroundTask | null; tasks: BackgroundTask[] } | null {
  const question = parseTaskStatusQuestion(transcript);
  if (!question) return null;
  const all = listBackgroundTasks(tenantId, { limit: 50 });
  if (question.kind === 'list') {
    const active = all.filter((t) => t.status === 'queued' || t.status === 'running');
    const recentDone = all.filter((t) => (t.status === 'done' || t.status === 'failed') && now - Date.parse(t.finishedAt ?? t.updatedAt) < RECENT_REFERENTIAL_MS);
    const focus = preferConversation(active, conversationId)[0] ?? preferConversation(recentDone, conversationId)[0] ?? null;
    return { question, focus, tasks: [...active, ...recentDone] };
  }
  if (question.kind === 'referential') {
    const candidates = all.filter((t) => t.status === 'queued' || t.status === 'running'
      || now - Date.parse(t.finishedAt ?? t.updatedAt) < RECENT_REFERENTIAL_MS);
    const focus = preferConversation(candidates, conversationId)[0] ?? null;
    return focus ? { question, focus, tasks: [focus] } : null;
  }
  const candidates = all.filter((t) => nounMatches(t, question)
    && (t.status === 'queued' || t.status === 'running' || now - Date.parse(t.finishedAt ?? t.updatedAt) < RECENT_NOUN_MS));
  const specific = candidates.filter((t) => new RegExp(`\\b${question.noun.replace(/\s+/g, '\\s+')}\\b`, 'i').test(`${t.title} ${t.transcript}`));
  const focus = preferConversation(specific.length ? specific : candidates, conversationId)[0] ?? null;
  return focus ? { question, focus, tasks: [focus] } : null;
}

function describe(task: BackgroundTask, now: number): string {
  const what = spokenTitle(task.title);
  if (task.status === 'queued' || task.status === 'running') {
    const phase = task.phase && task.phase !== 'Finished' ? ` — ${task.phase.replace(/[.]+$/, '')}` : '';
    return `${what}: still working, ${elapsedLabel(task, now)} in${phase}`;
  }
  if (task.status === 'done') return `${what}: done`;
  return `${what}: it did not finish`;
}

/** The spoken status line — built from registry state only, never from a model. */
export function speakTaskStatus(resolved: NonNullable<ReturnType<typeof resolveTaskStatusQuestion>>, now = Date.now()): string {
  const { question, focus, tasks } = resolved;
  if (question.kind === 'list') {
    const active = tasks.filter((t) => t.status === 'queued' || t.status === 'running');
    const finished = tasks.filter((t) => t.status === 'done' || t.status === 'failed');
    if (!active.length && !finished.length) return 'Nothing is running in the background right now.';
    const parts: string[] = [];
    if (active.length) parts.push(`I'm working on ${active.length === 1 ? 'one thing' : `${active.length} things`}: ${active.slice(0, 3).map((t) => describe(t, now)).join('; ')}.`);
    else parts.push('Nothing is running in the background right now.');
    if (finished.length) parts.push(`Recently finished: ${finished.slice(0, 3).map((t) => describe(t, now)).join('; ')}.`);
    return displaySurfaceAttached() ? `${parts.join(' ')} It's on the board.` : parts.join(' ');
  }
  const task = focus!;
  if (task.status === 'queued' || task.status === 'running') {
    const phase = task.phase && task.phase !== 'Finished' ? ` Right now: ${task.phase.replace(/[.]+$/, '')}.` : '';
    const justStarted = now - Date.parse(task.startedAt) < 2_000;
    return `Still working on ${spokenTitle(task.title)} — ${justStarted ? 'just started' : `${elapsedLabel(task, now)} so far`}.${phase} I'll tell you when it's ready.`;
  }
  if (task.status === 'done') {
    const line = String(task.readyLine ?? '').replace(/^It's ready\s*—\s*/, '');
    const said = `${spokenTitle(task.title)} is done${line ? ` — ${line}` : '.'}`;
    return /on the board|reports folder/i.test(said) || !displaySurfaceAttached() ? said : `${said} It's on the board.`;
  }
  return task.readyLine ?? `${spokenTitle(task.title)} did not finish: ${task.error ?? 'unknown error'}.`;
}

/** The board directive: show the task view, focused on the task asked about. */
export interface TaskBoardDirective {
  view: 'tasks';
  focusTaskId: string | null;
  tasks: BackgroundTask[];
}

export function taskBoardDirective(tenantId: string, focusTaskId: string | null): TaskBoardDirective {
  return { view: 'tasks', focusTaskId, tasks: listBackgroundTasks(tenantId, { limit: 20 }) };
}

export { activeBackgroundTasks };

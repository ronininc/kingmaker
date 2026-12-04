// OWN-WORK RECALL — "show me the websites you built recently", "what have you made", "your recent work".
//
// Live 2026-10-05 21:27:51Z (packaged voice): "show me the websites you built recently" fell to the question
// lane and was researched on the web; the answer cited rfc-editor.org, and the voice withheld it as
// ungrounded (evaluated_answer_withheld · ungrounded_specifics). Meanwhile Solomon's own artifact store held
// the codegen_site it had built, and the workflow board held "a website for asu.org" and "a poster for a
// bakery called Sweet Spot". What Solomon made is SOLOMON'S record, not the web's: the answer is read from
// the artifact substrate and the background-task registry (the workflow board), grounded in those records —
// name, kind, when, where to open it — and never researched.
//
// A narrow grammar (Solomon is the maker, and the operator asks to see/list it) plus two local reads.
// No model, no network.

import { homedir } from 'node:os';
import { listArtifacts, type ArtifactRecord } from '../storage/artifact-substrate.js';
import { backgroundTaskTitle, listBackgroundTasks, type BackgroundTask, type BackgroundTaskKind } from './background-task-registry.js';

export type OwnWorkKind = 'site' | 'code' | 'design' | 'media' | 'part' | 'any';

export interface OwnWorkAsk {
  kind: OwnWorkKind;
  /** Only work from today / the past week, when the operator said so. */
  since: 'today' | 'week' | null;
}

const MAKE_PAST = String.raw`(?:built|made|created|designed|generated|produced|rendered|drawn|drew|coded|written|wrote|put\s+together|whipped\s+up|shipped|finished|completed|worked\s+on)`;
const MAKE_BASE = String.raw`(?:build|make|create|design|generate|produce|render|draw|code|write|put\s+together|ship|finish|complete|work\s+on)`;
const ADVERB = String.raw`(?:already\s+|just\s+|recently\s+|ever\s+|lately\s+|previously\s+)?`;
// Solomon is the maker: "you built", "you've made", "did you design", "have you created", "what have you been building".
const YOU_MADE = new RegExp(String.raw`\b(?:you|u)(?:'ve|\s+have|'d|\s+had)?\s+${ADVERB}${MAKE_PAST}\b(?!\s+of\b)`, 'i');
const DID_YOU_MAKE = new RegExp(String.raw`\b(?:did|have|has)\s+(?:you|u)\s+${ADVERB}(?:${MAKE_BASE}|${MAKE_PAST})\b(?!\s+of\b)`, 'i');
const BEEN_MAKING = /\bhave\s+you\s+been\s+(?:building|making|creating|designing|coding|working\s+on)\b/i;
const YOUR_WORK = /\byour\s+(?:own\s+)?(?:(?:recent|latest|last|past|previous|newest|finished)\s+)?(?:work|builds|creations|output|portfolio)\b/i;
// The operator asks to SEE or LIST it — not to change it, and not "why did you make it blue".
const ASK = /\b(?:show|list|what|which|pull\s+up|bring\s+up|open|tell\s+me|see|where|give\s+me|remind\s+me|how\s+many|recap|walk\s+me\s+through)\b/i;
// A production command whose subject mentions earlier work is still a production command.
const PRODUCTION_LEAD = /^\s*(?:(?:hey|ok(?:ay)?)[,\s]+)?(?:solomon[,\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|i\s+(?:want|need|would\s+like)\s+you\s+to\s+|let'?s\s+)?(?:make|create|produce|render|generate|build|write|draft|design|draw|code|redo|rebuild|remake)\b/i;
// An edit / publish / delete of earlier work belongs to its engine (codegen edits, deploy, delete gates).
const MUTATION = /\b(?:change|update|edit|fix|tweak|modify|retheme|recolor|rename|deploy|publish|delete|remove|send|share|upload|post)\b/i;
// "what did you build it with" asks about tooling, not for a list of work.
const TOOLING = /\b(?:build|built|make|made|create|created|code|coded|write|wrote)\s+(?:it|that|this|them)\s+(?:with|in|using|from)\b/i;

const KIND_NOUNS: Array<[RegExp, OwnWorkKind]> = [
  [/\b(?:web\s*sites?|sites?|landing\s+pages?|web\s*pages?|homepages?|web\s*apps?|apps?|storefronts?)\b/i, 'site'],
  [/\b(?:functions?|scripts?|snippets?|regex(?:es)?|programs?|code)\b/i, 'code'],
  [/\b(?:posters?|logos?|flyers?|banners?|designs?|graphics?|icons?|emblems?|images?|pictures?|illustrations?|artwork)\b/i, 'design'],
  [/\b(?:videos?|renders?|scenes?|animations?|clips?|reels?|commercials?|worlds?)\b/i, 'media'],
  [/\b(?:parts?|brackets?|enclosures?|cad\s+models?)\b/i, 'part'],
];

/** The own-work ask in a transcript, or null. Pure; deterministic; no model involved. */
export function parseOwnWorkAsk(transcript: string): OwnWorkAsk | null {
  const s = String(transcript || '').replace(/[‘’]/g, "'").trim();
  if (!s || s.length > 240) return null;
  if (PRODUCTION_LEAD.test(s) || MUTATION.test(s) || TOOLING.test(s)) return null;
  const maker = YOU_MADE.test(s) || DID_YOU_MAKE.test(s) || BEEN_MAKING.test(s) || YOUR_WORK.test(s);
  if (!maker || !ASK.test(s)) return null;
  const kind = KIND_NOUNS.find(([re]) => re.test(s))?.[1] ?? 'any';
  const since = /\btoday\b/i.test(s) ? 'today' : /\b(?:this|past|last)\s+week\b/i.test(s) ? 'week' : null;
  return { kind, since };
}

export function isOwnWorkRequest(transcript: string): boolean {
  return parseOwnWorkAsk(transcript) !== null;
}

export interface OwnWorkItem {
  /** The artifact id or task id this line is read from. */
  id: string;
  name: string;
  kindLabel: string;
  kind: Exclude<OwnWorkKind, 'any'>;
  at: string;
  status: 'done' | 'incomplete' | 'in progress' | 'did not finish';
  /** Where to open it, as said to the operator. */
  where: string;
  source: 'artifact store' | 'workflow board';
}

export interface OwnWorkRecall {
  ask: OwnWorkAsk;
  items: OwnWorkItem[];
  /** Matching records beyond the ones listed. */
  more: number;
  /** A store that could not be read, said plainly rather than listed as empty. */
  unreadable: string[];
  spoken: string;
}

const LIST_LIMIT = 5;
const ARTIFACT_KINDS = new Set(['codegen_site', 'titan_media', 'fabrication_part']);

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const CODE_WORDS = /\b(?:functions?|scripts?|snippets?|regex(?:es)?|class(?:es)?|components?|programs?|tools?|code)\b/i;
const SITE_WORDS = /\b(?:web\s*sites?|sites?|landing\s+pages?|web\s*pages?|homepages?|pages?|web\s*apps?|apps?|storefronts?)\b/i;
/** CodeGen builds sites AND code: a build is a site unless its request clearly asked for code. */
function codegenKind(text: string): 'site' | 'code' {
  return CODE_WORDS.test(text) && !SITE_WORDS.test(text) ? 'code' : 'site';
}

function itemKindOfArtifact(record: ArtifactRecord): Exclude<OwnWorkKind, 'any'> {
  if (record.kind === 'codegen_site') return codegenKind(str((record.payload as { transcript?: unknown } | null)?.transcript));
  if (record.kind === 'fabrication_part') return 'part';
  const out = ((record.payload as { output?: Record<string, unknown> } | null)?.output ?? {}) as Record<string, unknown>;
  return /video|render|world|scene|mesh/i.test(str(out.kind)) || /^(?:showcase|render|world)$/.test(String(record.producedBy)) ? 'media' : 'design';
}

function kindLabelOfArtifact(record: ArtifactRecord): string {
  const out = ((record.payload as { output?: Record<string, unknown> } | null)?.output ?? {}) as Record<string, unknown>;
  if (record.kind === 'codegen_site') return codegenKind(str((record.payload as { transcript?: unknown } | null)?.transcript)) === 'code' ? 'code' : 'website';
  if (record.kind === 'fabrication_part') return 'part design';
  if (str(out.designKind)) return str(out.designKind);
  if (/video/i.test(str(out.kind))) return 'video';
  if (/image/i.test(str(out.kind))) return 'image';
  return /render|world|scene|mesh/i.test(str(out.kind)) ? 'render' : 'design';
}

function taskItemKind(task: BackgroundTask): Exclude<OwnWorkKind, 'any'> | null {
  if (task.kind === 'codegen') return codegenKind(`${task.title} ${task.transcript}`);
  if (task.kind === 'create') return 'design';
  return null; // a decision is a read, not something made
}

function taskKindLabel(task: BackgroundTask): string {
  const t = `${task.title} ${task.transcript}`.toLowerCase();
  if (task.kind === 'codegen') {
    const m = /\b(website|web ?site|landing page|site|app|page|function|script|component|tool)\b/.exec(t);
    return m ? (m[1] === 'site' || m[1] === 'web site' ? 'website' : m[1]!) : 'code';
  }
  const m = /\b(poster|logo|flyer|banner|graphic|icon|emblem|image|render|design)\b/.exec(t);
  return m?.[1] ?? 'design';
}

/** Where a produced thing can be opened — the live deployment first, then a preview, then the file. */
function whereOf(payload: Record<string, unknown> | null): string {
  const out = ((payload?.output ?? {}) as Record<string, unknown>);
  const home = homedir();
  const tidy = (p: string) => (home && p.startsWith(home) ? `~${p.slice(home.length)}` : p);
  const deployed = str(payload?.deploymentUrl);
  if (/^https?:\/\//i.test(deployed)) return `live at ${deployed}`;
  const preview = str(out.localhostPreviewUrl) || str(out.previewUrl);
  if (/^https?:\/\//i.test(preview)) return `preview at ${preview}`;
  const media = str(out.videoUrl) || str(out.imageUrl);
  if (/^https?:\/\//i.test(media)) return `open ${media}`;
  if (media.startsWith('/')) return `open ${media} in Solomon`;
  const file = str(out.artifactOpenPath) || str(out.svgPath) || str(out.imagePath) || str(out.videoPath) || str(out.projectRoot);
  if (file) return `saved at ${tidy(file)}`;
  return 'on your workflow board';
}

function sinceMs(since: OwnWorkAsk['since'], now: number): number {
  if (since === 'today') { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); }
  if (since === 'week') return now - 7 * 86_400_000;
  return Number.NEGATIVE_INFINITY;
}

/** "just now", "12 minutes ago", "3 hours ago", "yesterday", "on Oct 3". */
export function agoLabel(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'at an unknown time';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  if (d === 1) return 'yesterday';
  if (d < 7) return `${d} days ago`;
  return `on ${new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

const KIND_PLURAL: Record<OwnWorkKind, string> = { site: 'websites', code: 'pieces of code', design: 'designs', media: 'videos or renders', part: 'part designs', any: 'things' };
const KIND_SINGULAR: Record<OwnWorkKind, string> = { site: 'website', code: 'piece of code', design: 'design', media: 'video or render', part: 'part design', any: 'thing' };

/** Read what Solomon has made from its own records and say it. Never researches; never throws. */
export function recallOwnWork(tenantId: string, ask: OwnWorkAsk, options: { now?: number; limit?: number } = {}): OwnWorkRecall {
  const now = options.now ?? Date.now();
  const limit = options.limit ?? LIST_LIMIT;
  const from = sinceMs(ask.since, now);
  const wanted = (kind: Exclude<OwnWorkKind, 'any'>, at: string) => (ask.kind === 'any' || ask.kind === kind) && Date.parse(at) >= from;
  const unreadable: string[] = [];
  const items: OwnWorkItem[] = [];

  let artifacts: ArtifactRecord[] = [];
  try {
    artifacts = listArtifacts({ tenantId, limit: 200 }).filter((record) => ARTIFACT_KINDS.has(String(record.kind)));
  } catch (error) {
    unreadable.push(`my artifact store (${(error as Error)?.message ?? 'unreadable'})`);
  }
  const claimed = new Set<string>();
  for (const record of artifacts) {
    const payload = (record.payload ?? null) as Record<string, unknown> | null;
    const kind = itemKindOfArtifact(record);
    if (!wanted(kind, record.createdAt)) continue;
    const transcript = str(payload?.transcript);
    const out = ((payload?.output ?? {}) as Record<string, unknown>);
    const taskKind: BackgroundTaskKind = kind === 'site' || kind === 'code' ? 'codegen' : 'create';
    const name = (transcript ? backgroundTaskTitle(taskKind, transcript) : '') || str(out.projectName) || str(out.subject) || str(out.title) || kindLabelOfArtifact(record);
    items.push({ id: record.artifactId, name, kindLabel: kindLabelOfArtifact(record), kind, at: record.createdAt, status: 'done', where: whereOf(payload), source: 'artifact store' });
    claimed.add(record.artifactId);
    const native = str(payload?.nativeArtifactId);
    if (native) claimed.add(native);
    if (transcript) claimed.add(`t:${transcript.toLowerCase()}`);
  }

  let tasks: BackgroundTask[] = [];
  try {
    tasks = listBackgroundTasks(tenantId, { limit: 200 });
  } catch (error) {
    unreadable.push(`the workflow board (${(error as Error)?.message ?? 'unreadable'})`);
  }
  for (const task of tasks) {
    const kind = taskItemKind(task);
    if (!kind || !wanted(kind, task.startedAt)) continue;
    // The same build recorded twice (the task and the artifact it produced) is listed once, from the artifact.
    if ((task.result?.artifactId && claimed.has(task.result.artifactId)) || claimed.has(`t:${task.transcript.toLowerCase()}`)) continue;
    const status: OwnWorkItem['status'] = task.status === 'queued' || task.status === 'running'
      ? 'in progress'
      : task.status === 'failed' ? 'did not finish'
      : task.result?.executed ? 'done' : 'incomplete';
    const outputUrl = str(task.result?.outputUrl);
    items.push({
      id: task.id, name: task.title, kindLabel: taskKindLabel(task), kind, at: task.finishedAt ?? task.startedAt, status,
      where: /^https?:\/\//i.test(outputUrl) ? `open ${outputUrl}` : outputUrl.startsWith('/') ? `open ${outputUrl} in Solomon` : 'on your workflow board',
      source: 'workflow board',
    });
  }

  items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const listed = items.slice(0, limit);
  const more = Math.max(0, items.length - listed.length);
  return { ask, items: listed, more, unreadable, spoken: speakOwnWork(ask, listed, more, unreadable, now) };
}

function speakOwnWork(ask: OwnWorkAsk, items: OwnWorkItem[], more: number, unreadable: string[], now: number): string {
  const plural = KIND_PLURAL[ask.kind];
  const when = ask.since === 'today' ? ' today' : ask.since === 'week' ? ' this week' : '';
  const cannotRead = unreadable.length ? ` I couldn't read ${unreadable.join(' or ')}, so this may be incomplete.` : '';
  if (!items.length) {
    const what = ask.kind === 'any' ? 'anything' : `any ${plural}`;
    return `I don't have ${what} I've made${when} on record — nothing in my artifact store or on the workflow board.${cannotRead} Ask me to make one and it will show up there.`;
  }
  const lines = items.map((item, i) => {
    const state = item.status === 'done' ? '' : `, ${item.status}`;
    return `${i + 1}. ${item.name} — ${item.kindLabel}, ${agoLabel(item.at, now)}${state} — ${item.where}`;
  });
  const lead = items.length === 1
    ? `Here's the one ${KIND_SINGULAR[ask.kind]} I've made${when}, from my own records:`
    : `Here are the ${items.length} most recent ${plural} I've made${when}, from my own records (artifact store and workflow board):`;
  const tail = more ? `\n…and ${more} more on your workflow board.` : '';
  return `${lead}\n${lines.join('\n')}${tail}${cannotRead}`;
}

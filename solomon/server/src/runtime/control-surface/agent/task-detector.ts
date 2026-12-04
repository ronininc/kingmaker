// Task detection for the WP2 agent loop: AgentLoop.claims() — deterministic and cheap.
//
// claimed ⇔ (0) the utterance names an INSTALLED app as the one to talk to ("drive Claude", "tell Claude to …"):
//               device control whatever the prompt is about, claimed before the route gate; OR
//           (1) regexRoute ∈ {null, unknown, question, conversation, project, guarded-mutation}, where
//               guarded-mutation only counts when no money word is present;
//           AND (2) the utterance is not a wh-question / aux-inverted question (unless it carries a
//               polite-imperative prefix such as "can you …"), and not an info request (look up / search for /
//               what is / tell me about / research / explain);
//           AND (3) a grammar hit (core frames + provider.grammar), OR an imperative verb (the base list,
//               phrasal verbs, a device-object "create/make/take a <note|folder|…>", or a verb an enabled tool
//               declares), OR a mention of an enabled MCP server or MCP tool name.
//
// Content-engine verbs (write, build, generate, design, summarize, explain, …) are deliberately NOT imperative
// verbs here: "write me a poem" / "build me a website" belong to Solomon's engines, not to device control.
import type { AppDirectory, ToolCatalog, ToolDescriptor } from '../contracts.js';
import { handOffApp, planAppAddressed, planWithGrammar } from './grammar-planner.js';
import { stripPoliteness, words } from './text.js';
import { operatorChromeDriveEnabled } from '../../operator-chrome-fence.js';

/** ~120 English imperative verbs for acting on a computer / the owner's accounts. No app names. */
export const BASE_IMPERATIVE_VERBS: readonly string[] = Object.freeze([
  // apps + windows
  'open', 'launch', 'start', 'quit', 'close', 'exit', 'switch', 'focus', 'hide', 'minimize', 'maximize', 'resize', 'restart', 'reboot', 'kill',
  // pointer + keyboard
  'click', 'press', 'tap', 'select', 'choose', 'pick', 'drag', 'drop', 'scroll', 'type', 'enter', 'fill', 'paste', 'copy', 'cut', 'undo', 'redo',
  // files
  'save', 'rename', 'move', 'delete', 'remove', 'trash', 'archive', 'empty', 'clear', 'duplicate', 'compress', 'zip', 'unzip', 'convert',
  'export', 'import', 'download', 'upload', 'print', 'scan', 'attach', 'insert', 'put', 'place', 'rotate', 'crop', 'sort', 'organize', 'organise',
  'tidy', 'clean', 'arrange', 'group', 'tag', 'label', 'mark', 'flag', 'star', 'pin', 'unpin',
  // browser
  'navigate', 'browse', 'refresh', 'reload', 'bookmark',
  // system
  'install', 'uninstall', 'update', 'upgrade', 'enable', 'disable', 'toggle', 'turn', 'set', 'mute', 'unmute', 'dim', 'brighten', 'eject',
  'connect', 'disconnect', 'pair', 'unpair', 'sync', 'backup', 'restore', 'record', 'capture', 'screenshot', 'activate', 'deactivate',
  // media
  'play', 'pause', 'resume', 'skip', 'rewind', 'shuffle',
  // communication + scheduling
  'send', 'text', 'message', 'email', 'reply', 'respond', 'forward', 'call', 'dial', 'ping', 'dm', 'share', 'post', 'tweet', 'tell', 'ask',
  'invite', 'schedule', 'reschedule', 'book', 'reserve', 'cancel', 'decline', 'remind', 'wake', 'snooze', 'dismiss', 'silence', 'join', 'end',
  'block', 'unblock', 'subscribe', 'unsubscribe', 'assign', 'merge', 'submit',
  // tools
  'use', 'run', 'execute', 'add',
]);

/** Multi-word imperatives whose head verb is not in the base list (or is an app name, e.g. "zoom"). */
export const PHRASAL_IMPERATIVES: readonly string[] = Object.freeze([
  'zoom in', 'zoom out', 'back up', 'shut down', 'log out', 'log off', 'sign out', 'hang up', 'force quit', 'look at my screen',
]);

/** "create/make/write/draft/take/start a <device object>" is a task; "make me a logo" is an engine request. */
const DEVICE_OBJECT_VERBS = new Set(['create', 'make', 'write', 'draft', 'take', 'new']);
const DEVICE_OBJECTS = new Set([
  'note', 'notes', 'folder', 'folders', 'file', 'files', 'reminder', 'reminders', 'event', 'meeting', 'appointment', 'issue', 'ticket', 'task',
  'todo', 'playlist', 'tab', 'window', 'bookmark', 'contact', 'alarm', 'timer', 'screenshot', 'recording', 'photo', 'picture', 'email', 'message',
  'branch', 'label', 'list', 'shortcut', 'desktop',
]);

/** Verbs a tool may declare that must NOT, on their own, pull an utterance away from Solomon's engines. */
const NON_TASK_TOOL_VERBS = new Set([
  'write', 'build', 'make', 'create', 'generate', 'design', 'draw', 'compose', 'draft', 'render', 'summarize', 'summarise', 'translate', 'explain',
  'describe', 'research', 'find', 'read', 'search', 'google', 'go', 'visit', 'list', 'show', 'check', 'look', 'back', 'get', 'see', 'watch',
]);

export const ALLOWED_ROUTES: ReadonlySet<string> = new Set(['unknown', 'question', 'conversation', 'project', 'guarded-mutation']);
export const MONEY_WORDS = /\b(?:pay|pays|paying|paid|transfer|transfers|wire|wiring|buy|buying|purchase|purchasing|invoice payment)\b/i;
const WH_WORDS = new Set(['what', "what's", 'whats', 'who', "who's", 'whom', 'whose', 'when', "when's", 'where', "where's", 'why', 'how', "how's", 'which']);
const AUX_WORDS = new Set([
  'is', 'are', 'was', 'were', 'am', 'do', 'does', 'did', 'can', 'could', 'would', 'will', 'should', 'shall', 'may', 'might', 'must', 'have', 'has',
  'had', "isn't", "aren't", "don't", "doesn't", "didn't", "can't", "couldn't", "won't", "wouldn't", "shouldn't", "haven't", "hasn't",
]);
/** "what's on this page" / "what's on my CRM page": a question, but about the LIVE page on screen. Claimed only when
 *  the grammar binds it to the live-web snapshot (i.e. a live view is open); otherwise it stays a question. */
const LIVE_PAGE_QUESTION = /^(?:what(?:'s|’s|\s+is)|whats)\s+on\s+(?:this|the|my)\s+(?:\w+\s+)?(?:page|web\s*page|site|website|live\s+view|screen\s+view)\b/i;
const INFO_REQUEST = /^(?:look\s*up|lookup|search\s+for|find\s+out|find\s+me\s+(?:info|information)|research|explain|tell\s+me|what\s+is|what's|define|describe|summari[sz]e)\b/i;

export interface ClaimInput { tenantId: string; userId?: string; utterance: string; regexRoute?: string | null; catalog: ToolCatalog; appDirectory?: AppDirectory | null }
export interface ClaimResult { claimed: boolean; reason: string; verb: string | null }

/** Words of an MCP server id / tool name, for "mention" matching ("github", "list issues"). */
function mentionPhrases(tools: ToolDescriptor[]): Array<{ phrase: string; kind: 'server' | 'tool' }> {
  const out: Array<{ phrase: string; kind: 'server' | 'tool' }> = [];
  for (const d of tools) {
    if (d.source !== 'mcp') continue;
    const [, server, name] = d.toolId.split(':');
    if (server && server.length >= 3) out.push({ phrase: server.toLowerCase().replace(/[_-]+/g, ' '), kind: 'server' });
    if (name && name.length >= 4) out.push({ phrase: name.toLowerCase().replace(/[_-]+/g, ' '), kind: 'tool' });
  }
  return out;
}

/** The imperative verb that opens the (politeness-stripped) utterance, or null. */
export function leadingImperative(stripped: string, toolVerbs: ReadonlySet<string> = new Set()): string | null {
  const w = words(stripped);
  if (!w.length) return null;
  const joined = w.join(' ');
  for (const p of PHRASAL_IMPERATIVES) if (joined === p || joined.startsWith(`${p} `)) return p;
  if (/^let\s+\S+\s+know\b/.test(joined)) return 'let know';
  if (DEVICE_OBJECT_VERBS.has(w[0]!) && w.slice(1, 4).some((x) => DEVICE_OBJECTS.has(x)) && !(w[1] === 'me' || w[1] === 'us')) return w[0]!;
  if (BASE_IMPERATIVE_VERBS.includes(w[0]!)) return w[0]!;
  if (toolVerbs.has(w[0]!)) return w[0]!;
  return null;
}

export async function detectTask(input: ClaimInput): Promise<ClaimResult> {
  // Sol Ghost: "an app is wherever it's open" (operator 2026-10-08). "Mute my group chat on Discord" or "run my deal
  // machine" belongs to the where-open lane (ghost-hands-lane.ts / kingmaker-by-hands.ts), which finds where the app is
  // open and acts there by hand — never a Mac volume mute, never a guessed native app, never a connector.
  if (operatorChromeDriveEnabled()) {
    const [{ isGhostHandsIntent }, { parseKingmakerIntent }] = await Promise.all([import('../../ghost-hands-lane.js'), import('../../kingmaker-by-hands.js')]);
    const crm = parseKingmakerIntent(input.utterance);
    if (isGhostHandsIntent(input.utterance) || (crm && crm.kind !== 'send' && crm.kind !== 'stop')) {
      return { claimed: false, reason: 'where-open: Kingmaker acts where the app is open (ghost-hands lane)', verb: null };
    }
  }
  // (0) "tell Claude to research my competitors" must drive Claude, not go to the research lane because of the words
  // inside the prompt. Nothing this plans moves money: Return is YELLOW and waits for the owner's yes.
  const addressed = await planAppAddressed({ tenantId: input.tenantId, userId: input.userId ?? 'unknown', utterance: input.utterance, catalog: input.catalog, appDirectory: input.appDirectory ?? null });
  if (addressed) return { claimed: true, reason: `app-addressed:${String(addressed.calls[0]?.args?.app ?? '')}`, verb: null };
  // "Give that to Claude" names an installed app as the one to hand work to: the agent hands over the previous
  // request (or asks what to give it). Never a web search.
  const handOff = await handOffApp({ tenantId: input.tenantId, userId: input.userId ?? 'unknown', utterance: input.utterance, catalog: input.catalog, appDirectory: input.appDirectory ?? null });
  if (handOff) return { claimed: true, reason: `hand-off:${handOff}`, verb: null };
  const route = input.regexRoute ?? null;
  if (route !== null && !ALLOWED_ROUTES.has(route)) return { claimed: false, reason: `route:${route} belongs to its engine lane`, verb: null };
  if (route === 'guarded-mutation' && MONEY_WORDS.test(input.utterance)) return { claimed: false, reason: 'route:guarded-mutation with a money word stays on the guarded lane', verb: null };

  const { text, polite } = stripPoliteness(input.utterance);
  const w = words(text);
  if (!w.length) return { claimed: false, reason: 'empty', verb: null };
  if (LIVE_PAGE_QUESTION.test(text)) {
    const plan = await planWithGrammar({ tenantId: input.tenantId, userId: input.userId ?? 'unknown', utterance: input.utterance, catalog: input.catalog, appDirectory: input.appDirectory ?? null });
    if (plan && plan.calls.length && plan.calls.every((c) => c.toolId === 'live-web.snapshot')) return { claimed: true, reason: 'grammar:live-web.snapshot', verb: null };
    return { claimed: false, reason: 'question', verb: null };
  }
  if (!polite && (WH_WORDS.has(w[0]!) || AUX_WORDS.has(w[0]!))) return { claimed: false, reason: 'question', verb: null };
  if (WH_WORDS.has(w[0]!)) return { claimed: false, reason: 'question', verb: null };
  if (INFO_REQUEST.test(text)) return { claimed: false, reason: 'info-request', verb: null };

  const tools = await input.catalog.list(input.tenantId);
  const toolVerbs = new Set(tools.flatMap((d) => d.verbs ?? []).filter((v) => /^[a-z]+$/.test(v) && !NON_TASK_TOOL_VERBS.has(v)));
  const verb = leadingImperative(text, toolVerbs);
  if (verb) return { claimed: true, reason: `verb:${verb}`, verb };

  const grammar = await planWithGrammar({ tenantId: input.tenantId, userId: input.userId ?? 'unknown', utterance: input.utterance, catalog: input.catalog, appDirectory: input.appDirectory ?? null });
  if (grammar) return { claimed: true, reason: `grammar:${grammar.calls.map((c) => c.toolId).join('+')}`, verb: null };

  const joined = ` ${w.join(' ')} `;
  for (const m of mentionPhrases(tools)) {
    if (joined.includes(` ${m.phrase} `)) return { claimed: true, reason: `mention:${m.kind}:${m.phrase}`, verb: null };
  }
  return { claimed: false, reason: 'no imperative, grammar hit or tool mention', verb: null };
}

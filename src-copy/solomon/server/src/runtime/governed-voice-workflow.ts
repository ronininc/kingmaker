import { processSolomonVoiceCommand, type SolomonVoiceAuthority } from './solomon-voice-orchestration-runtime.js';
import { isToolDiscoveryRequest } from './tool-discovery.js';
import { firstBareHost, isThirdPartyWebLookup } from './third-party-web-lookup.js';
import { ownPlatformPage } from '../intelligence/browser-search.js';
import { isSelfReadinessQuestion } from './self-readiness.js';
import { isOwnWorkRequest } from './own-work-recall.js';
import type { LanguageRuntimeMetadata, SupportedLanguageCode } from '../../../contracts/types.js';
import { resolveLanguageRuntimeMetadata } from './language-runtime.js';
import { isShowcaseRequest, EXPLICIT_GODS_EYE_REQUEST } from './showcase-voice-command.js';
import { decideGodsEyeRoute } from './gods-eye-voice.js';
import { isCreativeDesignRequest } from './creative-design-command.js';
import { isLiveWeatherRequest } from './live-weather-engine.js';
import { isLiveMapRequest } from './live-map-engine.js';
import { isSatelliteImageryRequest } from './nasa-imagery-manifest.js';
import { isWorldRequest } from './world-command.js';
import { isDriveRequest } from './control-surface/providers/drive/request.js';
import { recognizeConnectorService } from './connector-service-vocabulary.js';
import { isImperativeSiteEdit } from './site-voice-edit.js';
import { isExistingProjectEditRequest } from './existing-project-edit.js';
import { isCacheable } from '../intelligence/evidence-cache.js';
import { isCompanionNoTaskTurn } from './companion-conversation.js';
import { isSmallTalk } from './conversational-presence.js';
import { isCrmReadRequest } from './crm-read.js';
import { isCrmCommand, parseCrmCommand } from './crm-commands.js';
import { isComputableQuestion } from './computable-question.js';
import { belongsToCrmBridge } from './crm-tool-bridge.js';
import { isCrmEngineCommand, parseCrmEngineCommand, ENGINE_WRITE_KINDS } from './crm-engines.js';
import { knownRoninContactIn, resolveRoninCrm } from './ronin-crm-mcp.js';
import { isPlacesNearRequest } from './places-near.js';
import { isShortDraftRequest } from './message-draft.js';
import { isSnippetRequest } from './codegen-snippet.js';
import { explicitWorkRequest, isPlanningAsk, unquotedRequest } from './explicit-work-request.js';
import { isGameArtLaneRequest } from './opentoonz/sprite-intent.js';
import { isArtcraftRequest } from './artcraft/artcraft-intent.js';
// [WP5] the one reply grammar, and the registry (is a control-surface agent loop present?)
import { CS_KEYS, getControlService, parseReply } from './control-surface/contracts.js';
import { isGoogleDocCreateRequest } from './google-doc-create-intent.js';

export type GovernedWorkflowMode = 'voice' | 'text';
export type GovernedWorkflowRoute =
  | 'conversation'
  | 'decision'
  | 'crm'
  | 'codegen'
  | 'fabrication'
  | 'connector'
  | 'project'
  | 'research'
  | 'question'
  | 'showcase'
  | 'create'
  | 'render'
  | 'world'
  | 'introspection'
  | 'evidence-recall'
  | 'guarded-mutation'
  | 'unknown';

export interface GovernedVoiceWorkflowInput {
  tenantId: string;
  userId: string;
  transcript: string;
  mode: GovernedWorkflowMode;
  conversationId?: string;
  uploadedContextUsed?: boolean;
  memoryUsed?: boolean;
  internetUsed?: boolean;
  sourceProofIds?: string[];
  language?: SupportedLanguageCode;
  preferredLanguage?: SupportedLanguageCode;
  locale?: string;
  semanticRoute?: GovernedWorkflowRoute;
  semanticConfidence?: number;
  /** The plan came from a classifier that reads no syntax (the embedding intent router): it may rescue a regex
   *  give-up, never replace the substantive-subject fallback (see chooseWorkflowRoute). */
  semanticRescueOnly?: boolean;
  /** Server-owned selector result for a fixed read-only browser operation. */
  readOnlyBrowserTool?: boolean;
}

export interface GovernedVoiceWorkflowTruthState {
  sourceMode: 'LOCAL_ONLY' | 'GOVERNED_ONLINE';
  internetUsed: boolean;
  memoryUsed: boolean;
  uploadedContextUsed: boolean;
  sourceProofIds: string[];
  confidence: number;
  known: string[];
  assumed: string[];
  unknown: string[];
  requiredProof: string[];
  limitations: string[];
}

export interface GovernedVoiceWorkflowResponse {
  transcript: string;
  mode: GovernedWorkflowMode;
  intent: string;
  authority: SolomonVoiceAuthority;
  workflowRoute: GovernedWorkflowRoute;
  confirmationRequired: boolean;
  responsePlain: string;
  nextActions: string[];
  truthState: GovernedVoiceWorkflowTruthState;
  languageMetadata: LanguageRuntimeMetadata;
  governance: {
    governanceFlags: string[];
    changeMindClause: string;
  };
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function normalizedSourceProofIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map((entry) => entry.trim())
    : [];
}

/**
 * A question this runtime should ANSWER, rather than route to an engine.
 *
 * ── WHY THIS ROUTE HAD TO EXIST ──────────────────────────────────────────────
 *
 * Every branch below classified a request into an ENGINE — fabrication, codegen,
 * crm, research, decision, project — and anything that matched none of them fell
 * to 'unknown', whose response is "clarify whether this is a decision, CRM
 * action, CodeGen artifact, Fabrication plan, Project update, or research
 * request".
 *
 * So "what is 2 plus 2?" was answered by asking the operator which workflow they
 * meant. Not because I cannot answer it — buildGroundedInformationalResult
 * settles it exactly, with no model and no network — but because the voice path
 * had no branch that leads there. The capability was built and simply never
 * connected to this router.
 *
 * A question is READ-ONLY. It executes nothing, changes nothing, and therefore
 * must not sit behind the confirmation gate that guards the engines.
 */
const FACTUAL_QUESTION =
  /^\s*(?:what|who|when|where|why|how|which|is|are|was|were|does|do|did|can|could|will|would|should)\b/i;
const ARITHMETIC_SHAPE = /\d\s*(?:[+\-*/×÷%]|\b(?:plus|minus|times|divided by|percent of)\b)|\b(?:plus|minus|times|divided by|percent of)\s*\d/i;

function looksLikeQuestion(transcript: string): boolean {
  const t = String(transcript || '').trim();
  if (!t) return false;
  // A question mark, an interrogative opener, or a bare sum. "Calculate 12 times
  // 4" carries no question word and is still plainly something to answer.
  return /\?\s*$/.test(t) || FACTUAL_QUESTION.test(t) || ARITHMETIC_SHAPE.test(t)
    || /\b(?:calculate|compute|work out|tell me|explain|define)\b/i.test(t);
}

// Greetings / acknowledgements / one-word replies — genuine small talk that must NOT be
// treated as a research subject. Anchored to the whole utterance so it never swallows a
// real inquiry that merely starts with "no" ("no-fly zones over Tokyo").
const GREETING_SMALLTALK =
  /^\s*(?:hi|hello|hey|yo|sup|thanks?|thank\s*you|ok(?:ay)?|cool|nice|great|awesome|good|yes|yep|yeah|no|nope|nah|sure|bye|goodbye|good\s*(?:morning|afternoon|evening|night)|how\s*are\s*you|what'?s\s*up|never\s*mind|nevermind|wait|hold\s*on|one\s*(?:sec|second|moment))\b[\s.!?,]*$/i;

// Short ACTION CONFIRMATIONS answering a pending proposal — "go", "run it", "do it", "build it",
// "render it", "make it", "proceed", "confirm". None carries a ≥4-char content word and none is a
// question or greeting, so the always-on noise gate below used to classify them as unintelligible and
// return the "say that again" refusal BEFORE processSolomonVoiceCommand could reach its confirmation
// handlers (e.g. the showcase lane's AFFIRMATIVE) — so an explicitly advertised "say go ahead and I
// will render it" could never execute. Anchored to the WHOLE utterance (so "go find the news" is not a
// bare confirmation) and mirrors the pending-intent / showcase AFFIRMATIVE vocabulary.
const ACTION_CONFIRMATION =
  /^\s*(?:go(?:\s*ahead)?|go\s*for\s*it|run\s*it|do\s*it|build\s*it|render\s*it|make\s*it|ship\s*it|send\s*it|proceed|confirm(?:ed)?|affirmative|please\s*do|sounds?\s*good|let'?s\s*go)\s*[.!?,]*$/i;
// A SUBSTANTIVE declarative subject — a real topic the operator wants answered, phrased as
// a statement rather than a question ("the tallest mountain in Japan and its height", "the
// history of the transistor"). It carries no engine verb and no interrogative opener, so it
// would otherwise fall to the 'unknown' route whose reply is a canned enumeration of
// Solomon's own workflows — the "generic capability report instead of research" symptom.
function looksLikeSubstantiveSubject(transcript: string): boolean {
  const t = String(transcript || '').trim();
  if (!t || GREETING_SMALLTALK.test(t)) return false;
  return t.split(/\s+/).filter(Boolean).length >= 3;
}

// GARBAGE / NON-QUESTION GATE — the mic is always-on, so it will occasionally capture ambient noise that
// STT renders as a repetitive non-utterance ("Buh, Buh, Buh, Buh."). Answering something the operator never
// asked — and worse, spending a live web reach-out on it — is the exact failure this guards. A transcript
// that trips this is short-circuited to a "say that again" prompt on the 'unknown' route, so it never
// reaches classification or grounding. Lexical only: the server receives just the string, no STT confidence.
// The load-bearing signal is TOKEN REPETITION — a genuine question is essentially never one token repeated —
// with looksLikeQuestion / GREETING_SMALLTALK protecting legitimate short inputs ("what is 2 plus 2", "hi").
export function isUnintelligibleTranscript(transcript: string): boolean {
  const words = String(transcript || '').toLowerCase().match(/[a-z0-9']+/g) ?? [];
  if (words.length === 0) return true;                                   // no word content at all
  const distinct = new Set(words);
  // A single distinct token repeated, or a very low distinct/total ratio on a multi-token utterance
  // ("Buh, Buh, Buh, Buh." => 1/4 = 0.25). A real question never has this shape (min ratio ~0.75).
  if (words.length >= 2 && distinct.size / words.length <= 0.34) return true;
  // No plausible content word (nothing >= 4 chars) and not a real question, greeting, or a short action
  // confirmation ("go" / "run it" / "do it") answering a pending proposal — e.g. "uh uh mm".
  if (![...distinct].some((w) => w.length >= 4)
    && !looksLikeQuestion(transcript)
    && !GREETING_SMALLTALK.test(transcript)
    && !ACTION_CONFIRMATION.test(transcript)) return true;
  return false;
}

/** [WP5] Small talk, a remark, a bare confirmation, or noise: never a request a lane could have handled. */
export function isConversationalFiller(transcript: string): boolean {
  const t = String(transcript || '').trim();
  return !t || GREETING_SMALLTALK.test(t) || ACTION_CONFIRMATION.test(t) || isUnintelligibleTranscript(t) || isRemark(t);
}

// ── [WP5] LAPTOP IMPERATIVES ARE TASKS, NOT QUESTIONS ─────────────────────────────────────────────
// The substantive-subject fallback below turned ANY 3+ word utterance into the concrete route
// 'question', and the research keyword rule fired on "today / latest / current / update", so "close
// the current tab", "organize my downloads folder" and "text Sarah that I will be late" were
// researched on the web and answered as prose. An utterance that STARTS with an action verb (after
// politeness: please / can you / could you / I need you to / go ahead and / let's) is a task. It routes
// to 'unknown' — the route the control-surface agent claims, and which the legacy path answers
// honestly as a capability gap — never to an informational lane.
const LAPTOP_ACTION_VERBS = new Set([
  'open', 'launch', 'start', 'quit', 'close', 'exit', 'switch', 'focus', 'hide', 'minimize', 'minimise', 'maximize', 'maximise',
  'resize', 'move', 'drag', 'take', 'capture', 'screenshot', 'record', 'turn', 'set', 'mute', 'unmute', 'lower', 'raise',
  'increase', 'decrease', 'bump', 'dim', 'brighten', 'adjust', 'change', 'toggle', 'enable', 'disable', 'pause', 'play',
  'resume', 'skip', 'shuffle', 'rewind', 'replay', 'create', 'make', 'add', 'type', 'enter', 'click', 'double-click',
  'right-click', 'tap', 'press', 'select', 'highlight', 'scroll', 'zoom', 'go', 'navigate', 'visit', 'bookmark', 'refresh',
  'reload', 'organize', 'organise', 'sort', 'clean', 'clear', 'empty', 'delete', 'remove', 'erase', 'trash', 'archive',
  'rename', 'copy', 'paste', 'cut', 'duplicate', 'save', 'export', 'import', 'download', 'upload', 'print', 'compress', 'zip',
  'unzip', 'extract', 'install', 'uninstall', 'reinstall', 'update', 'upgrade', 'connect', 'disconnect', 'pair', 'unpair',
  'eject', 'mount', 'unmount', 'lock', 'unlock', 'sleep', 'restart', 'reboot', 'shutdown', 'shut', 'log', 'sign', 'text',
  'message', 'email', 'call', 'facetime', 'dial', 'send', 'reply', 'forward', 'share', 'post', 'schedule', 'book', 'remind',
  'uncheck', 'mark', 'fill', 'submit', 'dismiss', 'snooze', 'run', 'execute', 'sync', 'split', 'tile', 'arrange', 'pin',
  'unpin', 'attach', 'insert', 'undo', 'redo', 'stop', 'put', 'flag', 'star', 'unsubscribe', 'block', 'unblock', 'favorite',
]);
// Verbs that also start ordinary information requests ("find the best pizza", "show me photos of
// Paris", "check if the store is open"): a task only when they act on a computer object.
const AMBIGUOUS_ACTION_VERBS = new Set(['find', 'search', 'show', 'look', 'list', 'get', 'pull', 'check', 'bring', 'display', 'view', 'read', 'locate']);
const COMPUTER_OBJECT = /\b(?:my|this|that|these|those|the|a|all(?:\s+(?:my|the))?|every)\s+(?:\w+\s+){0,2}(?:files?|folders?|director(?:y|ies)|desktop|downloads|windows?|tabs?|apps?|applications?|screen|screenshots?|trash|clipboard|dock|menu\s*bar|notifications?|playlist|recordings?|documents?|notes?|reminders?|photos?|pictures?|finder|browser|off)\b|^check\s+off\b/;
// "take me through …", "show me how …", "give me …": informational, whatever the verb.
const INFORMATIONAL_ME = /^(?:take|walk|show|tell|give|teach|help|brief|update|bring|send)\s+me\b(?!\s+(?:out|in)\b)/;
const REMINDER_ME = /^remind\s+me\s+(?:to|in|at|on|tomorrow|tonight|today|next|every|this|that\s+i)\b/;

function stripPoliteness(text: string): { rest: string; polite: boolean } {
  let t = String(text || '').trim().toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/^(?:(?:hey|ok|okay)\s+)?solomon[,.!\s]+/, '');
  let polite = false;
  for (let guard = 0; guard < 6; guard += 1) {
    const m = /^(?:please|kindly|just|now|so|and|also|then|ok|okay)[,\s]+/.exec(t)
      || /^(?:can|could|would|will)\s+you\s+(?:please\s+)?/.exec(t)
      || /^i\s+(?:need|want|would\s+like|'d\s+like)\s+you\s+to\s+/.exec(t)
      || /^go\s+ahead\s+and\s+/.exec(t)
      || /^let'?s\s+/.exec(t);
    if (!m) break;
    if (/^(?:can|could|would|will|i\s)/.test(m[0])) polite = true;
    t = t.slice(m[0].length);
  }
  return { rest: t.trim(), polite };
}

const DOMAIN_NAVIGATION = /^(?:open|go\s+to|visit|navigate\s+to|browse\s+to|load|pull\s+up)\s+(?:the\s+)?(?:(?:web\s*)?site\s+|page\s+)?(?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app|ai|co|edu|gov|us|uk|ca|de|fr|tv|me|info|biz|news|xyz)\b(?:\/\S*)?(?:\s+(?:in|on|with|using)\s+(?:safari|chrome|google\s+chrome|firefox|edge|brave|arc|the\s+browser|my\s+browser|a\s+new\s+tab|a\s+new\s+window))?[.!]?$/;
const PAGE_ZOOM_SCROLL = /^(?:zoom\s+(?:in|out)|scroll\s+(?:up|down|left|right|to\s+the\s+(?:top|bottom)))(?:\s+(?:on|in)\s+(?:the|this|my)\s+(?:page|window|document|tab|screen|browser))?[.!]?$/;
/** [WP5] "go to youtube.com", "open github.com in Chrome", "zoom in on the page". */
export function isBrowserOrWindowImperative(transcript: string): boolean {
  const { rest } = stripPoliteness(transcript);
  if (!rest) return false;
  if (DOMAIN_NAVIGATION.test(rest)) return true;
  return PAGE_ZOOM_SCROLL.test(rest) && /\b(?:page|window|document|tab|screen|browser)\b/.test(rest);
}

/** [WP5] An imperative laptop/device task ("close the current tab", "can you open Safari"). */
export function isLaptopImperative(transcript: string): boolean {
  const raw = String(transcript || '').trim();
  if (!raw || ACTION_CONFIRMATION.test(raw) || GREETING_SMALLTALK.test(raw)) return false;
  const { rest, polite } = stripPoliteness(raw);
  if (!rest) return false;
  // A wh-/aux-question without a polite-imperative prefix is a question, not a task.
  if (!polite && (FACTUAL_QUESTION.test(rest) || /\?\s*$/.test(raw))) return false;
  if (INFORMATIONAL_ME.test(rest)) return false;
  const verb = (/^[a-z][a-z'-]*/.exec(rest)?.[0] ?? '');
  if (verb === 'remind') return REMINDER_ME.test(rest);
  if (LAPTOP_ACTION_VERBS.has(verb)) return true;
  if (AMBIGUOUS_ACTION_VERBS.has(verb)) return COMPUTER_OBJECT.test(rest);
  return false;
}

// A DECLARATIVE ("I want a pizza", "my goal this quarter is …", "we need more customers") is not a
// question either. The ones that ASK for information ("I want to know …", "I'm looking for …") are.
const DECLARATIVE_LEAD = /^(?:(?:i|we|you|he|she|they|it)\s+(?:\w+\s+)?(?:am|are|is|was|were|want|wanted|need|needed|have|had|will|would|should|can|could|think|feel|felt|like|love|hate|wish|hope|plan|got|get|go|went|do|did|don't|didn't|just|really|never|always|also|still|must)\b|(?:i'm|i've|i'd|i'll|we're|we've|we'll|it's|there's|that's|you're|they're)\b|(?:my|our)\s+(?:[\w'-]+\s+){0,4}(?:is|are|was|were|has|have)\b)/;
const INFO_SEEKING_DECLARATIVE = /^(?:i(?:'m|\s+am)\s+(?:looking\s+for|trying\s+to\s+(?:find|figure\s+out|understand|learn|decide))|i\s+(?:want|need|would\s+like|'d\s+like)\s+to\s+(?:know|learn|understand|find\s+out|see|compare)|i(?:'m|\s+am)\s+(?:curious|wondering)|i\s+wonder)\b/;
function looksDeclarative(transcript: string): boolean {
  const { rest } = stripPoliteness(transcript);
  return DECLARATIVE_LEAD.test(rest) && !INFO_SEEKING_DECLARATIVE.test(rest);
}

// ── [WP5] A REMARK ASKS FOR NOTHING ───────────────────────────────────────────────────────────────
// "I just watched a reel about tacos, it was hilarious", "that game last night was wild", "you did great":
// the speaker tells Solomon about an experience, a reaction or an opinion. No clause asks a question or
// gives an instruction, and nothing states a want, a need, an obligation or a goal, so there is nothing for
// any lane to do: it is conversation. The declarative fallback used to send every such statement to
// 'unknown', where it was answered "No lane handled that yet" and filed as a capability gap for a request
// nobody made (live 2026-10-03); with "today" or "yesterday" in it, the research rule searched the web for
// it instead. Recognised by SHAPE, never by topic or phrase:
//   • it opens as a statement: a first-person subject, a pronoun or demonstrative with a linking verb
//     ("it was", "that's", "that game last night was"), "you" with a plain verb (a compliment), an
//     interjection, or a short degree-adverb exclamation ("so funny");
//   • no clause is a question or an instruction;
//   • nothing in it is a request: a want / need / would-like, an obligation or plan (have to, should,
//     going to do), a directive at Solomon (please, remind, you can / you need to), a stated goal / task,
//     or a complaint (a fault report or a correction asks for a fix).
// A declarative that DOES carry one ("I want a pizza", "we need more customers", "my goal this quarter is
// …") is a request in disguise and keeps the 'unknown' route, where an unservable one is a real gap.
const REMARK_LINKING_VERB = String.raw`(?:is|are|was|were|has\s+been|have\s+been|had\s+been|looks?|looked|seems?|seemed|sounds?|sounded|feels?|felt|tastes?|tasted|smells?|smelled|made\s+me|killed\s+me|cracked\s+me\s+up)`;
const REMARK_OPENER = new RegExp([
  String.raw`^(?:i|we|i'm|i've|i'd|i'll|we're|we've|we'd|we'll|my|our|me\s+and\s+[a-z']+)\b`,
  String.raw`^(?:it|that|this|these|those|they|he|she|there|everything|nothing|everyone|everybody|nobody)\s+(?:[a-z]+ly\s+)?(?:${REMARK_LINKING_VERB}|went|got)\b`,
  String.raw`^(?:that|this|these|those)\s+(?:[a-z']+\s+){1,4}?${REMARK_LINKING_VERB}\b`,
  String.raw`^(?:it's|that's|this's|there's|they're|he's|she's|everything's|nothing's)\b`,
  String.raw`^(?:you(?:'re|'ve\s+been|\s+are|\s+were|\s+did|\s+nailed|\s+killed|\s+rock)|ur)\b`,
  String.raw`^(?:wow|whoa|woah|ha(?:ha)+|lol|lmao|omg|oh\s+(?:wow|man|my\s+god|nice)|(?:man|dude)\s*[,!]|damn|dang|ugh|yikes|geez|jeez)`,
].join('|'));
const DEGREE_EXCLAMATION = /^(?:so|too|very|really|pretty|super|kinda|quite)\s+[a-z']+[\s.!]*$/;
const REMARK_REQUEST_MARKER = new RegExp([
  // a want, a need, a wish
  String.raw`\b(?:want|wants|wanna|need|needs|needed\s+to|require|requires|wish|wishing|craving)\b|\b(?:would|'d)\s+(?:like|love)\b`,
  // an obligation
  String.raw`\b(?:have|has|had)\s+to\b|\bgot\s+to\b|\bgotta\b|\bmust\b|\bshould\b|\bshall\b|\bought\s+to\b|\b(?:trying|hoping|meaning)\s+to\b`,
  // a directive at Solomon, or an ask for information
  String.raw`\b(?:please|pls|remind|help|let'?s)\b|\blet\s+(?:me|us)\b|\bmake\s+sure\b|\bdon'?t\s+forget\b|\byou(?:'ll|\s+(?:can|could|should|need|have\s+to|must|will|gotta|got\s+to|better))\b`,
  String.raw`\b(?:wonder|wondering|curious|looking\s+for|figure\s+out|find\s+out|look\s+up)\b`,
  // a goal, plan or task being stated
  String.raw`\b(?:goal|plan|aim|objective|target|priority|task|to-?do|deadline)s?\s+(?:is|are|was|for|this|today|tomorrow|next)\b`,
].join('|'));
// A clause that OPENS with an instruction verb ("…, make me one like it", "…, find me more") is an ask.
const INSTRUCTION_VERBS: ReadonlySet<string> = new Set([
  ...LAPTOP_ACTION_VERBS, ...AMBIGUOUS_ACTION_VERBS,
  'tell', 'give', 'teach', 'explain', 'help', 'build', 'write', 'draft', 'compose', 'render', 'generate', 'produce',
  'design', 'draw', 'animate', 'edit', 'film', 'shoot', 'research', 'investigate', 'compare', 'summarize', 'summarise',
  'translate', 'plan', 'order', 'buy', 'pay', 'fetch', 'grab', 'remember', 'note', 'track', 'keep', 'use', 'try',
  'analyze', 'analyse', 'calculate', 'compute', 'define', 'describe', 'recommend', 'suggest', 'convert', 'sell',
  'fix', 'repair', 'deploy', 'publish', 'hire', 'invite', 'cancel', 'confirm', 'approve', 'reject', 'let', 'watch',
]);
const CLAUSE_QUESTION = /^(?:what|who|whom|whose|why|how|when|where|which)\b|^(?:do|does|did|can|could|would|will|should|shall|is|are|was|were|have|has|had|may|might)\s+(?:you|i|we|it|that|this|there|they|he|she|anyone|someone|anybody|somebody)\b/;
// A plan to DO something ("I'm going to call Bob", "we plan to launch") is a task; "going to Phoenix" is not.
const STATED_PLAN = /\b(?:going\s+to|gonna|about\s+to|plan(?:ning)?\s+to|intend(?:ing)?\s+to)\s+([a-z][a-z'-]*)/;

/** [WP5] A statement that asks for nothing — an experience, a reaction, an opinion. Never a request. */
export function isRemark(transcript: string): boolean {
  const t = String(transcript || '').trim();
  if (!t || /\?/.test(t)) return false;
  const { rest, polite } = stripPoliteness(t);
  if (polite || !rest) return false;
  if (!REMARK_OPENER.test(rest) && !DEGREE_EXCLAMATION.test(t.toLowerCase())) return false;
  if (REMARK_REQUEST_MARKER.test(rest) || INFO_SEEKING_DECLARATIVE.test(rest)) return false;
  if (INSTRUCTION_VERBS.has(STATED_PLAN.exec(rest)?.[1] ?? '')) return false;
  if (isSelfFaultReport(rest) || isCorrectionOrComplaint(rest)) return false;
  const clauses = rest.split(/[,;:.!]+|\s[—–-]{1,2}\s|\b(?:and|but|so|then|because|cause)\b/)
    .map((clause) => clause.trim()).filter(Boolean);
  return clauses.every((clause) => {
    if (CLAUSE_QUESTION.test(clause)) return false;
    const { rest, polite } = stripPoliteness(clause);
    if (polite) return false;
    return !INSTRUCTION_VERBS.has(/^[a-z][a-z'-]*/.exec(rest)?.[0] ?? '');
  });
}

/** [WP5] A reply to a proposal ("yes, go ahead", "confirm amber river", "no, don't") is never a research topic. */
function looksLikeReplyUtterance(transcript: string): boolean {
  const reply = parseReply(transcript);
  if (reply.kind === 'AFFIRM' || reply.kind === 'CHALLENGE') return true;
  return reply.kind === 'NEGATE' && String(transcript || '').trim().split(/\s+/).length <= 6;
}

// ── ANSWER LANE STRATEGY — model-first for stable knowledge, reach-out for volatile ──
// The router (inferWorkflowRoute) decides WHICH engine; this decides, for a read-only
// answer route, WHERE the answer comes from FIRST. It changes no routing: `research`
// already means "reach out for current info", and a `question` carrying a volatile marker
// (price/stock/weather/latest/today/20xx…) must still hit live grounding first. Only a
// non-volatile `question` — a translation, definition, how-to, math, timeless fact — is
// answered from the local model first, with the internet kept as a fallback. A forced
// fresh read ("get the latest" / "forget that") always reaches out. Pure + total.
export type AnswerLane = 'model-first' | 'reach-out';

// A question the internet cannot improve on: a TRANSLATION ("how do you say X in French",
// "translate X to Spanish", "what is X in German") or plain ARITHMETIC. These are self-
// contained — the local model settles them and grounding would only add latency and junk.
// EVERYTHING ELSE — a definition, a how-to, "who is X", "tell me about X" — reaches out so
// the answer is SOURCE-GROUNDED and the evidence boxes fill with inspectable material the
// operator can dig into and build from. This is the doctrine (reach out for truth; local is
// the fast fallback, applied downstream when grounding yields nothing), and it is what the
// operator meant by "use the internet": a bare local-model answer to a real question is the
// regression, not the feature.
const TRANSLATION_LANGUAGES = 'spanish|french|german|italian|portuguese|mandarin|chinese|cantonese|japanese|korean|arabic|hindi|urdu|bengali|punjabi|russian|dutch|polish|greek|hebrew|turkish|vietnamese|thai|tagalog|filipino|swahili|latin|hawaiian|ukrainian|romanian|czech|swedish|norwegian|danish|finnish|hungarian|indonesian|malay|farsi|persian';
const TRANSLATION_SHAPE = new RegExp(
  `\\b(?:how (?:do|would) (?:you|i|we) say|how to say|translate|translation of|word for|say .* in|(?:in|into|to)\\s+(?:${TRANSLATION_LANGUAGES}))\\b`,
  'i',
);
export function isSourceFreeQuestion(query: string): boolean {
  const q = String(query || '');
  return TRANSLATION_SHAPE.test(q) || ARITHMETIC_SHAPE.test(q) || isSuppliedTextTransform(q);
}

// A SUPPLIED-TEXT TRANSFORM — the operator pastes their own text and asks for work ON it
// ("here is a paragraph: '…' — critique it and rewrite it stronger"). As self-contained as a
// translation: everything the answer needs is IN the turn, and the internet can only add junk —
// the paragraph is not a fact to look up. Before this, such a turn routed to web research, the
// search (rightly) found nothing about the operator's private draft, and the turn ended at the
// research-miss disclosure without any model ever seeing the text (4.3 gauntlet, 2026-10-25).
// Narrow by construction: it needs BOTH the supplied-text signal AND a transform verb, so a
// question ABOUT a paragraph ("what is a paragraph?") or a draft REQUEST with nothing supplied
// ("write me a paragraph about…") never lands here.
const SUPPLIED_TEXT_SIGNAL = /\b(?:here\s+is|here's)\s+(?:a|the|my|this)\s+(?:paragraph|text|passage|draft|email|letter|essay|blurb|description|copy|message|note|post|write-?up|statement|bio|summary)\b|["“][^"”]{24,}["”]/i;
const TEXT_TRANSFORM_VERB = /\b(?:rewrite|re-?write|revise|rephrase|critique|improve|proofread|polish|shorten|tighten|edit|summari[sz]e|make\s+(?:it|this|that)\s+(?:stronger|better|clearer|shorter|punchier|more\s+\w+))\b/i;
export function isSuppliedTextTransform(query: string): boolean {
  const q = String(query || '');
  return SUPPLIED_TEXT_SIGNAL.test(q) && TEXT_TRANSFORM_VERB.test(q);
}

// AN ENUMERATED INSTRUCTION — one task told in numbered steps, addressed to the assistant
// ("follow these instructions exactly. First, … Second, … Third, …"). The steps cross-reference
// each other ("the codeword from step one", "after the poem, list every instruction I gave
// you"), so the task only exists whole: decomposing it into independent engine hops destroys
// exactly what it asks for, and web research cannot carry out an instruction at all. It is
// self-contained like a translation — the local model takes it in ONE pass, in this
// conversation, where the cross-references resolve. (4.3 gauntlet, 2026-10-25: such an
// instruction was shredded into a compound plan whose hops ran a CRM offer and an Atlas show.)
const ORDINAL_STEP_MARKER = /\b(?:first|second|third|fourth|fifth|sixth|seventh|eighth)\s*[:,]/gi;
const META_INSTRUCTION = /\b(?:follow|carry\s+out|complete|do)\s+(?:these|the|my|all\s+the)\s+instructions\b|\binstructions\s+exactly\b|\bdo\s+the\s+following\b/i;
export function isEnumeratedInstruction(query: string): boolean {
  const q = String(query || '');
  const markers = (q.match(ORDINAL_STEP_MARKER) ?? []).length
    + (q.match(/\bstep\s+(?:one|two|three|four|five|six|seven|eight|\d+)\b/gi) ?? []).length;
  if (markers >= 3) return true;
  return markers >= 1 && META_INSTRUCTION.test(q);
}

export function planAnswerStrategy(route: string, query: string, forceFresh: boolean): AnswerLane {
  if (forceFresh) return 'reach-out';           // "get the latest"/forget forces a live read
  if (route === 'research') return 'reach-out'; // router already flagged this current/volatile
  // Reach out for anything the internet can ground; the fast local model answers ONLY a
  // self-contained ask (translation/arithmetic, a transform of supplied text, an enumerated
  // instruction — still non-volatile — a volatile marker on even those forces a live read).
  return ((isSourceFreeQuestion(query) || isEnumeratedInstruction(query)) && isCacheable(query).cacheable) ? 'model-first' : 'reach-out';
}

// A branded reconstruction — "rebuild/recreate/clone this". The verbs are their
// own group because \bbuild\b never matches inside "rebuild". "copy/clone/mimic"
// are weak on their own (a notebook page, a warehouse layout), so with no URL
// present they require an UNAMBIGUOUS web-surface noun; a URL makes the intent
// unambiguous on its own.
const RECREATE_VERB = /\b(?:re-?build|re-?create|re-?make|redesign|clone|copy|mimic|replicate|reverse[\s-]?engineer)\b|\bdigital\s+twin\b/i;
// A BARE domain is the site to recreate only with a verb that can't mean anything else: "reverse engineer
// ronininc.org and build me a digital twin of it" went to web research (sbench 2026-10-05), while "copy the
// address from yelp.com" must stay a lookup — so "copy" counts only with a full URL.
const RECREATE_VERB_STRONG = /\b(?:re-?build|re-?create|re-?make|redesign|clone|mimic|replicate|reverse[\s-]?engineer)\b|\bdigital\s+twin\b/i;
const WEB_SURFACE_NOUN = /\b(?:web\s*site|website|web\s*page|webpage|landing\s*page|storefront|home\s*page|homepage|web\s*shop)\b/i;
const HAS_HTTP_URL = /\bhttps?:\/\/[^\s"'<>]+/i;

// A BUILD request — Solomon should produce a first-draft ARTIFACT, not research the
// topic or ask which workflow was meant. The original codegen pattern required the
// surface noun to sit IMMEDIATELY after "build a", so any qualifier between the verb
// and the noun broke it: "build a running NIC dashboard", "create a real-time sales
// dashboard", "make me an internal admin portal" all MISSED CodeGen and fell through
// to the research/answer lane — the "it won't build, it just researches / asks" symptom.
// This accepts a build VERB and a build-surface NOUN co-occurring anywhere in the
// utterance (how people actually phrase it), which is how minimal input becomes a
// first draft instead of a clarifying question.
const BUILD_VERB = /\b(?:build|create|make|generate|scaffold|develop|spin\s+up|stand\s+up|put\s+together|throw\s+together|whip\s+up)\b/i;
const BUILD_SURFACE_NOUN = /\b(?:web\s*site|website|web\s*app|web\s*application|webapp|app|application|dashboard|admin(?:\s+panel)?|portal|console|cli|command[- ]line(?:\s+tool)?|tool|landing\s*page|status\s*page|page|storefront|online\s*store|store|shop|e-?commerce(?:\s+(?:site|store))?|home\s*page|homepage|micro-?service|api|widget|tracker|monitor|scoreboard|control\s+panel|interface|front\s*end|web\s*shop|site)\b/i;

// Strictly ADDITIVE over the original explicit codegen vocabulary: the original clause
// is tried first (so nothing that routed to CodeGen before can regress), and only then
// the tolerant verb+noun co-occurrence. Runs at the CodeGen position (after fabrication
// and connector), so earlier lanes still win their own nouns.
// A question ASKING FOR A CHOICE is a decision, whatever nouns it mentions. The engine lanes below
// key on nouns — "cloudflare" → codegen, "menu"/"stripe" → connector — so "Should I host client
// sites on Cloudflare Workers or Pages?" was offered a build ("say go ahead and I will build it")
// instead of an answer (measured 2026-09-23). Shape-based, not noun-based: it needs a choice
// question form, and an imperative ("deploy the site to cloudflare") never has one.
const CHOICE_QUESTION_LEAD = /^\s*(?:should|shall)\s+(?:i|we)\b|^\s*(?:is|would)\s+it\s+(?:be\s+)?(?:better|worth\s+it|smarter|wiser)\b|^\s*which\s+(?:\w+\s+)?(?:is|are|should|would|one)\b|^\s*what(?:'s|\s+is|\s+are)\s+(?:better|best|the\s+better|the\s+best\s+choice)\b|^\s*do\s+you\s+recommend\b/i;
const CHOICE_ALTERNATIVE = /\b(?:or|vs\.?|versus|instead\s+of|rather\s+than|over)\b|\bbetter\b|\bworth\b/i;
export function isChoiceQuestion(text: string): boolean {
  const t = String(text || '');
  if (!CHOICE_QUESTION_LEAD.test(t)) return false;
  // "Which customers are new?" is a read of the operator's own records, not a choice.
  if (isCrmReadRequest(t)) return false;
  // "Should I ..." alone is often a request in disguise ("should I build the site now?" = "build it?").
  // A named alternative or a comparison word makes it a real choice.
  return CHOICE_ALTERNATIVE.test(t) || /^\s*(?:which|what(?:'s|\s+is|\s+are)|do\s+you\s+recommend)\b/i.test(t);
}

// A plan request can follow a description of the job ("set up bots for the CRM.
// What's the plan?"). Match the question/ask at a clause boundary, and exclude
// quoted content such as a slogan or a function's return value.
const REVENUE_NEXT_MOVE = /\b(?:what|how)\s+should\s+(?:i|we)\s+(?:do\s+)?(?:next\s+)?(?:to\s+)?(?:make|earn|bring\s+in|grow|increase|boost)\s+(?:more\s+|some\s+)?(?:money|revenue|sales|cash|income)\b/i;
export function isPlanningQuestion(text: string): boolean {
  return isPlanningAsk(text) && !detectUnwiredMutation(unquotedRequest(text));
}

// The surface noun must be WHAT IS BUILT — the build verb's object ("make me a dashboard", "build the
// landing page", "whip up a quick admin panel") — or a pronoun the verb takes back to it ("I need a
// landing page, build it"). A verb and a noun merely co-occurring is not a build: "use my CRM as your
// tool and make me money" said "make" and "tool" and is a CRM command, not a request for a tool.
// "make me money / cash / sales / leads" is the revenue idiom, never a build — even when a store or
// dashboard is named later ("make me money with my store"). The object may sit a few words after the
// verb ("build a photo gallery for my website") but never across a clause ("…tool AND make me…").
const BUILD_VERB_OBJECT = new RegExp(
  `${BUILD_VERB.source}\\s+(?!(?:(?:me|us|him|her|them)\\s+)?(?:some\\s+|more\\s+|a\\s+)?(?:money|cash|bank|revenue|profit|sales|deals|leads|income|killing)\\b)`
  + `(?:(?:me|us|him|her|them)\\s+)?(?:(?:a|an|the|my|our|your|this|that|some|new|another|one)\\s+)?(?:(?!(?:and|then|but|so)\\b)[a-z0-9'-]+\\s+){0,5}?${BUILD_SURFACE_NOUN.source}`,
  'i',
);
const BUILD_VERB_PRONOUN = new RegExp(`${BUILD_VERB.source}\\s+(?:it|one|that|this|them)\\b`, 'i');

// "code", "cloudflare" and "repository" are builds only as the OBJECT of an action — "deploy the site to
// cloudflare", "set up cloudflare for the barquita site", "write the code for…". Bare mentions sent questions
// to CodeGen: "what's the latest on Cloudflare Workers pricing" (sbench 2026-10-05), "what's the zip code for
// Lupitas", "give me the promo code", "is the ronininc repository private" — each answered with a build offer.
const BUILD_ACTION_ON_DEV_NOUN = /\b(?:deploy|redeploy|set\s*up|setup|host|publish|push|ship|launch|configure|connect|migrate|move|put|upload|write|rewrite|fix|debug|refactor|review|clone|fork|create|init(?:iali[sz]e)?|commit)\b(?:\s+[a-z0-9'.&-]+){0,6}?\s+(?:code|cloudflare|repo(?:sitory)?)\b/;

// "How do I migrate a site from Cloudflare Pages to Workers" asks for the WAY to do it: an answer, not a build
// (live 2026-10-07, Sol Ghost offered it as a build). The elicitation lane's rule ("how do I build a website?" is a
// question), narrowed to instruction questions so a polite command ("can you build me a site") still builds, and
// one that asks Solomon to do the work ("… for me", "how do I get you to build …") stays a command.
const HOW_TO_ASK = /^(?:(?:hey\s+|ok(?:ay)?\s+)?(?:solomon|ghost)[,\s]+)?(?:so\s+|and\s+|um\s+)?(?:how\s+(?:do|can|could|should|would)\s+(?:i|we|one|you)\s+|how\s+to\s+|what(?:'s|\s+is)\s+the\s+(?:best\s+|right\s+|easiest\s+|fastest\s+)?way\s+to\s+)/i;
const ASKS_SOLOMON_TO_DO_IT = /\b(?:for\s+(?:me|us)|get\s+you\s+to|have\s+you|can\s+you\s+do|do\s+(?:it|that|this)\s+for)\b/i;
export function isHowToQuestion(text: string): boolean {
  const t = String(text ?? '').trim();
  return HOW_TO_ASK.test(t) && !ASKS_SOLOMON_TO_DO_IT.test(t);
}

function looksLikeBuildRequest(lower: string): boolean {
  if (/\b(codegen|generate\s+(a\s+)?(site|app|cli|tool|project)|build\s+(a\s+)?(website|app|dashboard|cli))\b/.test(lower)) return true;
  if (BUILD_ACTION_ON_DEV_NOUN.test(lower)) return true;
  if (BUILD_VERB_OBJECT.test(lower)) return true;
  return BUILD_VERB_PRONOUN.test(lower) && BUILD_SURFACE_NOUN.test(lower);
}

// A buildable SUBJECT is present — a surface noun like "dashboard", "landing page", "CLI".
// CodeGen uses this to draft a first pass from minimal input instead of interrogating the
// operator for a spec: "build a dashboard" carries enough subject for a defaulted draft.
export function hasBuildSurfaceNoun(text: string): boolean {
  return BUILD_SURFACE_NOUN.test(String(text || ''));
}

// The regex router (inferWorkflowRoute) is a pattern-matcher; the semantic planner UNDERSTANDS.
// This is the precedence between them: a confident plan wins, and — the point of this helper —
// a MODERATELY confident plan also wins when the regex GAVE UP (fell to 'unknown'/'conversation'),
// so "understanding" beats "no pattern matched". Below the moderate bar, or when the caller passed
// a route with no confidence (an explicit override), the passed route/regex stands. Pure + total.
const ROUTE_GIVE_UP: ReadonlySet<GovernedWorkflowRoute> = new Set<GovernedWorkflowRoute>(['unknown', 'conversation']);
const SEMANTIC_RESCUE_CONFIDENCE = 0.35; // a moderate plan rescues ONLY a regex give-up (never overrides a concrete route)
// [WP5] A CONFIDENT plan may take the substantive-subject fallback ('question' for a noun-phrase topic
// that matched no lane) — the one concrete route the regex router reaches by default rather than by
// recognition. Never an interrogative (a question stays a question), never a precise lane.
const SEMANTIC_OVERRIDE_CONFIDENCE = 0.8;
const INFORMATIONAL_ROUTES: ReadonlySet<GovernedWorkflowRoute> = new Set<GovernedWorkflowRoute>(['question', 'research']);
export function chooseWorkflowRoute(
  regexRoute: GovernedWorkflowRoute,
  semanticRoute?: GovernedWorkflowRoute,
  semanticConfidence?: number,
  context: { transcript?: string; regexReason?: WorkflowRouteReason; rescueOnly?: boolean } = {},
): GovernedWorkflowRoute {
  // A CRM CUE IS AUTHORITATIVE OVER THE WEB. A turn that parses as any CRM read/command must never be
  // answered by research — there is a prior CRM→web leak on record (a CRM-pulse ask went to a 0%-confident
  // web search, 2026-10-16 phone). The recogniser fix makes the regex route concrete 'crm' for these, but
  // this is the belt-and-suspenders: whatever either router proposes, a CRM-cue turn cannot resolve to
  // research. (A WRITE verb already vetoes the CRM read in parseCrmCommand, so this fires only on reads.)
  if (context.transcript && isCrmCommand(context.transcript)) {
    if (regexRoute === 'research' || semanticRoute === 'research') return 'crm';
  }
  if (!semanticRoute) return regexRoute;
  const reason = context.regexReason;
  // [WP5] An unwired mutation, a reply to a proposal and a remark are never re-routed by a classifier:
  // a remark asks for nothing, so no engine can be "understood" into it.
  if (reason === 'unwired-mutation' || reason === 'reply' || reason === 'remark') return regexRoute;
  // A rescue-only plan (the embedding router: a bag of tokens, no syntax) never takes this override: it scores
  // "the promo video was too long" as the showcase lane (p 0.99) and "the flyer came out great" as create, so a
  // remark about a piece of work would launch that work. It still rescues a regex give-up below.
  if (reason === 'substantive-fallback' && regexRoute === 'question' && context.rescueOnly !== true
    && !ROUTE_GIVE_UP.has(semanticRoute) && !INFORMATIONAL_ROUTES.has(semanticRoute)
    && typeof semanticConfidence === 'number' && semanticConfidence >= SEMANTIC_OVERRIDE_CONFIDENCE
    && !looksLikeQuestion(context.transcript ?? '')) {
    return semanticRoute;
  }
  // The deterministic regex router is AUTHORITATIVE for any CONCRETE route. The local semantic
  // planner is a small, fast, fallible 0.6b classifier — trusting it to OVERRIDE a concrete
  // regex decision sent clear questions to the wrong engine ("best game controller" → crm,
  // "tell me about Oregon" → conversation). So the planner may ONLY rescue a regex GIVE-UP
  // ('conversation'/'unknown') by supplying a concrete, confident-enough route. It can never
  // replace or downgrade a concrete regex route. (When a genuinely strong planner is available —
  // e.g. NIM — a future revision can let it override; the 0.6b local one has not earned that.)
  if (!ROUTE_GIVE_UP.has(regexRoute)) return regexRoute;      // concrete regex route stands
  if (ROUTE_GIVE_UP.has(semanticRoute)) return regexRoute;    // both gave up → keep regex
  // [WP5] An imperative or a declarative is a task: never "rescued" into an informational lane.
  if ((reason === 'imperative' || reason === 'declarative') && INFORMATIONAL_ROUTES.has(semanticRoute)) return regexRoute;
  if (semanticConfidence === undefined) return semanticRoute; // explicit rescue with no score
  if (semanticConfidence >= SEMANTIC_RESCUE_CONFIDENCE) return semanticRoute; // rescue the give-up
  return regexRoute;
}

// SELF-INSPECTION — the operator troubleshooting Solomon's OWN build/release state:
// "why is native internet unproven", "what's blocking the release", "read the gap report",
// "why did the proof fail", "what's the release posture". Deliberately narrow: it fires only on a
// system-state token (gap report / release gate|posture|hold|readiness) OR the combination of a
// question opener + a trouble word + a Solomon/system noun. So it never steals a build command
// ("build a status page"), a business question ("why is my order failing"), or a research topic.
const SELF_INSPECTION_ASK = /\b(?:what'?s|what\s+is|why\s+(?:is|are|did|does|isn'?t|aren'?t)|which|how\s+many|status\s+of)\b/i;
const SELF_INSPECTION_TROUBLE = /\b(?:blocking|blocked|fails?|failing|failed|failure|broken|unproven|not\s+(?:proven|passing|working)|holding\s+up|left\s+to\s+(?:do|prove)|stuck)\b/i;
const SELF_INSPECTION_SYS_NOUN = /\b(?:release|gate|proofs?|gaps?|build|deploy(?:ment)?|packaging|signing|flagship|readiness|posture|native\s+internet|the\s+app|solomon'?s?)\b/i;

// A MEDIA PRODUCTION COMMAND names a SUBJECT; it does not ask Solomon about itself. "Make a 30-second
// commercial for Solomon, our governed engine — use only what's on <site>" carries a self-name, a capability
// noun ("engine") and a "what" ("what's on"), which is all the self-assessment detector keys on — so a
// request to MAKE an ad whose subject is Solomon was answered with a connector on/off list. An utterance
// that OPENS with a production verb (optionally after the wake word / "please" / "can you") and names a
// media artifact is a create command, whatever it is about; the self detectors stand down for it.
// Anchored to the opening verb on purpose: "what kind of videos can you make?" is still a self-question.
const PRODUCTION_COMMAND_LEAD = /^\s*(?:(?:hey|ok(?:ay)?)[,\s]+)?(?:solomon[,\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|i\s+(?:want|need|would\s+like)\s+you\s+to\s+|let'?s\s+)?(?:make|create|produce|render|generate|build|film|shoot|cut|animate|design|storyboard)\b/i;
const PRODUCTION_ARTIFACT = /\b(?:commercials?|advert(?:isement)?s?|ads?|promos?|promotional|reels?|teasers?|trailers?|sizzle|(?:tv|radio|ad)\s+spots?|videos?|clips?|films?|movies?|animations?|montages?|posters?|flyers?|banners?|logos?|images?|pictures?|illustrations?|artwork|storyboards?)\b/i;
export function isMediaProductionCommand(transcript: string): boolean {
  const s = String(transcript || '');
  return PRODUCTION_COMMAND_LEAD.test(s) && PRODUCTION_ARTIFACT.test(s);
}

// "give a breakdown of your most recent failures", "summarize your last errors", "your recent misroutes" — a
// report-out of Solomon's OWN failures. "your" is the self-reference (the wake word is the operator's own, so no
// name is keyed on). Live 2026-10-06 this was researched on the web ("recent" tripped the research keywords).
const SELF_FAILURE_REPORT = /\b(?:breakdown|rundown|summary|recap|list|report|overview|log)\s+of\s+(?:all\s+)?(?:your|ur)\s+(?:own\s+)?(?:(?:most\s+)?(?:recent|latest|last)\s+)?(?:failures?|errors?|faults?|mistakes?|misroutes?|bugs?|crash(?:es)?)\b|\b(?:summari[sz]e|list|recap|report|explain)\s+(?:all\s+)?(?:your|ur)\s+(?:own\s+)?(?:(?:most\s+)?(?:recent|latest|last)\s+)?(?:failures?|errors?|faults?|mistakes?|misroutes?|crash(?:es)?)\b|\b(?:your|ur)\s+(?:own\s+)?(?:most\s+)?(?:recent|latest|last)\s+(?:failures?|errors?|faults?|mistakes?|misroutes?|crash(?:es)?)\b/i;
export function isSelfInspectionRequest(transcript: string): boolean {
  const s = String(transcript || '').toLowerCase();
  if (!s) return false;
  // "make a video about why the release gate is failing" is a production, not a status read.
  if (isMediaProductionCommand(s)) return false;
  if (SELF_FAILURE_REPORT.test(s)) return true;
  if (/\bgap\s*reports?\b/.test(s)) return true;
  if (/\brelease\s*(?:gate|posture|hold|readiness)\b/.test(s)) return true;
  return SELF_INSPECTION_ASK.test(s) && SELF_INSPECTION_TROUBLE.test(s) && SELF_INSPECTION_SYS_NOUN.test(s);
}

// CAPABILITY SEARCH — the operator asking about the components Solomon KNOWS it lacks: "what are you
// missing", "what components do you lack", "find an open-source component for local OCR". Answered on the
// 'introspection' route from the curated gap specs and the saved, sha-verified GitHub search snapshots
// (capability-search-lane.ts): never researched on the web, and the voice turn never waits on a live search.
// Narrow by construction, so no existing lane moves:
//   • MISSING: "you" is the one lacking ("what are you missing", "what capabilities do you lack", "your
//     capability gaps"). "What am I missing", "what are you missing from the brief" and Kingmaker readiness
//     ("what's still missing before you can be cloned") are not it.
//   • FIND: a discovery verb, then a building-block noun — component / capability / building block, or a
//     library / package / module qualified as open-source or as one Solomon lacks. "Find open source tools",
//     "find a Node.js library", "search github for projects" stay tool discovery (research).
//   • Never a build / install / activate command, never the operator's own project ("for my site"), never a
//     UI or hardware component, never "find out about the capabilities of …".
// The wake word is the operator's own, so nothing here keys on a name: only on the intent wording.
export interface CapabilitySearchAsk {
  kind: 'missing' | 'find';
  /** What the operator wants a component FOR, in their own words; empty when unnamed. Never a search query. */
  subject: string;
}
const CS_EXCLUDE = /\b(?:kingmaker|matur\w*|readiness|clon(?:e|ed|ing)|install|uninstall|reinstall|activate|enable|deploy|switch\s+on|turn\s+on)\b/;
const CS_OPERATOR_PROJECT = /\b(?:for|in|on|into|to)\s+(?:my|our|his|her|their|a\s+client'?s?|the\s+client'?s?)\b|\b(?:codebase|source\s+code|this\s+repo|in\s+the\s+code)\b/;
const CS_OTHER_DOMAIN = /\b(?:ui|ux|react|vue|svelte|angular|front[\s-]?end|css|tailwind|figma|web\s*site|site|landing\s+page|page|pcb|resistors?|capacitors?|sensors?|motors?|bolts?|screws?|enclosures?|brackets?|drones?|hardware|electronics?|electronic|suppliers?|vendors?)\b|\bcapabilit(?:y|ies)\s+of\b/;
const CS_MISSING_ASK: readonly RegExp[] = [
  /\bwhat(?:\s+else)?\s+(?:are|r)\s+(?:you|u)\s+(?:still\s+|currently\s+)?(?:missing|lacking)\b/,
  /\bwhat(?:\s+else)?\s+do\s+(?:you|u)\s+(?:still\s+|currently\s+)?lack\b/,
  /\bwhat\s+(?:capabilit(?:y|ies)|components?|abilities|building\s+blocks?)\s+(?:are|do)\s+(?:you|u)\s+(?:still\s+|currently\s+)?(?:missing|lacking|lack|need|not\s+have|don'?t\s+have)\b/,
  /\bwhat\s+(?:tools?|features?|parts?|pieces?)\s+(?:are|do)\s+(?:you|u)\s+(?:still\s+|currently\s+)?(?:missing|lacking|lack)\b/,
];
/** The thing lacking is something else's ("missing from the brief", "missing on the deal", "need to send"). */
const CS_MISSING_ELSEWHERE = /\b(?:missing|lacking|lack|need)\s+(?:from|in|on|about|with|to\s+\w+)\b/;
const CS_GAP_ASK: readonly RegExp[] = [
  /\byour\s+(?:own\s+)?(?:capability|component)\s+gaps?\b/,
  /\b(?:what|which|list|show|read|tell\s+me)\b[^.?!]{0,30}\bcapability\s+gaps?\b/,
  /\bwhat(?:'s|\s+is)\s+missing\s+(?:from|in)\s+(?:your|you)\b/,
];
/** "Run a capability search for diarization" names the program itself. */
const CS_PROGRAM = /\bcapability\s+search(?:es)?\b(?:\s+(?:for|on|about)\s+([^.?!;]+))?/;
/** Release / proof state stays self-inspection ("what capability gaps are blocking the release"). */
const CS_RELEASE_STATE = /\b(?:release|gate|proofs?|packaging|signing|flagship|posture)\b/;
const CS_FIND_VERB = /\b(?:find(?!\s+out\b)|search(?:\s+github)?(?:\s+for)?|look\s+for|hunt\s+(?:for|down)|scout(?:\s+(?:for|out))?|locate|dig\s+up|is\s+there|are\s+there)\b/;
const CS_BUILD_LEAD = /\b(?:write|create|generate|build|code|implement|make|design|draw|render|add)\b/;
const CS_STRONG_NOUN = /\b(?:components?|capabilit(?:y|ies)|building\s+blocks?)\b/;
const CS_SOFT_NOUN = /\b(?:librar(?:y|ies)|packages?|modules?|implementations?)\b/;
const CS_OPEN = /\b(?:open[\s-]?source|oss|foss|github)\b/;
const CS_SELF_LACK = /\bfor\s+(?:you|yourself)\b|\byou(?:'re|\s+are)\s+missing\b|\byou\s+(?:don'?t|do\s+not)\s+have\b|\byou\s+lack\b|\b(?:your|that|this|the)\s+(?:capability\s+)?gap\b/;
const CS_SUBJECT_TAIL = /^\s*(?:(?:that\s+)?you(?:'re|\s+are)\s+missing\s+|you\s+(?:lack|need)\s+)?(?:that\s+(?:can|could|does|do|will|would|handles?)|which\s+(?:can|does|handles?)|so\s+(?:you|i)\s+can|for|to|that|which|with|handling|doing)\s+(.+)$/;
const CS_HEAD_FILLER = /\b(?:a|an|the|some|any|good|best|free|new|another|one|open[\s-]?source|oss|foss|github|missing|your|me|us|you|on|from)\b/gi;

function cleanCapabilitySubject(raw: string): string {
  return raw
    .replace(/\b(?:on|from)\s+github\b/gi, ' ')
    .replace(/\bfor\s+(?:you|yourself|me|us)\b/gi, ' ')
    .replace(/\b(?:please|thanks?|thank\s+you)\b/gi, ' ')
    .replace(/[?.!,;:"]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** The capability-search ask in a transcript, or null. Pure; deterministic; no model involved. */
export function parseCapabilitySearchAsk(transcript: string): CapabilitySearchAsk | null {
  const original = String(transcript || '').replace(/[‘’]/g, "'");
  const s = original.toLowerCase();
  if (!s.trim() || s.length > 400) return null;
  if (CS_EXCLUDE.test(s) || CS_OPERATOR_PROJECT.test(s) || CS_OTHER_DOMAIN.test(s)) return null;
  // Release/build state ("what capability gaps are blocking the release") stays self-inspection.
  if (isSelfInspectionRequest(s) || CS_RELEASE_STATE.test(s)) return null;
  if (CS_GAP_ASK.some((re) => re.test(s))) return { kind: 'missing', subject: '' };
  const program = CS_PROGRAM.exec(s);
  if (program) {
    const start = program[1] ? program.index + program[0].length - program[1].length : -1;
    const subject = start >= 0 ? cleanCapabilitySubject((original.length === s.length ? original : s).slice(start, start + program[1]!.length)) : '';
    return { kind: 'find', subject };
  }
  if (CS_MISSING_ASK.some((re) => re.test(s)) && !CS_MISSING_ELSEWHERE.test(s)) return { kind: 'missing', subject: '' };
  const verb = CS_FIND_VERB.exec(s);
  if (!verb) return null;
  if (CS_BUILD_LEAD.test(s.slice(0, verb.index))) return null;
  // The object of the verb, inside the same clause and within a few words of it.
  const afterVerb = verb.index + verb[0].length;
  const clauseEnd = (() => { const m = /[.?!;]/.exec(s.slice(afterVerb)); return m ? afterVerb + m.index : s.length; })();
  const clause = s.slice(afterVerb, clauseEnd);
  const strong = CS_STRONG_NOUN.exec(clause);
  const soft = CS_SOFT_NOUN.exec(clause);
  const noun = strong && (!soft || strong.index <= soft.index) ? strong : soft && (CS_OPEN.test(s) || CS_SELF_LACK.test(s)) ? soft : strong;
  if (!noun) return null;
  if (clause.slice(0, noun.index).trim().split(/\s+/).filter(Boolean).length > 8) return null;
  // Subject: "… component FOR <subject>", else the words in front of the noun ("an OCR component").
  const sameLength = original.length === s.length;
  const src = (from: number, to: number) => (sameLength ? original : s).slice(from, to);
  const nounEnd = afterVerb + noun.index + noun[0].length;
  const tail = CS_SUBJECT_TAIL.exec(s.slice(nounEnd, clauseEnd));
  let subject = '';
  if (tail) subject = cleanCapabilitySubject(src(clauseEnd - tail[1].length, clauseEnd));
  if (!subject) subject = cleanCapabilitySubject(src(afterVerb, afterVerb + noun.index).replace(CS_HEAD_FILLER, ' '));
  return { kind: 'find', subject };
}

export function isCapabilitySearchRequest(transcript: string): boolean {
  return parseCapabilitySearchAsk(transcript) !== null;
}

// SELF-ASSESSMENT — the operator asking Solomon about its OWN capabilities or what is WRONG with it
// right now: "list your tools", "what capabilities do you have", "what can you do", "what's broken",
// "what needs attention", "what isn't working". Answered from the live cross-layer self-assessment
// (self-assessment-engine.ts), NOT researched on the web and NOT sent to an engine. Sibling to
// isSelfInspectionRequest so both share the 'introspection' route. Narrow by construction: it needs
// either a self-capability listing phrase (a list/what verb + a capability noun, possessive/2nd-person
// to keep it about Solomon) or a "what is broken/wrong/degraded/failing" self-state phrase.
const SELF_CAP_NOUN = /\b(?:tools?|capabilit(?:y|ies)|skills?|engines?|connectors?|features?|abilities|functions?)\b/i;
const SELF_CAP_OPENER = /\b(?:list|show|tell\s+me|what(?:\s+(?:are|is))?|which)\b/i;
const SELF_POSSESSIVE = /\b(?:your|you're|ur|solomon'?s?)\b/i;
// "capabilities do you have", "features do you offer/support" — the second, non-possessive phrasing.
const SELF_HAVE_YOU = /\b(?:do\s+you\s+(?:have|offer|support)|you\s+have)\b/i;
// Anchored to a STANDALONE ask (end-of-utterance, only a generic surface tail allowed), so a task-specific
// "what can you do to fix this OAuth error" / "what can you do about the Acme launch" is NOT a self-capability
// question — it reaches the ordinary question lane instead of the introspection/overview path.
const SELF_CAN_DO = /\bwhat\s+(?:can|could)\s+you\s+do\b(?:\s+(?:on\s+(?:my|the)\s+(?:iphone|phone|mac|computer|machine|laptop)|here|today|now|exactly|right\s+now|at\s+all|then))?\s*[?.!]*\s*$/i;
// "what can you help me with", "what are you capable of", "what do you do", "what kind of things can you do" —
// plain "what are you for" phrasings. About Solomon (the "you" is Solomon's own wake word), so they share the
// introspection route with SELF_CAN_DO and are answered by the plain capability overview, not the posture audit.
// Anchored to the END of the utterance (with only a generic surface tail allowed) so these are STANDALONE
// capability asks, not the opening of a specific task — "what can you help me WITH the Acme launch" and "how
// can you help me UNDERSTAND this OAuth error" must reach the ordinary question lane, not the overview.
const CAP_TAIL = String.raw`(?:\s+(?:on\s+(?:my|the)\s+(?:iphone|phone|mac|computer|machine|laptop)|here|today|now|exactly|right\s+now|at\s+all|then))?\s*[?.!]*\s*$`;
const SELF_CAN_HELP = new RegExp(
  String.raw`\bwhat\s+can\s+you\s+help\s+(?:me\s+)?with\b${CAP_TAIL}`
  + String.raw`|\bwhat\s+(?:are\s+you|can\s+you)\s+(?:capable\s+of|able\s+to\s+do)\b${CAP_TAIL}`
  + String.raw`|\bwhat\s+do\s+you\s+do\b${CAP_TAIL}`
  + String.raw`|\bhow\s+can\s+you\s+help\b(?:\s+me)?${CAP_TAIL}`
  + String.raw`|\bwhat\s+kind(?:s)?\s+of\s+(?:things|tasks|stuff|work)\s+can\s+you\s+(?:do|help\s+with)\b${CAP_TAIL}`,
  'i',
);
const SELF_STATE_TROUBLE = /\bwhat(?:'?s|\s+is)?\s+(?:broken|wrong|degraded|failing|not\s+working|going\s+wrong|needs?\s+attention|weak(?:nesses)?)\b/i;
// "what connectors are on?", "which engines are running?" — connectors and engines are Solomon's own
// parts, so asking which are on/off is a self-state read even without "your" (it fell to the web lane).
// "are you healthy?" — Solomon's own health, read from the live self-assessment.
const SELF_PART_STATE = /\b(?:what|which)\s+(?:of\s+(?:the|your)\s+)?(?:connectors?|engines?)\s+(?:are|is)\s+(?:(?:turned|switched)\s+)?(?:on|off|enabled|disabled|connected|disconnected|live|active|running|down|working|wired(?:\s+up)?)\b/i;
const SELF_HEALTH = /\b(?:are\s+you|is\s+solomon)\s+(?:healthy|in\s+good\s+health)\b|\bhow\s+healthy\s+(?:are\s+you|is\s+solomon)\b/i;
// "can you give me your system statuses?", "status of all your engines", "your subsystem health" — the live
// self-assessment, not a web question (live 2026-10-06 it fell to the question lane).
const SELF_SYSTEMS_STATUS = /\b(?:your|ur)\s+(?:own\s+)?(?:various\s+)?(?:system|systems|subsystems?|engines?|nodes?|node\s+engines?|services?)\s*(?:'s\s+)?(?:status(?:es)?|health|state)\b|\bstatus(?:es)?\s+of\s+(?:all\s+)?(?:your|ur)\s+(?:own\s+)?(?:various\s+)?(?:systems?|subsystems?|engines?|nodes?|node\s+engines?|services?)\b/i;
// A self-capability listing needs a capability NOUN plus EITHER a possessive self-reference
// ("your tools", "solomon's engines") OR a "do you have" phrasing — so "what are the best
// marketing tools" and "what tools do you recommend" (recommendation questions) are NOT stolen.
// A task CONTINUATION after the capability noun means a specific request, not a standalone overview ask —
// "what tools do you have TO FIX this OAuth error", "which of your tools CAN INSPECT this log", "what are
// your capabilities FOR THE Acme launch". Those must reach the ordinary task lane, not the capability list.
const CAP_TASK_TAIL = new RegExp(
  SELF_CAP_NOUN.source
  + String.raw`[\s\S]*?\b(?:to\s+(?:help|fix|do|handle|solve|debug|inspect|analyze|analyse|read|check|build|make|write|create|understand|sort|clean|review|prep|draft|send|close|plan|run|get|find)\b`
  + String.raw`|for\s+(?!(?:me|us|you|now|today|anything|everything|all)\b)\w`
  + String.raw`|that\s+(?:can|could|will|would|handles?)\b|which\s+(?:can|could|will|would|handles?)\b`
  + String.raw`|can\s+(?:inspect|fix|handle|analyze|analyse|read|check|debug|help|do|parse|review|process|summari[sz]e|build|make|write|find|get|sort|clean)\w*`
  + String.raw`|so\s+(?:i|we)\s+can\b)`,
  'i',
);
function isSelfCapabilityAsk(s: string): boolean {
  if (!SELF_CAP_NOUN.test(s)) return false;
  if (CAP_TASK_TAIL.test(s)) return false; // a named task follows the capability noun → not a standalone ask
  if (SELF_CAP_OPENER.test(s) && SELF_POSSESSIVE.test(s)) return true;
  if (/\b(?:what|which|list)\b/i.test(s) && SELF_HAVE_YOU.test(s)) return true;
  return false;
}
export function isSelfAssessmentRequest(transcript: string): boolean {
  const s = String(transcript || '').toLowerCase();
  if (!s) return false;
  // A create command whose subject happens to be Solomon is a create command (see isMediaProductionCommand).
  if (isMediaProductionCommand(s)) return false;
  // SELF_STATE_TROUBLE ("what's broken", "what's failing") is gated on an explicit self/system
  // reference — a possessive self-mention OR a Solomon/runtime noun — mirroring isSelfInspectionRequest.
  // Without the gate, "what's broken with the customer's order" (a business question) was stolen into
  // introspection; the gate keeps it about Solomon's OWN state ("what's broken with your build/release").
  const selfStateTrouble =
    SELF_STATE_TROUBLE.test(s) && (SELF_POSSESSIVE.test(s) || SELF_INSPECTION_SYS_NOUN.test(s));
  return isSelfCapabilityAsk(s) || SELF_CAN_DO.test(s) || SELF_CAN_HELP.test(s) || selfStateTrouble || SELF_PART_STATE.test(s) || SELF_HEALTH.test(s)
    || SELF_CANNOT_DO.test(s) || SELF_LIMITS.test(s) || isSelfStatusAsk(s) || SELF_SYSTEMS_STATUS.test(s);
}
// "what can't you do", "what are you unable to do", "your limitations" — Solomon's own limits, read from the
// same self-assessment (it fell to the web lane and grounded on articles about other assistants).
const SELF_CANNOT_DO = /\bwhat\s+(?:can'?t\s+you|cannot\s+you|can\s+you\s+not|are\s+you\s+(?:not\s+able|unable)\s+to|(?:do\s+you\s+not|don'?t\s+you)\s+know\s+how\s+to)\s+do\b/i;
const SELF_LIMITS = /\b(?:your|ur)\s+(?:own\s+|current\s+|biggest\s+|main\s+)?(?:limitations?|limits|weak\s*spots?|blind\s*spots?|shortcomings)\b/i;
// "what's your status", "how's your health", "give me your system status". Never the owner's business brief
// ("give me your status brief" is the briefing lane), never a status OF something else ("the status of my deal")
// and never a status being SET ("set your status to away").
const SELF_STATUS = /\b(?:your|ur)\s+(?:own\s+|current\s+|overall\s+|system\s+|systems?'?\s+)?(?:status|health|condition)\b(?!\s+(?:on|of|with|for|about|regarding|to)\b)/i;
function isSelfStatusAsk(s: string): boolean {
  return SELF_STATUS.test(s) && !/\b(?:brief(?:ing)?|rundown|sitrep|report\s+on\s+(?:the\s+)?business)\b/i.test(s);
}

// CAPABILITY OVERVIEW — the PLAIN "what can you do?" subset of the self-assessment questions. It still
// routes to introspection (isSelfAssessmentRequest covers it), but it is answered from a plain capability
// overview (capability-overview.ts) instead of the cross-layer posture/self-repair audit. Measured
// 2026-10-16 (phone): "what can you do on my iPhone" answered with "Posture: BLOCKED… N issues… 3 fixes…"
// — the internal health audit leaking as the user-facing answer. This is the CLEAN capability ask: it must
// NOT fire for any trouble / limits / health / status / fault / gap question, which genuinely want the audit.
export function isCapabilityOverviewQuestion(transcript: string): boolean {
  const s = String(transcript || '').toLowerCase();
  if (!s.trim()) return false;
  if (isMediaProductionCommand(s)) return false;
  const plainCapability = SELF_CAN_DO.test(s) || isSelfCapabilityAsk(s) || SELF_CAN_HELP.test(s);
  if (!plainCapability) return false;
  // The posture/trouble/limits/health/status/fault/gap questions keep the self-assessment (audit) lane.
  if (SELF_STATE_TROUBLE.test(s) || SELF_CANNOT_DO.test(s) || SELF_LIMITS.test(s) || SELF_HEALTH.test(s)
    || SELF_PART_STATE.test(s) || SELF_SYSTEMS_STATUS.test(s) || isSelfStatusAsk(s)
    || isSelfInspectionRequest(s) || isSelfFaultReport(transcript) || isSelfFailureHistoryRequest(transcript)
    || isConnectorStatusRequest(transcript) || isCapabilitySearchRequest(transcript)) return false;
  return true;
}

// FURTHER INSTRUCTION — [4.3] a turn that ASKS one thing and ORDERS more in the same breath: "run a health
// self-assessment, then probe GitHub and Stripe, then run test prompts on OpenRouter". The deterministic
// self-assessment lanes must not claim such a turn whole: 0.4.2 answered it with the canned capability card
// (twice) and the orders never ran. It belongs to dispatch, whose multi-step planner decomposes it into
// ordered governed hops. Conservative by construction: an explicit separator (sentence end, semicolon,
// newline, "then", "->") AND a later clause carrying its own imperative — a verb-led clause, or a clause
// naming an external target together with an action word. A single-clause turn, however long, never
// matches; a later clause that is itself only a question never matches either.
const FURTHER_STEP_VERB = /^(?:please\s+|also\s+|now\s+|so\s+)*(?:probe|test|check|run|fetch|get|list|read|show|scan|open|search|find|pull|verify|connect|send|create|make|build|write|look\s+up|try|use|ask|ping|hit|call|start)\b/i;
const FURTHER_TARGET = /\b(?:git\s*hub|stripe|crm|openrouter|groq|kimi|ollama|clover|gmail|google|api|terminal|chrome)\b/i;
const FURTHER_ACTION = /\b(?:probe|test|check|run|fetch|get|list|read|show|scan|open|search|find|pull|verify|connect|send|create|make|build|write|try|use|ask|ping|hit|call|start|look\s+up)\b/i;
export function transcriptHasFurtherInstruction(transcript: string): boolean {
  const s = String(transcript || '').trim();
  if (s.length < 24) return false;
  const clauses = s.split(/[.?;\n]+|\bthen\b|->|→/i).map((c) => c.trim()).filter(Boolean);
  if (clauses.length < 2) return false;
  return clauses.slice(1).some((clause) => FURTHER_STEP_VERB.test(clause) || (FURTHER_TARGET.test(clause) && FURTHER_ACTION.test(clause)));
}

// SELF-FAILURE HISTORY — the operator asking what SOLOMON got wrong recently: "give a breakdown of your most
// recent failures", "what have you gotten wrong today", "where did you fail", "what went wrong with you",
// "show me your error log". Answered on the 'introspection' route from Solomon's OWN records (records before
// tools): the governed turn ledger, the voice-turn ledger, the background-task registry, runtime traces and the
// live self-assessment (self-failure-report.ts). It never reaches the web: live 2026-10-07 "please give a
// breakdown of your most recent failures to Claude" went to web research and answered "Searched and found 5
// candidate page(s) (5 discarded …)". Recognized by WHOSE failures they are (you / your), never by a name, so
// the custom wake word needs no special case; the operator's own failures ("my mistakes") are not this.
const SELF_FAILURE_NOUN = String.raw`(?:failures?|fails|errors?|mistakes?|faults?|crash(?:es)?|screw[\s-]?ups?|misfires?|missteps?|problems?|issues?|bugs?|breakdowns?|glitch(?:es)?|incidents?)`;
// SELF_FAILURE_POSSESSIVE ("your most recent failures", "your voice errors") is defined after SELF_PART, below.
// Words RELAYED to someone else: the "your" is the recipient's ("text Yordi: sorry about your issues", "remind me
// to call Hector about your billing problems", "tell Maria we fixed your errors"). A leading vocative (the custom
// wake word, whatever it is) is skipped by shape, never by name.
const SELF_FAILURE_RELAY_LEAD = /^\s*(?:[\w']+,\s*)?(?:please\s+)?(?:(?:text|message|msg|e-?mail|dm|reply\s+to|write\s+(?:back\s+)?to)\s+(?!me\b)|tell\s+(?!me\b|us\b|yourself\b)|remind\s+(?:me|us)\b)/i;
const SELF_FAILURE_LOG = /\b(?:your|ur)\s+(?:own\s+)?(?:failure|error|fault|crash|incident)\s+(?:log|history|report|rate|record|list|count)\b/i;
const SELF_FAILURE_DID = /\bwhat\s+(?:have|did|do)\s+you\s+(?:gotten|get|got)\s+wrong\b|\bwhat\s+(?:have|did)\s+you\s+(?:fail(?:ed)?|mess(?:ed)?\s+up|screw(?:ed)?\s+up|break|broke(?:n)?|miss(?:ed)?)\b|\bwhere\s+(?:did|have)\s+you\s+(?:fail(?:ed)?|go(?:ne)?\s+wrong|mess(?:ed)?\s+up|screw(?:ed)?\s+up)\b|\bhow\s+(?:many\s+times|often)\s+(?:have|did)\s+you\s+fail(?:ed)?\b/i;
const SELF_WENT_WRONG = /\bwhat\s+(?:went|has\s+gone|'s\s+gone|is\s+going|keeps\s+going)\s+wrong\b[\s\S]{0,30}\b(?:with\s+you|for\s+you|on\s+your\s+(?:end|side)|in\s+your\b|your\s+(?:last|recent))|\bwhat\s+(?:broke|failed|crashed|errored)\s+(?:in|with|on)\s+(?:you|your)\b/i;
const SELF_FAILURE_EXCLUDE = /\b(?:my|our)\s+(?:own\s+)?(?:failures?|mistakes?|errors?)\b/i;
export function isSelfFailureHistoryRequest(transcript: string): boolean {
  const s = String(transcript || '').replace(/[‘’]/g, "'");
  if (!s.trim() || s.length > 400) return false;
  // "make a video about your failures" is a create command about a subject.
  if (SELF_FAULT_PRODUCTION_LEAD.test(s) || isMediaProductionCommand(s.toLowerCase())) return false;
  if (SELF_FAILURE_RELAY_LEAD.test(s)) return false;
  if (SELF_FAILURE_EXCLUDE.test(s) && !/\b(?:your|you)\b/i.test(s)) return false;
  return SELF_FAILURE_POSSESSIVE.test(s) || SELF_FAILURE_LOG.test(s) || SELF_FAILURE_DID.test(s) || SELF_WENT_WRONG.test(s);
}

// CONNECTOR STATUS — the operator asking about Solomon's OWN connectors: "tell me what connectors I still need and
// where to find them", "which connectors are missing", "what's connected", "where do I set up Stripe", "is GitHub
// connected?". Answered on the 'introspection' route from the connector readiness registry, the same server truth
// Settings ▸ Connectors & accounts shows (connector-status-report.ts), never the web: live 2026-10-06 the first
// phrasing went to web research and answered "Live research did not settle quickly enough" while the registry
// listed all 11 capabilities. Narrow by construction: a connector noun with a setup/state word, a whole-utterance
// "what's connected", or a setup/state question naming a connector Solomon registers. A connector FOR something
// ("find me a connector for Shopify on GitHub") is a search; a relayed message and a CRM read keep their lanes.
const CONNECTOR_NOUN = String.raw`(?:connectors?|integrations?|connected\s+(?:accounts?|services?|apps?))`;
const CONNECTOR_STATE = String.raw`(?:need(?:ed|s)?|missing|left|remaining|outstanding|(?:not\s+|un)(?:set\s*up|configured|connected|verified|working)|set\s*up|configured|connected|disconnected|verified|unverified|working|broken|live|ready|on|off|enabled|disabled|active|wired(?:\s+up)?|hooked\s+up|to\s+(?:set\s*up|connect|configure|add))`;
const CONNECTOR_ASK_LEAD = String.raw`(?:what|which|list|show|tell\s+me|give\s+me|how\s+many|any)`;
// "what connectors do I still need", "which connectors are missing", "what integrations aren't set up yet".
const CONNECTOR_STATE_ASK = new RegExp(String.raw`\b${CONNECTOR_ASK_LEAD}\b[^.?!]{0,40}?\b${CONNECTOR_NOUN}\b[^.?!]{0,40}?\b(?:still\s+)?${CONNECTOR_STATE}\b`, 'i');
// "connector status", "status of my connectors", "list your connectors", "what connectors do you have".
const CONNECTOR_STATUS_NOUN = new RegExp(String.raw`\bconnectors?\s+(?:status|readiness|health)\b|\b(?:status|readiness|health)\s+of\s+(?:(?:my|your|the|all)\s+)*connectors\b|\b${CONNECTOR_ASK_LEAD}\b[^.?!]{0,20}?\b(?:your|my|our|solomon'?s)\s+(?:own\s+)?${CONNECTOR_NOUN}\b|\b(?:what|which)\s+${CONNECTOR_NOUN}\s+(?:do|have)\s+(?:you|i|we)\s+(?:got|have)\b`, 'i');
// Whole utterance: "what's connected?", "what do I have set up so far", "what isn't connected yet", "what still
// needs connecting". Anchored so "what's connected to my wifi" or "what still needs setting up for the party" stay out.
const CONNECTED_TAIL = String.raw`(?:\s+(?:so\s+far|yet|right\s+now|now|already|currently|still|today|to\s+(?:you|solomon)|on\s+(?:you|solomon|this\s+(?:mac|machine|computer))|in\s+(?:you|solomon|settings)))*\s*[?.!]*\s*$`;
const CONNECTED_BARE = new RegExp(String.raw`^\s*(?:(?:hey|ok(?:ay)?|so)[,\s]+)?(?:[\w']+,\s*)?(?:(?:what(?:'?s|\s+is|\s+are)|what\s+(?:do|have)\s+(?:i|you|we)(?:\s+(?:got|have))?)\s+(?:already\s+|currently\s+|actually\s+)?(?:connected|hooked\s+up|linked|plugged\s+in|set\s*up)|(?:what(?:'?s|\s+is)\s+(?:still\s+)?not|what\s+(?:still\s+)?isn'?t)\s+(?:yet\s+)?(?:connected|hooked\s+up|linked|set\s*up)|what\s+(?:still\s+)?needs?\s+(?:to\s+be\s+)?(?:connect(?:ed|ing)|set(?:ting)?\s*up|hook(?:ed|ing)\s+up))${CONNECTED_TAIL}`, 'i');
// A connector Solomon's registry carries, by the words the operator would use.
const NAMED_CONNECTOR = String.raw`(?:git\s*hub|stripe|clover|google(?:\s+(?:workspace|drive|calendar|account))?|gmail|g\s*suite|(?:ronin(?:\s*inc)?\s+)?crm|ollama)`;
const NAMED_SUFFIX = String.raw`(?:\s+(?:account|connector|integration|connection|key|api\s+key|token|credentials?|settings|setup))?`;
// The question ends at the connector (or hands it to Solomon): "connect Stripe to Clover" or "find my Stripe
// payouts" are not connector setup.
const NAMED_TAIL = String.raw`(?=\s*(?:$|[?.!,;]|(?:and|again|then|now|please|yet|up|already)\b|(?:in|on|to|with|into)\s+(?:you|solomon|settings|the\s+app|this\s+(?:mac|computer|machine))\b))`;
// "where do I set up Stripe", "how do I connect GitHub to you", "where do I find the Clover connector settings".
const NAMED_SETUP_ASK = new RegExp(String.raw`\b(?:where|how)\s+(?:do|can|should|would|could|will)\s+(?:i|we|you)\s+(?:go\s+to\s+|go\s+and\s+)?(?:(?:set\s*up|connect|configure|hook\s+up|link|add|plug\s+in|attach|sign\s+in\s+to|log\s*in\s+to|authori[sz]e)\s+(?:(?:my|the|our|a|your)\s+)?${NAMED_CONNECTOR}${NAMED_SUFFIX}|find\s+(?:(?:my|the|our|your)\s+)?${NAMED_CONNECTOR}\s+(?:(?:connector|integration|setup|key|token)s?(?:\s+settings)?|settings))${NAMED_TAIL}`, 'i');
// "where do I set up connectors", "how do I add a connector", "where are the connector settings".
const CONNECTOR_SETUP_ASK = new RegExp(String.raw`\b(?:where|how)\s+(?:do|can|should|would|could)\s+(?:i|we)\s+(?:set\s*up|connect|configure|add|manage|find|see|check)\s+(?:(?:my|the|a|new|more|your|other)\s+)*(?:connectors?|integrations?)${NAMED_TAIL}|\bwhere\s+(?:is|are|'s)\s+(?:the\s+)?(?:${NAMED_CONNECTOR}\s+)?(?:connectors?|integrations?|connector\s+settings)\b|\bwhere\s+(?:can|do)\s+(?:i|we)\s+(?:connect|link)\s+(?:my\s+)?accounts?${NAMED_TAIL}`, 'i');
// "is Stripe connected?", "is my GitHub set up yet", "are Google Drive and Calendar connected".
const NAMED_STATE_ASK = new RegExp(String.raw`^\s*(?:(?:hey|ok(?:ay)?|so)[,\s]+)?(?:[\w']+,\s*)?(?:is|are)\s+(?:(?:my|the|your|our)\s+)?${NAMED_CONNECTOR}${NAMED_SUFFIX}(?:\s+(?:and|or)\s+(?:(?:my|the)\s+)?${NAMED_CONNECTOR}${NAMED_SUFFIX})?\s+(?:(?:already|still|actually|even)\s+)?(?:connected|set\s*up|configured|hooked\s+up|linked|verified|working)${CONNECTED_TAIL}`, 'i');
// Looking for, building or recommending a connector is a search or a build, not Solomon's own connector state.
const CONNECTOR_SEARCH_LEAD = new RegExp(String.raw`\b(?:find(?!\s+out\b)|search|look\s+for|recommend|suggest|build|write|make(?!\s+sure\b)|create|code|is\s+there|are\s+there|best|top|good|open[\s-]?source)\b[^.?!]{0,30}\b${CONNECTOR_NOUN}|\b${CONNECTOR_NOUN}\s+(?:for|that\s+(?:can|could|will|would|does|do)|which\s+(?:can|could|will|would|does|do))\s+(?!(?:you|yourself|solomon)\b)|\bneed\w*\s+(?:for|to\s+(?!(?:set\s*up|connect|configure|add|finish|verify|hook\s+up)\b))`, 'i');
export function isConnectorStatusRequest(transcript: string): boolean {
  const s = String(transcript || '').replace(/[‘’]/g, "'");
  if (!s.trim() || s.length > 300) return false;
  if (SELF_FAULT_PRODUCTION_LEAD.test(s) || isMediaProductionCommand(s.toLowerCase()) || SELF_FAILURE_RELAY_LEAD.test(s)) return false;
  // Where/how to set one up ends at the connector (NAMED_TAIL), so "where do I find the Clover connector settings"
  // is claimed while "where can I find a connector for Shopify" is not, before the search exclusion reads "find".
  if (NAMED_SETUP_ASK.test(s) || CONNECTOR_SETUP_ASK.test(s)) return true;
  if (CONNECTOR_SEARCH_LEAD.test(s)) return false;
  return CONNECTOR_STATE_ASK.test(s) || CONNECTOR_STATUS_NOUN.test(s) || CONNECTED_BARE.test(s) || NAMED_STATE_ASK.test(s);
}

// SELF-FAULT REPORT — the operator telling Solomon that one of ITS OWN functions is failing, or telling it
// to troubleshoot / repair itself: "you're not recognizing your wake word", "why aren't you hearing me",
// "your voice is broken", "barge-in doesn't stop you", "I say Solomon and nothing happens", "troubleshoot
// yourself", "fix yourself". Recognized by WHOSE fault it is, not by topic: Solomon is the subject of the
// malfunction ("you're not hearing", "you keep cutting me off"), its possessor ("your mic is dead"), the
// object a failing part should act on ("barge-in doesn't stop you"), or the target of a reflexive repair
// verb ("diagnose yourself"). The same words about a third party ("why isn't the stock market recognizing
// …", "my iPhone isn't hearing its wake word") have another subject and stay in research.
// Before this, none of these forms reached introspection: "nothing happens" tripped the research keyword
// `happen`, "why aren't you hearing me" was a web question, and "fix yourself" fell to 'unknown'
// (sbench sb-muqhv0kf-m264 / sb-muqhvyyb-p1ow, 2026-10-01). They are answered by the targeted
// self-diagnosis lane (self-fault-diagnosis.ts) from Solomon's own logs, readiness and local probes.
// Solomon's own parts and faculties — what "your ___" must name for a possessive fault or repair to be self-directed.
const SELF_PART = String.raw`(?:wake[\s-]*(?:up\s+)?(?:words?|phrases?)|wake[\s-]?up|hot\s*words?|barge[\s-]*in|interrupt(?:ion|s)?|push[\s-]to[\s-]talk|voice|speech|speaking|hearing|ears?|listening|mic(?:rophone)?s?|audio|sound|speakers?|transcri(?:ption|ber|bing)|stt|tts|text[\s-]to[\s-]speech|speech[\s-]to[\s-]text|memory|brain|models?|engines?|runtime|server|backend|systems?|internet(?:\s+access)?|connection|web\s+search|search|research|grounding|sources?|tools?|skills?|features?|connectors?|startup|launch|response\s+time|latency|orb)`;
const SELF_FUNCTION_PART = String.raw`(?:wake[\s-]*(?:up\s+)?(?:words?|phrases?)|hot\s*words?|barge[\s-]*in|interrupt(?:ion|s)?|push[\s-]to[\s-]talk|mic(?:rophone)?s?|stop\s+command|wake\s+detector)`;
// What a working Solomon does: perceive, wake, respond, speak, stop. Objects that turn the verb into a
// task about something else are excluded ("hear about the news", "listen to jazz", "respond to the email").
const SELF_FACULTY = String.raw`(?:recogni[sz]\w*|hear\w*(?!\s+(?:about|of)\b)|listen\w*(?!\s+to\s+(?!me\b|my\b|what\b))|respond\w*(?!\s+to\s+(?:the|that|this|his|her|their|those)\b)|react\w*|wak\w*|understand\w*\s+(?:me|what|my)\b|transcrib\w*|pick\w*\s+(?:me\s+)?up(?:\s+(?:me|my|what|on))?|catch\w*\s+(?:me|what\s+i|my\s+(?:voice|words?|name))|detect\w*\s+(?:me|my|your|the\s+wake|when\s+i)|speak\w*(?=\s*(?:$|[.,!?;]|up\b|out\s+loud|anymore|at\s+all|to\s+me))|talk\w*(?=\s*(?:$|[.,!?;]|over\b|anymore|at\s+all|to\s+me|back))|stop\w*|interrupt\w*|cut\w*\s+(?:me\s+)?off|activat\w*|trigger\w*|boot\w*|connect\w*\s+to\b|connected\b|work\w*(?!\s+on\b))`;
const SELF_FAILING = String.raw`(?:not|never|no\s+longer|stopped|keeps?(?:\s+on)?|can'?t|cannot|won'?t|don'?t|do\s+not|didn'?t|did\s+not|aren'?t|are\s+not|failing\s+to|fail(?:ed|s)?\s+to|unable\s+to)`;
// "you're not recognizing", "you can't hear me", "you keep cutting me off", "you stopped responding".
const SELF_SUBJECT_FAULT = new RegExp(String.raw`\b(?:you(?:'re|\s+are|'ve|\s+have)?|ur)\s+(?:still\s+|just\s+)?${SELF_FAILING}\s+(?:even\s+|really\s+|properly\s+|actually\s+|been\s+|being\s+)?${SELF_FACULTY}`, 'i');
// "why aren't you hearing me", "how come you don't wake up", "why do you keep cutting me off".
const SELF_QUESTION_FAULT = new RegExp(String.raw`\b(?:why|how\s+come)\s+(?:(?:aren'?t|don'?t|won'?t|can'?t|didn'?t|doesn'?t)\s+you|(?:are|do|did|can|will)\s+you\s+(?:not|never|keep|still\s+not))\s+(?:even\s+|still\s+)?${SELF_FACULTY}`, 'i');
// "your voice is broken", "your wake word isn't working", "is your mic even working?".
const SELF_PART_FAULT = new RegExp(String.raw`\b(?:your|ur)\s+(?:own\s+)?${SELF_PART}\s+(?:is|are|'s|seems?|keeps?|has|have|isn'?t|aren'?t|doesn'?t|don'?t|won'?t|stopped|never)\b[\s\S]{0,24}?\b(?:broken|(?:not\s+)?work\w*|down|dead|failing|fails?|failed|messed\s+up|acting\s+up|glitch\w*|buggy|stuck|offline|wrong|crash\w*|lagg\w*|slow|fir(?:e|es|ing)|trigger\w*|respond\w*|recogni[sz]\w*|detect\w*)\b|\b(?:is|are)\s+(?:your|ur)\s+${SELF_PART}\s+(?:even\s+)?(?:working|broken|down|dead|on)\b`, 'i');
// "your voice sucks on this device", "your hearing is garbage", "why is your voice so slow" — a plain-spoken
// complaint about one of Solomon's own parts. Live 2026-10-07: "how come your voice sucks on this device when
// taking in my commands" went to web research and timed out.
const SELF_PART_COMPLAINT = new RegExp(String.raw`\b(?:your|ur)\s+(?:own\s+)?${SELF_PART}\s+(?:really\s+|kinda\s+|kind\s+of\s+|still\s+|totally\s+|just\s+|always\s+)?(?:sucks?|stinks?|blows|(?:is|are|'s)\s+(?:so\s+|really\s+|still\s+|totally\s+|always\s+)?(?:trash|garbage|terrible|awful|bad|useless|horrible|crap|shit|busted|janky|laggy|choppy|garbled|robotic))\b|\b(?:why|how\s+come)\s+(?:is|are)\s+(?:your|ur)\s+${SELF_PART}\s+(?:so\s+|still\s+|always\s+)?(?:bad|slow|laggy|choppy|garbled|robotic|quiet|terrible|awful|broken|off|down)\b`, 'i');
// "barge-in doesn't stop you", "the wake word never wakes you up".
const SELF_PART_OBJECT_FAULT = new RegExp(String.raw`\b${SELF_FUNCTION_PART}\b[\s\S]{0,20}?\b(?:doesn'?t|does\s+not|isn'?t|is\s+not|won'?t|can'?t|never|no\s+longer|stopped|fails?\s+to)\b[\s\S]{0,24}?\b(?:you|your)\b`, 'i');
// "I say Solomon and nothing happens", "nothing happens when I say your name".
const SELF_NAME_NO_RESPONSE = /\bi\s+(?:say|call|said|called)\s+(?:your\s+name|(?:hey\s+)?solomon)\b[\s\S]{0,40}\b(?:nothing(?:\s+happens)?|no\s+response|you\s+(?:don'?t|do\s+not|never|didn'?t))\b|\bnothing\s+happens\s+when\s+i\s+(?:say|call)\s+(?:your\s+name|(?:hey\s+)?solomon)\b/i;
// "troubleshoot yourself", "fix yourself", "self-diagnose", "debug your microphone", "figure out what's wrong with your voice".
const SELF_REPAIR_DIRECTIVE = new RegExp(String.raw`\b(?:troubleshoot|diagnose|debug|fix|repair|heal|patch)\s+(?:your\s*self|yourself)\b|\bself[\s-]?(?:diagnos\w*|repair\w*|heal\w*|troubleshoot\w*|debug\w*)\b|\b(?:troubleshoot|diagnose|debug|fix|repair|heal|patch|(?:figure|find)\s+out\s+what'?s\s+wrong\s+with)\s+(?:your|ur)\s+(?:own\s+)?${SELF_PART}\b`, 'i');
// "make a video about why you're not hearing me", "write a song about how you never listen" — an utterance
// that OPENS with a production verb is a create command about a subject, not a fault report.
const SELF_FAULT_PRODUCTION_LEAD = /^\s*(?:(?:hey|ok(?:ay)?)[,\s]+)?(?:solomon[,\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|i\s+(?:want|need|would\s+like)\s+you\s+to\s+|let'?s\s+)?(?:make|create|produce|render|generate|build|write|draft|compose|film|shoot|animate|design)\b/i;
// "your most recent failures", "your biggest problems", "your voice errors" (isSelfFailureHistoryRequest). The one
// word allowed between "your" and the failure noun is one of Solomon's OWN parts: any word ("your website issues",
// "your payment problems", "your client issues") read a relayed message or a CRM ask as a self question.
const SELF_FAILURE_POSSESSIVE = new RegExp(String.raw`\b(?:your|ur)\s+(?:own\s+)?(?:(?:most\s+)?(?:recent|latest|last|biggest|current|past|previous)\s+)?(?:${SELF_PART}\s+)?${SELF_FAILURE_NOUN}\b(?!\s+(?:with|in|on|about)\s+(?:my|our|the|this|that|his|her|their)\b)`, 'i');
export function isSelfFaultReport(transcript: string): boolean {
  const s = String(transcript || '');
  if (!s.trim()) return false;
  // A relayed message ("text Yordi: your system is terrible") is about the recipient's system, not Solomon's.
  if (SELF_FAULT_PRODUCTION_LEAD.test(s) || SELF_FAILURE_RELAY_LEAD.test(s)) return false;
  return SELF_REPAIR_DIRECTIVE.test(s)
    || SELF_SUBJECT_FAULT.test(s)
    || SELF_QUESTION_FAULT.test(s)
    || SELF_PART_FAULT.test(s)
    || SELF_PART_COMPLAINT.test(s)
    || SELF_PART_OBJECT_FAULT.test(s)
    || SELF_NAME_NO_RESPONSE.test(s);
}

// ── EVIDENCE RECALL — "show me the sources/articles you used" ─────────────────────────────
// A request to DISPLAY the sources behind the last answer. It must route to a display lane
// that re-surfaces the retained evidence — NOT to research (a fresh search) and above all NOT
// to the create/render lane. On the footage, "show me the articles you used for evidence, not
// launch my video generator" was matched by the showcase detector on the word "video" and
// LAUNCHED a commercial render instead of showing the sources. This detector runs FIRST.
const EVIDENCE_RECALL = /\b(?:show|list|pull\s+up|bring\s+up|give|see|read|display|what|which|where)\b[\s\S]{0,40}\b(?:sources?|articles?|citations?|references?|links?|evidence|studies|papers?)\b/i;
const EVIDENCE_USED = /\b(?:you|it)\s+(?:use|used|using|cite|cited|find|found|pull(?:ed)?|gather(?:ed)?|referenc\w+|read|got\s+that\s+from)\b|\bdid\s+you\s+use\b|\bwhere\s+did\s+(?:you|that|this)\b|\bwhat\s+(?:were|are)\s+(?:the|your)\s+sources?\b/i;
// A bare recall that clearly points at the LAST answer's evidence — "show me the/those/your
// sources" — with no "you used" clause. The definite/possessive determiner (the|those|your) is
// what separates recall ("show me THE sources") from a fresh search ("show me sources about X"),
// so this stays narrow and never swallows a new research request. Plural or singular.
// The trailing negative lookahead keeps a NEW-topic request out ("show me the sources ABOUT tariffs"
// is a fresh search, not a recall) so this never hijacks live research into stale-evidence recall.
const BARE_EVIDENCE_RECALL = /\b(?:show|list|pull\s+up|bring\s+up|see|read|display|give\s+me)\s+(?:me\s+)?(?:the|those|these|your)\s+(?:sources?|articles?|citations?|references?|links?|evidence|studies|papers?)\b(?!\s+(?:about|on|for|regarding|of|into|covering|concerning)\b)/i;
export function isEvidenceRecallRequest(transcript: string): boolean {
  const s = String(transcript || '').toLowerCase();
  if (!s) return false;
  return (EVIDENCE_RECALL.test(s) && EVIDENCE_USED.test(s)) || BARE_EVIDENCE_RECALL.test(s);
}

// ── CORRECTION / COMPLAINT — a frustrated "no, I wanted X, not Y" ─────────────────────────
// A correction that references a PRIOR action ("what the fuck, I wanted the articles, NOT the
// video generator") is not a fresh command. Routing it to research turned the profanity into a
// search topic (Bible-sex / sex-study sources); routing it to create re-launched the render.
// A correction is handled conversationally (acknowledge + hold), never as research or create.
// A correction contrasts with something SOLOMON did. A bare "instead of"/"rather than" or a "do not <verb>" is an
// ordinary request ("should I use Stripe instead of Square?", "build it with Tailwind instead of Bootstrap", "plan
// only, do not generate assets"): matching them sent every such turn to evidence recall ("I don't have sources
// retained…" — live 2026-10-05, a Titan plan request three times; 2026-10-06, an email-verifier research question).
// So "not <verb>" counts only as a contrast clause (", not launch …") or as the WHOLE request ("do not render it",
// "no, do not launch the render" — a hold, which must never fall through to the engine it names), and "instead
// of"/"rather than" only after something Solomon did or keeps doing ("you launched the video instead of …", "you
// keep giving me research instead of answering"). An opening vocative (the wake word, whatever it is) is skipped.
// A MISHEARING is a correction too: "you heard me say but instead of bought", "you misheard me", "that's not what I
// said" (live 2026-10-06 — "heard" is irregular, so the \w+ed rule missed it and the complaint went to web search).
const CORRECTION_HOLD = String.raw`^\s*(?:(?:hey|ok(?:ay)?|no|wait|stop)[,!.]?\s+)*(?:[\w']+[,:!]\s+)?(?:please\s+)?do\s+not\s+(?:launch|open|run|render|generate|create|make|show|start|build)\b`;
const CORRECTION_HABIT = String.raw`(?<!\b(?:if|when|while|once|as)\s)\byou(?:'re|\s+are)\s+(?:just\s+|still\s+|only\s+|always\s+)?(?!going\b)\w+ing\b[\s\S]{0,50}\b(?:instead\s+of|rather\s+than)\b|\byou\s+(?:keep|kept|always|still)\s+\w+\b[\s\S]{0,50}\b(?:instead\s+of|rather\s+than)\b`;
const CORRECTION_HOLD_OR_HABIT = new RegExp(`${CORRECTION_HOLD}|${CORRECTION_HABIT}`, 'i');
const CORRECTION = /(?:(?:^|[,;:—–]|\s-)\s*(?:and\s+|but\s+)?not\s+(?:launch|open|run|render|generate|create|make|show|start|build)\b|\byou\s+(?:just\s+)?(?:\w+ed|did|went|made|gave|showed|ran|built|brought|took|sent|wrote|began|put|got|heard|misheard|thought|understood|caught|read|said|told|kept|left|found)\b[\s\S]{0,50}\b(?:instead\s+of|rather\s+than)\b|\byou\s+(?:mis)?heard\s+(?:me|that|it|what\s+i\s+said)\b[\s\S]{0,40}\b(?:wrong|instead|not|but)\b|\byou\s+misheard\b|\bthat'?s\s+not\s+what\s+i\s+said\b|\b(?:that'?s\s+not\s+(?:what|it|right)|i\s+(?:wanted|asked\s+for|meant|said)\b[\s\S]{0,60}\bnot\b|no\s+i\s+(?:wanted|meant|said)|stop\s+(?:doing|that)|why\s+(?:did|are)\s+you\b[\s\S]{0,40}\b(?:launch|render|generat|instead))\b)/i;
export function isCorrectionOrComplaint(transcript: string): boolean {
  const s = String(transcript || '').toLowerCase();
  if (!s) return false;
  return CORRECTION.test(s) || CORRECTION_HOLD_OR_HABIT.test(s);
}

// ── UNWIRED MUTATION DETECTOR (the router chokepoint for the general-proposal default-DENY) ──
// High-risk actions I have NO governed lane for: writing/deleting user files, moving money,
// changing system settings, installing software. These MUST be default-DENIED at the router
// (routed to 'guarded-mutation' → executeGeneralProposal's typed UNSUPPORTED_MUTATION refusal),
// never absorbed into the research/decision READ lanes and answered as prose (permission doc
// §4.2 #0). Deliberately narrow: each requires a mutation VERB plus a category-specific OBJECT,
// and this runs AFTER every wired mutation lane (codegen/crm/connector/fabrication/create), so
// those commands are never stolen. "send"/"move" are excluded from the money verbs (too polysemous
// — "send an email"); money requires an explicit money object or a "$<digits>" amount.
const MUTATION_MONEY = /\b(?:transfer|wire|remit|withdraw|deposit|payout|pay)\b[\s\S]{0,40}\b(?:money|funds?|cash|dollars?|payment|bill|invoice|bank\s+account|balance|crypto|bitcoin|wallet|venmo|paypal|zelle)\b|\b(?:pay|transfer|wire|send)\b[\s\S]{0,20}\$\s?\d/i;
const MUTATION_SYSTEM = /\b(?:change|turn|switch|enable|disable|set|modify|configure|adjust|reset)\b[\s\S]{0,30}\b(?:system\s+settings?|preferences|wi-?fi|bluetooth|firewall|vpn|display|brightness|volume|network|proxy|dns|airplane\s*mode|do\s*not\s*disturb|hostname|permissions?)\b/i;
const MUTATION_INSTALL = /\b(?:install|uninstall|reinstall)\b[\s\S]{0,25}\b(?:app|application|software|program|package|driver|extension|plugin)\b/i;
// [WP5] "install Rectangle and set it up": a NAMED app (capitalised, case-sensitive) is software too.
const MUTATION_INSTALL_NAMED = /\b(?:[Ii]nstall|[Uu]ninstall|[Rr]einstall)\s+(?:the\s+)?[A-Z][\w.+-]*/;
const MUTATION_FS_VERB = /\b(?:save|write|create|delete|remove|erase|move|copy|rename|overwrite|export|download)\b/i;
const MUTATION_FS_OBJECT = /\b(?:files?|folders?|directory|documents?|pdf|spreadsheet|backup|photo|image|screenshot)\b|\.(?:pdf|docx?|xlsx?|csv|txt|json|zip|png|jpe?g)\b/i;
const MUTATION_FS_DEST = /\b(?:documents|desktop|downloads|folder|directory|disk|drive|hard\s*drive|filesystem)\b|(?:~\/|\/Users\/|\/home\/|[A-Za-z]:\\)/i;

/** A high-risk mutation with NO governed lane → its category, else null. Narrow by construction. */
export function detectUnwiredMutation(transcript: string): string | null {
  const s = String(transcript || '');
  if (!s.trim()) return null;
  if (MUTATION_MONEY.test(s)) return 'financial-transfer';
  if (MUTATION_SYSTEM.test(s)) return 'system-settings';
  if (MUTATION_INSTALL.test(s) || MUTATION_INSTALL_NAMED.test(s)) return 'software-install';
  // Filesystem write needs a write VERB and a file OBJECT and a filesystem DESTINATION/path — so
  // "build a website" (codegen) and "make a poster" (create) are never caught.
  if (MUTATION_FS_VERB.test(s) && MUTATION_FS_OBJECT.test(s) && MUTATION_FS_DEST.test(s)) return 'filesystem-write';
  return null;
}

// TITAN media lane. A creation verb + a MEDIA noun is a render job for Titan — a motion piece
// (movie/scene/video/animation/game) is a Godot/Titan render ('showcase' → submitShowcaseJob); a still
// image (image/picture/artwork) is a diffusion render ('create' → titan_media). This is what was missing:
// "build a movie scene of a person doing parkour in New York" matched NO engine lane, fell to the
// substantive-subject fallback, and got answered as web research while the operator brain separately
// refused it as a target-less WRITE. It stands down on web-surface nouns (→ CodeGen) and mechanical parts
// (→ Fabrication) so it never steals their jobs, and runs BEFORE fabrication (which owns "render"), the
// research/question fallback, and the write-planner.
const TITAN_CREATE_VERB = /\b(build|make|create|generate|render|produce|animate|shoot|film|design|storyboard)\b/;
const TITAN_MOTION_NOUN = /\b(movie|film|scene|video|clip|animation|animated|montage|trailer|cut\s*scene|cutscene|game\s*scene|3d\s*scene|short\s*film|vfx)\b/;
const TITAN_IMAGE_NOUN = /\b(image|picture|photo|artwork|illustration|wallpaper|concept\s*art)\b/;
const TITAN_STAND_DOWN = /\b(site|website|web\s*page|webpage|landing|app|application|dashboard|portal|storefront|bracket|mount|housing|gear|fixture|jig|enclosure|chassis|flange|pcb|bom|cad)\b/;
// A web/mechanical surface named as a DESTINATION rather than the object being created — "… for my app",
// "… on our website", "… into the dashboard". These must NOT trigger the stand-down: "generate an image
// for my app" is a media (image) request that merely says WHERE the result goes; the blanket stand-down
// matched "app" and suppressed it, so the later build classifier saw create-verb + web-noun and produced
// an APP instead of the image. Stripping destination phrases before the stand-down test leaves only a
// surface noun that is the actual OBJECT ("build an app") to stand down on.
const TITAN_SURFACE_DESTINATION = /\b(?:for|on|onto|in|into|within|to|at|across)\s+(?:my|our|your|the|a|an|this|that|their|its)\s+(?:site|website|web\s*page|webpage|landing|app|application|dashboard|portal|storefront|bracket|mount|housing|gear|fixture|jig|enclosure|chassis|flange|pcb|bom|cad)\b/gi;
// A media word MODIFYING a web/UI component noun ("photo gallery", "image carousel", "video player",
// "image uploader") is a CodeGen BUILD of that feature, not a Titan render of standalone media. Without
// this, stripping the "for my <surface>" destination from "build a photo gallery for my website" leaves
// "build a photo gallery", whose bare "photo" would wrongly fire the image lane.
const TITAN_MEDIA_UI_COMPONENT = /\b(?:photo|image|picture|video|audio|media|gif|thumbnail)s?\s+(?:gallery|galleries|carousel|slider|slideshow|player|feed|grid|lightbox|viewer|upload(?:er)?|library|widget)\b/;
// A STANDALONE creative clip ("make a movie / clip / animation of a dragon") is a text→video
// GENERATION → the diffusion video lane on the render route. It is split OUT of the showcase
// (scene/promo) lane, which keeps every promotional/merchant/game/scene motion request:
//   • TITAN_VIDEO_GEN — the pure creative-video nouns (not "trailer/reel/scene", which are showcase).
//   • TITAN_SHOWCASE_MOTION — promo/ad/commercial/trailer/reel/game/scene/capability signals → showcase.
//   • TITAN_FOR_TARGET — "a video FOR my/our/the/<merchant>" is a promo context → showcase.
// Only motion that is a creative-video noun AND has none of those stays on render.
const TITAN_VIDEO_GEN = /\b(?:movie|film|video|clip|animation|animate|animated)\b/;
const TITAN_STILL_OVERRIDE = /\b(?:still\s+(?:image|photo|frame)|single\s+frame|static\s+image)\b/;
const TITAN_SHOWCASE_MOTION = /\b(?:promo(?:tional)?|advert(?:isement)?|\bad\b|commercial|trailer|reel|showcase|demonstrat\w*|capabilit\w*|game(?:play)?|level|playable|cut\s*scene|cutscene|\bscene\b|montage|vfx)\b/;
const TITAN_FOR_TARGET = /\bfor\s+(?:my|our|your|the\b|a\b|an\b|this\b|that\b|their\b|[a-z]+['’]s\b)/;
function titanMediaRoute(lower: string): GovernedWorkflowRoute | null {
  if (!TITAN_CREATE_VERB.test(lower)) return null;
  // Stand down ONLY when the web/mechanical surface is the OBJECT being created, not merely a destination.
  const objectText = lower.replace(TITAN_SURFACE_DESTINATION, ' ');
  if (TITAN_STAND_DOWN.test(objectText)) return null;
  // ...and when the object is a media-modified UI component (a web feature), route it to CodeGen, not Titan.
  if (TITAN_MEDIA_UI_COMPONENT.test(objectText)) return null;
  if (TITAN_STILL_OVERRIDE.test(lower)) return 'create';
  if (TITAN_MOTION_NOUN.test(lower)) {
    // A standalone creative clip → the diffusion video lane (render). Anything promotional,
    // merchant/for-a-target, or a game/scene/trailer stays on the showcase scene lane.
    if (TITAN_VIDEO_GEN.test(lower) && !TITAN_SHOWCASE_MOTION.test(lower) && !TITAN_FOR_TARGET.test(lower)) return 'render';
    return 'showcase';
  }
  if (TITAN_IMAGE_NOUN.test(lower)) return 'create';
  // The operator NAMED Titan ("render it with Titan", "use Titan to render a 3D model of a phone stand"). With no
  // image/video noun this fell through to Fabrication (which owns the bare word "render") and the Titan step
  // vanished from the plan. Naming the engine is the strongest routing signal there is: the mesh render lane,
  // which folds in upstream geometry (e.g. the part Fabrication just built) when there is one.
  if (/\btitan\b/.test(lower)) return 'render';
  return null;
}

/** "Show me my opportunity map / what's around me / who can I pitch nearby" — the ops-map ENGINE,
 *  an informational location answer, NOT a 3D world construction. Shared by the router (→ 'question')
 *  and the turn service (which replays the persisted place as the opportunity-map answer). */
export function isOpportunityMapRequest(text: string): boolean {
  const q = String(text || '').toLowerCase();
  return /\bopportunit(y|ies)\b|\bops? map\b|\bmy map\b|(around|near|nearby|close to) me\b|\b(leads?|targets?|prospects?|businesses?)\b[^.]*\b(near|around|nearby|close)\b|\bwho (can|should) i pitch\b|\bwhat'?s around\b/.test(q);
}

const KNOWN_CONTACT_CUE = /\b(?:tell\s+me\s+about|who\s+is|what(?:'s|\s+is)\s+(?:up|new|going\s+on)\s+with|what\s+do\s+(?:i|we)\s+(?:have|know)|pull\s+up|look\s+up|check\s+on|info\s+on|status\s+of|history\s+(?:with|of|on))\b/i;
function asksAboutKnownCrmContact(transcript: string): boolean {
  return Boolean(knownRoninContactIn(transcript)) && KNOWN_CONTACT_CUE.test(transcript);
}

/** The short name a known-contact cue asks about ("what's going on with Valley Titans?" → "Valley Titans"), or null. */
export function knownContactCueSubject(transcript: string): string | null {
  const m = new RegExp(`${KNOWN_CONTACT_CUE.source}\\s+(?:the\\s+|my\\s+|our\\s+)?(.+?)[\\s?.!]*$`, 'i').exec(String(transcript ?? '').trim());
  const subject = m?.[1]?.trim() ?? '';
  // A name is a few words; a longer tail ("who is the best roofer to call about a leak") is a question, not a name.
  return subject && subject.split(/\s+/).length <= 5 && subject.length <= 60 ? subject : null;
}

/**
 * The router is synchronous and cannot ask the CRM, so before routing, a turn that asks about a named party
 * ("what's going on with Valley Titans?") asks the operator's CRM whether that name is one of its contacts. A
 * match is remembered (listLeads records every name it reads), so asksAboutKnownCrmContact then routes the turn
 * to the CRM. Exact/contains matches only — never a near name, which must not steal a web question — time-boxed,
 * and silent on any failure: the turn simply routes as it would have.
 */
export async function primeKnownCrmContact(tenantId: string, transcript: string, timeoutMs = 1500): Promise<void> {
  if (knownRoninContactIn(transcript)) return;
  const subject = knownContactCueSubject(transcript);
  const crm = subject ? resolveRoninCrm(tenantId) : null;
  if (!subject || !crm) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    crm.findContacts(subject).catch(() => []),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
  ]);
  clearTimeout(timer);
}

/**
 * The route a PRECISE deterministic matcher already owns, or null. These matchers are narrow by construction
 * (a planning ask, explicit software work, the operator's own records, a named contact, a named CRM engine action), so the semantic planner can only
 * ADD latency here — and it has been measured confidently wrong on exactly these turns ("run the autopilot on
 * my crm" → conversation/SOLOMON_CAPABILITIES at 0.85, 2026-09-25), which would override the correct route.
 * The broad keyword fallbacks (a bare "customer"/"lead" word) are deliberately NOT included: those are the
 * ambiguous cases the planner exists to rescue.
 */
export function preciseDeterministicRoute(transcript: string, workspace?: string | null): GovernedWorkflowRoute | null {
  const command = parseCrmCommand(transcript);
  const engineCommand = parseCrmEngineCommand(transcript);
  // Record writes may contain planning language in their note body; engine
  // commands (including stop) must keep their existing governed mutation lane.
  if (command && ['note', 'move-deal', 'set-status'].includes(command.kind)) return 'crm';
  if (engineCommand && ENGINE_WRITE_KINDS.has(engineCommand.kind)) return 'crm';
  // The operator's next revenue move ("what should I do next to make money?") is answered from their own CRM
  // (the revenue brief), but the planning rule below also matches its "what should I …". The brief is claimed
  // first only when that planning phrase IS the money question; a plan that merely mentions the brief ("keep
  // my revenue brief … — what needs fixing?") and a bare "what should I do next?" still plan.
  // (It had regressed to 'decision': tests/ronin-crm RC-route; tests/planning-question-route pins the other side.)
  if (command?.kind === 'revenue-brief' && REVENUE_NEXT_MOVE.test(transcript)) return 'crm';
  // A plan ABOUT our customers/pipeline isn't a read OF those records. The read
  // matchers below also see "what" + "our customers", so intent must win first.
  if (isPlanningQuestion(transcript)) return 'decision';
  const work = explicitWorkRequest(transcript);
  if (work && (isSnippetRequest(transcript) || !detectUnwiredMutation(unquotedRequest(transcript)))) return work;
  if (isCrmReadRequest(transcript) || command || engineCommand || asksAboutKnownCrmContact(transcript)) return 'crm';
  // Any other CRM tool the words clearly name (the CRM bridge's live catalog): in the CRM workspace a tool match is
  // enough; elsewhere it also takes a CRM word ("campaign", "belt", "newsletter" …) and a strong match.
  if (belongsToCrmBridge(transcript, workspace)) return 'crm';
  return null;
}

/** [WP5] WHY the regex router chose a route — chooseWorkflowRoute's precedence depends on it. */
export type WorkflowRouteReason =
  | 'precise' | 'engine' | 'unwired-mutation' | 'companion' | 'remark' | 'project' | 'imperative' | 'declarative' | 'reply'
  | 'question-shape' | 'substantive-fallback' | 'no-match';

export function inferWorkflowRoute(transcript: string, voiceIntent: string): GovernedWorkflowRoute {
  return inferWorkflowRouteDetailed(transcript, voiceIntent).route;
}

/** [WP5] Is a control-surface agent loop registered? Then the unwired device mutations have a governed lane. */
function controlSurfaceAgentPresent(): boolean {
  try { return Boolean(getControlService(CS_KEYS.agent)); } catch { return false; }
}

export function inferWorkflowRouteDetailed(transcript: string, voiceIntent: string): { route: GovernedWorkflowRoute; reason: WorkflowRouteReason } {
  const engine = inferEngineRoute(transcript, voiceIntent);
  if (engine) return { route: engine, reason: preciseDeterministicRoute(transcript) === engine ? 'precise' : 'engine' };
  const lower = transcript.toLowerCase();
  // A high-risk mutation with NO governed lane (write user files, move money, change system
  // settings, install software) is caught HERE — after every wired mutation lane, BEFORE the
  // read/answer lanes. Money is ALWAYS default-denied (guarded-mutation; money is PROHIBITED on the
  // control surface too). [WP5] Filesystem / settings / install mutations have a governed lane when
  // the control-surface agent loop is registered (broker-proposed, owner-confirmed tool calls), so
  // they route to 'unknown' for the agent to claim; with no agent they stay default-denied.
  const mutation = detectUnwiredMutation(transcript);
  if (mutation) {
    return { route: mutation !== 'financial-transfer' && controlSurfaceAgentPresent() ? 'unknown' : 'guarded-mutation', reason: 'unwired-mutation' };
  }
  // FIRST-CLASS NO-TASK COMPANION. A clear companion turn ("let's just talk", "I've
  // been thinking about the harvest", "I had a rough day", "what do you think about
  // jazz") is a CONVERSATION, not a job. It runs BEFORE the research keyword check so
  // an incidental "today"/"latest" inside an emotional or reflective turn does not
  // misroute a companion chat into a web search — but AFTER every explicit engine lane,
  // so a real command ("look up the latest news", "build a site") is never stolen. The
  // recognizer excludes bare greetings, which the default path already handles.
  if (isCompanionNoTaskTurn(transcript)) return { route: 'conversation', reason: 'companion' };
  // SMALL TALK ("how's it going", "thanks", "nice one") is conversation, never a question for an engine
  // (2026-10-09: "how's it going" was routed to the question lane by its question shape).
  if (isSmallTalk(transcript)) return { route: 'conversation', reason: 'companion' };
  // The OPERATOR'S OWN DECISION ("what should I prioritize this week: the Maskadores launch or the CMSC
  // pitch?") is a decision even when it names a time. The research rule below fires on "this week" /
  // "today", and it sent that to a web search, which answered "I do not know" (sbench 2026-09-26). The
  // decision lane still grounds when it needs sources; an explicit research verb keeps its lane.
  if (/\b(should\s+(?:i|we)|what\s+should\s+(?:i|we)|prioriti[sz]e|which\s+(?:one\s+)?should\s+(?:i|we))\b/.test(lower)
    && !/\b(research|look\s+up|find\s+out|investigate|news)\b/.test(lower)) return { route: 'decision', reason: 'engine' };
  // [WP5] A request that NAMES a project/program/workspace/repo keeps the project lane (the legacy
  // voice intent now requires that noun, so a bare "open Notes" is no longer a project request).
  if (voiceIntent === 'CREATE_PROJECT' || voiceIntent === 'LOAD_PROJECT') return { route: 'project', reason: 'project' };
  // [WP5] A laptop/device IMPERATIVE is a task — never researched because it says "today" or
  // "current". A live-site edit ("make the header navy") keeps its CodeGen lane below.
  if (isLaptopImperative(transcript) && !isImperativeSiteEdit(transcript)) return { route: 'unknown', reason: 'imperative' };
  // [WP5] A REMARK asks for nothing ("I just watched a reel about tacos, it was hilarious"): conversation.
  // Before the research rule, so the "today" in "I went to the gym today, it felt great" is not a news
  // query, and before the declarative fallback, which would file it as a request no lane handled.
  if (isRemark(transcript)) return { route: 'conversation', reason: 'remark' };
  // CALC-VS-LOOKUP (TSS-native mirror of lib/fast-route.mjs): a cleanly computable question ("15% of 2400",
  // "convert 5 miles to km") is COMPUTED locally on the question lane, never researched — a stray "today" or
  // "latest" must not send arithmetic to the web. Strict by construction (computeAnswer returns null on
  // anything that isn't unambiguously computable), so a word problem or a real lookup still reaches research.
  if (isComputableQuestion(transcript)) return { route: 'question', reason: 'question-shape' };
  if (/\b(research|look\s+up|find\s+out|investigate|latest|current|recent|source|news|update|happen\w*|today|yesterday|this\s+(?:week|month|year))\b/.test(lower)) return { route: 'research', reason: 'engine' };
  if (voiceIntent === 'REQUEST_DECISION' || /\b(decide|decision|recommend|should\s+i|what\s+should)\b/.test(lower)) return { route: 'decision', reason: 'engine' };
  if (voiceIntent === 'ASK_BRIEFING' || voiceIntent === 'CHECK_COMPLETION') return { route: 'project', reason: 'project' };
  // An imperative edit to the remembered site ("make the header navy", "change the
  // hero to dark") is a MODIFY of the active site, not a question. Route it to CodeGen
  // so the active-site edit rescue can apply it. Otherwise the broad three-word
  // substantive-subject fallback below classifies it as 'question', the informational
  // lane answers it, and — because that rescue is guarded by `!answered` — the edit is
  // lost to web research (reproduced by tests/voice-edit-live). Runs AFTER every explicit
  // engine lane, so it only catches edits that would otherwise fall to the answer fallback.
  if (isImperativeSiteEdit(transcript)) return { route: 'codegen', reason: 'engine' };
  // A QUESTION IS ANSWERED, NOT ROUTED. Checked after the engine verbs so
  // "should I raise prices" still reaches the decision engine, and before
  // 'unknown' so a plain question stops being met with "which workflow did you
  // mean?".
  if (looksLikeQuestion(transcript)) return { route: 'question', reason: 'question-shape' };
  // A substantive declarative SUBJECT is a topic to research/answer, not an ambiguous
  // command. Route it to the informational answer lane (which grounds + reaches out)
  // instead of 'unknown' (the canned "which workflow did you mean?" capability blurb).
  // [WP5] ...but only a TOPIC (a noun phrase: "the history of the transistor"). A reply to a
  // proposal ("yes, go ahead") and a declarative ("I want a pizza", "my goal this quarter is …")
  // are not questions: they go to 'unknown', where a pending proposal, the agent or an honest
  // capability-gap reply handles them.
  if (looksLikeSubstantiveSubject(transcript)) {
    if (looksLikeReplyUtterance(transcript)) return { route: 'unknown', reason: 'reply' };
    if (looksDeclarative(transcript)) return { route: 'unknown', reason: 'declarative' };
    return { route: 'question', reason: 'substantive-fallback' };
  }
  if (voiceIntent === 'UNKNOWN') return { route: 'unknown', reason: 'no-match' };
  return { route: 'conversation', reason: 'no-match' };
}

/** The engine lanes, in their original order. Returns null where the task/answer tail takes over. */
function inferEngineRoute(transcript: string, voiceIntent: string): GovernedWorkflowRoute | null {
  const lower = transcript.toLowerCase();
  // [WP5] Browser / window control is a device task before any tool grammar reads it: "go to
  // youtube.com" is not a God's-Eye place and "open github.com in Chrome" is not a third-party web
  // lookup to research. Narrow by construction: a whole-utterance domain navigation, or a zoom/scroll
  // aimed at the page/window. (Returns 'unknown' — the route the control-surface agent claims.)
  if (isBrowserOrWindowImperative(transcript)) return 'unknown';
  // The components Solomon knows it lacks ("what are you missing", "find an open-source component for …") are
  // answered from its own gap specs and saved searches — before tool discovery (research) and the snippet/CRM
  // grammars can read "find … component" as a web question. Narrow by construction (parseCapabilitySearchAsk).
  if (isCapabilitySearchRequest(transcript)) return 'introspection';
  // "What connectors do I still need and where do I set them up?" — Solomon's own connector readiness registry
  // (connector-status-report.ts), never the web. A CRM read the words also fit stays with the operator's records.
  if (isConnectorStatusRequest(transcript) && preciseDeterministicRoute(transcript) !== 'crm') return 'introspection';
  // Solomon's OWN build/release state is answered from Solomon's state — before any engine or the
  // web can take it. Narrow by construction (isSelfInspectionRequest) so no existing command moves.
  if (isSelfInspectionRequest(transcript)) return 'introspection';
  // "Are you mature enough to be cloned into Kingmaker?" — Solomon's own readiness, read from its gate.
  if (isSelfReadinessQuestion(transcript)) return 'introspection';
  // Self-capability / what-is-broken questions are answered from Solomon's OWN live cross-layer
  // self-assessment (never the web, never an engine). Sibling to self-inspection and BEFORE the
  // question/research/weather fallbacks so "what can you do" / "what's broken" never reach grounding.
  if (isSelfAssessmentRequest(transcript)) return 'introspection';
  // What Solomon itself MADE ("show me the websites you built recently", "what have you made", "your recent
  // work") is read from its own artifact store and workflow board (own-work-recall.ts) — never researched.
  // Live 2026-10-05 it fell to the question lane, was web-searched (rfc-editor.org) and withheld as ungrounded;
  // "show me your recent work" read as a 3-D world. Before the world/research grammars and the CRM records.
  if (isOwnWorkRequest(transcript)) return 'introspection';
  // "Give a breakdown of your most recent failures" — Solomon's own failure record, read from its ledgers
  // (self-failure-report.ts), never researched on the web. A CRM read the own-record matchers claim ("what did
  // you miss in my pipeline", "what did you get wrong on my leads") stays with the operator's records.
  if (isSelfFailureHistoryRequest(transcript) && preciseDeterministicRoute(transcript) !== 'crm') return 'introspection';
  // "Show me the sources/articles you used" RE-DISPLAYS the last answer's evidence — it must run
  // BEFORE showcase/create so a request to SEE evidence can never launch a render, and before
  // research so it never triggers a fresh search.
  if (isEvidenceRecallRequest(transcript)) return 'evidence-recall';
  // A frustrated correction ("what the fuck, I wanted the articles, NOT the video generator") is
  // NOT a fresh command. Route it to the CONCRETE evidence-recall lane (not the give-up
  // 'conversation' route, which the weak semantic planner would override into crm/render): a
  // correction almost always means "you did the wrong thing — show me what I actually asked
  // about," so re-surfacing the last evidence is the safe, useful response. It NEVER searches
  // (its profanity would become the query) and NEVER creates (it would re-launch the rejected render).
  if (isCorrectionOrComplaint(transcript)) return 'evidence-recall';
  // A fault in Solomon's OWN function ("you're not recognizing your wake word… troubleshoot yourself") is
  // diagnosed from Solomon's own evidence — before the operator's records, any tool grammar, and the
  // research keywords ("nothing happens" is not a news query). After the correction lane, so a frustrated
  // "I wanted the articles, not the video — you're not listening" still re-surfaces the evidence.
  if (isSelfFaultReport(transcript)) return 'introspection';
  // The operator's OWN records (the CRM Solomon is plugged into: a named deal/contact, a pipeline read, a CRM
  // engine action) are resolved BEFORE any tool's grammar. Tools such as God's Eye or weather read loose
  // phrasing ("pull up <anything>") and cannot know which names are the operator's clients — only the CRM
  // matchers can. Asking them first is what sent "pull up the Valley Titans deal" to the live globe.
  const ownRecordRoute = preciseDeterministicRoute(transcript);
  if (ownRecordRoute) return ownRecordRoute;
  // Putting the owner's files into Google Drive ("put the backup files on my desktop into my google drive", "upload the
  // Q3 report to my drive in a folder called Finance") is the connector lane's: the control surface's files-into-Drive
  // step claims it before any lane runs (find → ask → read-back → yes), and without it the connector lane says honestly
  // what it cannot do. BEFORE the place grammars: live 2026-10-08 "… in their own folder labeled Ronin Programs in my
  // google drive …" was read as a place (the noun "drive" as a verb, "in their own folder" as a locative) and offered a
  // 3-D model. 'connector' is also a route the control agent never claims as a device task.
  if (isDriveRequest(transcript)) return 'connector';
  // A requested snippet may itself compare libraries/models. Those are instructions
  // for the code, rather than a separate tool-discovery question.
  if (isSnippetRequest(transcript)) return 'codegen';
  // Finding / recommending software ("find open source tools for …") is RESEARCH, before any engine
  // grammar can read "graphic design" as a poster or "on a Mac" as a place (tool-discovery.ts).
  if (isToolDiscoveryRequest(transcript)) return 'research';
  // AFTER the operator's own CRM records ("update the Quik Burrito deal" is a CRM action),
  // a MODIFY of a project that already exists on disk ("retheme the Quik Burrito website",
  // "add a catering section to Don José's site") is CodeGen's edit-existing lane, whatever
  // incidental nouns it carries — "logo", "menu", "online ordering", "update" must not send it
  // to the create, connector or research lanes. Resolution is against the real project folders
  // (existing-project-edit.ts), so no client name is ever hard-coded here.
  if (isExistingProjectEditRequest(transcript)) return 'codegen';
  // ARTCRAFT (open-source creative apps, artcraft/): the operator NAMED an ArtCraft app and asked it to act
  // ("FilmCraft, cut this clip to 15 seconds with captions", "PrintCraft, make a PDF of proposal.txt") or asked
  // for their status. Opt-in by name only, so no other create/render request moves; after tool discovery, so
  // "find tools like FilmCraft" stays research.
  if (isArtcraftRequest(transcript)) return 'create';
  // GAME ART (OpenToonz): an animated sprite / sprite sheet / walk cycle is a 2-D animation PRODUCTION on the
  // create lane — BEFORE showcase (whose "animate … the" grammar would take "animate the knight"), the Titan
  // motion lanes ("animated" → video) and the places/world grammar ("a knight walking"). A sale step for game
  // art ("list the knight sprite on itch.io") rides the same lane, where it can only become a proposal.
  if (isGameArtLaneRequest(transcript)) return 'create';
  // Live weather is a read-only QUESTION backed by a purpose-built acquisition
  // node. It must win before the broad research words "today/current/latest".
  if (isSatelliteImageryRequest(transcript)) return 'question';
  if (isLiveWeatherRequest(transcript)) return 'question';
  // "in Blender" names the selected renderer, not a place. A still request
  // must reach Titan before the broad real-place heuristic.
  if (/\bblender\b/i.test(transcript) && /\b(?:render|make|create|generate|produce)\b/i.test(transcript) && !TITAN_MOTION_NOUN.test(lower)) return 'create';
  // 3-D-FIRST FOR REAL PLACES (operator decision). A real-place request with a spatial verb
  // ("show me downtown Phoenix", "render the Chicago skyline") is CONSTRUCTED as a navigable 3-D
  // scene of the real place — BEFORE the flat 2-D live-map lane, which is now reserved for explicit
  // "flat/street map" asks. isWorldRequest excludes those explicit-2-D asks and creative-video asks,
  // so they still fall through to live-map / the video lane respectively. Runs after weather so
  // "show me the weather in Paris" stays a weather answer, not a render.
  // An EXPLICIT God's-Eye/real-evidence request ("a god's eye scene of downtown Phoenix") must reach
  // the SHOWCASE lane — where the resolve-or-HOLD gate publishes an honest HOLD when no governed
  // geospatial evidence is available — BEFORE the broad world route below, which builds a synthetic
  // scene with NO evidence gate and would silently substitute a fabricated world for a grounded ask.
  // GOD'S EYE LIVE SURFACE (operator 2026-09-25): "show me London", "use god's eye to show me real
  // life London", "scan it", "show me the cameras in Phoenix" drive the God's Eye console itself —
  // answered on the question lane like the ops map. Only a god's-eye SCENE BUILD ("build a god's eye
  // scene of …") falls through to the evidence-gated showcase render below.
  // FRESH-INSTALL GUARD (2026-09-30): ROUTE-01 holds only while God's Eye is INSTALLED (the one check
  // in gods-eye-install.ts). Not installed, "show me <place>" is answered on the question lane by the
  // live-map engine (governed-conversation-service maps it), and an explicit "god's eye" ask gets the
  // set-up offer — never a dead "not installed" pane. See decideGodsEyeRoute.
  if (decideGodsEyeRoute(transcript).lane !== 'none') return 'question';
  if (EXPLICIT_GODS_EYE_REQUEST.test(transcript)) return 'showcase';
  // The ops-map engine ("opportunities near me") is an informational location answer — classify it
  // BEFORE isWorldRequest so it never falls into the 3D-construction ('world') lane.
  if (isOpportunityMapRequest(transcript)) return 'question';
  // "taco shops near downtown Mesa" — a places question answered from OpenStreetMap (places-near.ts).
  if (isPlacesNearRequest(transcript)) return 'question';
  // "draft a text to Jared …" — a short draft is written locally in the answer lane (message-draft.ts),
  // BEFORE the connector lane, which owns the word "email"/"text messages".
  if (isShortDraftRequest(transcript)) return 'question';
  if (isWorldRequest(transcript)) return 'world';
  if (isLiveMapRequest(transcript)) return 'question';
  // BEFORE Fabrication, which owns the word "render" and would otherwise swallow
  // every "render my sunday roast" into a manufacturing plan. isShowcaseRequest
  // stands down whenever the request names a website, so this lane cannot take a
  // surface job off CodeGen — where such a request goes after that is the
  // existing router's business, not this one's.
  if (isShowcaseRequest(transcript)) return 'showcase';
  // Titan media creation (motion → showcase render, still image → create) BEFORE fabrication/question so
  // "make a movie scene / animate a video / generate an image" fires Titan instead of being researched.
  const titanRoute = titanMediaRoute(lower);
  if (titanRoute) return titanRoute;
  // BEFORE Fabrication (which owns "render") and BEFORE research/question — a
  // "make a poster / design a flyer / generate a logo" is a CREATE command that
  // must produce the artifact, not a topic to be researched. Requires a create
  // verb AND a flat-design noun, and stands down for video/reel (showcase) and
  // site/app (codegen) nouns, so it never steals another lane's job.
  if (isCreativeDesignRequest(transcript)) return 'create';
  // A choice question is answered by the decision engine BEFORE the noun-keyed engine lanes below
  // (connector owns "menu"/"stripe", codegen owns "cloudflare"), which would otherwise take it.
  // A CRM ENGINE ask beats the generic choice-question rule: "which skills should I use to build a restaurant site"
  // is a question for the operator's own skill library (recommend_stack), not an open decision to research —
  // it was routed to 'decision' and spent 24 s on web pages (measured 2026-09-25). The engine grammar is narrow
  // (owned records, named engine actions), so a real choice ("which laptop should I buy") still reaches decision.
  if (isCrmEngineCommand(transcript)) return 'crm';
  if (isChoiceQuestion(transcript)) return 'decision';
  // A recreation request that carries a URL is unambiguous — go to CodeGen and
  // ground from the fetched site. This runs BEFORE connector and fabrication so
  // "clone my Clover storefront https://old.com" and "recreate the site
  // https://x and render the hero dark" are not stolen by \bclover\b or \brender\b.
  if (HAS_HTTP_URL.test(transcript) && RECREATE_VERB.test(lower)) return 'codegen';
  if (firstBareHost(transcript) && RECREATE_VERB_STRONG.test(lower)) return 'codegen';
  // "create a document in my gmail/google account titled …" is a Google Docs create on the connector lane.
  if (isGoogleDocCreateRequest(transcript)) return 'connector';
  // SOMEONE ELSE'S public web presence (a URL/hostname, or "<Business>'s menu/links/page" the operator
  // does not claim with my/our) is web research. It runs BEFORE the connector nouns below, which cannot
  // tell whose "clover"/"menu" is meant and sent other businesses' public pages to the operator's own
  // connected accounts. Ownership (my/our) still reaches the connector. See third-party-web-lookup.ts.
  if (isThirdPartyWebLookup(transcript)) return 'research';
  // HIS OWN page on a platform he is signed into ("show my GitHub notifications", "check my Cloudflare dashboard")
  // is read in his Chrome on the research lane (browser-search.ts ownPlatformPage) — not an API connector, and
  // not a capability gap. Reads only: a change on the platform is never matched here.
  if (ownPlatformPage(transcript)) return 'research';
  if (/\b(?:clover|gmail|google\s+(?:drive|docs?|sheets?|calendar|contacts?|chat)|spreadsheet|inbox|email|text\s+messages?|sms|imessage|menu|register|point\s+of\s+sale|pos)\b/.test(lower)) return 'connector';
  // A NAMED third-party service with an action/possessive context is a connector task — even a
  // service I have no adapter for yet ("sync my Shopify inventory"), so the connector lane
  // can REALIZE the gap and name the missing connector instead of misrouting. Runs after the
  // built-in regex (which already routes those) and gates on action context inside recognize(),
  // so "build a Shopify store" (CodeGen) and "what is Shopify" (question) are not stolen.
  if (recognizeConnectorService(transcript)) return 'connector';
  // `fabricat` and `manufactur` are STEMS, so they carry \w* rather than the
  // trailing \b the whole-word alternatives share. Written as bare stems inside
  // `\b(...)\b` they could never fire: \b demands a boundary between the "t" of
  // "fabricat" and the "e" of "fabricate", and no such boundary exists mid-word.
  // The route was therefore reachable only through its incidental vocabulary
  // (render, cad, cnc), never through its own name — "fabricate an enclosure"
  // fell to 'unknown' and was answered by asking the operator whether they meant
  // a Fabrication plan.
  // Ambiguous mechanical PARTS ("bracket", "mount") route to Fabrication only with a fabrication
  // VERB — otherwise "tax bracket"/"tournament bracket"/"mount Everest" wrongly became fab jobs.
  if (/\b(?:fabricate|manufacture|make|build|design|model|3d\s*print\w*|mill|machine|cnc|weld|cut)\b/.test(lower)
    && /\b(bracket|mount|housing|gear|fixture|jig)\b/.test(lower)) return 'fabrication';
  // Unambiguous fabrication vocabulary stands on its own (no verb needed).
  if (/\b(fabricat\w*|manufactur\w*|bom|cad|render|toolpath|3d\s*print\w*|pcb|mechanical|cnc|weld|textile|garment|enclosure|chassis|flange|gusset|standoff)\b/.test(lower)) return 'fabrication';
  // The CRM's ENGINES ("run the autopilot", "underwrite the deal on 123 Main", "which skills should I use to build
  // a restaurant site", "how are my partners doing") — narrow, owned-record phrasings, checked BEFORE codegen so a
  // skill-library question that mentions "build a site" is answered from the library, not turned into a build.
  if (isCrmEngineCommand(transcript)) return 'crm';
  // A contact Solomon has already read from the CRM, asked about by name ("tell me about Iridescent Counseling"),
  // is answered from the CRM record — not researched on the web.
  if (asksAboutKnownCrmContact(transcript)) return 'crm';
  // A how-to question wants the way to do it, never a build offer (isHowToQuestion).
  const howTo = isHowToQuestion(transcript);
  if (!howTo && looksLikeBuildRequest(lower)) return 'codegen';
  // No-URL recreation: "rebuild my website", "recreate our homepage". Requires an
  // unambiguous web-surface noun so "copy this page of my notebook" / "rebuild my
  // car engine" do NOT become website builds.
  if (!howTo && RECREATE_VERB.test(lower) && WEB_SURFACE_NOUN.test(lower)) return 'codegen';
  // A question about the operator's OWN records ("who are my most recent leads?") is read from the
  // CRM. The regex below only knows singular nouns, so the plural fell through to research on the
  // word "recent" and was answered from the web (measured 2026-09-23). Narrow by construction
  // (possessive/recency + read cue, no write verb), so "how do I get more customers" is untouched.
  if (isCrmReadRequest(transcript)) return 'crm';
  // Commands on a named record ("move Valley Titans to proposal", "add a note to Pizza Studio: …",
  // "pull up the Quik Burrito deal") and pipeline questions carry no generic CRM keyword either.
  if (isCrmCommand(transcript)) return 'crm';
  // The bare-noun net stays narrow on purpose: 'message' is NOT in it. Any long text that
  // merely MENTIONS a message ("list every instruction I gave you in this message") was
  // claimed as a CRM command by that one word and never reached the brain (4.3 gauntlet,
  // 2026-10-25). Real message work is claimed above by the comms/connector matchers
  // ("text messages", "sms", "email", the CRM command grammar) — a bare "message" names
  // no CRM record, action or read.
  if (/\b(crm|customer|lead|queue|follow[- ]?ups?|appointment|pipeline)\b/.test(lower)) return 'crm';
  // [WP5] The task/answer tail (unwired mutations, companion, decision, research, project, question
  // and the substantive fallback) lives in inferWorkflowRouteDetailed, where each route carries WHY.
  void voiceIntent;
  return null;
}

function routeRequiresConfirmation(route: GovernedWorkflowRoute, authority: SolomonVoiceAuthority): boolean {
  if (authority === 'BLOCKED') return true;
  // Routing is classification, not authorization. A recognized request enters
  // its engine immediately; the engine's action policy evaluates the concrete
  // read/write/deploy/fabricate operation. This removes the old blanket wall
  // that made Solomon ask permission merely to start useful work.
  return route === 'unknown';
}

function authorityFor(route: GovernedWorkflowRoute, baseAuthority: SolomonVoiceAuthority): SolomonVoiceAuthority {
  if (baseAuthority === 'BLOCKED') return 'BLOCKED';
  if (route === 'unknown') return 'REQUIRES_CONFIRMATION';
  // A successfully classified read-only answer has no side effect to authorise.
  // The legacy voice-intent vocabulary deliberately returns UNKNOWN for ordinary
  // questions such as "what time is it?"; carrying that base authority forward
  // made a correctly routed and proven answer look like it still needed approval.
  return 'CUSTOMER_SAFE';
}

function routeLabel(route: GovernedWorkflowRoute): string {
  switch (route) {
    case 'crm':
      return 'CRM';
    case 'question':
      return 'Answer';
    case 'codegen':
      return 'CodeGen';
    case 'fabrication':
      return 'Fabrication';
    case 'world':
      return 'World';
    case 'connector':
      return 'Connector';
    case 'project':
      return 'Project';
    case 'create':
      return 'Create';
    case 'render':
      return 'Render';
    case 'introspection':
      return 'Self-check';
    case 'guarded-mutation':
      return 'Refused';
    default:
      return route.charAt(0).toUpperCase() + route.slice(1);
  }
}

function buildResponsePlain(input: {
  transcript: string;
  route: GovernedWorkflowRoute;
  authority: SolomonVoiceAuthority;
  confirmationRequired: boolean;
  voiceResponsePlain: string;
  unknown: string[];
  sourceMode: 'LOCAL_ONLY' | 'GOVERNED_ONLINE';
}): string {
  if (!input.transcript) {
    return 'I need a transcript before I can route this through Solomon governance.';
  }

  if (input.route === 'unknown') {
    // One short question the operator can answer in a word — the answer runs the request
    // (pending-intent resolveRouteClarification). Nothing has run yet, so there is nothing to disclaim.
    return "I heard you, but I can't tell which engine that's for. Say research, decision, CRM, CodeGen, fabrication, or project, and I'll run it.";
  }

  const proofLine = input.sourceMode === 'GOVERNED_ONLINE'
    ? 'Governed online source proof is attached.'
    : 'No internet evidence is attached to this turn.';

  if (input.confirmationRequired) {
    return [
      `${routeLabel(input.route)} route identified.`,
      input.voiceResponsePlain,
      proofLine,
      'Confirmation is required before any risky workflow mutation or external action.',
      'No autonomous execution was performed.',
    ].join(' ');
  }

  // [WP5] This notice is written BEFORE anything is dispatched, so it must never claim that work
  // "started". It says which lane was selected and that nothing has run; the engine's own report
  // replaces it whenever a lane actually does something.
  if (input.route === 'conversation') return "I'm listening. Nothing was run on this turn.";
  if (input.route === 'project' && input.voiceResponsePlain.trim()) return input.voiceResponsePlain.trim();
  return [
    `${routeLabel(input.route)} route selected for: "${input.transcript.slice(0, 180)}${input.transcript.length > 180 ? '...' : ''}".`,
    proofLine,
    'Nothing has run on this turn yet.',
  ].join(' ');
}

export function processGovernedVoiceWorkflow(input: GovernedVoiceWorkflowInput): GovernedVoiceWorkflowResponse {
  const transcript = clean(input.transcript);
  const sourceProofIds = normalizedSourceProofIds(input.sourceProofIds);
  const onlineProofAvailable = input.internetUsed === true && sourceProofIds.length > 0;
  const sourceMode: GovernedVoiceWorkflowTruthState['sourceMode'] = onlineProofAvailable ? 'GOVERNED_ONLINE' : 'LOCAL_ONLY';

  if (!transcript) {
    const responsePlain = buildResponsePlain({
      transcript,
      route: 'unknown',
      authority: 'BLOCKED',
      confirmationRequired: true,
      voiceResponsePlain: '',
      unknown: ['transcript'],
      sourceMode,
    });
    const languageMetadata = resolveLanguageRuntimeMetadata(
      {
        query: transcript,
        language: input.language,
        preferredLanguage: input.preferredLanguage,
        locale: input.locale,
      },
      { answer: responsePlain },
    );
    return {
      transcript,
      mode: input.mode,
      intent: 'UNKNOWN',
      authority: 'BLOCKED',
      workflowRoute: 'unknown',
      confirmationRequired: true,
      responsePlain,
      nextActions: ['Provide an editable transcript before submitting.'],
      truthState: {
        sourceMode,
        internetUsed: false,
        memoryUsed: input.memoryUsed === true,
        uploadedContextUsed: input.uploadedContextUsed === true,
        sourceProofIds,
        confidence: 0,
        known: ['No transcript was submitted.'],
        assumed: [],
        unknown: ['transcript', 'intent', 'workflow route'],
        requiredProof: ['Editable transcript'],
        limitations: ['Solomon did not classify or execute an empty request.'],
      },
      languageMetadata,
      governance: {
        governanceFlags: ['FAIL_CLOSED_EMPTY_TRANSCRIPT', 'NO_AUTO_EXECUTION', 'TRUTH_METADATA_ATTACHED'],
        changeMindClause: 'I would change this response after the operator submits an editable transcript.',
      },
    };
  }

  // GARBAGE / NON-QUESTION GATE (defense-in-depth behind mute-to-commit) — a transcript that resolves to
  // ambient noise rather than a request is answered with a "say that again" prompt and NEVER classified,
  // reached-out, or executed. Route 'unknown' keeps it out of the informational lane (see
  // isInformationalAnswerRoute in governed-conversation-service), so groundAnswer is never invoked.
  if (isUnintelligibleTranscript(transcript)) {
    const responsePlain = "I didn't catch that — it came through as noise rather than a request. Say it again when you're ready.";
    const languageMetadata = resolveLanguageRuntimeMetadata(
      { query: transcript, language: input.language, preferredLanguage: input.preferredLanguage, locale: input.locale },
      { answer: responsePlain },
    );
    return {
      transcript,
      mode: input.mode,
      intent: 'UNKNOWN',
      authority: 'BLOCKED',
      workflowRoute: 'unknown',
      confirmationRequired: true,
      responsePlain,
      nextActions: ['Say it again — I only act on a clear request.'],
      truthState: {
        sourceMode,
        internetUsed: false,
        memoryUsed: input.memoryUsed === true,
        uploadedContextUsed: input.uploadedContextUsed === true,
        sourceProofIds,
        confidence: 0,
        known: ['The captured audio did not resolve to an intelligible request.'],
        assumed: [],
        unknown: ['transcript', 'intent', 'workflow route'],
        requiredProof: ['A clear, intelligible request'],
        limitations: ['Solomon did not classify, reach out, or execute on an unintelligible request.'],
      },
      languageMetadata,
      governance: {
        governanceFlags: ['FAIL_CLOSED_UNINTELLIGIBLE_TRANSCRIPT', 'NO_AUTO_EXECUTION', 'NO_REACH_OUT', 'TRUTH_METADATA_ATTACHED'],
        changeMindClause: 'I would answer once the operator restates an intelligible request.',
      },
    };
  }

  const voice = processSolomonVoiceCommand({
    tenantId: input.tenantId,
    transcript,
  });
  const regex = inferWorkflowRouteDetailed(transcript, voice.command.intent);
  const route = input.readOnlyBrowserTool === true
    ? 'question'
    : chooseWorkflowRoute(regex.route, input.semanticRoute, input.semanticConfidence, { transcript, regexReason: regex.reason, rescueOnly: input.semanticRescueOnly === true });
  const authority = authorityFor(route, voice.command.authority);
  const confirmationRequired = routeRequiresConfirmation(route, authority);
  const unknown: string[] = [];
  const requiredProof: string[] = [];
  const limitations: string[] = [];

  if (route === 'unknown') {
    unknown.push('intended workflow route');
    requiredProof.push('Operator clarification of intended workflow');
  }
  if (input.internetUsed === true && !onlineProofAvailable) {
    unknown.push('verifiable online source evidence');
    requiredProof.push('Governed online source proof ID');
    limitations.push('Internet use was requested or indicated, but no source proof was attached; this response stays LOCAL_ONLY.');
  }
  if (!input.uploadedContextUsed) {
    limitations.push('No uploaded context was used for this turn.');
  }
  if (!input.memoryUsed) {
    limitations.push('No governed memory was used for this turn.');
  }
  if (confirmationRequired) {
    requiredProof.push('Explicit operator confirmation before mutation or external action');
  }

  const known = [
    `Transcript submitted by ${input.mode}.`,
    `Intent classified as ${voice.command.intent}.`,
    `Workflow route classified as ${route}.`,
    `Authority classified as ${authority}.`,
  ];
  if (onlineProofAvailable) known.push(`Source proof IDs attached: ${sourceProofIds.join(', ')}.`);

  const assumed = [
    'The transcript is the operator-approved editable text submitted by the UI.',
  ];

  const confidence = Math.max(0, Math.min(1, voice.command.confidence / 100));
  const responsePlain = buildResponsePlain({
    transcript,
    route,
    authority,
    confirmationRequired,
    voiceResponsePlain: voice.responsePlain,
    unknown,
    sourceMode,
  });
  const languageMetadata = resolveLanguageRuntimeMetadata(
    {
      query: transcript,
      language: input.language,
      preferredLanguage: input.preferredLanguage,
      locale: input.locale,
    },
    { answer: responsePlain },
  );

  return {
    transcript,
    mode: input.mode,
    intent: voice.command.intent,
    authority,
    workflowRoute: route,
    confirmationRequired,
    responsePlain,
    nextActions: [
      ...voice.nextActions,
      ...(confirmationRequired ? ['Collect explicit confirmation before any governed mutation or external action.'] : []),
      ...(route === 'unknown' ? ['Ask a clarifying workflow-routing question.'] : []),
    ],
    truthState: {
      sourceMode,
      internetUsed: onlineProofAvailable,
      memoryUsed: input.memoryUsed === true,
      uploadedContextUsed: input.uploadedContextUsed === true,
      sourceProofIds,
      confidence,
      known,
      assumed,
      unknown,
      requiredProof,
      limitations,
    },
    languageMetadata,
    governance: {
      governanceFlags: [
        'NO_FAKE_INTERNET',
        'NO_FAKE_MEMORY',
        'NO_AUTO_EXECUTION',
        'VOICE_AND_TEXT_SHARED_GOVERNED_PATH',
        'TRUTH_METADATA_ATTACHED',
        ...(confirmationRequired ? ['CONFIRMATION_REQUIRED'] : []),
        ...(route === 'fabrication' ? ['FABRICATION_PLANNING_ONLY_UNLESS_PROVEN'] : []),
      ],
      changeMindClause: 'I would change this response if governed source proof, uploaded context, memory, operator confirmation, or workflow output changes the verified record.',
    },
  };
}

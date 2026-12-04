// LONG-FORM NO-TASK COMPANION MODE — Solomon as a colloquial companion, not a tool.
//
// Every other lane in the router exists to DO something: build, research, fetch,
// decide, fabricate. This lane exists to do NOTHING but talk. A no-task turn —
// "let's just chat", "keep me company", "I've been thinking about the harvest",
// "I had a rough day", "what do you think about jazz" — needs no artifact, no
// action, no confirmation. It is accepted as-is and routed to the COMPANION PATH,
// where Solomon holds an extended, natural conversation grounded in the operator's
// OWN knowledge base rather than a web search.
//
// ── DOCTRINE ────────────────────────────────────────────────────────────────────
//   * NO TASK REQUIRED. This is the whole point: a conversational turn is first-class,
//     not a fallback for "couldn't classify". It never triggers a mission, never asks
//     "which workflow did you mean", never needs approval.
//   * LOCAL-FIRST, KB-GROUNDED. Colloquial chat draws on the sovereign knowledge base
//     (local corpus), never a web reach-out — a companion conversation stays on the
//     operator's own machine. Grounding is OPTIONAL enrichment; an ungrounded turn is
//     still answered warmly.
//   * NEVER FABRICATE. The composer weaves in ONLY knowledge-base hits that were
//     actually returned (title + a short extract it was given). It never invents a
//     source, a fact, or a memory. No hits → it simply converses without pretending.
//   * PERSONALIZE-ONLY. A recognized speaker (voiceprint) may be addressed by name,
//     but recognition never gates the conversation.
//
// The classifier is deterministic (regex, no model call) so routing is instant and
// predictable, mirroring conversationTurnClassifier. The KB search is INJECTED so the
// classify → route → compose logic is fully testable without the vector store.
//
// ── VOICE DEPTH ──────────────────────────────────────────────────────────────────
// A companion that feels HUMAN over a long conversation needs three things this module
// now supplies deterministically (no model, so it stays testable and local):
//   (a) a WARM, WISE, PLAIN-SPOKEN persona — the "wise grandad who knows everything":
//       unhurried, kind, never a status-reader. Openers/closers carry that voice.
//   (b) TURN-TO-TURN CONTINUITY — the composer is handed the conversation thread and
//       references earlier turns truthfully ("earlier you were telling me about …"),
//       drawing ONLY on words the operator actually said, never inventing a callback.
//   (c) NATURAL, TTS-READY PHRASING — companionVoiceText runs the reply through the same
//       spoken-text normalization the synthesis path uses, so Kokoro/say speaks clean,
//       warm clauses with real sentence pacing, never a clipped boilerplate line.

import { normalizeSpokenText, tightenForSpeech } from './voice-text-normalize.js';
import { resolveAssistantIdentity } from './assistant-identity.js';

export type CompanionTurnKind =
  | 'greeting'
  | 'companion-invite'
  | 'topic-chat'
  | 'reflection'
  | 'opinion'
  | 'about-solomon'
  | 'none';

export interface CompanionClassification {
  /** TRUE when this turn is a no-task companion turn belonging on the companion path. */
  isCompanion: boolean;
  kind: CompanionTurnKind;
  /** TRUE when the turn invites an EXTENDED, colloquial conversation (not a one-line hello). */
  longForm: boolean;
  /** The phrase that matched, for a truthful audit line. */
  matched: string;
  /** A short, operator-facing reason for the routing decision. */
  reason: string;
}

// An open invitation to just talk — the clearest no-task signal there is.
const COMPANION_INVITE =
  /\b(?:let'?s\s+(?:just\s+)?(?:talk|chat|catch\s*up|hang\s*out)|can\s+we\s+(?:just\s+)?(?:talk|chat)|talk\s+to\s+me|chat\s+with\s+me|keep\s+me\s+company|i\s+(?:just\s+)?(?:want|wanna|need)\s+to\s+(?:talk|chat|vent)|let'?s\s+have\s+a\s+(?:conversation|chat))\b/i;

// "Let's talk about X" / "I've been thinking about X" — a topic to DISCUSS, not research.
const COMPANION_TOPIC_CHAT =
  /\b(?:let'?s\s+(?:talk|chat)\s+about|can\s+we\s+talk\s+about|i(?:'?ve|\s+have)\s+been\s+thinking\s+about|i\s+keep\s+thinking\s+about|i\s+was\s+thinking\s+about)\b/i;

// A reflective / emotional turn — the operator sharing state, wanting to be heard.
// "i'm feeling…" / "i feel…" are strong signals on their own (the emotion word may be
// separated by filler — "feeling a bit lonely"); a bare "i'm <emotion>" also counts,
// allowing a short intensifier in front of the emotion.
const COMPANION_REFLECTION =
  /\b(?:i'?m\s+feeling\b|i\s+feel\b|i'?ve\s+been\s+feeling\b|i'?m\s+struggling\b|i'?m\s+(?:(?:a\s+bit|really|so|very|kind\s+of|kinda|pretty|quite)\s+)?(?:lonely|stressed|tired|exhausted|sad|down|happy|excited|anxious|overwhelmed|bored|nervous|worried|frustrated|content)\b|i\s+had\s+(?:a|an)\s+(?:rough|long|good|bad|great|terrible|hard|tough|wonderful)\s+day)/i;

// An opinion / preference exchange — inherently conversational, not a factual lookup.
const COMPANION_OPINION =
  /\b(?:what\s+do\s+you\s+think(?:\s+(?:about|of))?|how\s+do\s+you\s+feel\s+about|your\s+(?:thoughts?|opinion|take)\s+on|do\s+you\s+(?:like|prefer|enjoy|believe))\b/i;

// Small talk directed at Solomon itself.
const COMPANION_ABOUT_SELF =
  /\b(?:tell\s+me\s+about\s+(?:yourself|your\s+day)|who\s+are\s+you|what\s+are\s+you|how\s+(?:are\s+you\s+(?:feeling|doing)|do\s+you\s+feel|have\s+you\s+been)|what'?s\s+on\s+your\s+mind)\b/i;

// Pure greeting / hello — companion, but short-form (one warm line, not a discussion).
const COMPANION_GREETING =
  /^\s*(?:hi|hello|hey|yo|sup|howdy|greetings|good\s*(?:morning|afternoon|evening)|how\s*(?:are\s*you|'?s\s*it\s*going)|what'?s\s*up)\b[\s.!?,]*$/i;

/**
 * Classify a turn as a no-task companion turn (or not). Deterministic and precise:
 * it fires only on clear companion markers so it never steals a genuine command or a
 * factual question. Ordered strongest-signal-first.
 */
export function classifyCompanionTurn(rawTranscript: string): CompanionClassification {
  const t = String(rawTranscript || '').trim();
  if (!t) return { isCompanion: false, kind: 'none', longForm: false, matched: '', reason: 'Empty turn.' };

  const tests: Array<{ re: RegExp; kind: CompanionTurnKind; longForm: boolean; reason: string }> = [
    // Topic-chat is checked BEFORE invite: "let's talk ABOUT x" is a topic to discuss,
    // and its "let's talk" prefix would otherwise be claimed by the bare-invite pattern.
    { re: COMPANION_TOPIC_CHAT, kind: 'topic-chat', longForm: true, reason: 'A topic to talk through together, not a research request.' },
    { re: COMPANION_INVITE, kind: 'companion-invite', longForm: true, reason: 'An open invitation to just talk — no task, companion path.' },
    { re: COMPANION_REFLECTION, kind: 'reflection', longForm: true, reason: 'A reflective turn — Solomon listens and converses, no task.' },
    { re: COMPANION_OPINION, kind: 'opinion', longForm: true, reason: 'An opinion exchange — inherently a conversation, not a lookup.' },
    { re: COMPANION_ABOUT_SELF, kind: 'about-solomon', longForm: false, reason: 'Small talk directed at Solomon — companion path.' },
  ];
  for (const test of tests) {
    const hit = test.re.exec(t);
    if (hit) {
      return { isCompanion: true, kind: test.kind, longForm: test.longForm, matched: hit[0].trim(), reason: test.reason };
    }
  }
  const greet = COMPANION_GREETING.exec(t);
  if (greet) {
    return { isCompanion: true, kind: 'greeting', longForm: false, matched: greet[0].trim(), reason: 'A greeting — a warm one-line reply, companion path.' };
  }
  return { isCompanion: false, kind: 'none', longForm: false, matched: '', reason: 'Not a companion turn.' };
}

/**
 * The router-facing predicate. A bare GREETING is deliberately EXCLUDED here: greetings
 * are already handled gracefully by the default conversation path and by the comms
 * morning-briefing trigger, so promoting them in the router would risk stealing those.
 * The router hook only claims the unambiguous no-task companion turns (invite / topic /
 * reflection / opinion / about-Solomon) that would otherwise be misrouted to research or
 * the question lane by an incidental keyword.
 */
export function isCompanionNoTaskTurn(transcript: string): boolean {
  const c = classifyCompanionTurn(transcript);
  return c.isCompanion && c.kind !== 'greeting';
}

// ── KB-grounded colloquial composer ─────────────────────────────────────────────

/** One knowledge-base hit as the companion composer consumes it. All fields optional;
 *  the composer weaves in only what is present and never invents any of them. */
export interface CompanionKnowledgeHit {
  title?: string;
  text?: string;
  url?: string;
}

/** Injected knowledge-base search over the LOCAL corpus. Returns [] when nothing matches. */
export type CompanionKnowledgeSearch = (query: string) => Promise<CompanionKnowledgeHit[]> | CompanionKnowledgeHit[];

/** One earlier turn in the conversation thread, as the composer remembers it. */
export interface CompanionTurn {
  /** What the operator said on that turn. */
  transcript: string;
  /** What Solomon replied (optional — the callback draws on the operator's words, not Solomon's). */
  spokenText?: string;
}

export interface CompanionReplyInput {
  transcript: string;
  classification?: CompanionClassification;
  /** Optional local KB search — when provided and it returns hits, the reply draws on them. */
  knowledgeSearch?: CompanionKnowledgeSearch;
  /** Optional enrolled speaker name (personalize-only). */
  speakerName?: string | null;
  /** Prior turns in THIS conversation, oldest first. When present, the reply references the earlier
   *  thread so a long conversation stays coherent — turn 3 can call back to turn 1. */
  history?: CompanionTurn[];
}

// Conversational filler that carries no topic — never surfaced as a "what you were talking about"
// callback. Everything else of length ≥ 4 is treated as a real subject the operator raised.
const COMPANION_STOPWORDS = new Set<string>([
  'about', 'been', 'being', 'that', 'this', 'they', 'them', 'then', 'there', 'here', 'have', 'having',
  'with', 'your', 'yours', 'mine', 'just', 'really', 'today', 'tonight', 'thing', 'things', 'stuff',
  'want', 'wanna', 'need', 'know', 'think', 'thinking', 'talk', 'talking', 'feel', 'feeling', 'felt',
  'like', 'kind', 'kinda', 'sort', 'much', 'more', 'some', 'what', 'when', 'where', 'which', 'would',
  'could', 'should', 'from', 'into', 'over', 'were', 'will', 'ever', 'even', 'also', 'very', 'still',
  'come', 'goes', 'going', 'gonna', 'keep', 'keeps', 'told', 'tell', 'said', 'says', 'good', 'bad',
  'day', 'days', 'rough', 'long', 'hard', 'tough', 'great', 'nice', 'okay', 'well', 'right',
]);

/** Salient subject terms the operator actually said — the raw material for a truthful callback. */
export function companionSalientTerms(text: string): string[] {
  return [...new Set(String(text || '').toLowerCase().match(/[a-z']{4,}/g) ?? [])]
    .map((word) => word.replace(/'s$/, ''))
    .filter((word) => word.length >= 4 && !COMPANION_STOPWORDS.has(word));
}

/**
 * Build a truthful continuity callback from the conversation thread. It surfaces a subject the operator
 * raised in an EARLIER turn that the CURRENT turn is not already about — so turn 3 naturally references
 * turn 1. Draws ONLY on the operator's own earlier words (never Solomon's reply, never invented). Returns
 * '' when there is no earlier thread, or the current turn already covers the same ground.
 */
export function companionContinuityCallback(current: string, history: CompanionTurn[] | undefined): string {
  if (!Array.isArray(history) || history.length === 0) return '';
  const currentTerms = new Set(companionSalientTerms(current));
  // Oldest turn first — the callback reaches back to where the conversation began.
  for (const turn of history) {
    const priorTerms = companionSalientTerms(turn.transcript).filter((term) => !currentTerms.has(term));
    if (priorTerms.length > 0) {
      const topic = priorTerms.slice(0, 2).join(' and ');
      return `Earlier you were telling me about ${topic}, and I've kept it with me.`;
    }
  }
  return '';
}

export interface CompanionReply {
  ok: true;
  path: 'companion';
  kind: CompanionTurnKind;
  longForm: boolean;
  /** The colloquial spoken reply. */
  spokenText: string;
  /** TTS-READY rendering of spokenText — run through the same spoken-text normalization the synthesis
   *  path uses, so any engine (Kokoro/say) speaks clean, warm clauses with natural pacing. */
  voiceText: string;
  /** The persona the reply is voiced in — a warm, wise, plain-spoken companion. */
  persona: 'wise-companion';
  /** TRUE when the reply referenced an earlier turn in the thread (continuity). */
  referencedEarlierTurn: boolean;
  /** Only the KB hits actually woven in (title + url), for a truthful evidence trail. */
  groundedFrom: Array<{ title: string; url: string }>;
  usedKnowledgeBase: boolean;
  /** No task, no action, no confirmation — the companion contract, made explicit. */
  requiresTask: false;
  requiresConfirmation: false;
  disclosure: string;
}

function trimExtract(text: string, cap = 200): string {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, cap);
}

/**
 * Compose a warm, colloquial companion reply. When a KB search is provided and returns
 * hits, it grounds the reply in the operator's own library (weaving in a real title +
 * extract it was handed) — never fabricated. Deterministic phrasing so the companion
 * path is testable without a model.
 */
export async function composeCompanionReply(input: CompanionReplyInput): Promise<CompanionReply> {
  const classification = input.classification ?? classifyCompanionTurn(input.transcript);
  const kind = classification.kind === 'none' ? 'topic-chat' : classification.kind;
  const name = String(input.speakerName || '').trim();
  const greetName = name ? `, ${name}` : '';

  // Local KB grounding — optional enrichment, local-only, never fabricated.
  let hits: CompanionKnowledgeHit[] = [];
  if (input.knowledgeSearch) {
    try {
      const raw = await input.knowledgeSearch(input.transcript);
      hits = Array.isArray(raw) ? raw.filter((h) => h && (h.title || h.text)) : [];
    } catch {
      hits = [];
    }
  }
  const grounded = hits.slice(0, 2).map((h) => ({
    title: String(h.title || h.url || 'a note in your library').trim(),
    url: String(h.url || '').trim(),
    extract: trimExtract(h.text || ''),
  }));

  // The WISE-COMPANION voice: warm, unhurried, plain-spoken — the grandad who has all the time in the
  // world for you. Short sentences give the TTS natural pacing; the tone never reads as a status update.
  const opener = ((): string => {
    switch (kind) {
      case 'greeting': return `Hey${greetName}. Good to hear from you.`;
      case 'companion-invite': return `Sure${greetName} — pull up a chair. No agenda, just talking.`;
      // Mannerisms, not therapy-speak (operator 2026-10-09: "empathy is a bit much"): plain, warm, brief.
      case 'reflection': return `Yeah? Talk to me${greetName} — what's going on?`;
      case 'opinion': return `Happy to turn it over with you${greetName}. Let's think it through, slow and easy.`;
      // He introduces himself by the name he answers to now: the operator's own, or a docked CRM's lease (Amendment IV).
      case 'about-solomon': return `I'm ${resolveAssistantIdentity().name}${greetName} — your companion here. Right now I'm just glad we're sitting and talking.`;
      case 'topic-chat':
      default: return `Let's sit with that a while${greetName}.`;
    }
  })();

  // CONTINUITY: reach back to what the operator raised earlier in this thread. Truthful — drawn only from
  // their own earlier words — so a long conversation feels remembered, not reset each turn.
  const callback = companionContinuityCallback(input.transcript, input.history);

  let body: string;
  if (grounded.length > 0) {
    const first = grounded[0];
    const ref = first.extract
      ? `It reminds me of something from your own library — "${first.title}": ${first.extract}`
      : `It connects to "${first.title}" in your library.`;
    const more = grounded.length > 1 ? ` There's also "${grounded[1].title}" if you want to wander that way.` : '';
    body = `${ref} What's drawing you to it today?`.concat(more);
  } else {
    body = classification.longForm
      ? `Tell me more — where do you want to take this? I'm in no rush.`
      : `What's on your mind?`;
  }

  const spokenText = [opener, callback, body].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

  return {
    ok: true,
    path: 'companion',
    kind,
    longForm: classification.longForm,
    spokenText,
    // TTS-ready: the same normalization the synthesis path applies, so the voice speaks it cleanly.
    voiceText: companionVoiceText(spokenText),
    persona: 'wise-companion',
    referencedEarlierTurn: callback.length > 0,
    groundedFrom: grounded.map((g) => ({ title: g.title, url: g.url })),
    usedKnowledgeBase: grounded.length > 0,
    requiresTask: false,
    requiresConfirmation: false,
    disclosure: grounded.length > 0
      ? 'Companion chat, grounded in your local knowledge base — nothing left the machine.'
      : 'Companion chat — a plain conversation, no task and no web reach-out.',
  };
}

/**
 * Render a companion reply into TTS-READY text — the exact spoken-text normalization the synthesis path
 * (voice-synthesis → voice-text-normalize) applies, so Kokoro/say speaks clean, warm clauses with natural
 * sentence pacing instead of stumbling on stray typography. tightenForSpeech strips any robotic lead-in;
 * normalizeSpokenText repairs punctuation/acronyms. Fail-safe: it never empties a real reply.
 */
export function companionVoiceText(spokenText: string): string {
  const rendered = normalizeSpokenText(tightenForSpeech(spokenText));
  return rendered || String(spokenText || '').trim();
}

/**
 * A stateful COMPANION THREAD — the simplest way to hold a coherent long-form conversation. Each turn is
 * composed with the full prior thread as history (so later turns reference earlier ones), then appended.
 * The thread stays entirely local: nothing but the operator's own turns and Solomon's replies is kept.
 */
export interface CompanionThread {
  respond(input: Omit<CompanionReplyInput, 'history'>): Promise<CompanionReply>;
  readonly turns: ReadonlyArray<CompanionTurn>;
}

export function createCompanionThread(): CompanionThread {
  const turns: CompanionTurn[] = [];
  return {
    get turns() { return turns; },
    async respond(input) {
      const reply = await composeCompanionReply({ ...input, history: [...turns] });
      turns.push({ transcript: input.transcript, spokenText: reply.spokenText });
      return reply;
    },
  };
}

/**
 * The one-call companion route decision. Returns the companion classification plus the
 * workflow route (always 'conversation' — the existing companion path) so a caller can
 * route a no-task turn without re-deriving the classification.
 */
export function routeCompanionTurn(transcript: string): {
  route: 'conversation';
  companion: boolean;
  longForm: boolean;
  classification: CompanionClassification;
} {
  const classification = classifyCompanionTurn(transcript);
  return { route: 'conversation', companion: classification.isCompanion, longForm: classification.longForm, classification };
}

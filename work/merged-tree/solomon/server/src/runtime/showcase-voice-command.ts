// SAYING IT OUT LOUD.
//
// "Solomon, build a showcase of the sunday roast and the fish and chips."
//
// The showcase lane renders a merchant's items. This module is the only thing
// between a spoken sentence and that lane, and it is deliberately deterministic:
// no model decides what the operator's items are called. A model that
// hallucinates a dish name here does not produce a wrong sentence, it produces a
// rendered video advertising food the merchant does not serve.
//
// ── PROPOSE, CONFIRM, EXECUTE ───────────────────────────────────────────────
//
// A showcase is minutes of GPU and writes files, so it is not a read-only
// answer. The first utterance PROPOSES — it parses the items and reports the
// plan, including how many will be name-only. Nothing renders. A short, explicit
// affirmative from the same conversation then EXECUTES.
//
// The pending proposal is scoped to one conversation, consumed once, and expires
// on its own, so an old "yes" can never start a render the operator has
// forgotten about.

import { planShowcase, type ShowcaseItem } from './product-showcase.js';
import { resolvePromoSubject, promoSubjectPhrase, PROMO_CHANNEL_PHRASE } from './media-intent.js';

export interface ShowcaseCommand {
  /** Who the showcase is for, as the operator named it. EMPTY when it could not be resolved — never a placeholder. */
  merchantName: string;
  items: ShowcaseItem[];
  /** Product reels advertise supplied items; capability reels demonstrate Solomon itself. */
  subject: 'PRODUCTS' | 'SOLOMON_CAPABILITIES';
  /** Why this is not renderable yet, when it is not. Spoken verbatim. */
  refusal?: string;
  /**
   * A website the operator named as the source to ground on ("use only what's on acme.com"). This lane
   * does not read websites, so the reply must say the site was NOT read rather than imply grounding.
   */
  sourceSite?: string;
}

// A showcase is a RENDER of items. "Build me a showcase website" is a CodeGen
// surface job and must keep going there — the word is shared, the work is not.
const SURFACE_NOUN = /\b(site|website|web\s*page|page|storefront|landing|portal|dashboard|app)\b/i;

const TRIGGER = /\b(showcase|product\s+reel|menu\s+reel|promo\s+reel)\b/i;
// "Reel" is what people call every short video they scroll past, so a bare mention ("I just watched a
// reel where…") is talk ABOUT someone else's video, not a request to render one. Hearing it as a request
// sent a capability question to the media conductor, which announced a render nobody asked for (measured
// 2026-10-01). A reel is a showcase only as the OBJECT of a production verb: "make a reel of the tacos",
// "cut me a quick 15-second reel".
const REEL_REQUEST = /\b(?:make|create|build|generate|produce|render|film|shoot|cut|edit|assemble|put\s+together)\b(?:\s+(?:me|us|them))?(?:\s+(?:a|an|the|another|one|some|my|our|this|that))?(?:\s+[\w'’-]+){0,3}?\s+reels?\b/i;
const SHOW_OFF = /\bshow\s+(?:off|case)\b/i;
const FILM_MINE = /\b(?:render|film|shoot|animate)\b[^.]{0,24}\b(?:my|our|the)\b/i;
// The advertising family: a commercial, an ad, a promo, a teaser, a TV/radio spot. "Ad" and "promo" carry
// lookaheads for their non-media senses ("ad hoc", "ad budget", "promo code"), which are not renders.
const COMMERCIAL_REQUEST = /\b(?:make|create|build|generate|produce|render|film|shoot|cut)\b[^.?!]{0,100}\b(?:commercials?|advert(?:isement)?s?|ads?(?!\s+(?:hoc|budget|account|spend|manager|campaign|set|group|copy)\b)|promos?(?!\s+codes?\b)|promotional\s+(?:video|clip|spot)|teasers?|(?:tv|radio|ad)\s+spots?|sizzle\s+reel)\b/i;
// "Make an ad poster", "create an advertisement image" — a STILL advertising design is the create lane's
// flat-design job, not a rendered showcase. A motion noun ("video ad", "animated poster") keeps it here.
const STILL_DESIGN_NOUN = /\b(?:poster|flyer|banner|logo|image|picture|photo|graphic|still|thumbnail|billboard|print)s?\b/i;
const MOTION_NOUN = /\b(?:video|clip|reel|animat\w*|motion|footage|film|movie|spot|teaser|trailer|commercial)s?\b/i;
function isMotionCommercialRequest(text: string): boolean {
  if (!COMMERCIAL_REQUEST.test(text)) return false;
  return !STILL_DESIGN_NOUN.test(text) || MOTION_NOUN.test(text);
}
const SOLOMON_CAPABILITY_SUBJECT = /\b(?:what\s+(?:you(?:'re|\s+are)|solomon(?:'s|\s+is))\s+(?:currently\s+)?capable\s+of|your\s+(?:current\s+)?capabilit(?:y|ies)|solomon(?:'s)?\s+(?:current\s+)?capabilit(?:y|ies))\b/i;

/** Capabilities with executable, focused proofs in this tree—not aspirational copy. */
const SOLOMON_CAPABILITY_ITEMS: ShowcaseItem[] = [
  { label: 'Local Voice Orchestration' },
  { label: 'Evidence-Backed Decisions' },
  { label: 'Project Twins' },
  { label: 'Governed Code Generation' },
  { label: 'Fabrication Planning' },
  { label: 'Local Media Rendering' },
];

export function solomonCapabilityShowcaseCommand(): ShowcaseCommand {
  return { merchantName: 'Solomon', subject: 'SOLOMON_CAPABILITIES', items: SOLOMON_CAPABILITY_ITEMS.map((item) => ({ ...item })) };
}

export function isSolomonCapabilityCommercialRequest(transcript: string): boolean {
  const text = String(transcript ?? '');
  return COMMERCIAL_REQUEST.test(text) && SOLOMON_CAPABILITY_SUBJECT.test(text);
}

/**
 * Whether this utterance is asking for a product showcase.
 *
 * Checked BEFORE the engine verbs in the router, because "render" already routes
 * to Fabrication and would have swallowed every one of these.
 */
export function isShowcaseRequest(transcript: string): boolean {
  const text = String(transcript ?? '');
  if (!text.trim()) return false;
  if (SURFACE_NOUN.test(text)) return false;
  return isSolomonCapabilityCommercialRequest(text) || isMotionCommercialRequest(text)
    || TRIGGER.test(text) || REEL_REQUEST.test(text) || SHOW_OFF.test(text) || FILM_MINE.test(text);
}

// An EXPLICIT God's-Eye / real-evidence cue ("a god's eye scene of downtown Phoenix", "satellite
// view", "ground truth"). Such a request must reach the SHOWCASE lane, because the God's-Eye
// resolve-or-HOLD gate lives there: when no governed geospatial evidence is available it publishes an
// honest HOLD instead of rendering a synthetic stand-in. This regex is the SINGLE SOURCE the voice
// router and the conversation service share — a drift between them would reopen the silent-synthetic-
// substitution hole the gate exists to close (deliberately narrow, so routine "parkour in New York"
// scene requests are NOT swept into a hold).
export const EXPLICIT_GODS_EYE_REQUEST = /\bgod['’]?s?\s*eye\b|\bron+[aeio]n[\s-]*atlas\b|\bsatellite\s+view\b|\baerial\s+view\b|\bdrone\s?over\b|\bstreet\s?view\b|\bground[\s-]?truth\b/i;

// Words that name the COLLECTION rather than an item in it. "Showcase my menu"
// is a real request and names nothing renderable — the items have to come from a
// connector, and saying so is better than rendering a card that says "menu".
// Deliberately generous. Every phrasing this MISSES becomes a rendered card
// with the word "menu" on it, so the cost of being too narrow here is a lie on
// screen, while the cost of being too broad is a refusal that names the reason.
const COLLECTION = new RegExp(
  '^'
  + '(?:all\\s+(?:of\\s+)?)?'
  + '(?:the\\s+|my\\s+|our\\s+)?'
  + '(?:whole\\s+|entire\\s+|full\\s+|complete\\s+|rest\\s+of\\s+(?:the\\s+|my\\s+|our\\s+)?)?'
  + '(?:menu|items?|products?|dishes|food|meals?|everything|anything|catalog(?:ue)?|inventory|stock|specials?|line[- ]?up|range|offerings?)'
  + '(?:\\s+(?:on|in|from)\\s+(?:the\\s+|my\\s+|our\\s+)?(?:menu|list|catalog(?:ue)?|store|shop|site))?'
  + '$',
  'i',
);

// Three shapes, tried strongest-signal first:
//   "…of the roast and the pie"   an explicit preposition introduces the list
//   "showcase my roast"           the trigger is followed by a possessive
//   "showcase roast and pie"      bare, so anything not already a preposition
const LIST_AFTER = /\b(?:of|for|with|featuring|showing)\s+(.{2,240})$/i;
const OWNED_LIST = /\b(?:showcase|show\s+off|render|film|shoot|animate)\s+((?:my|our|the)\s+.{2,240})$/i;
const BARE_LIST = /\b(?:showcase|show\s+off|render|film|shoot|animate)\s+((?!of\b|for\b|with\b|featuring\b|showing\b)[^.?!]{3,240})$/i;

/** "for Vito's" names the business, not a dish. */
const POSSESSIVE_MERCHANT = /\bfor\s+([A-Z][\w&'’-]*(?:\s+[A-Z][\w&'’-]*){0,3})['’]s\b/;

// An item list is ONE clause. Everything after a dash, a colon/semicolon or a sentence end is art
// direction, a concept, or a source instruction — "— dark, premium, industrial. Use only what's on
// acme.com" — and splitting it on commas rendered shots titled "dark" and "premium".
const CLAUSE_BREAK = /\s+[-–—]\s+|\s*[–—]\s*|[:;]|[.!?](?:\s|$)/;

// A website named as the SOURCE to ground on: "use only what's on acme.com", "based on https://acme.com".
const SOURCE_SITE = /\b(?:use|using|from|on|based\s+on|grounded?\s+(?:on|in)|pull(?:ed)?\s+from|sourced?\s+from)\b[^.!?]{0,30}?((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,24}(?:\/[^\s,;)]*)?)/i;

/** The website the operator named as the source for this request, if any. */
export function namedSourceSite(transcript: string): string | undefined {
  const site = SOURCE_SITE.exec(String(transcript ?? ''))?.[1];
  return site ? site.replace(/[.,!?'"’)]+$/, '') : undefined;
}

function splitItems(list: string): string[] {
  return list
    // A comma always separates. "and" only separates when what follows starts
    // with an article, because a repeated article is how people actually list
    // things — and because "fish and chips" is ONE dish. Splitting on every
    // "and" turned it into two, and a showcase advertising a plate of "fish"
    // and a plate of "chips" is a menu the merchant does not have.
    //
    // A bare "roast and pie" is left whole on purpose: the operator hears the
    // parsed list in the proposal before anything renders, so an item too few
    // is corrected in one sentence, while an invented item could reach a
    // customer.
    .replace(/\s+(?:and|&)\s+(?=(?:the|my|our|a|an)\s+)/gi, ',')
    .split(',')
    .map((part) => part
      .replace(/^\s*(?:the|my|our|a|an)\s+/i, '')
      .replace(/[.!?]+\s*$/, '')
      .trim())
    .filter((part) => part.length > 0 && part.length <= 80);
}

/**
 * Parse a spoken showcase request into something renderable.
 *
 * Returns a refusal rather than an empty showcase when nothing nameable was
 * heard. An empty render is the failure mode that looks like success.
 */
export function parseShowcaseCommand(transcript: string, defaults: { merchantName?: string } = {}): ShowcaseCommand {
  const text = String(transcript ?? '').trim();
  if (isSolomonCapabilityCommercialRequest(text)) {
    return solomonCapabilityShowcaseCommand();
  }
  // Who it is for: the possessive "for Vito's" first (it is unambiguous), then the shared promo-subject
  // resolver ("for Ronin Inc", "for the Orosolu CRM") that media-intent.ts also uses, then a caller
  // default. Unresolved stays EMPTY — the reply says so instead of inventing "This business".
  const possessive = POSSESSIVE_MERCHANT.exec(text)?.[1]?.trim();
  const spokenSubject = possessive || resolvePromoSubject(text) || '';
  const merchantName = spokenSubject || String(defaults.merchantName ?? '').trim();
  const sourceSite = namedSourceSite(text);

  // Strip the business name before looking for items, or "for Vito's" becomes a
  // dish called "Vito's" (and "for Ronin Inc — dark" a shot called "Ronin Inc — dark").
  // A distribution channel ("for Instagram") is where the cut goes, not an item either.
  const withoutMerchant = (possessive
    ? text.replace(POSSESSIVE_MERCHANT, ' ')
    : spokenSubject ? text.replace(promoSubjectPhrase(spokenSubject), ' ') : text).replace(PROMO_CHANNEL_PHRASE, ' ');

  const listText = (LIST_AFTER.exec(withoutMerchant)?.[1]
    ?? OWNED_LIST.exec(withoutMerchant)?.[1]
    ?? BARE_LIST.exec(withoutMerchant)?.[1]
    ?? '').split(CLAUSE_BREAK)[0]!;
  const candidates = listText ? splitItems(listText) : [];
  const named = candidates.filter((c) => !COLLECTION.test(c));
  const collectionOnly = candidates.length > 0 && named.length === 0;

  if (named.length === 0) {
    const forWhom = merchantName ? ` for ${merchantName}` : '';
    const siteNote = sourceSite
      ? ` I did not read ${sourceSite} — this lane cannot ground a showcase on a website yet, so nothing from it can go on screen.`
      : '';
    return {
      merchantName,
      subject: 'PRODUCTS',
      items: [],
      sourceSite,
      refusal: collectionOnly
        ? 'I can render a showcase, but I have no menu to read — the Clover connector is read-only and no snapshot is loaded here, so I do not know what your items are called. Name the dishes and I will render those.'
        : `I did not catch which items to show${forWhom}.${siteNote} Nothing was queued or rendered. Name them — "showcase the sunday roast and the fish and chips" — and I will render those.`,
    };
  }

  return {
    merchantName,
    subject: 'PRODUCTS',
    // Names only: nothing spoken carries a photograph, so every item from voice
    // is typographic until the operator supplies imagery. Inventing a price or
    // an image here is exactly the lie the tiers exist to prevent.
    items: named.map((label) => ({ label })),
    sourceSite,
  };
}

/**
 * What Solomon says once a showcase job has been SUBMITTED. Submission is all this turn can prove: the
 * renders run detached and can still fail (memory pressure, no Godot). So it names the job, says nothing
 * has rendered yet, and states what was not honoured — never "rendering now".
 */
export function showcaseSubmittedSentence(job: { id: string; requested: number }, command: Pick<ShowcaseCommand, 'merchantName' | 'sourceSite'>): string {
  const shots = `${job.requested}-shot`;
  const forWhom = command.merchantName ? ` for ${command.merchantName}` : '';
  const parts = [`Submitted a ${shots} render job${forWhom} — job ${job.id}. Nothing has rendered yet; each shot reports here as it lands or fails.`];
  if (!command.merchantName) parts.push('I could not tell which business this is for, so it carries no name.');
  if (command.sourceSite) parts.push(`I did not read ${command.sourceSite}; the shots carry only what you named.`);
  return parts.join(' ');
}

/** The sentence Solomon says back before anything renders. */
export function proposalSentence(command: ShowcaseCommand): string {
  if (command.refusal) return command.refusal;
  const plan = planShowcase({ merchantName: command.merchantName, items: command.items });
  const shots = plan.scenes.length === 1 ? '1 shot' : `${plan.scenes.length} shots`;
  // The parsed list is READ BACK. Speech is ambiguous — "fish and chips" is one
  // dish and "the roast and the pie" is two — so the operator hears exactly what
  // will be rendered while it still costs one sentence to correct.
  const heard = command.items.map((item) => item.label).join(', ');
  if (command.subject === 'SOLOMON_CAPABILITIES') {
    return `I can build a typographic Solomon capability commercial using ${shots}: ${heard}. These are locally demonstrated capabilities, not future claims. Say go ahead and I will render it.`;
  }
  return `${plan.summary} I heard: ${heard}. That is ${shots} to render. Say go ahead and I will start.`;
}

// ── THE PENDING PROPOSAL ────────────────────────────────────────────────────

interface Pending { command: ShowcaseCommand; atMs: number; }

const pending = new Map<string, Pending>();
/** Ten minutes. A confirmation is a reply, not a standing order. */
const PENDING_TTL_MS = 10 * 60 * 1000;
const PENDING_MAX = 200;

/** Injected so expiry is testable without waiting ten minutes. */
let clock: () => number = () => Date.now();
export function __setShowcaseClock(fn: () => number): void { clock = fn; }
export function __resetShowcaseCommands(): void { pending.clear(); clock = () => Date.now(); }

function sweep(): void {
  const now = clock();
  for (const [id, entry] of pending) {
    if (now - entry.atMs > PENDING_TTL_MS) pending.delete(id);
  }
  while (pending.size > PENDING_MAX) {
    const oldest = pending.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
}

export function rememberProposal(conversationId: string, command: ShowcaseCommand): void {
  // A refusal is not a proposal. Storing one would let "yes" execute a showcase
  // with no items in it.
  if (command.refusal || command.items.length === 0) return;
  sweep();
  pending.set(conversationId, { command, atMs: clock() });
}

// Short and unambiguous on purpose. A long sentence that merely begins with
// "yes" is a reply to something, and it must not be able to start a render.
const AFFIRMATIVE = /^(?:yes|yeah|yep|yup|ok|okay|sure|go|go ahead|do it|run it|render it|make it|confirm(?:ed)?|please do|sounds good)\b/i;
const NEGATIVE = /^(?:no|nope|cancel|stop|don'?t|never ?mind|forget it|abort)\b/i;

export type ConfirmationOutcome =
  | { kind: 'EXECUTE'; command: ShowcaseCommand }
  | { kind: 'CANCELLED' }
  | { kind: 'NONE' };

/**
 * Resolve an utterance against a pending proposal.
 *
 * Consumes the proposal on both yes and no: a confirmation answers exactly one
 * question, so it can never be replayed against a later one.
 */
export function resolveShowcaseConfirmation(conversationId: string, transcript: string): ConfirmationOutcome {
  sweep();
  const entry = pending.get(conversationId);
  if (!entry) return { kind: 'NONE' };
  const text = String(transcript ?? '').trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length > 6) return { kind: 'NONE' };
  if (NEGATIVE.test(text)) { pending.delete(conversationId); return { kind: 'CANCELLED' }; }
  if (AFFIRMATIVE.test(text)) { pending.delete(conversationId); return { kind: 'EXECUTE', command: entry.command }; }
  return { kind: 'NONE' };
}

export function hasPendingShowcase(conversationId: string): boolean {
  sweep();
  return pending.has(conversationId);
}

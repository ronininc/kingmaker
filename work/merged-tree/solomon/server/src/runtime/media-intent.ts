// AGNOSTIC MEDIA INTENT. Media is media — there is no "showcase lane" and "scene lane". A spoken media
// request ("build a movie scene of a person doing parkour in New York", "make a reel of Vito's pizza and
// calzones", "render a 3d model of a bracket", "generate an image of a snowy mountain") is parsed into ONE
// intent spec, and a single agnostic producer composes the engines (scene-graph → Blender bake → Godot
// render → diffusion finish) to match it. The merchant product-reel is just `treatment:'promo'` with a
// merchant + products — one intent variant, never a privileged route. The subject is the REAL thing to
// depict and is NEVER demoted to a "This business" placeholder. See doctrine: media-lane-agnostic-intent-driven.

export type MediaFormat = 'motion' | 'video' | 'still' | 'model3d';
export type MediaTreatment = 'cinematic' | 'promo' | 'game' | 'documentary' | 'explainer';
export type SceneArchetype = 'parkour' | 'arena' | 'showroom';

export interface MediaIntent {
  /** The real subject to depict — the whole meaningful prompt, never a "This business" placeholder. */
  subject: string;
  /** Output shape → selects the producer(s): motion/video → Godot(+diffusion), still → image, model3d → Blender GLB. */
  format: MediaFormat;
  /** How it should feel → drives scene composition + finish. 'promo' is the (old merchant-reel) variant. */
  treatment: MediaTreatment;
  /** Scene-geometry hint for generateGameWorld when the subject implies a known environment (else null). */
  archetype: SceneArchetype | null;
  /** Merchant name — only meaningful for treatment:'promo'; null otherwise (no "This business" default). */
  merchant: string | null;
  /** Named products — only for treatment:'promo'. */
  products: string[];
}

const CREATION_VERB = /\b(?:build|make|create|generate|render|produce|animate|shoot|film|design|storyboard)\b/i;
const FORMAT_MODEL = /\b(?:3d\s*model|3d\s*print|\bmodel\b|\bglb\b|\bmesh\b|\bstl\b)\b/i;
const FORMAT_STILL = /\b(?:image|picture|photo|still|poster|artwork|illustration|concept\s*art)\b/i;
const FORMAT_VIDEO = /\b(?:video|clip|footage|reel)\b/i;
const TREAT_PROMO = /\b(?:promo|promotional|commercial|advert(?:isement)?|\bad\b|reel|showcase)\b/i;
const TREAT_GAME = /\b(?:game|gameplay|game\s*scene|level|playable|cutscene|cut\s*scene)\b/i;
const TREAT_DOC = /\b(?:documentary|docu|report(?:age)?)\b/i;
const TREAT_EXPLAINER = /\b(?:explainer|tutorial|how[-\s]?to|walk\s*through)\b/i;
const ARCH_PARKOUR = /\b(?:parkour|free[-\s]?run\w*|traceur|rooftop\w*|climb\w*|vault\w*)\b/i;
const ARCH_ARENA = /\b(?:arena|battle|fight|combat|duel|stadium|colosseum)\b/i;
const ARCH_SHOWROOM = /\b(?:showroom|gallery|display|product\s*shot|pedestal|turntable)\b/i;
// WHO A PROMO IS FOR — "for Vito's", "for Ronin Inc", "for the Orosolu CRM", "about Acme Co". ONE resolver,
// shared with the showcase command parser (showcase-voice-command.ts), so the two can never disagree about
// the subject. They did: this parser read "for Ronin Inc" while the showcase parser only knew the
// possessive "for Vito's", and the reply said "Rendering 2 shots for This business".
// A NAME is a run of capitalised words (an optional leading "the"); it ends at punctuation, a dash, or a
// lowercase word, so "for Solomon, our governed engine" is "Solomon" and "for Ronin Inc — dark" is "Ronin Inc".
const PROMO_SUBJECT = /\b(?:for|about|advertising|promoting)\s+((?:the\s+)?[A-Z][\w'’&.-]*(?:\s+(?:[A-Z][\w'’&.-]*|&))*)/g;
// A distribution channel is where the cut goes, not who it is for ("an ad for Instagram for Vito's").
const PROMO_CHANNEL = /^(?:the\s+)?(?:instagram|tiktok|youtube|facebook|linkedin|twitter|x|threads|snapchat|pinterest|reels?|stories|shorts|tv|radio|web|the\s+web)$/i;
/** "for Instagram", "on TikTok Reels" — a distribution phrase; strip it before reading items or subjects. */
export const PROMO_CHANNEL_PHRASE = /\b(?:for|on)\s+(?:the\s+)?(?:instagram|tiktok|youtube|facebook|linkedin|twitter|threads|snapchat|pinterest)(?:\s+(?:reels?|stories|shorts))?\b/gi;
// "a commercial about yourself" — the runtime is the subject. Named for what it is, never a placeholder.
const SELF_SUBJECT = /\b(?:about|for|of)\s+yourself\b|\babout\s+you\b/i;
const SELF_NAME = 'Solomon';

/**
 * The named subject of a promo/commercial request, or null when none can be resolved. Never a
 * placeholder: a caller that gets null must say it could not tell, not invent "This business".
 */
export function resolvePromoSubject(transcript: string): string | null {
  const text = String(transcript ?? '');
  for (const match of text.matchAll(PROMO_SUBJECT)) {
    // "Ronin Inc. Make it dark" — a sentence break ends the name; "Inc." keeps its abbreviation.
    const name = match[1]!.split(/[.!?]\s/)[0]!.replace(/['’]s$/, '').replace(/[.,'’]+$/, '').trim();
    if (!name || PROMO_CHANNEL.test(name)) continue;
    return name;
  }
  return SELF_SUBJECT.test(text) ? SELF_NAME : null;
}

/** The phrase that introduced a resolved subject ("for Ronin Inc", "for Vito's"), for stripping it from item text. */
export function promoSubjectPhrase(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b(?:for|about|advertising|promoting)\\s+${escaped}(?:['’]s)?\\.?`, 'i');
}
// The subject usually follows a preposition: "...scene OF a person doing parkour", "...ABOUT a robot".
const SUBJECT_AFTER = /\b(?:of|showing|depicting|about|featuring|with)\s+(.+)$/i;
// Words to peel off the front when there is no "of ..." clause, leaving the bare subject.
const LEADING_SHAPE = /^(?:\s*(?:hey\s+)?solomon[,\s]+)?(?:please\s+)?(?:build|make|create|generate|render|produce|animate|shoot|film|design|storyboard)\s+(?:me\s+)?(?:a|an|the)?\s*(?:short\s+|quick\s+|cinematic\s+|animated\s+|promotional\s+|promo\s+)?(?:movie|film|scene|video|clip|reel|animation|montage|game\s*scene|3d\s*model|model|image|picture|photo|poster|render|shot|trailer)\s*(?:of|showing|depicting|about|featuring)?\s*/i;

function detect<T extends string>(text: string, table: [RegExp, T][], fallback: T): T {
  for (const [re, val] of table) if (re.test(text)) return val;
  return fallback;
}

/** Parse a spoken/typed media request into ONE agnostic intent spec. Never returns a "This business" subject. */
export function parseMediaIntent(transcript: string): MediaIntent {
  const text = String(transcript ?? '').trim();
  const format = detect<MediaFormat>(text, [[FORMAT_MODEL, 'model3d'], [FORMAT_STILL, 'still'], [FORMAT_VIDEO, 'video']], 'motion');
  const treatment = detect<MediaTreatment>(text, [[TREAT_PROMO, 'promo'], [TREAT_GAME, 'game'], [TREAT_DOC, 'documentary'], [TREAT_EXPLAINER, 'explainer']], 'cinematic');
  const archetype: SceneArchetype | null = ARCH_PARKOUR.test(text) ? 'parkour' : ARCH_ARENA.test(text) ? 'arena' : (ARCH_SHOWROOM.test(text) || treatment === 'promo') ? 'showroom' : null;

  const merchantMatch = treatment === 'promo' ? resolvePromoSubject(text) : null;

  // Subject = the real thing to depict. Prefer the clause after a preposition ("scene OF <subject>"); else
  // peel the leading "make a movie of" shape; else fall back to the whole utterance. Strip a trailing
  // "for <merchant>" so the merchant name never leaks into the subject.
  let subject = SUBJECT_AFTER.exec(text)?.[1]?.trim() || text.replace(LEADING_SHAPE, '').trim() || text;
  if (merchantMatch) subject = subject.replace(promoSubjectPhrase(merchantMatch), ' ').replace(/\s{2,}/g, ' ').trim();
  subject = subject.replace(/[.。!?]+$/, '').trim();

  // Products (promo only): the subject, split on "and"/commas into named items.
  const products = treatment === 'promo'
    ? subject.split(/\s*(?:,|\band\b)\s*/i).map((s) => s.trim()).filter((s) => s.length > 0 && !/^(?:the|a|an|some|our|my|their)$/i.test(s))
    : [];

  return { subject: subject || text, format, treatment, archetype, merchant: merchantMatch, products };
}

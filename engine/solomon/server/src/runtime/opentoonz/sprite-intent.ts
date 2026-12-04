// Intent detection for the OpenToonz game-art lane — shared by the router (governed-voice-workflow)
// and the lane (route-dispatch), so the two can never disagree about what is a sprite request.
//
//   isSpriteAnimationRequest  "make me an animated pixel sprite of a knight walking, 12 frames"
//   isAssetSaleRequest        "list the knight sprite on itch.io for $5" — a SALE step, which the lane
//                             turns into a proposal that needs the operator's go-ahead (never executed).
// Narrow by construction: a sprite/game-art noun is required, and a software surface ("a sprite editor
// app", "a 2d game engine") stands down to CodeGen.

const SPRITE_NOUN = /\b(?:sprite\s*sheets?|spritesheets?|sprites?|walk\s*cycles?|run\s*cycles?|idle\s*(?:loops?|cycles?|animations?)|2-?d\s+(?:character\s+)?animations?|pixel[-\s]?art\s+(?:animations?|characters?|loops?|heroes?|enemies?)|animated\s+pixel(?:[-\s]?art)?|game\s+(?:art|assets?|sprites?))\b/i;
const CREATE_VERB = /\b(?:make|create|generate|render|produce|animate|draw|design|build|give\s+me|need|want)\b/i;
const SOFTWARE_SURFACE = /\b(?:website|web\s*site|web\s*page|landing\s+page|app|application|dashboard|editor|plugin|extension|engine|library|script|shader|tool)\b/i;
const SALE_STRONG = /\b(?:sell|selling|publish|upload|price|pricing|monetize|for\s+sale)\b/i;
const LIST_FOR_SALE = /\blist\b[^.?!]{0,80}\b(?:for\s+sale|on\s+(?:itch(?:\.io)?|gumroad|etsy|ebay|opengameart|shopify|the\s+(?:unity\s+)?asset\s+store|(?:my|our|the)\s+(?:store|shop|marketplace)|a\s+marketplace)|(?:for|at)\s+\$\s?\d)/i;
// Game-art objects only — never bare "assets"/"animations", so "upload the site assets" stays CodeGen's.
const SALE_OBJECT = /\b(?:sprites?|sprite\s*sheets?|spritesheets?|game\s+(?:art|assets?)|pixel[-\s]?art|walk\s*cycles?|(?:art|asset|sprite)\s+packs?)\b/i;

export function isAssetSaleRequest(transcript: string): boolean {
  const t = String(transcript ?? '');
  if (!t.trim() || !SALE_OBJECT.test(t)) return false;
  return SALE_STRONG.test(t) || LIST_FOR_SALE.test(t);
}

export function isSpriteAnimationRequest(transcript: string): boolean {
  const t = String(transcript ?? '');
  if (!t.trim() || !SPRITE_NOUN.test(t)) return false;
  if (isAssetSaleRequest(t)) return false;
  if (SOFTWARE_SURFACE.test(t)) return false;
  return CREATE_VERB.test(t);
}

/** Either kind of game-art turn the OpenToonz lane owns. */
export function isGameArtLaneRequest(transcript: string): boolean {
  return isSpriteAnimationRequest(transcript) || isAssetSaleRequest(transcript);
}

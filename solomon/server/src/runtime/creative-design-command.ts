// Recognizes a request to CREATE a static visual artifact — a poster, flyer,
// logo, banner, graphic — so the router sends it to the design engine instead of
// letting it fall through to the answer engine, which grounds every turn against
// the web and hands back a "how to make a poster" link. "make a poster" is a
// creation command; it must produce a poster.
//
// Deliberately narrow: it fires only on a create VERB paired with a visual NOUN.
// "how do posters work" (no create verb) and "make dinner" (no visual noun) do
// not match. Reels/commercials/videos stay with the showcase lane; sites/apps
// stay with codegen; this lane owns the flat design pieces.

const CREATE_VERB = /\b(?:make|create|design|generate|build|produce|draw|whip\s+up|put\s+together|mock\s+up|render)\b/i;

const VISUAL_NOUN = /\b(?:poster|flyer|flier|handbill|leaflet|banner|billboard|signage|sign|logo|badge|emblem|crest|graphic|artwork|wallpaper|thumbnail|album\s+cover|book\s+cover|cover\s+art|mockup|advert(?:isement)?|infographic)\b/i;

// Nouns that belong to OTHER creation lanes — a video/reel is showcase, a
// site/app is codegen. If the request is really about one of those, stand down
// so the dedicated lane keeps it.
const OTHER_LANE_NOUN = /\b(?:website|web\s*page|web\s*site|landing\s+page|storefront|dashboard|app|application|cli|repo(?:sitory)?|video|reel|commercial|animation|film|movie|montage)\b/i;

export function isCreativeDesignRequest(transcript: string): boolean {
  const text = String(transcript ?? '');
  if (!text.trim()) return false;
  if (!CREATE_VERB.test(text)) return false;
  if (!VISUAL_NOUN.test(text)) return false;
  // "make a video poster" — a competing lane noun present means the intent is
  // ambiguous at best; leave it to the more specific routers rather than
  // stealing a video/site job into the flat-design lane.
  if (OTHER_LANE_NOUN.test(text)) return false;
  return true;
}

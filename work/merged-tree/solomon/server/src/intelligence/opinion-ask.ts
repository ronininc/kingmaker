// OPINION / SUGGESTION asks — "what's a good name for a golden retriever puppy", "suggest a name for our
// food truck", "any ideas for a team offsite". A judgement call has no single web fact to cite and no
// NAMED subject: the words after "for" say what the suggestion is FOR, not a name a source must contain.
// Shared by the answer engine (reason instead of a blank disclosure) and entity resolution (no entity
// narrowing, no whole-name guard). Kept dependency-free so either side can import it without cycles.
//
// Names only count with an article/possessive object ("names for a/my/our …") so "what are the names
// for the planets" stays a fact lookup. sbench 2026-09-25: the puppy-name misroute.
const OPINION_OR_SUGGESTION = /\b(?:what(?:'?s|\s+is|\s+are|\s+would\s+be)\s+(?:a\s+|an\s+|some\s+)?(?:good|great|nice|fun|cute|cool|clever|catchy|creative)\b|(?:names?|name\s+ideas)\s+for\s+(?:a|an|my|our|the\s+new)\b|ideas?\s+for\b|suggest(?:ions?)?\b|any\s+ideas\b|come\s+up\s+with\b)/i;

/** TRUE for a judgement / suggestion ask (names, ideas, "what's a good …"). */
export function isOpinionOrSuggestion(query: string): boolean {
  return OPINION_OR_SUGGESTION.test(String(query ?? ''));
}

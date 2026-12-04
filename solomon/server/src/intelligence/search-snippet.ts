// Shared by every path that turns a search-engine snippet into evidence. It lived only in
// grounded-answer.ts, so the reasoning lane (decision-reasoner), the factual providers and event
// research still carried "We would like to show you a description here but the site won't allow us"
// into answers — it led the operator's evidence board as a cited [1] (2026-09-27).
// Text a search engine shows IN PLACE of a summary — a robots-blocked page, a login wall, a
// JavaScript shell. It says nothing about the subject, but it is long enough to pass the snippet
// floor and was being synthesised as the answer ("We would like to show you a description here but
// the site won't allow us"). It is dropped as a snippet; the hit itself may still be fetched.
export const PLACEHOLDER_SNIPPET = /we would like to show you a description here but the site won.?t allow us|no information is available for this page|enable javascript|javascript is (?:disabled|required)|please enable cookies|sign in to (?:continue|access)|are you a robot|verify you are (?:a )?human|this page (?:cannot|can.?t) be (?:displayed|found)/i;

export function cleanSearchSnippet(snippet: string | null | undefined): string | undefined {
  // Strip the placeholder sentence(s) first, then judge what is left: a snippet that was ONLY a
  // placeholder (or a scrap) is dropped; real summary text riding alongside one is kept.
  const text = String(snippet ?? '')
    .replace(new RegExp(`(?:${PLACEHOLDER_SNIPPET.source})[^.]*\\.?`, 'gi'), ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length >= 12 ? text : undefined;
}

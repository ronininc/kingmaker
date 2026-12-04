// A request about SOMEONE ELSE'S public web presence is web research, not the operator's connector.
//
// The connector lane is keyed on provider and product nouns ("clover", "menu", "email", "register"),
// because the operator says those words about their OWN connected accounts: "show my Clover orders",
// "what's on the menu", "read my inbox". The nouns cannot tell whose data is meant, so a lookup of a
// different business's public page was taken by the operator's connector:
//   "find Quik Burrito's Clover online ordering links"            -> "I can run clover readOrders."
//   "pull the full menu from quikburritoscottsdale.cloveronline.com" -> "Which connected service should I use?"
// (measured 2026-09-28, sbench sb-mulng6us-pn5d / sb-mulo3mie-amya). Neither can be answered by any
// connector: the operator's Clover account holds the operator's merchant, not another business's page.
//
// The distinguishing signal is ownership, not the provider: the request names a public web location
// (a URL or a bare hostname) or another business's possessive web surface ("Quik Burrito's menu"), and
// the operator does not claim it ("my", "our"). That holds for every provider in the connector
// catalog alike, so nothing here names Clover or any client.

// First-person ownership: the operator's own account/data stays with the connector.
const OPERATOR_OWNED = /\b(?:my|our|mine|ours)\b/i;

// Email addresses carry hostnames but are an addressing act (connector: "email bob@acme.com the menu").
export const EMAIL_ADDRESS = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

// A public web location: an explicit URL, or a bare hostname with a real TLD (label.label.tld).
const HTTP_URL = /\bhttps?:\/\/[^\s"'<>]+/i;
export const BARE_HOST = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|co|us|biz|info|app|site|online|store|shop|menu|restaurant|dev|ai|me|tv)\b/i;

// Another party's possessive: a capitalised name + 's ("Quik Burrito's", "Joe's Pizza's"). Sentence
// contractions ("What's", "That's", "It's", "Let's") are not owners.
const THIRD_PARTY_POSSESSIVE = /\b([A-Z][\w&.-]*(?:\s+[A-Z][\w&.-]*)*)['’]s\b/g;
const CONTRACTION_WORDS = new Set(['what', 'that', 'it', 'there', 'here', 'who', 'where', 'how', 'let', 'he', 'she', 'when', 'why', 'this']);

// Public web surfaces a business exposes to anyone.
const WEB_SURFACE = /\b(?:links?|urls?|web\s*site|website|site|web\s*page|webpage|page|online\s+ordering|ordering\s+page|order\s+online|menu|hours|address|phone(?:\s+number)?|listing|profile|reviews?|ratings?|socials?|instagram|facebook|tiktok)\b/i;

function hasThirdPartyOwner(transcript: string): boolean {
  for (const match of transcript.matchAll(THIRD_PARTY_POSSESSIVE)) {
    const owner = match[1].trim();
    const firstWord = owner.split(/\s+/)[0].toLowerCase();
    if (!CONTRACTION_WORDS.has(firstWord)) return true;
  }
  return false;
}

export function isThirdPartyWebLookup(transcript: string): boolean {
  const text = String(transcript || '');
  if (!text.trim() || OPERATOR_OWNED.test(text)) return false;
  const withoutEmails = text.replace(EMAIL_ADDRESS, ' ');
  if (HTTP_URL.test(withoutEmails) || BARE_HOST.test(withoutEmails)) return true;
  return hasThirdPartyOwner(text) && WEB_SURFACE.test(text);
}

/** The first bare hostname in the text (emails ignored), lower-cased, or null. */
export function firstBareHost(text: string): string | null {
  const m = BARE_HOST.exec(String(text || '').replace(EMAIL_ADDRESS, ' '));
  return m ? m[0].toLowerCase() : null;
}

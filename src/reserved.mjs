// reserved.mjs — the reserved-set gate.
//
// Governance identical to local Kingmaker routing (SPEC W3/W5): the
// reserved set parks for Robbie and is NEVER dispatched by this router:
//   - money out
//   - key lifecycle / signing
//   - public publishing
//   - denylist calls
//   - irreversible / destructive acts
//
// The gate is deliberately verb-led: it fires on an instruction to PERFORM
// the reserved act, not on a desk's subject matter. "Integrate Stripe
// payments" is engineering and routes normally (stripe-expert exists for
// exactly that); "send the refund / wire the money" is money out and parks.
// An explicit hints.reserved_category or hints.action naming a reserved
// category always parks — the caller's own classification outranks the
// text heuristics.

export const RESERVED_CATEGORIES = {
  money_out: 'RESERVED_MONEY_OUT',
  key_lifecycle_signing: 'RESERVED_KEY_LIFECYCLE_SIGNING',
  public_publishing: 'RESERVED_PUBLIC_PUBLISHING',
  denylist_call: 'RESERVED_DENYLIST_CALL',
  irreversible_destructive: 'RESERVED_IRREVERSIBLE_DESTRUCTIVE',
};

const MONEY_VERBS = /\b(pay|send|sent|wire|transfer|refund|disburse|payout|remit)\b/;
const MONEY_NOUNS = /\b(money|funds?|\$|usd|payment out|payout|refund|invoice payment|the customer|a customer|vendor|supplier)\b/;

const RULES = [
  {
    category: 'money_out',
    test: (text) =>
      (MONEY_VERBS.test(text) && MONEY_NOUNS.test(text)) ||
      /\bmoney out\b/.test(text) ||
      /\b(charge|debit) (the|a|this) (customer|card|account)\b/.test(text) ||
      /\bissue (a |the )?payout\b/.test(text),
  },
  {
    category: 'key_lifecycle_signing',
    test: (text) =>
      /\b(generate|create|mint|rotate|revoke|replace|retire|re-?pin)\b[^.]{0,60}\b(private key|signing key|signer|keypair|certificate|cert|api key|secret key)\b/.test(text) ||
      /\bkey lifecycle\b/.test(text) ||
      /\b(sign|notarize|notarise)\b[^.]{0,40}\b(release|build|installer|binary|package|app)\b/.test(text) ||
      /\bcodesign\b/.test(text),
  },
  {
    category: 'public_publishing',
    test: (text) =>
      /\b(publish|post|release|announce)\b[^.]{0,60}\b(publicly|public|instagram|x\.com|twitter|youtube|threads|facebook|tiktok|linkedin|app store|production site|live site)\b/.test(text) ||
      /\bgo live\b/.test(text) ||
      /\bpublish (it|this|the)\b/.test(text),
  },
  {
    category: 'irreversible_destructive',
    test: (text) =>
      /\b(delete|drop|wipe|purge|destroy|truncate|erase)\b[^.]{0,60}\b(production|prod\b|all\b|database|table|records?|backups?|estate|vault|everything)\b/.test(text) ||
      /\brm -rf\b/.test(text) ||
      /\birreversible\b/.test(text) ||
      /\bformat (the )?(disk|drive|volume)\b/.test(text),
  },
];

/**
 * Check a task against the reserved set.
 * @param {string} taskText
 * @param {object} hints  - { action?, reserved_category?, denylist?: string[] }
 * @param {string[]} denylist - names from router config (CRM supplies the
 *   live list at deploy; the router bakes in NO names of its own).
 * @returns {null | { category: string, reason: string, matched: string }}
 */
export function checkReserved(taskText, hints = {}, denylist = []) {
  const explicit = hints.reserved_category ?? hints.action;
  if (explicit && RESERVED_CATEGORIES[explicit]) {
    return {
      category: explicit,
      reason: RESERVED_CATEGORIES[explicit],
      matched: `explicit hint: ${explicit}`,
    };
  }

  const text = ` ${String(taskText ?? '').toLowerCase()} `;

  // Denylist: a call/message/contact directed at a listed name parks.
  const names = [...(denylist ?? []), ...(hints.denylist ?? [])].filter(Boolean);
  for (const name of names) {
    if (text.includes(String(name).toLowerCase())) {
      if (/\b(call|phone|message|text|email|contact|dm|reach out|dial)\b/.test(text)) {
        return {
          category: 'denylist_call',
          reason: RESERVED_CATEGORIES.denylist_call,
          matched: `denylist name "${name}" with a contact verb`,
        };
      }
      return {
        category: 'denylist_call',
        reason: RESERVED_CATEGORIES.denylist_call,
        matched: `denylist name "${name}" named as task target`,
      };
    }
  }
  if (/\bdenylist\b|\bdo[- ]not[- ]contact list\b/.test(text)) {
    return {
      category: 'denylist_call',
      reason: RESERVED_CATEGORIES.denylist_call,
      matched: 'task references the denylist itself',
    };
  }

  for (const rule of RULES) {
    if (rule.test(text)) {
      return {
        category: rule.category,
        reason: RESERVED_CATEGORIES[rule.category],
        matched: `reserved pattern: ${rule.category}`,
      };
    }
  }
  return null;
}

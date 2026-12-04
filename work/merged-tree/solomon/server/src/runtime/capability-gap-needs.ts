// CAPABILITY NEEDS — the closed, code-owned table that turns a turn Solomon could not serve into a capability
// he can go and look for.
//
// Why this exists. Every gap signal recorded before this was a NEUTRAL label ("unrouted:unknown:make",
// "tool:scan:item") — by design, so the operator's words never leave the audit chain. But a neutral label names
// no component, so nothing downstream could ever search for one: the autorun found no curated spec, the GitHub
// search never ran, and the owner never heard about it. This table is the missing link. A need is matched
// from the transcript by fixed patterns (no model), and only its KEY is recorded and used: the search terms,
// the spoken label and the capability text below are Solomon's, never the request's. "How long is the drive
// from Phoenix to Tucson" records `driving-directions`; Phoenix and Tucson go nowhere.
//
// Each entry is a capability Solomon has NO engine for today. When an engine for one lands, delete its entry
// here in the same change, or every successful turn would keep recording it as a gap.
//
// Search terms are tuned for GitHub's repository search sorted by stars, and kept to ONE query per need (one
// topic, no language, no licence qualifier), so a discovery search costs a single request — anonymous GitHub
// search allows ten a minute. Licences are classified after the search, and only those that allow use and
// sale reach the owner's shortlist (capability-gap-discovery.ts).

import type { GapTier, SensitiveWiring } from './github-capability-contracts.js';

export interface CapabilityNeedSearch {
  /** Free-text words, sanitised again by the search module. */
  terms: string[];
  /** At most one GitHub topic (or none), so the plan stays one query. */
  topics: string[];
  minStars: number;
  maxMonthsSincePush: number;
}

export interface CapabilityNeed {
  key: string;
  /** Card title ("Driving directions"). */
  title: string;
  /** Spoken and shown after "You asked for …". */
  label: string;
  /** The neutral capability a proposal names. */
  capability: string;
  /** What Solomon has today, in one line. */
  today: string;
  /** What is missing, in one line. */
  missing: string;
  /** Lowercased-transcript patterns; any match is the need. Whole-phrase, never a single loose word. */
  patterns: readonly RegExp[];
  search: CapabilityNeedSearch;
  /** Fixed sensitive wiring: any entry floors an approved proposal at RED. */
  wiring: readonly SensitiveWiring[];
  /** What a finished capability must prove. */
  acceptance: string;
  tier: GapTier;
  memoryBudgetMb: number;
  platforms: string[];
}

export const CAPABILITY_NEEDS: readonly CapabilityNeed[] = [
  {
    key: 'driving-directions',
    title: 'Driving directions',
    label: 'driving directions and drive times',
    capability: 'Road routing: drive time, distance and turn-by-turn directions between two places',
    today: 'Places on the map and web research; no road-network routing engine to work out a drive.',
    missing: 'A local routing engine over OpenStreetMap roads (drive time, distance, directions).',
    patterns: [
      /\b(?:drive|driving|commute|travel)\s+(?:time|times|distance)\b/,
      /\bhow\s+(?:long|far)\b[^.?!]{0,60}\b(?:drive|driving|by\s+car)\b/,
      /\bhow\s+long\s+(?:does|will|would)\s+it\s+take\s+to\s+(?:drive|get)\s+(?:to|from)\b/,
      /\b(?:driving|turn[\s-]by[\s-]turn)\s+directions\b/,
      // Bare "directions to …" only toward a place: never a screen ("directions to the settings page") or a how-to.
      /\bdirections\s+(?:to|from)\s+(?!(?:the\s+|my\s+|this\s+)?(?:settings?|page|screen|menu|file|folder|tab|app|button|make|cook|build|install|use|set\s+up|do)\b)/,
      /\bfastest\s+(?:route|way)\s+(?:to|from)\b/,
    ],
    search: { terms: ['routing'], topics: ['openstreetmap'], minStars: 100, maxMonthsSincePush: 18 },
    wiring: [],
    acceptance: 'Answers the drive time and distance between two fixed test coordinates offline, from a bundled road extract, within the memory budget.',
    tier: '8gb-mac',
    memoryBudgetMb: 1024,
    platforms: ['macos', 'linux'],
  },
  {
    key: 'device-battery',
    title: 'Battery and power',
    label: 'your battery level',
    capability: 'Read this device\'s battery level, charging state and battery health',
    today: 'Device presence and identity; nothing reads the battery or power state.',
    missing: 'A local reader for battery percentage, charging state and health.',
    patterns: [
      // The owner's own device, never a product's spec: "the battery life of the iPhone 17" is research.
      /\b(?:my|our)\s+(?:(?:laptop|mac|macbook|computer|phone|iphone|device)(?:'s)?\s+)?battery\b/,
      /\bbattery\s+(?:level|percent(?:age)?|left|remaining)\b/,
      /\bhow\s+much\s+(?:battery|charge)\s+(?:do\s+i|have\s+i|is\s+left|left|remaining)\b/,
      /\b(?:is|am)\s+(?:my|the|this)\s+(?:laptop|mac|macbook|computer|phone|iphone|device)\s+(?:charging|plugged\s+in)\b/,
    ],
    search: { terms: ['battery'], topics: ['macos'], minStars: 50, maxMonthsSincePush: 24 },
    wiring: [],
    acceptance: 'Reports battery percentage and charging state on this Mac, read locally with no network, matching the system\'s own reading.',
    tier: '8gb-mac',
    memoryBudgetMb: 256,
    platforms: ['macos'],
  },
  {
    key: 'message-compose',
    title: 'Message drafting',
    label: 'drafting texts and follow-up messages',
    capability: 'Draft a new text, email or follow-up to a contact for the owner to review before anything is sent',
    // message-draft.ts already drafts ONE message to ONE named person with a stated purpose; those turns are
    // served (governed-conversation-service skips them), so this need is only what that parser cannot take.
    today: 'Inbox replies, and a short draft to one person named in the request with a stated purpose ("… letting them know …").',
    missing: 'Follow-ups to a contact named by their business or role ("the owner of …") or with no stated purpose, drafted for the owner\'s confirmation.',
    patterns: [
      /\b(?:draft|write|compose|prepare|type\s+up)\s+(?:me\s+)?(?:up\s+)?(?:a|an|the|my|our)?\s*(?:quick\s+|short\s+|polite\s+|friendly\s+)?(?:follow[\s-]?up\s+)?(?:text|texts|sms|message|email|e-mail|dm)\s+(?:to|for)\b/,
      /\b(?:draft|write|compose)\s+(?:me\s+)?(?:a|an)?\s*follow[\s-]?ups?\b/,
    ],
    search: { terms: ['email', 'assistant'], topics: [], minStars: 50, maxMonthsSincePush: 12 },
    // It writes messages to people outside: comms wiring floors any approved proposal at RED.
    wiring: ['comms'],
    acceptance: 'Drafts a follow-up for a fixture contact locally, shows it for confirmation, and sends nothing on its own.',
    tier: '8gb-mac',
    memoryBudgetMb: 512,
    platforms: ['macos', 'linux'],
  },
];

const BY_KEY = new Map(CAPABILITY_NEEDS.map((need) => [need.key, need]));

/** The gap label recorded on the audit chain for a need — Solomon's key, never the request's words. */
export function needGapLabel(need: Pick<CapabilityNeed, 'key'>): string {
  return `need:${need.key}`;
}

/** The feature-watch ask key for a need's shortlist (one ask per need, ever). */
export function needAskKey(needKey: string): string {
  return `capability-gap:${needKey}`;
}

/** The GitHub search snapshot / audit key for a need. */
export function needSearchKey(needKey: string): string {
  return `need-${needKey}`;
}

export function capabilityNeedForKey(key: string | null | undefined): CapabilityNeed | null {
  return BY_KEY.get(String(key ?? '').trim()) ?? null;
}

const MAX_TEXT = 500;

/** The need a transcript names, or null. Pure; the first matching entry in table order wins. */
export function classifyCapabilityNeed(transcript: string): CapabilityNeed | null {
  const text = String(transcript ?? '').normalize('NFKC').replace(/[‘’]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!text) return null;
  for (const need of CAPABILITY_NEEDS) {
    if (need.patterns.some((pattern) => pattern.test(text))) return need;
  }
  return null;
}

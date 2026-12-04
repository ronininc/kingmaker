/**
 * Deterministic extraction of the facts a request actually states.
 *
 * Planning used to be canned per domain: every CODEGEN request produced byte-identical objectives
 * and tasks, so a plan could not be audited against the request that produced it. This module is
 * the opposite of a model call — every signal is a literal span lifted out of the request text,
 * so a reader can point at the words that produced each derived task, and an absent signal stays
 * absent instead of being invented.
 */

export type RequestSignalKind =
  | 'DELIVERABLE'
  | 'GOAL'
  | 'PLATFORM'
  | 'DATA_STORE'
  | 'BUDGET'
  | 'DEADLINE'
  | 'METRIC'
  | 'COMPLIANCE'
  | 'OPERATING_CONSTRAINT';

export interface RequestSignal {
  kind: RequestSignalKind;
  /** The literal text from the request that produced this signal. Never paraphrased. */
  value: string;
  /** Why this signal changes the plan. */
  detail: string;
}

/** Longest-first so 'web app' wins over 'web' and 'browser extension' over 'browser'. */
const PLATFORM_TERMS = [
  'browser extension',
  'command line',
  'web app',
  'desktop',
  'android',
  'mobile',
  'web',
  'ios',
  'cli',
  'api',
];

const DATA_STORE_TERMS = [
  'postgresql',
  'postgres',
  'supabase',
  'sqlite',
  'mongodb',
  'mysql',
  'redis',
  'mongo',
];

const COMPLIANCE_TERMS = ['hipaa', 'gdpr', 'soc 2', 'pci', 'ccpa', 'fda', 'osha'];

const OPERATING_CONSTRAINT_TERMS = [
  'air-gapped',
  'local-first',
  'no cloud',
  'on-premise',
  'offline',
  'self-hosted',
];

/** Connectives that end a deliverable phrase — 'a CRM that syncs' names a CRM, not a sync. */
const DELIVERABLE_STOP = /\b(that|which|so|using|by|within|under|because|then|but|and|while|plus|from)\b/i;

/** Articles are matched longest-first: 'a' before 'an' would leave a stray 'n' heading the capture. */
const DELIVERABLE_VERB = /\b(?:build|create|make|generate|write|design|develop|launch|ship|prototype)\s+(?:me\s+)?(?:an|a|the)?\s*([A-Za-z0-9][A-Za-z0-9 \-/.]{2,70})/i;

const GOAL_CLAUSE = /\b(?:so that|in order to)\s+([^.,;!?]{3,90})/i;

const BUDGET = /\$\s?\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\$\s?\d+(?:\.\d+)?\s?[kmb]?|\b\d[\d,]*\s?(?:usd|dollars)\b/i;

const DEADLINE = /\b(?:by\s+(?:next\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|q[1-4]|\d{4}-\d{2}-\d{2}|the\s+end\s+of\s+(?:the\s+)?(?:week|month|quarter|year))|(?:with)?in\s+\d+\s+(?:days?|weeks?|months?))\b/i;

const METRIC = /\b\d+(?:\.\d+)?\s?%|\b(?:under|over|below|above|at least|at most|less than|more than)\s+\d[\d,]*(?:\.\d+)?\s?[a-z%]{0,12}/i;

/** Matches a whole word/phrase so 'apiary' does not register the 'api' platform. */
function findTerm(haystack: string, term: string): string | undefined {
  const pattern = new RegExp(`(?<![a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'i');
  const match = pattern.exec(haystack);
  return match?.[0];
}

function firstMatch(text: string, pattern: RegExp): string | undefined {
  const match = pattern.exec(text);
  if (!match) return undefined;
  // Trailing punctuation is never part of the fact, and these spans are quoted back to the operator.
  return (match[1] ?? match[0]).trim().replace(/[\s,.;:]+$/, '');
}

function trimDeliverable(raw: string): string {
  const stop = DELIVERABLE_STOP.exec(raw);
  const cut = stop ? raw.slice(0, stop.index) : raw;
  return cut.replace(/[\s,.;:-]+$/, '').trim();
}

/**
 * Extracts every stated fact the planner is allowed to build on. Order is by kind, then by
 * appearance, so the same request always yields the same signal list in the same order.
 */
export function extractRequestSignals(request: string): RequestSignal[] {
  const text = request.trim();
  if (!text) return [];

  const signals: RequestSignal[] = [];

  const deliverableRaw = firstMatch(text, DELIVERABLE_VERB);
  const deliverable = deliverableRaw ? trimDeliverable(deliverableRaw) : '';
  if (deliverable.length >= 3) {
    signals.push({
      kind: 'DELIVERABLE',
      value: deliverable,
      detail: 'The request names a thing to produce; completion is judged against this and nothing wider.',
    });
  }

  const goal = firstMatch(text, GOAL_CLAUSE);
  if (goal) {
    signals.push({
      kind: 'GOAL',
      value: goal,
      detail: 'The request states the outcome the deliverable is meant to serve.',
    });
  }

  for (const term of PLATFORM_TERMS) {
    const hit = findTerm(text, term);
    if (hit) {
      signals.push({
        kind: 'PLATFORM',
        value: hit,
        detail: 'The target runtime is stated, so it does not need to be asked for.',
      });
      break;
    }
  }

  for (const term of DATA_STORE_TERMS) {
    const hit = findTerm(text, term);
    if (hit) {
      signals.push({
        kind: 'DATA_STORE',
        value: hit,
        detail: 'The persistence target is stated and constrains the data model.',
      });
      break;
    }
  }

  const budget = firstMatch(text, BUDGET);
  if (budget) {
    signals.push({
      kind: 'BUDGET',
      value: budget,
      detail: 'A spend ceiling is stated; options above it are out of scope, not merely unattractive.',
    });
  }

  const deadline = firstMatch(text, DEADLINE);
  if (deadline) {
    signals.push({
      kind: 'DEADLINE',
      value: deadline,
      detail: 'A time bound is stated; sequencing must fit inside it.',
    });
  }

  const metric = firstMatch(text, METRIC);
  if (metric) {
    signals.push({
      kind: 'METRIC',
      value: metric,
      detail: 'A measurable target is stated and becomes the success test.',
    });
  }

  for (const term of COMPLIANCE_TERMS) {
    const hit = findTerm(text, term);
    if (hit) {
      signals.push({
        kind: 'COMPLIANCE',
        value: hit,
        detail: 'A regulatory regime is named; it gates the design rather than decorating it.',
      });
      break;
    }
  }

  for (const term of OPERATING_CONSTRAINT_TERMS) {
    const hit = findTerm(text, term);
    if (hit) {
      signals.push({
        kind: 'OPERATING_CONSTRAINT',
        value: hit,
        detail: 'A deployment constraint is stated and rules out whole solution families.',
      });
      break;
    }
  }

  return signals;
}

export function findSignal(signals: RequestSignal[], kind: RequestSignalKind): RequestSignal | undefined {
  return signals.find((signal) => signal.kind === kind);
}

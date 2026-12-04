// DELEGATION LANE — recognize when an operator command should be PUPPETED to a brain, and compose
// the governed task for it. This is what routes "draft my emails", "build this site", "research these
// ten companies" through Solomon → brain → governed result, instead of a bare API endpoint. It only
// CLASSIFIES and COMPOSES — the conductor/route runs delegateToExternalBrain with the runner. Pure.

import type { BrainId, ComposeTaskPacketInput, EscalationRule } from './external-brain-delegation.js';
import { isKimiConfigured } from './inference/kimi-provider.js';
import { isPoeUsable } from './inference/poe-provider.js';
import { isShortDraftRequest } from './message-draft.js';
import { isSnippetRequest } from './codegen-snippet.js';

export type DelegationKind = 'draft-comms' | 'build' | 'research' | 'summarize' | 'generate-code' | 'write' | 'other';

export interface DelegationIntent {
  isDelegation: boolean;
  kind: DelegationKind;
  brain: BrainId;
  reason: string;
}

// Anchored patterns: a real question that merely CONTAINS a verb ("what did you write down") is not a
// delegation. Each kind maps to a sensible default brain (Claude for creation/reasoning/code/research;
// OpenAI is a fine default for pure structured extraction). The classifier is deterministic.
const PATTERNS: Array<{ kind: DelegationKind; brain: BrainId; re: RegExp }> = [
  { kind: 'draft-comms', brain: 'claude', re: /^(?:solomon,? )?(?:draft|write|compose|reply to|respond to|answer)\s+(?:me\s+)?(?:my |the |all |your |some |any )?(?:an?\s+)?(?:e-?mails?|messages?|dms?|texts?|replies|reply|responses?)\b/i },
  { kind: 'build', brain: 'claude', re: /^(?:solomon,? )?(?:build|make|create|spin up|put together|design|draft)\s+(?:me\s+)?(?:my |the |a |an )?(?:website|web ?page|landing ?page|site|one-?pager|microsite|poster|flyer|logo|menu)\b/i },
  { kind: 'research', brain: 'claude', re: /^(?:solomon,? )?(?:research|find|look up|dig up|scout|pull (?:up )?a list of|gather|compile)\s+.*\b(?:compan(?:y|ies)|leads?|competitors?|prospects?|vendors?|suppliers?|restaurants?|businesses?|options?)\b/i },
  { kind: 'summarize', brain: 'claude', re: /^(?:solomon,? )?(?:summar(?:ise|ize)|tl;?dr|give me the gist of|condense|break down)\s+(?:this|that|the|my|these)\b/i },
  { kind: 'generate-code', brain: 'claude', re: /^(?:solomon,? )?(?:write|generate|build|refactor|fix|implement|code)\s+.*\b(?:code|a function|a script|a component|a class|typescript|python|javascript|sql|a query|a diff|a patch)\b/i },
  { kind: 'write', brain: 'claude', re: /^(?:solomon,? )?(?:write|draft|compose|create)\s+(?:me\s+)?(?:an?\s+)?(?:blog ?post|article|caption|ad|post|bio|description|proposal|contract|letter|script|copy)\b/i },
];

// Things that look verb-y but are NOT delegations — governed local commands, questions, status.
const NOT_DELEGATION = /^(?:solomon,? )?(?:show|open|what|when|where|who|how much|how many|status|report|handle my comms|send the acks|wake up|good morning|the details|explain|is |are |do i|did i)/i;

export function classifyDelegationIntent(transcript: string): DelegationIntent {
  const t = String(transcript ?? '').trim().replace(/\s+/g, ' ');
  if (!t || NOT_DELEGATION.test(t)) return { isDelegation: false, kind: 'other', brain: 'claude', reason: 'not a delegation-worthy command' };
  // One short message to one named person is drafted locally (message-draft.ts) — offering to hand a
  // one-line text to Claude, with no draft, was the measured failure. Bulk/long writing still delegates.
  if (isShortDraftRequest(t)) return { isDelegation: false, kind: 'other', brain: 'claude', reason: 'a short single-recipient draft is written locally' };
  // A single function/regex is written by the local coder model and executed before it is shown.
  if (isSnippetRequest(t)) return { isDelegation: false, kind: 'other', brain: 'claude', reason: 'a code snippet is written and verified locally' };
  for (const p of PATTERNS) {
    if (p.re.test(t)) return { isDelegation: true, kind: p.kind, brain: p.brain, reason: `matched the ${p.kind} lane` };
  }
  return { isDelegation: false, kind: 'other', brain: 'claude', reason: 'no delegation lane matched' };
}

// Per-kind task shapes: real, testable acceptance criteria + an honest output contract, so the
// governed verifier has something to check and the operator sees a governed result, not raw prose.
const SHAPES: Record<Exclude<DelegationKind, 'other'>, { outputContract: string; criteria: string[]; escalation: EscalationRule; constraints: string[] }> = {
  'draft-comms': { outputContract: 'a JSON array of drafts, each {to, subject?, body}', criteria: ['is valid JSON', 'each draft body is under 150 words', 'no placeholder text like [NAME] or TODO'], escalation: 'ASK_OPERATOR', constraints: ['drafts only — never send', 'match a professional, warm tone'] },
  build: {
    outputContract: 'one JSON object with only concept, visualDirection, sections, interactions, and contentConstraints; every value is a string or an array of strings',
    criteria: ['is valid JSON', 'names the concrete sections and interactions to produce', 'every claimed fact about the client is marked source-or-UNKNOWN'],
    escalation: 'ASK_OPERATOR',
    constraints: [
      'advisory design brief only — do not write files, invoke tools, or return tool calls',
      'no paths, commands, URLs, credentials, installation steps, or invented business facts',
      'keep the complete response under 500 words',
    ],
  },
  research: { outputContract: 'a JSON array of results, each {name, url, note}', criteria: ['is valid JSON', 'each result has a name and a source url', 'no fabricated companies — url must be real or the entry is dropped'], escalation: 'ASK_OPERATOR', constraints: ['every entry must carry a verifiable source'] },
  summarize: { outputContract: 'plain text summary', criteria: ['under 200 words', 'no claim that is not in the source'], escalation: 'ABORT', constraints: ['summarize only what is provided; do not add outside facts'] },
  'generate-code': { outputContract: 'only the code/diff, no prose, no markdown fences', criteria: ['returns only the code, no prose', 'the code is syntactically plausible'], escalation: 'ASK_OPERATOR', constraints: ['no explanation, no fences — code only'] },
  write: { outputContract: 'plain text', criteria: ['under 300 words', 'no placeholder text'], escalation: 'ASK_OPERATOR', constraints: ['ready-to-use copy, no placeholders'] },
};

export interface DelegationRequest { plan: ComposeTaskPacketInput; brain: BrainId; kind: DelegationKind; cloudPolicy?: 'never'|'auto'|'requested' }

/**
 * Reduce a helper's build response to inert, size-bounded design advice. A helper
 * cannot write the site: CodeGen owns the governed project root and the validator
 * owns completion. Tool-call shaped output, commands, paths, URLs, or unexpected
 * keys are discarded instead of being forwarded into the coding prompt.
 */
export function sanitizeBuildAdvisory(raw: unknown): string | null {
  const source = String(raw ?? '').trim();
  if (!source || source.length > 12_000 || /<\/?(?:invoke|tool|function)|```|(?:^|\n)\s*(?:sudo|npm|pnpm|yarn|curl|wget|git)\s|https?:\/\/|(?:^|[\s"'])\.{0,2}\//i.test(source)) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch { return null; }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  const allowed = ['concept', 'visualDirection', 'sections', 'interactions', 'contentConstraints'];
  if (Object.keys(record).some((key) => !allowed.includes(key))) return null;
  const clean: Record<string, string | string[]> = {};
  for (const key of allowed) {
    const value = record[key];
    if (typeof value === 'string') clean[key] = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 1_000);
    else if (Array.isArray(value) && value.every((item) => typeof item === 'string')) clean[key] = value.slice(0, 12).map((item) => item.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300));
    else if (value !== undefined) return null;
  }
  return Object.keys(clean).length ? JSON.stringify(clean) : null;
}

/** Compose a governed task from a delegation transcript. null when it is not a delegation. The GOAL is
 *  the operator's own words (redaction happens in composeTaskPacket); criteria come from the kind's shape. */
export function composeDelegationRequest(transcript: string): DelegationRequest | null {
  const intent = classifyDelegationIntent(transcript);
  if (!intent.isDelegation || intent.kind === 'other') return null;
  const shape = SHAPES[intent.kind];
  // OVERFLOW BOOSTER: an auto-classified delegation prefers Kimi‑K2 (Ollama Cloud) when it is keyed,
  // so bulk draft/build/research/code work runs on the non‑Claude booster instead of burning Claude
  // limits. Claude stays the last-resort brain, still reachable via an explicit "ask claude ..."
  // (composeExplicitHelperRequest, unchanged). Falls back to the pattern's default when Kimi is off.
  // POE (opt-in): when the operator enabled Poe and policy + consent allow it, it is the preferred
  // free/cheap external brain — ahead of Kimi. Off (the default) → exactly the previous routing.
  const brain: BrainId = isPoeUsable() ? 'poe' : isKimiConfigured() ? 'kimi' : intent.brain;
  return {
    brain,
    kind: intent.kind,
    plan: {
      goal: String(transcript).trim(),
      acceptanceCriteria: shape.criteria,
      constraints: shape.constraints,
      outputContract: shape.outputContract,
      // A website helper supplies a compact design brief; it must never consume
      // the cockpit's whole turn budget before governed local CodeGen and browser
      // verification run. The local build remains authoritative if this expires.
      ...(intent.kind === 'build' ? { deadlineMs: 20_000, costCeilingTokens: 600 } : {}),
      escalation: shape.escalation,
    },
  };
}

/** A human phrase for a delegation kind — used in the operator-facing proposal question. */
export function delegationKindLabel(kind: DelegationKind): string {
  switch (kind) {
    case 'draft-comms': return 'drafting replies';
    case 'build': return 'a build';
    case 'research': return 'a research task';
    case 'summarize': return 'a summary';
    case 'generate-code': return 'writing code';
    case 'write': return 'writing content';
    default: return 'a task';
  }
}

/** Naming a helper is explicit dispatch consent; the helper gets only this task. */
export function composeExplicitHelperRequest(text: string): DelegationRequest | null {
  const local=/^solve (locally|with local engines first):\s*([\s\S]{1,8000})$/i.exec(text.trim());
  if(local) return {brain:'openai',kind:'other',cloudPolicy:/^locally$/i.test(local[1])?'never':'auto',plan:{goal:local[2],acceptanceCriteria:['under 400 words'],constraints:['Advisory only; no external actions.'],outputContract:'plain text',deadlineMs:60000}};
  const match = /^(?:solomon[, ]+)?ask\s+(claude|chat\s?gpt|poe)\s+(?:to\s+)?([\s\S]{1,8000})$/i.exec(text.trim());
  if (!match) return null;
  return { brain: /^claude$/i.test(match[1]) ? 'claude' : /^poe$/i.test(match[1]) ? 'poe' : 'openai', kind: 'other', cloudPolicy:'requested', plan: {
    goal: match[2], acceptanceCriteria: ['under 400 words'],
    constraints: ['Return an advisory answer only. Do not execute actions or request credentials.'],
    outputContract: 'plain text answering the requested task, under 400 words', escalation: 'ABORT', deadlineMs: 30_000,
  } };
}

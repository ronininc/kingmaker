// PROPOSE → CONFIRM → EXECUTE, FOR EVERY ROUTE.
//
// ── WHY THIS HAD TO BECOME ROUTE-AGNOSTIC ────────────────────────────────────
//
// The showcase lane already solved this, and its own comment says why: "go ahead"
// does not look like a showcase request — it looks like nothing, and would fall
// to 'unknown' and be answered with "which workflow did you mean?" one word after
// the operator agreed to the plan.
//
// That was true of showcase, and it stayed true of every other engine, because
// the fix was written for showcase alone. Measured before this file existed:
//
//   "fabricate an enclosure for the sensor"
//     → "Fabrication route identified... Confirmation is required."
//   "go ahead"
//     → route 'unknown', "Clarify whether this is a decision, CRM action,
//        CodeGen artifact, Fabrication plan, Project update, or research request."
//
// Solomon asked for confirmation and then forgot what it had asked. Six of the
// nine routes could ask a question they were structurally unable to hear the
// answer to.
//
// So the proposal is stored against the CONVERSATION, not against a lane, and
// the confirmation is resolved BEFORE routing — because the words that confirm
// carry no route of their own.
//
// This store holds INTENT, never execution. It records what was proposed and
// hands it back once; what to do with it belongs to the caller's dispatch table.
// Nothing here can start work, which is why it is safe for it to be generic.

import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import { currentTurnPrincipal, parseReply } from './control-surface/contracts.js';
import { claimLegacyCommit } from './control-surface/authority/legacy-commit.js';

export interface PendingIntent {
  /** The engine the proposal belongs to. */
  route: GovernedWorkflowRoute;
  /** The operator's original words — the dispatcher re-reads them, not a summary. */
  transcript: string;
  /** What Solomon said it would do, so the confirmation can echo it back. */
  proposalSpoken: string;
  /** The exact payload the proposal read back (a plan's `binding`, e.g. an outreach batch id and hash). The
   *  "go ahead" re-plan hands it back as confirmedBinding, so the run acts on what was heard, not a fresh read. */
  binding?: string;
}

interface Entry { intent: PendingIntent; atMs: number }

// Ten minutes, matching the showcase lane: long enough to answer a question,
// short enough that a stale "yes" tomorrow cannot start work.
const PENDING_TTL_MS = 10 * 60 * 1000;
const PENDING_MAX = 200;

const pending = new Map<string, Entry>();
let clock: () => number = () => Date.now();

/** Injected so expiry is testable without waiting ten minutes. */
export function __setPendingIntentClock(fn: () => number): void { clock = fn; }
export function __resetPendingIntents(): void { pending.clear(); awaiting.clear(); chains.clear(); activeArtifacts.clear(); clock = () => Date.now(); }

function sweep(): void {
  const now = clock();
  for (const [id, entry] of pending) {
    if (now - entry.atMs > PENDING_TTL_MS) pending.delete(id);
  }
  while (pending.size > PENDING_MAX) {
    const oldest = pending.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
}

/**
 * Record a proposal awaiting the operator's word.
 *
 * A proposal with nothing in it is not stored: an empty intent that later
 * received a "yes" would execute a request nobody made.
 */
export function rememberIntent(conversationId: string, intent: PendingIntent): void {
  const id = String(conversationId ?? '').trim();
  if (!id) return;
  if (!intent || !String(intent.transcript ?? '').trim()) return;
  pending.set(id, { intent, atMs: clock() });
  sweep();
}

// THE ONE REPLY GRAMMAR (control-surface contract cs-v2 §B4) — shared with the broker and the turn
// interceptor, so the same words confirm (or cancel) everywhere. Negation wins anywhere in a reply of 12
// words or fewer ("yes but don't send it" is a NO); an affirmation is only a whole-utterance match of a
// closed set of at most six words. 'ok', 'okay', 'sure', 'go' and 'sounds good' are ambient speech, NOT a
// yes. "make it" alone is still a yes; "make it navy" (a site edit) is not.

export type IntentConfirmation =
  | { kind: 'EXECUTE'; intent: PendingIntent }
  | { kind: 'CANCELLED'; intent: PendingIntent }
  | { kind: 'NONE' };

/**
 * Resolve an utterance against a pending proposal.
 *
 * A "no" consumes the proposal (anyone may cancel). A "yes" consumes it only when the current turn's
 * principal may commit (mayCommitLegacy): in an enforced (desktop) turn that means the verified owner's
 * voice or a typed/UI operator. A yes from anyone else returns NONE WITHOUT consuming, so the owner can
 * still confirm it; the turn interceptor speaks the NEEDS_OWNER line. No principal context (an internal
 * caller) or an unenforced headless server keeps the legacy behaviour.
 *
 * "Yes, and while you're at it rebuild the whole menu" is longer than six words and not a confirmation of
 * what was proposed — it is a new request, and treating it as agreement would execute the old plan while
 * ignoring the new words.
 */
export function resolveIntentConfirmation(conversationId: string, transcript: string): IntentConfirmation {
  sweep();
  const id = String(conversationId ?? '').trim();
  const entry = pending.get(id);
  if (!entry) return { kind: 'NONE' };
  const reply = parseReply(String(transcript ?? ''));
  if (reply.kind === 'NEGATE') { pending.delete(id); return { kind: 'CANCELLED', intent: entry.intent }; }
  if (reply.kind === 'AFFIRM') {
    // mayCommitLegacy, plus: an attested owner decision is SPENT here, once (a replayed token commits nothing).
    if (!claimLegacyCommit(currentTurnPrincipal())) return { kind: 'NONE' };
    pending.delete(id);
    return { kind: 'EXECUTE', intent: entry.intent };
  }
  return { kind: 'NONE' };
}

// ── THE ANSWER TO A QUESTION SOLOMON ASKED ───────────────────────────────────
//
// Asking for a missing fact creates the same trap the confirmation gate had: the
// reply carries no route of its own. "555 0134" is not a CRM request, and
// "a booking tool for the salon" is not a CodeGen request — each is an ANSWER,
// and routed on its own it lands in 'unknown' and is met with "which workflow did
// you mean?" one turn after Solomon asked the question.
//
// So a question records what it was asked ABOUT. The next utterance is joined to
// the original words and re-planned, which means the engine sees the whole
// request — the part first said, plus the part it had to ask for.
interface SlotEntry { route: GovernedWorkflowRoute; transcript: string; slotId: string; atMs: number; alongside?: boolean }
const awaiting = new Map<string, SlotEntry>();

/**
 * `alongside: true` marks a question asked ALONGSIDE a build that already ran (build first, ask as you
 * go — operator decision 2026-09-27). Unlike a gating question, nothing is waiting on it: the operator
 * may answer it, or just carry on. So it must never swallow the next command ("make the header navy"
 * is an edit of the site just built, not the answer to "what is the site for?").
 */
export function rememberSlotRequest(conversationId: string, entry: { route: GovernedWorkflowRoute; transcript: string; slotId: string; alongside?: boolean }): void {
  const id = String(conversationId ?? '').trim();
  if (!id) return;
  awaiting.set(id, { ...entry, atMs: clock() });
}

/** A new command or a question — not an answer to an alongside question. */
const NOT_AN_ALONGSIDE_ANSWER = /^(?:(?:hey\s+)?solomon[,\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+)?(?:make|change|add|remove|delete|build|create|design|draw|render|generate|produce|set|turn|swap|replace|update|move|hide|fabricate|write|open|run|find|search|look\s+up|tell\s+me|what|who|how|why|when|where|which|is|are|do|does|did|stop|cancel|never\s*mind)\b/i;

/**
 * Release an ALONGSIDE question when the operator moved on (issued a command or asked something)
 * instead of answering it. Gating questions are never released here. Returns true when released.
 */
export function releaseAlongsideSlotIfNotAnAnswer(conversationId: string, reply: string): boolean {
  const id = String(conversationId ?? '').trim();
  const entry = awaiting.get(id);
  if (!entry?.alongside) return false;
  if (!NOT_AN_ALONGSIDE_ANSWER.test(String(reply ?? '').trim())) return false;
  awaiting.delete(id);
  return true;
}

/**
 * Join a reply to the request it answers, and clear the question.
 *
 * Returns null when nothing was asked — so an ordinary utterance is never
 * silently glued onto an unrelated older one.
 */
export function consumeSlotAnswer(conversationId: string, reply: string): { route: GovernedWorkflowRoute; transcript: string; slotId: string; answer: string } | null {
  const id = String(conversationId ?? '').trim();
  const entry = awaiting.get(id);
  if (!entry) return null;
  // "Which engine?" is resolved before routing (resolveRouteClarification), never joined as a slot fact.
  if (entry.slotId === ROUTE_CLARIFY_SLOT) return null;
  if (clock() - entry.atMs > PENDING_TTL_MS) { awaiting.delete(id); return null; }
  const text = String(reply ?? '').trim();
  if (!text) return null;
  // A question is answered once. Whether the reply supplies the fact or not, the
  // question does not persist to capture a later, unrelated sentence.
  awaiting.delete(id);
  // A FACT answer ("which city?" → "Phoenix") completes the request, so it joins the transcript the
  // parser reads. A media CREATIVE-DIRECTION answer does not: it is recorded in the durable brief
  // (human-creative-direction-store) and handed to the producer as direction. Appending it too made the
  // poster parser treat the whole brief as the SUBJECT — the headline became every answer glued together.
  // (Fabrication keeps appending: its producer reads millimetre dimensions from the concept text.)
  // A CodeGen website FACT answer (codegen.fact.hours → "7 to 3") is the same: it is recorded against
  // the build (route-dispatch planWebsiteBuildStart) and handed to the builder as a confirmed fact, so
  // the original request stays the transcript the builder and the activation check read.
  const directionOnly = /^(?:human\.media\.|codegen\.fact\.)/.test(entry.slotId);
  return { route: entry.route, transcript: directionOnly ? entry.transcript : `${entry.transcript} ${text}`.trim(), slotId: entry.slotId, answer: text };
}

// ── ROUTE CLARIFY: "which engine is this for?" ─────────────────────────────────
// An unroutable request is answered with a question naming the engines. Live 2026-10-02 the operator
// answered ("this was a research request") and the answer ran as a brand-new request — the original
// was gone, and research ran on the answer's own words. The question is now remembered like any slot,
// and the reply is resolved BEFORE routing: a reply that names an engine runs the ORIGINAL request on
// that engine; a reply that names none is a fresh request (the question is dropped, never glued on).
// Resolving it starts nothing by itself — every gate later in the turn still applies.
export const ROUTE_CLARIFY_SLOT = 'route.clarify';

const CLARIFY_ROUTES: Array<[RegExp, GovernedWorkflowRoute]> = [
  [/\b(?:research|search|look (?:it )?up|google|find out|web)\b/i, 'research'],
  [/\b(?:decision|decide|should i|compare|choose|pick)\b/i, 'decision'],
  [/\b(?:crm|lead|leads|contact|contacts|deal|deals|pipeline|customer)\b/i, 'crm'],
  [/\b(?:code ?gen|code|coding|build|app|website|site|script|program)\b/i, 'codegen'],
  [/\b(?:fabricat\w*|3d print\w*|cnc|cad|enclosure|part)\b/i, 'fabrication'],
  [/\b(?:project|projects|project update|status update)\b/i, 'project'],
  [/\b(?:question|answer it|just answer|tell me)\b/i, 'question'],
];

/** The engine a clarify reply names, or null when it names none (then it is a new request). */
export function routeFromClarifyReply(reply: string): GovernedWorkflowRoute | null {
  const text = String(reply ?? '').trim();
  if (!text) return null;
  for (const [pattern, route] of CLARIFY_ROUTES) if (pattern.test(text)) return route;
  return null;
}

/** Remember that Solomon just asked which engine a request is for. */
export function rememberRouteClarification(conversationId: string, transcript: string): void {
  rememberSlotRequest(conversationId, { route: 'unknown', transcript, slotId: ROUTE_CLARIFY_SLOT });
}

/**
 * Resolve a reply to "which engine?". Returns the ORIGINAL request + the engine the reply named, or null
 * (nothing pending, expired, or the reply names no engine — then it runs as its own request). The
 * question is cleared either way: it is answered once.
 */
export function resolveRouteClarification(conversationId: string, reply: string): { route: GovernedWorkflowRoute; transcript: string; answer: string } | null {
  const id = String(conversationId ?? '').trim();
  const entry = awaiting.get(id);
  if (!entry || entry.slotId !== ROUTE_CLARIFY_SLOT) return null;
  awaiting.delete(id);
  if (clock() - entry.atMs > PENDING_TTL_MS) return null;
  const route = routeFromClarifyReply(reply);
  if (!route || !entry.transcript.trim()) return null;
  return { route, transcript: entry.transcript, answer: String(reply ?? '').trim() };
}

export function hasPendingSlotRequest(conversationId: string): boolean {
  return awaiting.has(String(conversationId ?? '').trim());
}

/** Drop an abandoned question when the operator issues a full new command. */
export function discardPendingSlotRequest(conversationId:string):void {
  awaiting.delete(String(conversationId ?? '').trim());
}

// ── THE SITE THE OPERATOR IS LOOKING AT ──────────────────────────────────────
//
// A follow-up edit — "make the header navy" — carries no route and no artifact id
// of its own, exactly like a confirmation or a slot answer. So the conversation
// remembers the last site artifact it produced; the next turn that reads like a
// targeted edit is routed to CodeGen as a MODIFY of THAT artifact, without the
// client having to volunteer an active-artifact id. Holds a pointer, never
// execution. A longer TTL than a pending proposal because an operator edits a
// site across many turns, not within one confirm window.
const ACTIVE_ARTIFACT_TTL_MS = 60 * 60 * 1000;
const activeArtifacts = new Map<string, { artifactId: string; atMs: number }>();

// Keyed by tenant AND user AND conversation. conversationId is client-supplied, so
// a second tenant - or a second authenticated USER inside the same tenant - reusing
// the same string must never read or overwrite the first's active site. userId is
// optional so the store stays usable where no identity is carried; the same omitted
// identity is then applied consistently to both remember and get.
const activeArtifactKey = (tenantId: string, conversationId: string, userId?: string): string =>
  `${String(tenantId ?? '').trim()}\x00${String(userId ?? '').trim()}\x00${String(conversationId ?? '').trim()}`;

export function rememberActiveArtifact(tenantId: string, conversationId: string, artifactId: string, userId?: string): void {
  const key = activeArtifactKey(tenantId, conversationId, userId);
  const value = String(artifactId ?? '').trim();
  if (!String(tenantId ?? '').trim() || !String(conversationId ?? '').trim() || !value) return;
  // delete-then-set refreshes recency, so the site being actively edited is the
  // LAST to be evicted rather than the oldest by first insertion.
  activeArtifacts.delete(key);
  activeArtifacts.set(key, { artifactId: value, atMs: clock() });
  while (activeArtifacts.size > PENDING_MAX) {
    const oldest = activeArtifacts.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    activeArtifacts.delete(oldest);
  }
}

/** The substrate id of the site this tenant's conversation is editing, or null if
 * none is live (or it has aged out). */
export function getActiveArtifact(tenantId: string, conversationId: string, userId?: string): string | null {
  const key = activeArtifactKey(tenantId, conversationId, userId);
  const entry = activeArtifacts.get(key);
  if (!entry) return null;
  if (clock() - entry.atMs > ACTIVE_ARTIFACT_TTL_MS) { activeArtifacts.delete(key); return null; }
  return entry.artifactId;
}

// ── AN ORDERED MULTI-STEP CHAIN, WALKED ONE HOP PER CONFIRMATION ──────────────
//
// A single utterance ("add a lead for Vito's and fabricate an enclosure") is two
// ordered steps. The pending-INTENT store above holds ONE proposal; a chain holds
// the whole ordered plan plus a cursor, so the loop can propose hop 0, execute it
// on "go ahead", propose hop 1, execute it on the next "go ahead", and so on — the
// per-hop confirm gate, made durable across turns. Each executed hop records the
// substrate artifact it produced (lastArtifactId) so the next hop that consumes it
// ("...and deploy IT") can be threaded through the evidence gate.
//
// Like the intent store this holds PLAN, never execution: it sequences confirmations
// and remembers what was produced; running a hop belongs to the caller's dispatch.
export interface PendingChainHop {
  /** Set for a hop from a compound SHOW/SCAN/MAKE command — the runner executes it via executeCompoundHop. */
  compound?: import('./compound-command.js').CompoundHopSpec;
  index: number;
  route: GovernedWorkflowRoute;
  /** The hop's own words — the dispatcher re-plans these, not a summary. */
  segment: string;
  /** Flattened plan disposition, carried so the walk can rebuild the plan summary. */
  kind: 'action' | 'answer' | 'needs' | 'none';
  /** What Solomon proposes for this hop, echoed when it becomes the cursor. */
  proposalSpoken: string;
  /** True when this hop is a gated ACTION (a READY plan). */
  requiresConfirmation: boolean;
  /** The earlier hop whose produced ARTIFACT this hop consumes, or null. Evidence-gated: the hop cannot
   *  run until that upstream hop produced a substrate artifact. Only set for an ARTIFACT-producing source. */
  consumesArtifactFromHop: number | null;
  /** The earlier hop whose read-only ANSWER (research/decision) this hop threads in as CONTEXT, or null.
   *  A read-only hop produces no artifact, so it is NOT an artifact evidence gate — its answer text is
   *  threaded into this hop's ctx (priorAnswerText) instead of halting the chain on a phantom artifact. */
  consumesAnswerFromHop: number | null;
}

interface ChainEntry { hops: PendingChainHop[]; cursor: number; lastArtifactId: string | null; lastAnswerText: string | null; atMs: number }

const chains = new Map<string, ChainEntry>();

function sweepChains(): void {
  const now = clock();
  for (const [id, entry] of chains) {
    if (now - entry.atMs > PENDING_TTL_MS) chains.delete(id);
  }
  while (chains.size > PENDING_MAX) {
    const oldest = chains.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    chains.delete(oldest);
  }
}

/**
 * Store an ordered chain with the cursor at hop 0. A chain of fewer than two hops
 * is not stored — a single hop is an ordinary proposal, not a walk.
 */
export function rememberChain(conversationId: string, hops: PendingChainHop[]): void {
  const id = String(conversationId ?? '').trim();
  if (!id || !Array.isArray(hops) || hops.length < 2) return;
  chains.set(id, { hops, cursor: 0, lastArtifactId: null, lastAnswerText: null, atMs: clock() });
  sweepChains();
}

/** The chain awaiting confirmation, or null. TTL-swept like the intent store. */
export function peekChain(conversationId: string): ChainEntry | null {
  sweepChains();
  return chains.get(String(conversationId ?? '').trim()) ?? null;
}

export function hasPendingChain(conversationId: string): boolean {
  return peekChain(conversationId) !== null;
}

/**
 * Record the artifact the current cursor hop produced and advance to the next hop.
 * Returns the next hop, or null when the chain is complete (and then clears it).
 */
export function advanceChain(conversationId: string, producedArtifactId: string | null, producedAnswerText: string | null = null): PendingChainHop | null {
  const id = String(conversationId ?? '').trim();
  const entry = chains.get(id);
  if (!entry) return null;
  if (producedArtifactId && String(producedArtifactId).trim()) entry.lastArtifactId = String(producedArtifactId).trim();
  // A read-only hop's answer is the substrate the NEXT hop threads in as context (no artifact exists).
  if (producedAnswerText && String(producedAnswerText).trim()) entry.lastAnswerText = String(producedAnswerText).trim();
  entry.cursor += 1;
  entry.atMs = clock();
  const next = entry.hops[entry.cursor];
  if (!next) { chains.delete(id); return null; }
  return next;
}

export function clearChain(conversationId: string): void {
  chains.delete(String(conversationId ?? '').trim());
}

export function hasPendingIntent(conversationId: string): boolean {
  sweep();
  return pending.has(String(conversationId ?? '').trim());
}

export function peekPendingIntent(conversationId: string): PendingIntent | null {
  sweep();
  return pending.get(String(conversationId ?? '').trim())?.intent ?? null;
}

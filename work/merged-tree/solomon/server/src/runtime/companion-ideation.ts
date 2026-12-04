import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import { classifyCompanionTurn } from './companion-conversation.js';
import { appendAuditEvent } from '../storage/db.js';
import { enterKingmakerLifecycle, type EnterKingmakerLifecycleResult, type KingmakerLifecycleStage } from './kingmaker-lifecycle-join.js';
import type { KingmakerRiskClass } from './kingmaker-risk-classifier.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// ── IDEATE → SELECT → BUILD — the companion mode that can hand off to a build ──────
//
// The long-form companion mode exists to do NOTHING but talk (see
// companion-conversation.ts). But real conversations surface IDEAS — "what if we built
// a tide-chart widget", "maybe we could make a little inventory tracker". This module
// EXTENDS that no-task mode so those candidate ideas are CAPTURED (a durable, local
// idea list tied to the conversation), the operator can later SELECT one ("build that",
// "let's build the second idea"), and selecting it creates a PROPOSED build routed to
// the EXISTING governed build path (tool synthesis / CodeGen).
//
// ── THE INVARIANT THAT MUST HOLD (propose → confirm) ──────────────────────────────
//   Selecting an idea NEVER builds it. It creates a PROPOSED build (`executed: false`)
//   described back to the operator for confirmation. The build only RUNS after an
//   explicit operator confirm — and only then is it routed to the governed build path.
//   Nothing is ever built silently. This mirrors the general-proposal / mission-action
//   doctrine: a proposal is not an execution.
//
// ── LOCAL-FIRST ───────────────────────────────────────────────────────────────────
//   The idea list and the proposed builds live in a local JSON store. Idea capture and
//   selection are deterministic (regex, no model call), so the whole
//   capture → list → select → confirm loop is testable without any model or codegen
//   engine — the actual build runner is INJECTED at confirm time.

export interface CandidateIdea {
  ideaId: string;
  conversationId: string;
  tenantId: string;
  /** 1-based position of this idea within the conversation — how the operator refers to it ("the second idea"). */
  ordinal: number;
  /** The idea in the operator's OWN words, as captured. Never fabricated. */
  text: string;
  /** The phrase that marked this as an idea, for a truthful audit line. */
  matched: string;
  raisedAt: string;
}

export interface CapturedIdeaResult {
  captured: boolean;
  idea: CandidateIdea | null;
  reason: string;
}

export type ProposedBuildState = 'PROPOSED' | 'CONFIRMED_BUILDING' | 'BUILT' | 'BUILD_FAILED' | 'ROUTED_TO_KINGMAKER';

/** Where a confirmed build went when it was handed to the Kingmaker lifecycle (routeProposedBuildToKingmaker). */
export interface KingmakerRouting {
  lifecycleId: string;
  riskClass: KingmakerRiskClass;
  stage: KingmakerLifecycleStage;
  programId: string | null;
  founderReviewId: string | null;
  briefId: string | null;
  routedBy: string;
  routedAt: string;
  auditEventId: string;
}

export interface ProposedBuild {
  buildId: string;
  conversationId: string;
  tenantId: string;
  ideaId: string;
  ideaOrdinal: number;
  /** The discussed idea this build references — proving the build came from the conversation. */
  ideaText: string;
  state: ProposedBuildState;
  /** The propose→confirm invariant, made a field: a PROPOSED build has NOT executed. */
  executed: boolean;
  requiresGovernedExecution: true;
  /** The existing governed build path this routes to on confirm. */
  buildLane: 'codegen';
  operatorConfirmed: boolean;
  spoken: string;
  createdAt: string;
  updatedAt: string;
  /** Only ever populated by a real, confirmed build run. */
  buildResultRef: string | null;
  /** Set only when the confirmed build was entered into the Kingmaker lifecycle (it has NOT been built by that). */
  kingmaker?: KingmakerRouting;
}

// ── Idea capture ──────────────────────────────────────────────────────────────────
//
// An operator RAISES an idea with a proposing turn that carries CONTENT — "what if we
// built X", "maybe we could make Y", "I have an idea: Z". These are distinct from a
// SELECTION ("build that"), which references an already-captured idea and carries no
// new subject. Capture patterns are ordered; each captures the clause AFTER the marker
// as the idea text.
const IDEA_MARKERS: Array<{ re: RegExp; label: string }> = [
  { re: /\bidea\s*:\s*(.+)$/i, label: 'idea:' },
  { re: /\bi(?:'ve| have)\s+(?:got\s+)?an?\s+idea(?:[,:]|\s+(?:for|about|—|-))\s*(.+)$/i, label: 'i have an idea' },
  { re: /\bhere'?s\s+an?\s+idea(?:[,:]|\s+)\s*(.+)$/i, label: "here's an idea" },
  { re: /\bwhat\s+if\s+(?:we|i|you)\s+(?:built|build|made|make|created|create|had)\s+(.+)$/i, label: 'what if we built' },
  { re: /\bmaybe\s+(?:we|i)\s+(?:could|should)\s+(?:build|make|create|try\s+building)\s+(.+)$/i, label: 'maybe we could build' },
  { re: /\b(?:we|i)\s+(?:could|should)\s+(?:build|make|create)\s+(.+)$/i, label: 'we could build' },
  { re: /\bwhy\s+don'?t\s+(?:we|i)\s+(?:build|make|create)\s+(.+)$/i, label: "why don't we build" },
  { re: /\bit\s+would\s+be\s+(?:cool|nice|great|neat|handy|useful)\s+(?:to\s+(?:have|build|make)|if\s+we\s+(?:had|built|made))\s+(.+)$/i, label: 'it would be cool to have' },
  { re: /\bi(?:'ve| have)\s+been\s+thinking\s+(?:we|i)\s+(?:could|should)\s+(?:build|make|create)\s+(.+)$/i, label: 'been thinking we could build' },
];

function cleanIdeaText(raw: string): string {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'—-]+/, '')
    .replace(/[\s"'.!?,]+$/, '')
    .trim()
    .slice(0, 240);
}

/**
 * Detect and extract a candidate idea from a turn. Deterministic. Returns null when the
 * turn is not raising a new idea (e.g. it's a plain chat turn, or a build SELECTION).
 * A selection turn ("build that") is explicitly NOT treated as a new idea.
 */
export function detectCandidateIdea(transcript: string): { text: string; matched: string } | null {
  const t = String(transcript || '').trim();
  if (!t) return null;
  // A pure selection turn ("build the second idea") references an existing idea and carries
  // no new subject, so it must never be captured as a fresh idea. An explicit "idea: ..."
  // is always a capture even if it contains a build verb, so it is exempt from this guard.
  if (resolveSelectionOrdinalHint(t) !== null && !/\bidea\s*:/i.test(t)) return null;
  for (const marker of IDEA_MARKERS) {
    const hit = marker.re.exec(t);
    if (hit && hit[1]) {
      const text = cleanIdeaText(hit[1]);
      if (text.length >= 3) return { text, matched: marker.label };
    }
  }
  return null;
}

// ── Selection ──────────────────────────────────────────────────────────────────────
//
// A SELECTION references an already-captured idea: "build that", "build it", "let's
// build the second idea", "build the first one", "go with idea 2", "build the last
// one". It resolves to an ORDINAL (1-based) or to a relative marker (that/last).

const ORDINAL_WORDS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5, '6th': 6, '7th': 7, '8th': 8, '9th': 9, '10th': 10,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

const SELECT_VERB = /\b(?:build|make|create|go\s+with|do|let'?s\s+(?:build|make|do|go\s+with)|start\s+building)\b/i;

/**
 * Resolve a selection turn to an idea ordinal HINT: a positive integer for an explicit
 * ordinal, -1 for "that/it/this/last" (the most recent idea), or null when the turn is
 * not a selection at all. Kept separate so capture can cheaply detect a selection turn.
 */
export function resolveSelectionOrdinalHint(transcript: string): number | null {
  const t = String(transcript || '').trim().toLowerCase();
  if (!t || !SELECT_VERB.test(t)) return null;

  // "build idea 2" / "build the number two idea"
  const numeric = /\b(?:idea|option|one)\s+(?:number\s+)?(\d{1,2})\b/.exec(t) ?? /\bidea\s+#?(\d{1,2})\b/.exec(t) ?? /\bbuild\s+(?:the\s+)?#?(\d{1,2})\b/.exec(t);
  if (numeric) {
    const n = Number(numeric[1]);
    if (Number.isFinite(n) && n >= 1) return n;
  }
  // "build the second idea/one" / "go with the first"
  const wordOrd = /\b(?:the\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|1st|2nd|3rd|4th|5th|6th|7th|8th|9th|10th)\b(?:\s+(?:idea|one|option))?/.exec(t);
  if (wordOrd && ORDINAL_WORDS[wordOrd[1]]) {
    // Only treat as selection if it reads like picking an idea, not incidental.
    if (/\b(?:idea|one|option)\b/.test(t) || /\bbuild|make|create|go\s+with|do\b/.test(t)) return ORDINAL_WORDS[wordOrd[1]];
  }
  // "build the last one/idea"
  if (/\bthe\s+last\s+(?:one|idea)\b/.test(t)) return -1;
  // "build that" / "build it" / "build this" / "let's build that idea"
  if (/\b(?:build|make|create|do|go\s+with)\s+(?:that|it|this)(?:\s+idea|\s+one)?\b/.test(t)) return -1;
  // bare "build that idea"
  if (/\bthat\s+idea\b/.test(t)) return -1;
  return null;
}

interface StoreShape {
  ideas: CandidateIdea[];
  builds: ProposedBuild[];
}

const defaultStore = (): StoreShape => ({ ideas: [], builds: [] });
const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

/** The governed build runner injected at confirm time. In production it wraps the
 *  existing CodeGen path (runGovernedCodeGeneration / planCodegen); in tests it's a stub.
 *  It is invoked ONLY after an explicit operator confirm. */
export type GovernedBuildRunner = (build: ProposedBuild) => Promise<{ ok: boolean; ref: string }> | { ok: boolean; ref: string };

export interface ConfirmBuildResult {
  status: 'BUILT' | 'BUILD_FAILED' | 'REFUSED';
  executed: boolean;
  routedTo: 'codegen' | null;
  build: ProposedBuild;
  reason: string;
}

export class CompanionIdeationRuntime {
  private storePath: string;

  constructor(storePath = process.env.SOLOMON_COMPANION_IDEA_STORE ?? '.test-runtime/companion-idea-store.json') {
    this.storePath = resolve(storePath);
  }

  private read(): StoreShape {
    try {
      const parsed = JSON.parse(readFileSync(this.storePath, 'utf8')) as StoreShape;
      if (!parsed || !Array.isArray(parsed.ideas) || !Array.isArray(parsed.builds)) return defaultStore();
      return parsed;
    } catch {
      return defaultStore();
    }
  }

  private write(store: StoreShape): void {
    mkdirSync(dirname(this.storePath), { recursive: true });
    writeFileSync(this.storePath, JSON.stringify(store, null, 2));
  }

  /**
   * Capture a candidate idea raised in a companion turn. Only captures when the turn is
   * actually proposing an idea (detectCandidateIdea fires) — a plain chat turn or a
   * selection turn captures nothing. The idea is appended to the conversation's durable
   * list with a stable 1-based ordinal.
   */
  captureFromTurn(conversationId: string, transcript: string, tenantId = LOCAL_PRIMARY_TENANT): CapturedIdeaResult {
    const conv = String(conversationId ?? '').trim();
    if (!conv) return { captured: false, idea: null, reason: 'No conversation id.' };
    const detected = detectCandidateIdea(transcript);
    if (!detected) return { captured: false, idea: null, reason: 'No candidate idea in this turn.' };

    const store = this.read();
    const existing = store.ideas.filter((i) => i.conversationId === conv && i.tenantId === tenantId);
    const ordinal = existing.length + 1;
    const idea: CandidateIdea = {
      ideaId: id('idea'),
      conversationId: conv,
      tenantId,
      ordinal,
      text: detected.text,
      matched: detected.matched,
      raisedAt: now(),
    };
    store.ideas.push(idea);
    this.write(store);
    return { captured: true, idea, reason: `Captured idea #${ordinal} from this conversation.` };
  }

  listIdeas(conversationId: string, tenantId = LOCAL_PRIMARY_TENANT): CandidateIdea[] {
    const conv = String(conversationId ?? '').trim();
    return this.read().ideas
      .filter((i) => i.conversationId === conv && i.tenantId === tenantId)
      .sort((a, b) => a.ordinal - b.ordinal);
  }

  /**
   * SELECT an idea to build. Resolves the selection turn to a captured idea and creates a
   * PROPOSED build (executed:false) that references the discussed idea. It DOES NOT build
   * — the propose→confirm invariant holds: only confirmBuild routes it to the build path.
   */
  select(conversationId: string, transcript: string, tenantId = LOCAL_PRIMARY_TENANT): {
    status: 'PROPOSED' | 'NO_IDEAS' | 'NO_SELECTION' | 'OUT_OF_RANGE';
    build: ProposedBuild | null;
    reason: string;
  } {
    const conv = String(conversationId ?? '').trim();
    const ideas = this.listIdeas(conv, tenantId);
    const hint = resolveSelectionOrdinalHint(transcript);
    if (hint === null) return { status: 'NO_SELECTION', build: null, reason: 'This turn does not select an idea to build.' };
    if (ideas.length === 0) return { status: 'NO_IDEAS', build: null, reason: 'No candidate ideas have been captured in this conversation yet.' };

    const idea = hint === -1 ? ideas[ideas.length - 1] : ideas.find((i) => i.ordinal === hint) ?? null;
    if (!idea) return { status: 'OUT_OF_RANGE', build: null, reason: `There is no idea #${hint} in this conversation (have ${ideas.length}).` };

    const store = this.read();
    const timestamp = now();
    const build: ProposedBuild = {
      buildId: id('build'),
      conversationId: conv,
      tenantId,
      ideaId: idea.ideaId,
      ideaOrdinal: idea.ordinal,
      ideaText: idea.text,
      state: 'PROPOSED',
      executed: false,
      requiresGovernedExecution: true,
      buildLane: 'codegen',
      operatorConfirmed: false,
      spoken: `I've drafted a build from the idea we talked about — "${idea.text}". It's PROPOSED only; nothing is built yet. Say "go ahead" or "confirm" and I'll route it to the governed build path.`,
      createdAt: timestamp,
      updatedAt: timestamp,
      buildResultRef: null,
    };
    store.builds.push(build);
    this.write(store);
    return { status: 'PROPOSED', build, reason: `Proposed a build from idea #${idea.ordinal}. It stays PROPOSED until you confirm.` };
  }

  getBuild(buildId: string): ProposedBuild | null {
    return this.read().builds.find((b) => b.buildId === buildId) ?? null;
  }

  /**
   * CONFIRM a proposed build. The propose→confirm invariant is enforced HERE: without an
   * explicit operator confirm the build stays PROPOSED and NOTHING runs. With confirm, the
   * build is routed to the governed build path via the injected runner, and only then is
   * `executed` set true with the real result reference.
   */
  async confirmBuild(input: {
    buildId: string;
    operatorConfirmed?: boolean;
    runBuild: GovernedBuildRunner;
  }): Promise<ConfirmBuildResult> {
    const store = this.read();
    const idx = store.builds.findIndex((b) => b.buildId === input.buildId);
    if (idx < 0) throw new Error(`FAIL_CLOSED: proposed build not found: ${input.buildId}`);
    const build = store.builds[idx];

    // INVARIANT: no confirm → no build. Stays PROPOSED, executed:false.
    if (input.operatorConfirmed !== true) {
      const refused: ProposedBuild = { ...build, updatedAt: now() };
      store.builds[idx] = refused;
      this.write(store);
      return {
        status: 'REFUSED',
        executed: false,
        routedTo: null,
        build: refused,
        reason: 'FAIL_CLOSED: a proposed build only runs after an explicit operator confirm. It stays PROPOSED.',
      };
    }
    if (build.executed) {
      return { status: 'BUILT', executed: true, routedTo: 'codegen', build, reason: 'Build already ran.' };
    }

    // Mark confirmed + building, then route to the governed build path.
    const building: ProposedBuild = { ...build, state: 'CONFIRMED_BUILDING', operatorConfirmed: true, updatedAt: now() };
    store.builds[idx] = building;
    this.write(store);

    try {
      const result = await input.runBuild(building);
      const done = this.read();
      const j = done.builds.findIndex((b) => b.buildId === input.buildId);
      const built: ProposedBuild = {
        ...building,
        state: result.ok ? 'BUILT' : 'BUILD_FAILED',
        executed: result.ok,
        buildResultRef: result.ref || null,
        updatedAt: now(),
      };
      if (j >= 0) done.builds[j] = built;
      this.write(done);
      return {
        status: result.ok ? 'BUILT' : 'BUILD_FAILED',
        executed: result.ok,
        routedTo: 'codegen',
        build: built,
        reason: result.ok
          ? `Confirmed and routed to the ${built.buildLane} build path. Result ${result.ref}.`
          : `Confirmed and routed to the ${built.buildLane} build path, but the build did not succeed.`,
      };
    } catch (error) {
      const done = this.read();
      const j = done.builds.findIndex((b) => b.buildId === input.buildId);
      const failed: ProposedBuild = { ...building, state: 'BUILD_FAILED', executed: false, updatedAt: now() };
      if (j >= 0) done.builds[j] = failed;
      this.write(done);
      return {
        status: 'BUILD_FAILED',
        executed: false,
        routedTo: 'codegen',
        build: failed,
        reason: `Confirmed and routed to the ${failed.buildLane} build path, but it threw: ${error instanceof Error ? error.message : String(error)}.`,
      };
    }
  }

  listBuilds(conversationId: string, tenantId = LOCAL_PRIMARY_TENANT): ProposedBuild[] {
    const conv = String(conversationId ?? '').trim();
    return this.read().builds.filter((b) => b.conversationId === conv && b.tenantId === tenantId);
  }

  /** Test-only reset so exact-count assertions are deterministic. */
  resetForTests(): void {
    this.write(defaultStore());
  }

  /** Persist the Kingmaker routing on a proposed build (used by routeProposedBuildToKingmaker). */
  recordKingmakerRouting(buildId: string, routing: KingmakerRouting): ProposedBuild | null {
    const store = this.read();
    const idx = store.builds.findIndex((b) => b.buildId === buildId);
    if (idx < 0) return null;
    const routed: ProposedBuild = {
      ...store.builds[idx],
      state: 'ROUTED_TO_KINGMAKER',
      operatorConfirmed: true,
      // Entering the lifecycle is not a build: the worker (and its receipts) decide whether anything is built.
      executed: false,
      kingmaker: routing,
      updatedAt: now(),
    };
    store.builds[idx] = routed;
    this.write(store);
    return routed;
  }
}

// ── SELECTED IDEA → KINGMAKER LIFECYCLE ─────────────────────────────────────────────
//
// The ideate → select → BUILD loop used to end at an injected runner nobody in production supplied, so a
// selected companion idea had nowhere governed to go. This hands a CONFIRMED proposed build to the one governed
// Kingmaker lifecycle (kingmaker-lifecycle-join.enterKingmakerLifecycle), which risk-classes it like any other
// request: GREEN → build queue (the event-driven build worker picks it up and demands operator acceptance
// tests), YELLOW → a scope brief a DISTINCT approver must approve, RED → Founder Review Pending. The propose →
// confirm invariant still holds (no confirm → REFUSED, stays PROPOSED), the tenant is checked (a build proposed in
// one tenant can never be routed into another tenant's lifecycle), and routing is audited on the tenant's chain.

export type RouteToKingmakerRefusal = 'BUILD_NOT_FOUND' | 'TENANT_MISMATCH' | 'NOT_CONFIRMED' | 'ALREADY_BUILT' | 'REQUESTER_REQUIRED';

export type RouteToKingmakerResult =
  | { status: 'ROUTED'; executed: false; routedTo: 'kingmaker-lifecycle'; idempotent: boolean; build: ProposedBuild; riskClass: KingmakerRiskClass; lifecycleId: string; stage: KingmakerLifecycleStage; reason: string }
  | { status: 'REFUSED'; executed: false; routedTo: null; code: RouteToKingmakerRefusal; build: ProposedBuild | null; reason: string; auditEventId: string | null };

function ideaTitle(text: string): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const title = clean.length > 80 ? `${clean.slice(0, 77).replace(/\s+\S*$/, '')}…` : clean;
  return title ? title.charAt(0).toUpperCase() + title.slice(1) : 'Companion idea';
}

export function routeProposedBuildToKingmaker(input: {
  runtime: CompanionIdeationRuntime;
  buildId: string;
  /** The tenant the caller is authenticated in (a route passes the session's own tenant, never a header). */
  tenantId: string;
  /** The accountable requester — the operator who confirmed (the requester side of every later SoD check). */
  requesterUserId: string;
  operatorConfirmed?: boolean;
  /** Test seam; defaults to the real governed lifecycle entry. */
  enter?: (entry: Parameters<typeof enterKingmakerLifecycle>[0]) => EnterKingmakerLifecycleResult;
}): RouteToKingmakerResult {
  const tenantId = String(input.tenantId ?? '').trim() || LOCAL_PRIMARY_TENANT;
  const requester = String(input.requesterUserId ?? '').trim();
  const build = input.runtime.getBuild(String(input.buildId ?? '').trim());
  const refuse = (code: RouteToKingmakerRefusal, reason: string, subject: ProposedBuild | null): RouteToKingmakerResult => {
    let auditEventId: string | null = null;
    try {
      auditEventId = appendAuditEvent({
        tenantId, userId: requester || 'unidentified', mutationType: 'companion_ideation.route_refused', entityType: 'companion_build',
        entityId: String(input.buildId ?? 'unknown'), operation: 'companion_ideation.route_refused', payload: { code, reason },
      }).eventId;
    } catch { /* audit chain unavailable: the refusal itself still stands */ }
    return { status: 'REFUSED', executed: false, routedTo: null, code, build: subject, reason, auditEventId };
  };
  if (!requester) return refuse('REQUESTER_REQUIRED', 'FAIL_CLOSED: an accountable requester is required to enter the Kingmaker lifecycle.', build);
  if (!build) return refuse('BUILD_NOT_FOUND', `FAIL_CLOSED: proposed build not found: ${String(input.buildId)}`, null);
  // Tenant scoping: the idea was captured in one tenant's conversation; it may only enter THAT tenant's lifecycle.
  if (build.tenantId !== tenantId) return refuse('TENANT_MISMATCH', 'FAIL_CLOSED: this proposed build belongs to another tenant.', null);
  if (build.kingmaker && build.state === 'ROUTED_TO_KINGMAKER') {
    return {
      status: 'ROUTED', executed: false, routedTo: 'kingmaker-lifecycle', idempotent: true, build, riskClass: build.kingmaker.riskClass,
      lifecycleId: build.kingmaker.lifecycleId, stage: build.kingmaker.stage, reason: 'Already entered into the Kingmaker lifecycle; nothing new was created.',
    };
  }
  if (build.executed || build.state === 'BUILT') return refuse('ALREADY_BUILT', 'This proposed build already ran on the codegen path; it is not re-entered.', build);
  // INVARIANT: no confirm → nothing enters the lifecycle. The build stays PROPOSED, executed:false.
  if (input.operatorConfirmed !== true) return refuse('NOT_CONFIRMED', 'FAIL_CLOSED: a proposed build only goes to Kingmaker after an explicit operator confirm. It stays PROPOSED.', build);

  const enter = input.enter ?? enterKingmakerLifecycle;
  const entered = enter({
    tenantId,
    title: ideaTitle(build.ideaText),
    // The operator's OWN words, as captured — never an invented scope.
    requestPlain: build.ideaText,
    requesterUserId: requester,
  });
  const lifecycle = entered.lifecycle;
  const auditEventId = appendAuditEvent({
    tenantId, userId: requester, mutationType: 'companion_ideation.routed_to_kingmaker', entityType: 'companion_build', entityId: build.buildId,
    operation: 'companion_ideation.routed_to_kingmaker',
    payload: { conversationId: build.conversationId, ideaId: build.ideaId, ideaOrdinal: build.ideaOrdinal, lifecycleId: lifecycle.lifecycleId, riskClass: entered.riskClass, stage: lifecycle.stage, programId: entered.program?.programId ?? null },
  }).eventId;
  const routed = input.runtime.recordKingmakerRouting(build.buildId, {
    lifecycleId: lifecycle.lifecycleId,
    riskClass: entered.riskClass,
    stage: lifecycle.stage,
    programId: entered.program?.programId ?? null,
    founderReviewId: entered.founderReviewId ?? null,
    briefId: entered.brief?.briefId ?? null,
    routedBy: requester,
    routedAt: now(),
    auditEventId,
  }) ?? build;
  const next = entered.riskClass === 'RED'
    ? 'It touched founder-level risk, so it is parked at Founder Review Pending: no build, estimate or commitment until a founder decides.'
    : entered.riskClass === 'YELLOW'
      ? 'It needs research and scoping first: a scope brief now waits for approval from someone other than you before it can reach the build queue.'
      : 'It is GREEN, so it is in the build queue. The build worker will not build it without operator acceptance tests attached.';
  return {
    status: 'ROUTED', executed: false, routedTo: 'kingmaker-lifecycle', idempotent: false, build: routed, riskClass: entered.riskClass,
    lifecycleId: lifecycle.lifecycleId, stage: lifecycle.stage,
    reason: `Entered "${ideaTitle(build.ideaText)}" into the Kingmaker lifecycle as ${entered.riskClass}. ${next} Nothing has been built yet.`,
  };
}

/**
 * A stateful IDEATION SESSION over one companion conversation — the simplest way to run
 * the capture → select → confirm loop. Each operator turn is offered to the session:
 * it captures an idea if the turn raises one, or proposes a build if the turn selects one.
 * Purely a convenience over CompanionIdeationRuntime; all state stays in the local store.
 */
export interface CompanionIdeationTurnResult {
  /** 'chat' when the turn neither raised nor selected an idea — the companion path handles it. */
  kind: 'idea-captured' | 'build-proposed' | 'chat';
  idea?: CandidateIdea;
  build?: ProposedBuild;
  reason: string;
}

export function createCompanionIdeationSession(
  conversationId: string,
  runtime = new CompanionIdeationRuntime(),
  tenantId = LOCAL_PRIMARY_TENANT,
) {
  return {
    conversationId,
    get ideas() { return runtime.listIdeas(conversationId, tenantId); },
    get builds() { return runtime.listBuilds(conversationId, tenantId); },
    /** Offer an operator turn to the session. Selection takes precedence over capture. */
    offerTurn(transcript: string): CompanionIdeationTurnResult {
      // A selection turn is handled first — it references existing ideas, never a new one.
      if (resolveSelectionOrdinalHint(transcript) !== null) {
        const selected = runtime.select(conversationId, transcript, tenantId);
        if (selected.status === 'PROPOSED' && selected.build) {
          return { kind: 'build-proposed', build: selected.build, reason: selected.reason };
        }
        // A selection with nothing to select falls through to chat (companion handles it warmly).
        return { kind: 'chat', reason: selected.reason };
      }
      const captured = runtime.captureFromTurn(conversationId, transcript, tenantId);
      if (captured.captured && captured.idea) {
        return { kind: 'idea-captured', idea: captured.idea, reason: captured.reason };
      }
      return { kind: 'chat', reason: 'A companion chat turn — no idea raised or selected.' };
    },
    confirm(buildId: string, runBuild: GovernedBuildRunner) {
      return runtime.confirmBuild({ buildId, operatorConfirmed: true, runBuild });
    },
  };
}

/**
 * Is this transcript an ideation-relevant turn (raising or selecting an idea)? Lets the
 * router know a companion no-task turn ALSO carries an ideation signal, without moving it
 * off the companion path (companion chat still composes the warm reply).
 */
export function isIdeationTurn(transcript: string): boolean {
  return detectCandidateIdea(transcript) !== null || resolveSelectionOrdinalHint(transcript) !== null;
}

/**
 * Does this turn carry an ideation signal that arises within a companion (no-task)
 * conversation? True for any ideation turn; the companion classifier is consulted only to
 * annotate context, never to gate capture — an idea raised mid-chat is still captured.
 */
export function isCompanionIdeationTurn(transcript: string): boolean {
  if (!isIdeationTurn(transcript)) return false;
  // Consult the companion classifier purely so callers can see this is a no-task lane turn.
  void classifyCompanionTurn(transcript);
  return true;
}

export const COMPANION_IDEATION_CONTRACT = {
  purpose: 'Capture candidate ideas in companion chat and route a SELECTED idea to a PROPOSED, confirm-gated build.',
  ideasAreCapturedLocally: true,
  ideaListTiedToConversation: true,
  selectionCreatesProposedBuild: true,
  proposedBuildExecutedFalseUntilConfirm: true,
  buildRunsOnlyAfterOperatorConfirm: true,
  routesToExistingGovernedBuildPath: true,
  confirmedIdeaCanEnterKingmakerLifecycle: true,
  kingmakerEntryIsRiskClassedNotBuilt: true,
  neverBuildsSilently: true,
  localFirst: true,
  neverFabricatesIdeas: true,
} as const;

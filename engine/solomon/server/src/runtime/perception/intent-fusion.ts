// INTENT FUSION — the agnostic, ADVISORY intent / urgency / wellbeing spine.
//
// WHAT THIS IS. ~80% of what a person communicates is not the words. Solomon
// already extracts the pieces: the cadence of a typed/spoken request, the
// geometry-only nonverbal cues MediaPipe produces (never identity), how loaded
// the current session is, and what it has learned about this subject in prior
// sealed sessions. This module FUSES those derived signals into one IntentReading
// — an estimate of urgency, of the operator's cognitive load, and of what they
// actually need — and uses it to PERSONALISE the response: tighter and faster
// when a request is urgent, one factual break-reminder when the load is high.
//
// WHAT THIS IS NOT — and the wall that makes it safe to build. This layer is
// ADVISORY ONLY. It lives behind exactly the wall the decision-reasoner lives
// behind (see decision-reasoner.ts / memory tss-decision-reasoner-advisory-only
// and tss-identity-gating-doctrine): it may change HOW Solomon phrases,
// prioritises, and sequences, and it may SURFACE a wellbeing nudge. It may NEVER
// gate an action. No confirmation is skipped because a request "seemed urgent",
// no mutation is auto-escalated because a hand went up. That invariant is
// enforced two ways here: at the TYPE level (`advisoryOnly: true` on every
// reading) and structurally — this module imports nothing from, and is imported
// by nothing in, the propose→confirm→execute path. It feeds response shaping and
// the evidence dashboard, and only those.
//
// EGRESS (memory tss-data-egress-security-model, tss-ambient-perception-camera-spec).
// Raw frames/audio NEVER reach this module — only DERIVED, bounded signals do:
// MediaPipe geometry numbers, cadence counts, session counters, and the text of
// already-sealed summaries. Interpretation knowledge ("a clenched jaw plus a fast
// cadence reads as stress") is generic, INBOUND knowledge — seeded locally in the
// interpreters below and enrichable later through the existing inbound grounding
// lane. The operator's biometric data is never sent anywhere.
//
// BUILDABILITY (the operator's "agnostic intent parsing and buildability
// permeating every level"). Intent parsing is CHANNEL-AGNOSTIC and EXTENSIBLE:
// interpreters register onto a bus (registerIntentInterpreter) and each
// contributes IntentSignals from its own channel. A new channel — a gait model, a
// vocal-tone model, a client-specific interpreter — plugs in without touching the
// fusion core. The fusion is pure and deterministic so it is fully testable.

import { checkUtterance } from '../../intelligence/interaction-model.js';
import type { CommunicationCues } from '../mediapipe-task-context.js';

/** Channel a signal came from. Open string type — new channels are allowed. */
export type IntentChannel =
  | 'TEXT_CADENCE'
  | 'NONVERBAL_CUE'
  | 'INTERACTION_HISTORY'
  | 'SESSION_LOAD'
  | 'RESEARCH_LEXICON'
  | (string & {});

/** One evidence-bound contribution to the fused reading, from a single channel. */
export interface IntentSignal {
  channel: IntentChannel;
  /** Contribution to fused urgency, 0..1. Omit if this signal says nothing about urgency. */
  urgency?: number;
  /** Contribution to operator cognitive/stress LOAD, 0..1. Drives the wellbeing nudge. */
  load?: number;
  /** Agnostic need tags this signal supports (e.g. 'speed', 'decision', 'reassurance'). */
  needs?: string[];
  /** How much to trust this signal, 0..1. Fusion weights every contribution by this. */
  confidence: number;
  /** Plain, evidence-bound reason — rendered in the evidence dashboard; never invented. */
  reason: string;
}

/** Counters about the CURRENT session — the load channel's only input. */
export interface SessionLoad {
  turnsInWindow: number;
  windowMinutes: number;
  highStakesInWindow: number;
  continuousMinutes: number;
}

/** Everything an interpreter is allowed to see. All fields are DERIVED, never raw. */
export interface IntentContext {
  /** The current request text (transcript or typed). */
  text?: string;
  /** MediaPipe geometry cues, or null when the camera is off. Never raw landmarks. */
  cues?: CommunicationCues | null;
  /** Derived sealed-summary text from prior sessions (never raw payloads). */
  interactionSummaries?: string[];
  /** Counters about the current session, or null when unknown. */
  sessionLoad?: SessionLoad | null;
}

export interface IntentReading {
  /** Fused urgency, 0..1. */
  urgency: number;
  /** Fused operator load, 0..1. */
  load: number;
  /** Deduped inferred needs, most-supported first. */
  needTags: string[];
  /** ONE lint-clean factual break-reminder, or null. Suppressed unless it can cite a real number. */
  wellbeingNudge: string | null;
  /** How the response should be shaped. A SUGGESTION for the shaper — it binds nothing. */
  personalization: {
    tonePriority: 'TERSE_FAST' | 'STEADY' | 'NORMAL';
    proactiveDepth: 'MINIMAL' | 'NORMAL' | 'RICH';
  };
  /** Full provenance for the dashboard. */
  signals: IntentSignal[];
  /** TYPE-LEVEL guarantee this reading never gates an action. Always true. */
  advisoryOnly: true;
}

// ── Interpreter bus (the buildability seam) ──────────────────────────────────

export type IntentInterpreter = (ctx: IntentContext) => IntentSignal[];

const registered: IntentInterpreter[] = [];

/** Register a new channel interpreter. New perception channels plug in here. */
export function registerIntentInterpreter(fn: IntentInterpreter): void {
  if (typeof fn === 'function') registered.push(fn);
}
/** Test hook: drop all externally-registered interpreters (built-ins remain). */
export function __resetIntentInterpreters(): void { registered.length = 0; }

// ── Built-in interpreters ────────────────────────────────────────────────────

/** Urgency from the cadence of the request itself — derived counts, not raw audio. */
function textCadenceInterpreter(ctx: IntentContext): IntentSignal[] {
  const text = String(ctx.text ?? '').trim();
  if (!text) return [];
  const lower = text.toLowerCase();
  const urgentLex = ['asap', 'immediately', 'urgent', 'emergency', 'right now', 'right away',
    'hurry', 'quickly', 'deadline', 'overdue', "can't wait", 'need this now'];
  const hits = urgentLex.filter((w) => lower.includes(w));
  const bangs = (text.match(/!/g) ?? []).length;
  const shouts = (text.match(/\b[A-Z]{3,}\b/g) ?? []).length;
  let urgency = 0;
  const reasons: string[] = [];
  if (hits.length) { urgency += Math.min(0.5, hits.length * 0.25); reasons.push(`urgency words: ${hits.slice(0, 3).join(', ')}`); }
  if (bangs) { urgency += Math.min(0.2, bangs * 0.1); reasons.push(`${bangs} exclamation${bangs > 1 ? 's' : ''}`); }
  if (shouts) { urgency += Math.min(0.2, shouts * 0.1); reasons.push(`${shouts} capitalised word${shouts > 1 ? 's' : ''}`); }
  if (urgency <= 0) return [];
  return [{ channel: 'TEXT_CADENCE', urgency: Math.min(1, urgency), needs: ['speed'], confidence: 0.7, reason: reasons.join('; ') }];
}

/** Gesture emphasis + expression-cue intensity from MediaPipe geometry (never identity). */
function nonverbalCueInterpreter(ctx: IntentContext): IntentSignal[] {
  const cues = ctx.cues;
  if (!cues || (!cues.faceDetected && !cues.poseDetected)) return [];
  const out: IntentSignal[] = [];
  const raised = Boolean(cues.handsRaised?.left || cues.handsRaised?.right);
  if (raised || cues.handCount >= 2) {
    out.push({
      channel: 'NONVERBAL_CUE', urgency: 0.3, needs: ['acknowledgement'], confidence: 0.4,
      reason: `gesture emphasis (hands: ${cues.handCount}${raised ? ', raised' : ''})`,
    });
  }
  // expressionCues is an agnostic Record<string,number>; a high mean reads as elevated
  // expression intensity — a LOAD proxy only, low confidence, and honestly labelled (we do
  // not claim to know each cue's semantics, only that intensity is up).
  const values = Object.values(cues.expressionCues ?? {}).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (values.length) {
    const intensity = Math.max(0, Math.min(1, values.reduce((a, b) => a + b, 0) / values.length));
    if (intensity >= 0.5) {
      out.push({
        channel: 'NONVERBAL_CUE', load: intensity, confidence: 0.35,
        reason: `elevated facial-expression cue intensity (${intensity.toFixed(2)} mean across ${values.length} cue${values.length > 1 ? 's' : ''})`,
      });
    }
  }
  return out;
}

/** Load from continuous time + a run of high-stakes decisions; urgency from turn density. */
function sessionLoadInterpreter(ctx: IntentContext): IntentSignal[] {
  const load = ctx.sessionLoad;
  if (!load) return [];
  const out: IntentSignal[] = [];
  let loadScore = 0;
  const reasons: string[] = [];
  if (load.continuousMinutes >= 45) {
    // Caps at 0.7 so a long-enough unbroken stretch (~90 min) can cross the nudge
    // threshold on its own, while a moderate stretch stays quiet (remind, don't nag).
    loadScore += Math.min(0.7, 0.2 + (load.continuousMinutes - 45) / 90);
    reasons.push(`${Math.round(load.continuousMinutes)} min without a break`);
  }
  if (load.highStakesInWindow >= 3) {
    // Caps at 0.6 so a genuine run of irreversible calls (~5) can cross the nudge
    // threshold on its own; three alone stays under it.
    loadScore += Math.min(0.6, load.highStakesInWindow * 0.12);
    reasons.push(`${load.highStakesInWindow} high-stakes decisions in ${Math.round(load.windowMinutes)} min`);
  }
  if (loadScore > 0) out.push({ channel: 'SESSION_LOAD', load: Math.min(1, loadScore), confidence: 0.8, reason: reasons.join('; ') });
  if (load.windowMinutes > 0) {
    const density = load.turnsInWindow / Math.max(1, load.windowMinutes);
    if (density >= 1) {
      out.push({
        channel: 'SESSION_LOAD', urgency: Math.min(0.5, 0.2 + (density - 1) * 0.25), needs: ['speed'], confidence: 0.5,
        reason: `${load.turnsInWindow} requests in ${Math.round(load.windowMinutes)} min`,
      });
    }
  }
  return out;
}

/** Learned load from derived summaries of prior sealed sessions — this is "learn urgency". */
function interactionHistoryInterpreter(ctx: IntentContext): IntentSignal[] {
  const summaries = (ctx.interactionSummaries ?? []).filter((s): s is string => typeof s === 'string' && s.trim().length > 0);
  if (!summaries.length) return [];
  const joined = summaries.join(' ').toLowerCase();
  const stressLex = ['stress', 'frustrat', 'overwhelm', 'tense', 'anxious', 'pressure', 'exhaust', 'burn'];
  const hits = stressLex.filter((w) => joined.includes(w));
  if (!hits.length) return [];
  return [{ channel: 'INTERACTION_HISTORY', load: Math.min(0.4, hits.length * 0.15), confidence: 0.4, reason: `learned pattern from prior sessions (${hits.slice(0, 2).join(', ')})` }];
}

const BUILT_IN: readonly IntentInterpreter[] = [
  textCadenceInterpreter, nonverbalCueInterpreter, sessionLoadInterpreter, interactionHistoryInterpreter,
];
function allInterpreters(): IntentInterpreter[] { return [...BUILT_IN, ...registered]; }

// ── Fusion ───────────────────────────────────────────────────────────────────

function isValidSignal(s: unknown): s is IntentSignal {
  if (!s || typeof s !== 'object') return false;
  const sig = s as Record<string, unknown>;
  if (typeof sig.channel !== 'string' || typeof sig.confidence !== 'number' || typeof sig.reason !== 'string') return false;
  return typeof sig.urgency === 'number' || typeof sig.load === 'number' || Array.isArray(sig.needs);
}

/** Confidence-weighted mean of a dimension, with a small bonus when channels AGREE. */
function weightedFuse(signals: IntentSignal[], dim: 'urgency' | 'load'): number {
  const contrib = signals.filter((s) => typeof s[dim] === 'number');
  if (!contrib.length) return 0;
  let num = 0, den = 0;
  for (const s of contrib) {
    const v = Math.max(0, Math.min(1, s[dim] as number));
    const w = Math.max(0.01, Math.min(1, s.confidence));
    num += v * w; den += w;
  }
  const base = den ? num / den : 0;
  const channels = new Set(contrib.map((s) => s.channel)).size;
  const agreement = channels >= 2 ? Math.min(0.15, (channels - 1) * 0.08) : 0;
  return Math.max(0, Math.min(1, base + agreement));
}

/** Rank need tags by confidence-weighted support across signals. */
function rankNeeds(signals: IntentSignal[]): string[] {
  const weight = new Map<string, number>();
  for (const s of signals) {
    for (const need of s.needs ?? []) {
      if (typeof need !== 'string' || !need.trim()) continue;
      weight.set(need, (weight.get(need) ?? 0) + Math.max(0.01, Math.min(1, s.confidence)));
    }
  }
  return [...weight.entries()].sort((a, b) => b[1] - a[1]).map(([need]) => need);
}

const NUDGE_LOAD_THRESHOLD = 0.6;

/**
 * Build a wellbeing nudge — but ONLY as a factual world-claim that can cite a real
 * number, and ONLY if it survives the anti-patronizing linter (interaction-model).
 * A nudge that would read as a scold, a "you should", a therapy-register feeling
 * statement, or manufactured urgency is SUPPRESSED (returns null). This is the
 * governance wall that keeps "remind, don't enforce" honest.
 */
function deriveWellbeingNudge(load: number, ctx: IntentContext): string | null {
  if (load < NUDGE_LOAD_THRESHOLD) return null;
  const sl = ctx.sessionLoad;
  let line: string | null = null;
  if (sl && sl.continuousMinutes >= 45) {
    line = `That's ${Math.round(sl.continuousMinutes)} minutes straight; decision accuracy drops the longer a stretch runs without a break.`;
  } else if (sl && sl.highStakesInWindow >= 3) {
    line = `That's ${sl.highStakesInWindow} high-stakes calls in ${Math.round(sl.windowMinutes)} minutes — a pause here is cheaper than an error.`;
  }
  if (!line) return null; // no real number to anchor the claim → say nothing
  if (checkUtterance(line).length > 0) return null; // failed the linter → suppress
  return line;
}

function personalizationFor(urgency: number, load: number): IntentReading['personalization'] {
  if (urgency >= 0.6) return { tonePriority: 'TERSE_FAST', proactiveDepth: 'MINIMAL' };
  if (load >= 0.6) return { tonePriority: 'STEADY', proactiveDepth: 'MINIMAL' };
  return { tonePriority: 'NORMAL', proactiveDepth: 'NORMAL' };
}

/**
 * Fuse all channels into one advisory reading. Pure and deterministic; a throwing
 * interpreter is swallowed so intent parsing can never break the turn. The result
 * PERSONALISES the response and MAY surface a nudge — it gates nothing.
 */
export function fuseIntent(ctx: IntentContext): IntentReading {
  const signals: IntentSignal[] = [];
  for (const interp of allInterpreters()) {
    try {
      const produced = interp(ctx);
      if (Array.isArray(produced)) for (const s of produced) if (isValidSignal(s)) signals.push(s);
    } catch { /* an interpreter must never break the turn */ }
  }
  const urgency = weightedFuse(signals, 'urgency');
  const load = weightedFuse(signals, 'load');
  return {
    urgency,
    load,
    needTags: rankNeeds(signals),
    wellbeingNudge: deriveWellbeingNudge(load, ctx),
    personalization: personalizationFor(urgency, load),
    signals,
    advisoryOnly: true,
  };
}

/**
 * Map a reading to a NON-BINDING speech bias the shaper may apply. Returns partial
 * fields only; the shaper composes them over the personality defaults and remains
 * free to ignore them. It only ever asks to TIGHTEN (strip robotic lead-ins/filler so
 * speech leads with the answer) — it never widens verbosity and never truncates the
 * answer. Sentence-length caps stay with the explicit personality slider, not inferred
 * urgency, so a wrong urgency read can never drop the substance of an answer.
 */
export function advisorySpeechBias(reading: IntentReading): { tighten?: boolean } {
  const tone = reading.personalization.tonePriority;
  if (tone === 'TERSE_FAST' || tone === 'STEADY') return { tighten: true };
  return {};
}

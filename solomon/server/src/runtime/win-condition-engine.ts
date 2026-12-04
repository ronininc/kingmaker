// WIN-CONDITION ENGINE — the ONE agnostic contract above every engine. The insight it encodes:
// "opponent" is not a chess thing, it is a VARIABLE that changes shape per task — it is the task's
// WIN CONDITION, framed adversarially. Chess's win condition is the engine; a build's is "the artifact
// produces the requested real-world result"; trading's is "profit over a horizon". One orchestra, one
// doctrine: frame the win condition -> decompose (reuse goal-decomposer, the existing conductor's
// parts) -> pursue -> measure -> learn. This module is the framer + the honesty/gating layer; it does
// NOT re-implement decomposition or execution — it points them at a task-shaped goal.
//
// The load-bearing distinction (the reason confidence can be honest): how CLOSED/VERIFIABLE the win
// condition is.
//   BUILDABLE   — closed, testable (code, sites, tools, media). You can PROVE you won. Confidence high.
//   ADVERSARIAL — open, noise-bound (markets, other agents' choices). You can measure, never promise.
//                 Confidence is capped no matter how much compute you throw at it — it is not
//                 compute-bound, it is uncertainty-bound.
//   MIXED       — a BUILDABLE artifact whose OUTCOME is adversarial ("build a trading bot that makes
//                 money"): the tool is verifiable, its profit is not, and it touches money.
//
// Money/irreversible actions carry the system's hardest gate (autonomy-release doctrine: auto-money is
// dead last, at 100%): real-money execution is NEVER auto — propose->confirm per action, paper first.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { getSqliteDir } from '../utils/runtime-paths.js';
import { decomposeImplicitGoal, singleImplicitHop, type GoalHop } from './goal-decomposer.js';
import { planRenderFidelity, type FidelityPlan, type FidelityTarget } from './render-fidelity-planner.js';
import { detectHostMemoryGb } from './host-capacity.js';

export type WinConditionType = 'BUILDABLE' | 'ADVERSARIAL' | 'MIXED';
export type PursuitGate = 'AUTO' | 'PROPOSE_CONFIRM' | 'MONEY_NEVER_AUTO';

export interface WinCondition {
  goal: string;
  type: WinConditionType;
  /** Can you TEST that you won? BUILDABLE yes; ADVERSARIAL no; MIXED the artifact yes, the outcome no. */
  verifiable: boolean;
  /** How "won" is measured. */
  metric: string;
  /** The success statement — a closed proof for BUILDABLE, an honest "measured, not guaranteed" otherwise. */
  doneWhen: string;
  /** How confident Solomon may EVER be for this class of win condition (0..1). */
  confidenceCeiling: number;
  touchesMoney: boolean;
  irreversible: boolean;
  gate: PursuitGate;
  /** The honest limit spoken to the operator (empty for clean BUILDABLE). */
  caveat: string;
}

// Signals — deterministic, so the same task always frames the same way (inspectable, governable).
// Build VERBS (bare make/create/write dropped — they collide with "make trades", "write an email";
// artifact NOUNS carry those cases) OR an artifact NOUN. Either signals a closed, buildable goal.
const BUILDABLE_RX = /\b(build|code|develop|design|generate|render|scaffold|implement|refactor|deploy|ship|(website|web ?app|landing ?page|web ?page|site|app|tool|bot|script|component|feature|crm|dashboard|poster|logo|video|report|api|worker|pipeline|spreadsheet|form))\b/i;
const ADVERSARIAL_RX = /\b(trade|trading|invest|investment|stock|stocks|crypto|coin|market|profit|profitable|beat|outperform|predict|forecast|bet|gamble|price|bull(ish)?|bear(ish)?|win the|opponent|chess|poker|negotiat|competitor|arbitrage|alpha|returns?)\b/i;
const MONEY_RX = /\b(trade|trading|buy|sell|invest|transfer|withdraw|deposit|pay|payment|purchase|order|money|profit|fund|\$|usd|usdc|btc|eth|webull|robinhood|coinbase|brokerage|wallet)\b/i;
// Destructive verbs are irreversible too (WP1): "wipe my Documents folder" used to frame as gate AUTO.
const IRREVERSIBLE_RX = /\b(deploy|publish|post|send|email|dm|delete|remove|go live|make live|submit|launch|wipe|erase|format|purge|destroy|drop)\b/i;

function classify(goal: string): WinConditionType {
  const b = BUILDABLE_RX.test(goal), a = ADVERSARIAL_RX.test(goal);
  if (b && a) return 'MIXED';       // build a thing that competes in an open domain
  if (a) return 'ADVERSARIAL';
  return 'BUILDABLE';               // fail toward "buildable/verifiable" — the honest, testable default
}

/** Frame ANY task as a win condition: its type, how it is measured, the honest confidence ceiling, and
 *  the gate. This is the "opponent as a variable" contract — the same call for chess, code, or trading. */
export function frameWinCondition(goal: string): WinCondition {
  const g = String(goal ?? '').trim();
  const type = classify(g);
  const touchesMoney = MONEY_RX.test(g);
  const irreversible = IRREVERSIBLE_RX.test(g) || touchesMoney;
  const gate: PursuitGate = touchesMoney ? 'MONEY_NEVER_AUTO' : irreversible ? 'PROPOSE_CONFIRM' : 'AUTO';

  if (type === 'BUILDABLE') {
    return {
      goal: g, type, verifiable: true,
      metric: 'the artifact exists and passes its checks (compiles / runs / tests / renders the requested result)',
      doneWhen: 'verified: it produces the requested real-world result',
      confidenceCeiling: 0.95, touchesMoney, irreversible, gate,
      caveat: irreversible ? 'This step changes something outside the machine — it stops for your confirmation.' : '',
    };
  }
  const openCaveat = 'This is an OPEN, adversarial win condition (dominated by noise, not compute). Solomon can research, build, measure and predict — never promise. Confidence is capped, and any real-money action stays propose->confirm, paper first.';
  if (type === 'ADVERSARIAL') {
    return {
      goal: g, type, verifiable: false,
      metric: 'measured outcome vs a baseline over the stated horizon',
      doneWhen: 'measured over the period — a result, not a guarantee',
      confidenceCeiling: 0.55, touchesMoney, irreversible, gate, caveat: openCaveat,
    };
  }
  // MIXED: the build is verifiable; the outcome is not. Confidence tracks the OUTCOME (the honest ceiling).
  return {
    goal: g, type, verifiable: false,
    metric: 'the tool is built and tested (verifiable); its profit/outcome is measured over time, not guaranteed',
    doneWhen: 'the artifact runs correctly AND its outcome is measured live — the tool is proven, the profit is not',
    confidenceCeiling: 0.55, touchesMoney, irreversible, gate,
    caveat: `${openCaveat} The artifact itself is fully verifiable — that part Solomon can prove.`,
  };
}

// ── Learning: the DATABASE is the model. Record (type -> attempt/win); confidence is the ceiling
// tempered toward the observed track record. No weight-training — cheap, inspectable, improves forever.
interface Tally { attempts: number; wins: number }
function ledgerPath(): string { const d = getSqliteDir(); mkdirSync(d, { recursive: true }); return join(d, 'win-condition-ledger.json'); }
function readLedger(): Record<string, Tally> {
  try { return existsSync(ledgerPath()) ? JSON.parse(readFileSync(ledgerPath(), 'utf8')) as Record<string, Tally> : {}; } catch { return {}; }
}
function writeLedger(l: Record<string, Tally>): void { try { writeFileSync(ledgerPath(), JSON.stringify(l)); } catch { /* read-only install still frames */ } }

/** Record one pursuit's real outcome for a win-condition type. This is the learning: it gets better at
 *  predicting how a class of task actually resolves as data accumulates. */
export function recordPursuitOutcome(type: WinConditionType, won: boolean): void {
  const l = readLedger();
  const t = l[type] ?? { attempts: 0, wins: 0 };
  t.attempts += 1; if (won) t.wins += 1;
  l[type] = t; writeLedger(l);
}

/** Ceiling tempered by the observed track record (Bayesian blend; the prior IS the ceiling). Early on it
 *  sits at the ceiling; with data it moves toward what actually happened — never ABOVE the ceiling. */
export function learnedConfidence(wc: WinCondition, ledger: Record<string, Tally> = readLedger()): number {
  const t = ledger[wc.type] ?? { attempts: 0, wins: 0 };
  const prior = 4; // strength of the ceiling prior, in pseudo-observations
  const rate = (t.wins + prior * wc.confidenceCeiling) / (t.attempts + prior);
  return Math.min(wc.confidenceCeiling, Number(rate.toFixed(3)));
}

export interface PursuitPlan {
  winCondition: WinCondition;
  /** The orchestra's parts — reused from the existing decomposer, not re-invented here. */
  hops: GoalHop[];
  /** The honest confidence: ceiling tempered by the learned track record. */
  honestConfidence: number;
  gate: PursuitGate;
  /** For a render/3D goal: the honest local/handoff/blocked fidelity route (reused, not re-invented). */
  renderPlan: FidelityPlan | null;
  narration: string;
}

const RENDER_GOAL_RX = /\b(render|3d|3-d|model|mesh|scene|photoreal|blender|texture|character|animation|video|image|poster|reel)\b/i;

/** For a render/3D goal, attach the honest fidelity route (DRAFT local / PARITY handoff / BLOCKED) from
 *  the render-fidelity planner — so a "make me a 3D character like that" pursuit knows, per this host,
 *  whether it hits the bar locally or must hand off. Null for non-render goals. */
function renderPlanForGoal(goal: string): FidelityPlan | null {
  if (!RENDER_GOAL_RX.test(goal)) return null;
  const target: FidelityTarget = /\b(parity|photoreal|8k|tripo|high[- ]?fidelity|game[- ]?ready|production)\b/i.test(goal)
    ? 'PARITY' : /\b(draft|preview|quick|rough|sketch)\b/i.test(goal) ? 'DRAFT' : 'STANDARD';
  const host = { os: process.platform as 'darwin' | 'linux' | 'win32', arch: (process.arch === 'arm64' ? 'arm64' : 'x64') as 'arm64' | 'x64', ramGb: detectHostMemoryGb() };
  const input = /\b(image|photo|picture|reference|from a? ?(pic|photo|image))\b/i.test(goal) ? 'image' : 'text';
  return planRenderFidelity({ target, input, photoreal: target === 'PARITY' || /\bphotoreal\b/i.test(goal), host });
}

/** The single agnostic entrypoint: frame the win condition, decompose it into the existing engine hops,
 *  and return a governed pursuit plan with honest confidence + the correct gate. Same call for any task. */
export function planPursuit(goal: string): PursuitPlan {
  const wc = frameWinCondition(goal);
  // A tandem goal decomposes into ≥2 ordered engine hops; a single-engine (or open/adversarial) goal
  // returns [] from the tandem decomposer BY DESIGN — that is where the single-engine path takes over.
  // A pursuit still has ONE stage in that case (decomposeProduction's "one honest stage" doctrine), so
  // fall back to a single implicit hop rather than a zero-hop plan that could never execute.
  const tandem = decomposeImplicitGoal(wc.goal);
  const single = tandem.length ? null : singleImplicitHop(wc.goal);
  const hops = tandem.length ? tandem : single ? [single] : [];
  const honestConfidence = learnedConfidence(wc);
  const partCount = hops.length || 1;
  const narration = wc.type === 'BUILDABLE'
    ? `Buildable, verifiable goal — ${partCount} stage(s). I can prove when it's done. ${wc.caveat}`.trim()
    : `${wc.type} win condition — ${partCount} stage(s). ${wc.caveat} I'll pursue and measure it; I won't promise the outcome, and anything touching money stops for your yes.`;
  return { winCondition: wc, hops, honestConfidence, gate: wc.gate, renderPlan: renderPlanForGoal(wc.goal), narration };
}

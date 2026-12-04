// LOCAL-FIRST REASONING ROUTER — the inference ladder, locked policy:
//   Tier 0 (default): native/local (Ollama). Solomon runs ALONE — zero tokens, zero egress.
//   Tier 1 (fallback): free NVIDIA NIM, ONLY when local genuinely cannot do the task
//                       ("when tokens are absolutely necessary"), and ONLY for non-sensitive content.
//
// This is the TS-native transplant of Hermes Agent's advance-chain-on-failure pattern
// (see ./THIRD_PARTY_NOTICES.txt, MIT). It exists to close the concrete failure the voice runtime
// hits today: when the local governed path cannot produce a usable reply, the orchestrator goes
// silent (packaged-speech-orchestrator "speaks nothing"). Escalating a FAILED local turn to a
// capable cloud model is what raises voice troubleshooting to "equal footing" on an 8GB host that
// cannot run a large model locally.
//
// Every escalation is logged through the real audit trail so the Truth Envelope can show whether an
// answer was sovereign-local or cloud-assisted. The NIM lane never becomes the default: it is only
// reached after the local tier fails or falls below the usable-answer threshold.
//
// LAN PLACEMENT (lan-model-router.ts). A caller that names its task kind opts into the owner's edge/big
// split: a DEEP kind (deep-reasoning, research, batch) is placed on a verified big host on the local network
// and never falls back to the local model or to a cloud tier — when no big host can take it, the result is
// a refusal with one plain operatorLine. An EDGE kind (voice, classification, governance, trivial) runs this
// ladder exactly as before, plus a placement record. A caller that names no kind gets the ladder unchanged.

import { runOllamaLocalReasoning, runOllamaLocalToolReasoning } from '../ollama-local-provider.js';
import type { BrainToolBundle, BrainToolCall } from '../brain-tools.js';
import { runNimReasoning, isNimConfigured } from './nim-provider.js';
import { runKimiReasoning, isKimiConfigured } from './kimi-provider.js';
import { runPoeReasoning, isPoeUsable } from './poe-provider.js';
import { assessEgressSafety } from './egress-guard.js';
import { recordEdgeLadderPlacement, runPlacedTask, type LanEvidenceItem, type PlacementAuditContext, type PlacementOutcome } from './lan-model-router.js';
import { isBigTaskKind, isEdgeTaskKind, type PlacementTaskKind } from './lan-placement.js';
import { logger } from '../../utils/logging.js';

// Tier 0 local (Ollama). Tier 1 kimi (Kimi‑K2 via Ollama Cloud) — the primary non‑Claude booster.
// Tier 2 nim (NVIDIA NIM) — secondary cloud backup. Claude is never in this ladder (last‑resort
// authority elsewhere). Overflow tiers are cloud egress, reached only behind the sensitive/egress gate.
// Poe (poe.com, OpenAI-compatible) is an OPT-IN overflow tier: present only when the operator enabled
// it in Settings → Providers → Poe AND network policy + external_llm consent allow it (isPoeUsable).
// When usable it is tried FIRST among the overflow tiers (the operator chose it as the free/cheap
// external option); otherwise the ladder is exactly local → Kimi → NIM as before.
// 'lan' = a big host on the owner's local network, reached only through LAN placement (taskKind).
export type ReasoningTier = 'local' | 'poe' | 'kimi' | 'nim' | 'lan';

export interface ReasoningResult {
  ok: boolean;
  tier: ReasoningTier;
  model: string;
  response: string;
  /** True when the answer came from the NIM fallback rather than local. */
  escalated: boolean;
  /** Why local was abandoned (for evidence surfacing), when escalated. */
  escalationReason?: string;
  error?: string;
  /** Set when the caller named a task kind: where the task was placed and why (also in the audit trail). */
  placement?: { placementId: string; kind: PlacementTaskKind; outcome: PlacementOutcome; hostId: string | null; hostLabel: string | null; reason: string };
  /** One plain line for the operator when a placed task could not run (big host down, batch shed, …). */
  operatorLine?: string;
  /** The tool calls the wired local brain made on this turn (name, args, result) — evidence, when any. */
  toolCalls?: BrainToolCall[];
}

export interface ReasoningOptions {
  /** Local model pin, forwarded to Ollama. */
  model?: string;
  timeoutMs?: number;
  /** Kimi (Ollama Cloud) model / timeout overrides for the primary overflow tier. */
  kimiModel?: string;
  kimiTimeoutMs?: number;
  /** Poe bot / timeout overrides for the opt-in Poe tier. */
  poeModel?: string;
  poeTimeoutMs?: number;
  /** NIM model / timeout overrides for the secondary fallback tier. */
  nimModel?: string;
  nimTimeoutMs?: number;
  /** Below this many chars, a local reply is treated as a face-plant and escalation is considered. */
  minAcceptableChars?: number;
  /** Set false to force local-only (no fallback) even when NIM is configured. Default true. */
  allowEscalation?: boolean;
  /** Caller asserts the prompt may carry customer/protected data → NEVER egress to NIM. */
  containsSensitiveData?: boolean;
  /** Short label for the audit event (e.g. 'voice-self-inspection'). */
  purpose?: string;
  /** Legacy caller hint, retained for compatibility. It cannot bypass the local attempt. */
  preferNim?: boolean;
  /**
   * Absolute wall-clock deadline (epoch ms) shared by EVERY tier of this call — local, then Kimi, then
   * NIM. Without it each tier gets its own full timeout and a failed local attempt plus two overflow
   * attempts stack to ~3x the caller's budget. With it each tier's timeout is clamped to what is left,
   * a tier that cannot get MIN_TIER_BUDGET_MS is not started, and a tier that overruns its own timeout
   * (heavy-slot wait, scheduler queue) is abandoned at the deadline. See answer-lane-budget.ts.
   */
  deadlineAt?: number;
  /**
   * LAN placement. A deep kind ('deep-reasoning' | 'research' | 'batch') runs on a verified big host on
   * the local network or is refused with an operatorLine — never the local model, never a cloud tier. An
   * edge kind ('voice' | 'classification' | 'governance' | 'trivial') runs the ladder below unchanged and
   * records its placement. Omitted: the ladder, unchanged, with no placement record.
   */
  taskKind?: PlacementTaskKind;
  /** Evidence the governance chain already cleared, attached to a big host's prompt as fenced data. */
  evidence?: LanEvidenceItem[];
  /** A model to prefer on the big host (it is used only when that host offers it). */
  lanModel?: string;
  /** Output cap for a big host's answer. */
  maxTokens?: number;
  /** What a refusal's operator line offers to do on this Mac instead ("on this Mac I can …"). */
  edgeOffer?: string;
  /** Tenant/user the placement is written under in the hash-chained ledger (logger.audit is written regardless). */
  audit?: PlacementAuditContext;
  /**
   * BRAIN TOOL WIRING (4.3 FIX2): the brain's tool-calling bundle (runtime/brain-tools.ts). When
   * present, the Tier-0 local attempt runs through the tool-wired chat path — the model is
   * presented the full callable manifest and may invoke tools, whose real results feed its
   * answer. Only the local tier can execute tools (the manifest's executors are this machine's
   * own machinery); the overflow tiers still receive the plain prompt, and callers on this path
   * run with containsSensitiveData (local-only) so a wired turn never silently becomes a cloud
   * turn mid-conversation.
   */
  brainTools?: BrainToolBundle;
}

/** Below this much remaining budget a tier is not worth starting. */
export const MIN_TIER_BUDGET_MS = 750;
const BUDGET_EXHAUSTED = 'lane-budget-exhausted';

function budgetClock(deadlineAt: number | undefined): { remaining: () => number; timeout: (requested: number | undefined) => number | undefined; bound: <T>(work: Promise<T>, onLate: T) => Promise<T> } {
  const bounded = typeof deadlineAt === 'number' && Number.isFinite(deadlineAt);
  const remaining = (): number => (bounded ? Math.max(0, (deadlineAt as number) - Date.now()) : Number.POSITIVE_INFINITY);
  return {
    remaining,
    timeout: (requested) => (bounded ? Math.min(requested ?? Number.POSITIVE_INFINITY, remaining()) : requested),
    async bound<T>(work: Promise<T>, onLate: T): Promise<T> {
      if (!bounded) return work;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(onLate), remaining()); });
      try { return await Promise.race([work, late]); } finally { if (timer) clearTimeout(timer); }
    },
  };
}

// Test seam: inject fakes so the ladder is unit-testable with no Ollama/NIM/network.
export interface ReasoningDeps {
  localReasoner?: typeof runOllamaLocalReasoning;
  kimiReasoner?: typeof runKimiReasoning;
  poeReasoner?: typeof runPoeReasoning;
  poeConfigured?: () => boolean;
  kimiConfigured?: () => boolean;
  nimReasoner?: typeof runNimReasoning;
  nimConfigured?: () => boolean;
  /** LAN placement runner (deep task kinds only). */
  lanTaskRunner?: typeof runPlacedTask;
}

const DEFAULT_MIN_CHARS = 20; // mirrors decision-reasoner's own "too short to be real" threshold

function localResult(local: { ok?: boolean; model?: string; response?: string } | null, error: string): ReasoningResult {
  return { ok: false, tier: 'local', model: local?.model ?? '', response: local?.response ?? '', escalated: false, error };
}

// Test capture: the options a caller passed on the last invocation, so a test can assert the egress
// posture a route DERIVED (e.g. self-inspection setting containsSensitiveData from the transcript) without
// mocking the providers. Not used at runtime.
let __lastReasoning: { prompt: string; options: ReasoningOptions } | null = null;
export function __lastReasoningInvocation(): { prompt: string; options: ReasoningOptions } | null { return __lastReasoning; }
export function __resetReasoningCapture(): void { __lastReasoning = null; }

export async function runReasoningWithFallback(
  prompt: string,
  options: ReasoningOptions = {},
  deps: ReasoningDeps = {},
): Promise<ReasoningResult> {
  __lastReasoning = { prompt, options };
  if (isBigTaskKind(options.taskKind)) return runOnBigHost(prompt, options, deps);
  if (!isEdgeTaskKind(options.taskKind)) return runLadder(prompt, options, deps);
  const started = Date.now();
  const result = await runLadder(prompt, options, deps);
  recordEdgeLadderPlacement({
    kind: options.taskKind, purpose: options.purpose, prompt, servedModel: result.model, servedBy: result.tier,
    ok: result.ok, latencyMs: Date.now() - started, error: result.error, audit: options.audit,
  });
  return result;
}

// A deep task: placed on a verified big host, or refused with a plain line. Deliberately NO local attempt
// and NO cloud overflow after a refusal — a small-model answer to a deep task, returned as if nothing had
// happened, is the silent downgrade the owner ruled out. Bounded by the same shared deadline as the ladder.
async function runOnBigHost(prompt: string, options: ReasoningOptions, deps: ReasoningDeps): Promise<ReasoningResult> {
  const budget = budgetClock(options.deadlineAt);
  if (budget.remaining() < MIN_TIER_BUDGET_MS) return { ok: false, tier: 'lan', model: '', response: '', escalated: false, error: BUDGET_EXHAUSTED };
  const minChars = Number.isFinite(options.minAcceptableChars) ? Number(options.minAcceptableChars) : DEFAULT_MIN_CHARS;
  const placed = await budget.bound((deps.lanTaskRunner ?? runPlacedTask)({
    kind: options.taskKind as PlacementTaskKind,
    prompt,
    evidence: options.evidence,
    purpose: options.purpose,
    timeoutMs: budget.timeout(options.timeoutMs),
    maxTokens: options.maxTokens,
    preferredModel: options.lanModel,
    edgeOffer: options.edgeOffer,
    audit: options.audit,
  }), null);
  if (!placed) return { ok: false, tier: 'lan', model: '', response: '', escalated: false, error: BUDGET_EXHAUSTED };
  const usable = placed.ok && placed.response.trim().length >= minChars;
  return {
    ok: usable,
    tier: 'lan',
    model: placed.model || placed.placedModel || '',
    response: usable ? placed.response : '',
    escalated: false,
    placement: { placementId: placed.placementId, kind: placed.kind, outcome: placed.outcome, hostId: placed.hostId, hostLabel: placed.hostLabel, reason: placed.reason },
    ...(placed.operatorLine ? { operatorLine: placed.operatorLine } : {}),
    ...(usable ? {} : { error: placed.error ?? (placed.ok ? `lan-too-short:${placed.response.trim().length}<${minChars}` : placed.reason) }),
  };
}

async function runLadder(
  prompt: string,
  options: ReasoningOptions,
  deps: ReasoningDeps,
): Promise<ReasoningResult> {
  const localReasoner = deps.localReasoner ?? runOllamaLocalReasoning;
  const kimiReasoner = deps.kimiReasoner ?? runKimiReasoning;
  const kimiConfigured = deps.kimiConfigured ?? isKimiConfigured;
  const poeReasoner = deps.poeReasoner ?? runPoeReasoning;
  const poeConfigured = deps.poeConfigured ?? (() => isPoeUsable());
  const nimReasoner = deps.nimReasoner ?? runNimReasoning;
  const nimConfigured = deps.nimConfigured ?? isNimConfigured;
  const minChars = Number.isFinite(options.minAcceptableChars) ? Number(options.minAcceptableChars) : DEFAULT_MIN_CHARS;
  const allowEscalation = options.allowEscalation !== false;
  const purpose = options.purpose ?? 'unspecified';
  const budget = budgetClock(options.deadlineAt);
  if (budget.remaining() < MIN_TIER_BUDGET_MS) return localResult(null, BUDGET_EXHAUSTED);

  // Capacity admission and the bounded local attempt decide whether NIM is
  // needed. A caller's preference alone is never evidence that local cannot cope.
  const local = await budget.bound(
    options.brainTools
      ? runOllamaLocalToolReasoning(prompt, { model: options.model, timeoutMs: budget.timeout(options.timeoutMs), tools: options.brainTools.tools, executeTool: options.brainTools.execute })
      : localReasoner(prompt, { model: options.model, timeoutMs: budget.timeout(options.timeoutMs) }),
    { ok: false, endpoint: '', model: options.model ?? '', response: '', error: BUDGET_EXHAUSTED },
  );
  const localText = (local?.response || '').trim();
  const localUsable = !!local?.ok && !local.error && localText.length >= minChars;
  if (localUsable) {
    const wiredCalls = (local as { toolCalls?: BrainToolCall[] }).toolCalls;
    return { ok: true, tier: 'local', model: local.model, response: local.response, escalated: false, ...(wiredCalls?.length ? { toolCalls: wiredCalls } : {}) };
  }

  const localFailureReason = local?.error
    ? `local-error:${local.error}`
    : localText.length === 0
      ? 'local-empty'
      : `local-too-short:${localText.length}<${minChars}`;

  // ── Escalation is a FALLBACK, not a default. Only "when tokens are absolutely necessary". ──
  if (!allowEscalation) return localResult(local, localFailureReason);
  if (budget.remaining() < MIN_TIER_BUDGET_MS) return localResult(local, `${localFailureReason}; ${BUDGET_EXHAUSTED}`);
  const kimiOn = kimiConfigured();
  const nimOn = nimConfigured();
  const poeOn = poeConfigured();
  if (!kimiOn && !nimOn && !poeOn) return localResult(local, `${localFailureReason}; no-overflow-provider`);

  // ── EGRESS GATE — the overflow tiers are cloud egress; they must NEVER become a data-leak path.
  // Applies to BOTH Kimi and NIM: sensitive content or an egress-guard trip blocks all cloud tiers. ──
  if (options.containsSensitiveData) {
    logger.audit('inference-router', 'Cloud escalation refused: caller marked content sensitive', { purpose, localFailureReason });
    return localResult(local, `${localFailureReason}; egress-blocked:caller-sensitive`);
  }
  const egress = assessEgressSafety(prompt);
  if (!egress.safe) {
    logger.audit('inference-router', 'Cloud escalation refused: egress guard tripped', { purpose, reason: egress.reason, localFailureReason });
    return localResult(local, `${localFailureReason}; egress-blocked:${egress.reason}`);
  }

  // ── TIER 1 — KIMI‑K2 via Ollama Cloud (the primary non‑Claude booster). Tried before NIM so bulk
  // overflow prefers the general booster. Logged so evidence can mark the answer cloud-assisted. ──
  let lastError = `${localFailureReason}; no-overflow-usable`;
  // ── TIER 1a — POE (opt-in). Only when the operator enabled it and policy + consent allow it. A Poe
  // failure (key rejected, out of points / rate-limited, network) falls through to the next tier and,
  // ultimately, the caller's local result — never a silent fabrication. Bounded by the lane budget like
  // every other tier. ──
  if (poeOn && budget.remaining() >= MIN_TIER_BUDGET_MS) {
    const poe = await budget.bound(
      poeReasoner(prompt, { model: options.poeModel, timeoutMs: budget.timeout(options.poeTimeoutMs) }),
      { ok: false, model: options.poeModel ?? '', response: '', latencyMs: 0, error: BUDGET_EXHAUSTED } as Awaited<ReturnType<typeof poeReasoner>>,
    );
    logger.audit('inference-router', 'Escalated reasoning to Poe (external, opt-in)', { purpose, localFailureReason, poeModel: poe.model, poeOk: poe.ok, poeCode: poe.code, latencyMs: poe.latencyMs });
    const poeText = (poe.response || '').trim();
    if (poe.ok && poeText.length >= minChars) {
      return { ok: true, tier: 'poe', model: poe.model, response: poe.response, escalated: true, escalationReason: localFailureReason };
    }
    lastError = poe.error || 'poe-unusable';
    if (!kimiOn && !nimOn) {
      return { ok: false, tier: 'poe', model: poe.model, response: '', escalated: true, escalationReason: localFailureReason, error: lastError };
    }
  }
  if (kimiOn && budget.remaining() >= MIN_TIER_BUDGET_MS) {
    const kimi = await budget.bound(
      kimiReasoner(prompt, { model: options.kimiModel, timeoutMs: budget.timeout(options.kimiTimeoutMs) }),
      { ok: false, model: options.kimiModel ?? '', response: '', latencyMs: 0, error: BUDGET_EXHAUSTED } as Awaited<ReturnType<typeof kimiReasoner>>,
    );
    logger.audit('inference-router', 'Escalated reasoning to Kimi‑K2 (Ollama Cloud)', { purpose, localFailureReason, kimiModel: kimi.model, kimiOk: kimi.ok, latencyMs: kimi.latencyMs });
    const kimiText = (kimi.response || '').trim();
    if (kimi.ok && kimiText.length >= minChars) {
      return { ok: true, tier: 'kimi', model: kimi.model, response: kimi.response, escalated: true, escalationReason: localFailureReason };
    }
    lastError = kimi.error || 'kimi-unusable';
  }

  // ── TIER 2 — free NVIDIA NIM, the secondary cloud backup if Kimi is off or fell short. ──
  if (nimOn && budget.remaining() < MIN_TIER_BUDGET_MS) {
    return { ok: false, tier: 'nim', model: '', response: '', escalated: true, escalationReason: localFailureReason, error: BUDGET_EXHAUSTED };
  }
  if (nimOn) {
    const nim = await budget.bound(
      nimReasoner(prompt, { model: options.nimModel, timeoutMs: budget.timeout(options.nimTimeoutMs) }),
      { ok: false, model: options.nimModel ?? '', response: '', latencyMs: 0, error: BUDGET_EXHAUSTED } as Awaited<ReturnType<typeof nimReasoner>>,
    );
    logger.audit('inference-router', 'Escalated reasoning to NVIDIA NIM', { purpose, localFailureReason, nimModel: nim.model, nimOk: nim.ok, latencyMs: nim.latencyMs });
    const nimText = (nim.response || '').trim();
    if (nim.ok && nimText.length >= minChars) {
      return { ok: true, tier: 'nim', model: nim.model, response: nim.response, escalated: true, escalationReason: localFailureReason };
    }
    return { ok: false, tier: 'nim', model: nim.model, response: nim.response || '', escalated: true, escalationReason: localFailureReason, error: nim.error || 'nim-unusable' };
  }

  // Kimi was the only overflow tier and it failed — return the failure; the caller's own fail-safe stands.
  return { ok: false, tier: 'kimi', model: '', response: '', escalated: true, escalationReason: localFailureReason, error: lastError };
}

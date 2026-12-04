// SELF-ASSESSMENT ENGINE — Solomon's CROSS-LAYER honest read of its OWN weaknesses.
//
// Where self-inspection-engine.ts answers "what's blocking the RELEASE" from the committed static
// gap report, this engine answers the live, always-current question: "what is wrong with ME right
// now, across EVERY layer?" It is STRICTLY READ-ONLY — it calls each layer's existing read/derive
// function for its RETURN VALUE only, mutates nothing, and runs no probe that writes state. A
// layer's async status call is bounded by a short timeout; a throw/timeout is reported as an INFO
// 'unreported' weakness for that layer, never fabricated as healthy.
//
// It upholds the repo's twin doctrines:
//   • "nothing silently disabled / no fake success" — an all-green layer emits NOTHING (never a
//     template), and a layer whose truth lives in another process (voice, permissions, the
//     foundation-capabilities manifest — all Electron MAIN) is marked UNREPORTED, never assumed OK.
//   • "fix root, not symptoms" — every Weakness carries the layer's own NATIVE not-functional value
//     verbatim (status) plus the exact function + file:line + raw signal (evidence) to check next.

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  summarizeCapabilityReadiness,
  LIVE_VERIFIED_STATES,
  type CapabilityReadinessState,
} from '../connectors/capability-readiness.js';
import { getCapabilityScoutState } from './capability-scout.js';
import { assessVoiceMaturity, assessStandaloneCompletion } from './completion-readiness.js';
import { resolveLocalSearchService } from './local-service-fetch.js';
import { getOllamaLocalProviderStatus } from './ollama-local-provider.js';
import { isNimConfigured } from './inference/nim-provider.js';
import { resolveRuntimeSystemState } from './system-state.js';
import { buildReleaseReadinessStatus } from './release-readiness.js';
import { readGapReport } from './self-inspection-engine.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { freshCachedDesktop } from './desktop-health-cache.js';
import { readVoiceTurnTally, type VoiceTurnTally } from './voice-turn-ledger.js';
import { diskFloorDeferral, diskFloorWarningLine } from './disk-floor-guard.js';

export type WeaknessLayer =
  | 'capabilities'
  | 'voice'
  | 'grounding'
  | 'inference'
  | 'permissions'
  | 'runtime-health'
  | 'route-answer';

export type WeaknessSeverity = 'INFO' | 'WARN' | 'CRITICAL';

export interface Weakness {
  layer: WeaknessLayer;
  /** stable `${layer}:${key}` */
  id: string;
  label: string;
  /** the layer's OWN native not-functional value, verbatim */
  status: string;
  /** plain English */
  weakness: string;
  /** fn + file:line + raw signal value */
  evidence: string;
  severity: WeaknessSeverity;
}

export interface SolomonSelfAssessment {
  generatedAt: string;
  posture: 'HEALTHY' | 'DEGRADED' | 'BLOCKED';
  weaknesses: Weakness[];
  layersReported: WeaknessLayer[];
  layersUnknown: WeaknessLayer[];
  summaryText: string;
  deterministicSpoken: string;
}

/**
 * Truth that lives in the Electron MAIN process, supplied to the server so it can report those
 * layers instead of guessing. Any absent sub-field => that layer is UNREPORTED (never assumed OK).
 */
export interface DesktopHealthSnapshot {
  voice?: {
    runtimePipeline: string;
    physicalConversation: string;
    liveCompleted: number;
    liveFailed: number;
    flags: string[];
    /** true while the live voice pipeline is armed (listening for the wake word / a command). */
    armed?: boolean;
  };
  permissions?: {
    microphone: string;
    accessibility: string;
    screen: string;
    camera?: string;
  };
  foundation?: { id: string; label?: string; proof: string; wired: boolean; packaged: boolean; present?: boolean }[];
}

/**
 * Injectable seams for hermetic testing — mirrors reasoning-router.ts's ReasoningDeps. Defaults are
 * the real functions, so production behavior is unchanged; a test can inject a down/stubbed status.
 */
export interface SelfAssessmentDeps {
  ollamaStatus?: typeof getOllamaLocalProviderStatus;
  nimConfigured?: typeof isNimConfigured;
  /** Is a separately-installed external runtime (Ollama, CAD, Xcode…) actually present on this machine? */
  externalRuntimePresent?: (foundationId: string, manifestPresent: boolean | undefined) => boolean | undefined;
  /** The voice-turns.jsonl tally (default: SOLOMON_VOICE_TURNS_PATH). null = no ledger supplied. */
  voiceTurns?: () => VoiceTurnTally | null;
}

export interface SelfAssessmentInput {
  tenantId?: string;
  desktop?: DesktopHealthSnapshot;
  env?: NodeJS.ProcessEnv;
  deps?: SelfAssessmentDeps;
  /**
   * When no `desktop` is passed, fall back to the tenant's still-FRESH cached desktop snapshot (posted by
   * the Electron app on state changes). Default true — a voice "what's broken" turn must report the same
   * live desktop truth the health route sees. A stale cache is dropped (layer → UNREPORTED, never assumed).
   */
  useDesktopCache?: boolean;
}

// ── what is NOT a failure ────────────────────────────────────────────────────────────────────────
// Operator rule (2026-09-28): the self-assessment is for when the operator asks, and it must be TRUE.
// These rows are real facts about the install but not broken features, so they are INFO (visible in a
// "capability list", never counted toward posture, never offered as a fix to approve, never on the
// launch contract's not-working list):
//   • capability-scout verdicts (a candidate tool that was REJECTED / needs review / needs a worker);
//   • public-SaaS / PCI / payment / signed-release blockers — this is a personal sovereign install;
//   • optional add-ons (Tavily news lane, NVIDIA NIM cloud tier, static embeddings);
//   • the operator's own security choices (SAFE_MODE, SOVEREIGN_LOCAL_OWNER, ACCOUNT_AUTH_ENFORCED);
//   • separately-installed external runtimes (Ollama, CAD, Xcode) that are not bundled BY DESIGN.
export const OPERATOR_SECURITY_FLAGS = new Set(['SAFE_MODE', 'SAFE_MODE_LOCAL_ONLY', 'SOVEREIGN_LOCAL_OWNER', 'ACCOUNT_AUTH_ENFORCED']);
export const OPTIONAL_ADDON_WEAKNESS_IDS = new Set(['grounding:thin-news-lane', 'inference:no-cloud-escalation', 'grounding:semantic-rerank-inert']);
const PUBLIC_RELEASE_BLOCKER = /PUBLIC_SAAS|PCI|PAYMENT|SIGNED_RELEASE|CUSTOMER_RELEASE|NOTARI/i;

/** True for a weakness that is a fact about the install, not a broken feature (see the list above). */
export function isNonActionableWeakness(w: Pick<Weakness, 'id' | 'status' | 'layer'>): boolean {
  const id = String(w.id ?? '');
  const status = String(w.status ?? '');
  if (id.startsWith('capabilities:scout:')) return true;
  if (OPTIONAL_ADDON_WEAKNESS_IDS.has(id)) return true;
  if (id.startsWith('runtime-health:release-blocker:')) return true;
  if (id === 'runtime-health:safe-mode') return true;
  if (id.startsWith('runtime-health:flag:') && OPERATOR_SECURITY_FLAGS.has(status)) return true;
  if (id.startsWith('capabilities:foundation:') && (status === 'external-runtime-present' || status === 'external-runtime-not-installed')) return true;
  if (w.layer === 'runtime-health' && PUBLIC_RELEASE_BLOCKER.test(status) && /blocker/i.test(id)) return true;
  return false;
}

const CAD_BINARIES = [
  '/opt/homebrew/bin/openscad', '/usr/local/bin/openscad', '/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD',
  '/Applications/FreeCAD.app/Contents/MacOS/FreeCAD', '/opt/homebrew/bin/blender', '/Applications/Blender.app/Contents/MacOS/Blender',
];

/** Live presence of a separately-installed runtime. undefined = cannot tell here (use the manifest). */
function defaultExternalRuntimePresent(id: string, manifestPresent: boolean | undefined, ollamaOk: boolean | undefined): boolean | undefined {
  switch (id) {
    case 'reasoning.ollama': return ollamaOk ?? manifestPresent;
    case 'fabrication.cad': return CAD_BINARIES.some((p) => existsSync(p)) || manifestPresent === true;
    case 'release.xcode': return existsSync('/Applications/Xcode.app') || manifestPresent === true;
    default: return manifestPresent;
  }
}

/** A pipeline value that means the voice runtime is genuinely broken (not merely warming or off). */
function voicePipelineBroken(value: string): boolean {
  return /(DEGRADED|ERROR|FAIL)/i.test(String(value || ''));
}

const SEVERITY_RANK: Record<WeaknessSeverity, number> = { INFO: 0, WARN: 1, CRITICAL: 2 };

/**
 * Fail-honest posture from the three signals. A CRITICAL blocks; a WARN degrades; and — the fix — an
 * unverified CORE layer (structurally unknown or never reported, e.g. voice/permissions on the server-only
 * path) also degrades. HEALTHY is reserved for "every expected layer reported and none WARN/CRITICAL": an
 * UNKNOWN layer is never silently HEALTHY. Pure + exported so the decision is unit-testable deterministically.
 */
export function computeSelfAssessmentPosture(hasCritical: boolean, hasWarn: boolean, unverifiedCoreLayers: number): SolomonSelfAssessment['posture'] {
  if (hasCritical) return 'BLOCKED';
  if (hasWarn || unverifiedCoreLayers > 0) return 'DEGRADED';
  return 'HEALTHY';
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`self-assessment status timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function capabilitySeverity(state: CapabilityReadinessState): WeaknessSeverity {
  switch (state) {
    case 'ERROR':
    case 'BLOCKED':
      return 'CRITICAL';
    case 'DEGRADED':
    case 'STALE':
    case 'CONFIGURED_UNVERIFIED':
      return 'WARN';
    default:
      // NOT_CONFIGURED, VERIFYING, WRITE_GATED_UNPROVEN, DEMO_FIXTURE — real but not alarming.
      return 'INFO';
  }
}

/** Parsed parameter size in billions from a model name, or NaN when unknown. */
function parseModelSizeB(name: string): number {
  const match = String(name || '').toLowerCase().match(/(\d+(?:\.\d+)?)\s*b\b/);
  return match ? Number(match[1]) : NaN;
}

/** True only when there ARE models and EVERY one has a known size below the reliable-answer tier. */
function onlyTinyModels(models: string[]): boolean {
  if (!Array.isArray(models) || models.length === 0) return false;
  const sizes = models.map(parseModelSizeB);
  return sizes.every((s) => Number.isFinite(s) && s < 4);
}

/** A voice component string is functional only when it reads as proven/ready/mature (fail-closed). */
function voiceStateNonFunctional(value: string): boolean {
  return !/(PROVEN|READY|MATURE|OK\b)/i.test(String(value || ''));
}

// ── query-term scoring (the same pattern used in self-inspection-engine.ts:71-91) ──────────────
const STOPWORDS = new Set([
  'the', 'and', 'why', 'what', 'whats', 'is', 'are', 'was', 'were', 'did', 'does', 'for', 'you',
  'your', 'our', 'this', 'that', 'with', 'not', 'still', 'been', 'has', 'have', 'how', 'many',
  'which', 'about', 'left', 'blocking', 'failing', 'broken', 'unproven',
]);

function queryTerms(transcript: string): string[] {
  return String(transcript || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

function weaknessHaystack(w: Weakness): string {
  return `${w.id} ${w.layer} ${w.label} ${w.status} ${w.weakness} ${w.evidence}`
    .toLowerCase()
    .replace(/[_-]+/g, ' ');
}

function scoreWeakness(w: Weakness, terms: string[]): number {
  if (terms.length === 0) return 0;
  const hay = weaknessHaystack(w);
  let score = 0;
  for (const t of terms) if (hay.includes(t)) score += 1;
  return score;
}

/**
 * Build a live, cross-layer self-assessment. STRICTLY READ-ONLY. Each layer's read is bounded and
 * fail-honest: a throw/timeout becomes an INFO 'unreported' weakness for that layer (never assumed
 * healthy). An all-green layer emits nothing.
 */
export async function buildSelfAssessment(input: SelfAssessmentInput = {}): Promise<SolomonSelfAssessment> {
  const tenantId = input.tenantId ?? 'primary';
  const env = input.env ?? process.env;
  const deps = input.deps ?? {};
  // No posted snapshot → the tenant's still-FRESH cached one (the desktop posts on state changes), so a
  // voice "what's broken" turn reports the same live desktop truth the health route sees.
  const desktop = input.desktop ?? (input.useDesktopCache === false ? undefined : freshCachedDesktop(tenantId));
  // The local reasoner's live status is read ONCE and shared: the inference layer reports it, and the
  // foundation layer uses it to tell "Ollama is installed separately and running" from "missing".
  const ollamaStatusFn = deps.ollamaStatus ?? getOllamaLocalProviderStatus;
  const ollamaRead: { status?: Awaited<ReturnType<typeof getOllamaLocalProviderStatus>>; error?: unknown } = await withTimeout(ollamaStatusFn({ timeoutMs: 800 }), 2000)
    .then((status) => ({ status }), (error: unknown) => ({ error }));

  const weaknesses: Weakness[] = [];
  const reported = new Set<WeaknessLayer>();
  const unknown = new Set<WeaknessLayer>();
  const add = (w: Weakness): void => { weaknesses.push(w); };
  const markUnreported = (layer: WeaknessLayer, fn: string, where: string, error: unknown): void => {
    unknown.add(layer);
    add({
      layer,
      id: `${layer}:unreported`,
      label: `${layer} layer unreported`,
      status: 'unreported',
      weakness: `The ${layer} layer could not be read, so its health is UNKNOWN — I will not assume it is fine.`,
      evidence: `${fn} ${where} threw/timed out: ${error instanceof Error ? error.message : String(error)}`,
      severity: 'INFO',
    });
  };

  // ── capabilities ────────────────────────────────────────────────────────────────────────────
  try {
    const summary = summarizeCapabilityReadiness(tenantId);
    reported.add('capabilities');
    for (const snap of summary.snapshots) {
      if (!LIVE_VERIFIED_STATES.has(snap.state)) {
        add({
          layer: 'capabilities',
          id: `capabilities:${snap.capabilityId}`,
          label: `${snap.connectorId} · ${snap.capabilityId}`,
          status: snap.state,
          weakness: `Capability is not live-verified (${snap.state}). ${snap.rationale}`,
          evidence: `summarizeCapabilityReadiness() capability-readiness.ts:311 state=${snap.state} lane=${snap.lane}`,
          severity: capabilitySeverity(snap.state),
        });
      }
    }
  } catch (error) {
    markUnreported('capabilities', 'summarizeCapabilityReadiness()', 'capability-readiness.ts:311', error);
  }

  // capability scout: staged/current is healthy; anything else is a Weakness (status = raw state).
  try {
    const scout = getCapabilityScoutState();
    reported.add('capabilities');
    for (const obs of scout.observations) {
      if (obs.status !== 'STAGED' && obs.status !== 'CURRENT') {
        add({
          layer: 'capabilities',
          id: `capabilities:scout:${obs.id}`,
          label: `capability scout · ${obs.id}`,
          status: obs.status,
          weakness: `Scouted capability ${obs.id} is ${obs.status}: ${obs.reason}`,
          evidence: `getCapabilityScoutState() capability-scout.ts:108 status=${obs.status}`,
          // A scout verdict on a CANDIDATE tool (rejected licence, review needed, worker needed) is not a
          // broken feature of this install — INFO, never a failure (operator rule 2026-09-28).
          severity: 'INFO',
        });
      }
    }
  } catch (error) {
    markUnreported('capabilities', 'getCapabilityScoutState()', 'capability-scout.ts:108', error);
  }

  // foundation-capabilities.json is Electron-only. Reported ONLY via desktop.foundation; else the
  // sub-layer is unreported (the 'capabilities' layer itself is still reported via the two reads above).
  if (desktop?.foundation) {
    const externalPresent = deps.externalRuntimePresent
      ?? ((id: string, manifestPresent: boolean | undefined) => defaultExternalRuntimePresent(id, manifestPresent, ollamaRead.status ? ollamaRead.status.ok : undefined));
    for (const cap of desktop.foundation) {
      // A separately-installed external runtime (Ollama, CAD, Xcode) is unpackaged BY DESIGN. Present on
      // this machine → nothing to report. Absent → an INFO fact ("not installed"), never a failure.
      if (cap.wired !== false && cap.packaged === false && /^EXTERNAL_RUNTIME/i.test(String(cap.proof ?? ''))) {
        let present: boolean | undefined;
        try { present = externalPresent(cap.id, cap.present); } catch { present = cap.present; }
        if (present === true) continue;
        add({
          layer: 'capabilities',
          id: `capabilities:foundation:${cap.id}`,
          label: cap.label ?? cap.id,
          status: present === false ? 'external-runtime-not-installed' : 'unpackaged',
          weakness: present === false
            ? `${cap.label ?? cap.id} is a separately-installed runtime and is not installed on this machine.`
            : `${cap.label ?? cap.id} is a separately-installed runtime; I could not confirm it is present.`,
          evidence: `input.desktop.foundation id=${cap.id} proof=${cap.proof} packaged=false present=${String(present)}`,
          severity: 'INFO',
        });
        continue;
      }
      if (cap.wired === false || cap.packaged === false) {
        const status = cap.wired === false ? 'unwired' : 'unpackaged';
        add({
          layer: 'capabilities',
          id: `capabilities:foundation:${cap.id}`,
          label: cap.label ?? cap.id,
          status,
          weakness: `Foundation capability ${cap.id} is ${cap.wired === false ? 'NOT wired into the runtime' : 'NOT packaged'} (proof: ${cap.proof}).`,
          evidence: `input.desktop.foundation id=${cap.id} wired=${cap.wired} packaged=${cap.packaged}`,
          severity: 'WARN',
        });
      }
    }
  } else {
    add({
      layer: 'capabilities',
      id: 'capabilities:foundation-manifest-unreported',
      label: 'foundation-capabilities manifest',
      status: 'unreported',
      weakness: 'The foundation-capabilities manifest lives in the Electron main process; without a desktop snapshot I cannot confirm those capabilities are wired and packaged.',
      evidence: 'input.desktop.foundation absent (cross-process manifest)',
      severity: 'INFO',
    });
  }

  // ── voice (Electron MAIN — derive ONLY from desktop.voice) ────────────────────────────────────
  if (desktop?.voice) {
    reported.add('voice');
    const v = desktop.voice;
    // The REAL record of voice: voice-turns.jsonl (completed turns were heard, answered and spoken).
    // A stale or mis-built snapshot must never claim "no live voice turn" / STARTING / NOT_TESTED while
    // the ledger shows turns succeeding — the ledger wins when it is supplied.
    let ledger: VoiceTurnTally | null = null;
    try { ledger = (deps.voiceTurns ?? (() => readVoiceTurnTally(env)))(); } catch { ledger = null; }
    const completed = Math.max(Number(v.liveCompleted) || 0, ledger?.completed ?? 0);
    const failed = ledger ? ledger.failed : Math.max(0, Number(v.liveFailed) || 0);
    const provenLive = completed > 0 || /PROVEN/i.test(String(v.physicalConversation ?? ''));
    const pipeline = String(v.runtimePipeline ?? '');
    if (voicePipelineBroken(pipeline)) {
      add({
        layer: 'voice',
        id: 'voice:runtime-pipeline',
        label: 'voice runtime pipeline',
        status: pipeline,
        weakness: `The voice runtime pipeline is ${pipeline.toLowerCase()}.`,
        evidence: `input.desktop.voice.runtimePipeline=${pipeline}`,
        severity: 'WARN',
      });
    } else if (!provenLive && v.armed !== true && voiceStateNonFunctional(pipeline)) {
      // Not broken — just not armed/warm yet and never used. A fact, not a failure.
      add({
        layer: 'voice',
        id: 'voice:runtime-pipeline',
        label: 'voice runtime pipeline',
        status: pipeline,
        weakness: `The voice pipeline is not armed yet (${pipeline}).`,
        evidence: `input.desktop.voice.runtimePipeline=${pipeline} armed=${String(v.armed)} liveCompleted=${completed}`,
        severity: 'INFO',
      });
    }
    if (/FAIL/i.test(String(v.physicalConversation ?? ''))) {
      add({
        layer: 'voice',
        id: 'voice:physical-conversation',
        label: 'physical voice conversation',
        status: v.physicalConversation,
        weakness: `The operator-spoken conversation check failed (${v.physicalConversation}).`,
        evidence: `input.desktop.voice.physicalConversation=${v.physicalConversation}`,
        severity: 'WARN',
      });
    } else if (!provenLive) {
      add({
        layer: 'voice',
        id: 'voice:no-live-turn',
        label: 'live voice turns',
        status: String(v.physicalConversation || 'NOT_TESTED'),
        weakness: 'No live voice turn has been recorded yet.',
        evidence: `input.desktop.voice.liveCompleted=${v.liveCompleted}${ledger ? ` ledger.completed=${ledger.completed} (${ledger.path})` : ' (no voice-turns ledger supplied)'}`,
        severity: 'INFO',
      });
    }
    if (failed > 0) {
      // Failing MORE than succeeding in the recent window is a real problem; an occasional failed turn
      // among successes is a fact.
      const failing = failed > completed;
      add({
        layer: 'voice',
        id: 'voice:live-failures',
        label: 'live voice turn failures',
        status: `${failed} failed`,
        weakness: `${failed} recent live voice turn(s) failed against ${completed} completed.`,
        evidence: ledger
          ? `voice-turns ledger (${ledger.path}) last ${ledger.total}: completed=${ledger.completed} failed=${ledger.failed} aborted=${ledger.aborted}`
          : `input.desktop.voice liveCompleted=${v.liveCompleted} liveFailed=${v.liveFailed}`,
        severity: failing ? 'WARN' : 'INFO',
      });
    }
    if (completed > 0) {
      try {
        const maturity = assessVoiceMaturity({ liveCompletedTurns: completed, liveFailedTurns: failed });
        if (!maturity.mature) {
          add({
            layer: 'voice',
            id: 'voice:not-mature',
            label: 'voice live-maturity',
            status: 'immature',
            weakness: maturity.reason,
            evidence: `assessVoiceMaturity() completion-readiness.ts:67 liveCompleted=${maturity.liveCompleted} liveFailed=${maturity.liveFailed}`,
            severity: 'INFO',
          });
        }
      } catch { /* maturity is advisory; a throw never invents health */ }
    }
    // Only a flag that names a problem is worth a row; descriptive flags ('electron-main-snapshot',
    // 'stt:LOCAL_READY') are provenance, not weaknesses.
    for (const flag of v.flags ?? []) {
      if (!/(FAIL|ERROR|DEGRADED|UNAVAILABLE|MISSING)/i.test(String(flag))) continue;
      add({
        layer: 'voice',
        id: `voice:flag:${flag}`,
        label: `voice flag ${flag}`,
        status: flag,
        weakness: `Voice subsystem flag active: ${flag}.`,
        evidence: `input.desktop.voice.flags contains ${flag}`,
        severity: 'INFO',
      });
    }
  } else {
    unknown.add('voice');
    add({
      layer: 'voice',
      id: 'voice:unreported',
      label: 'voice layer unreported',
      status: 'unreported',
      weakness: 'Voice lives in the Electron main process; without a desktop snapshot I cannot report the voice pipeline — I will not assume it works.',
      evidence: 'input.desktop.voice absent (cross-process)',
      severity: 'INFO',
    });
  }

  // ── grounding (deterministic env-config read, NO network) ─────────────────────────────────────
  try {
    reported.add('grounding');
    const search = resolveLocalSearchService(env);
    if (!search.ok) {
      const unconfigured = search.code === 'NOT_CONFIGURED';
      add({
        layer: 'grounding',
        id: unconfigured ? 'grounding:searxng-unconfigured' : 'grounding:searxng-misconfigured',
        label: 'local SearXNG search service',
        status: search.code,
        weakness: search.reason,
        evidence: `resolveLocalSearchService(env) local-service-fetch.ts:54 code=${search.code}`,
        severity: 'WARN',
      });
    }
    const tavily = String(env.SOLOMON_TAVILY_API_KEY ?? '').trim();
    if (!tavily) {
      add({
        layer: 'grounding',
        id: 'grounding:thin-news-lane',
        label: 'Tavily news lane',
        status: 'no-tavily-key',
        weakness: 'No SOLOMON_TAVILY_API_KEY: the keyless factual lane still runs, but the paid news/current-events lane is inert.',
        evidence: 'env.SOLOMON_TAVILY_API_KEY absent',
        severity: 'INFO',
      });
    }
    const embDir = env.SOLOMON_STATIC_EMBEDDING_DIR?.trim() || join(getDataRoot(), 'models', 'static-embedding');
    let embeddingsPresent = false;
    try { embeddingsPresent = existsSync(embDir) && readdirSync(embDir).length > 0; } catch { embeddingsPresent = false; }
    if (!embeddingsPresent) {
      add({
        layer: 'grounding',
        id: 'grounding:semantic-rerank-inert',
        label: 'advisory semantic re-rank',
        status: 'no-embeddings',
        weakness: 'Static embedding weights are absent, so the advisory semantic re-rank is inert and passages stay in keyword order.',
        evidence: `grounded-answer.ts:736 static-embedding dir=${embDir} present=false`,
        severity: 'INFO',
      });
    }
  } catch (error) {
    markUnreported('grounding', 'resolveLocalSearchService()', 'local-service-fetch.ts:54', error);
  }

  // ── inference (local-first ladder) ────────────────────────────────────────────────────────────
  const nimConfiguredFn = deps.nimConfigured ?? isNimConfigured;
  let nimReady = false;
  try { nimReady = Boolean(nimConfiguredFn()); } catch { nimReady = false; }
  try {
    if (!ollamaRead.status) throw ollamaRead.error ?? new Error('no local provider status');
    const status = ollamaRead.status;
    reported.add('inference');
    if (!status.ok) {
      add({
        layer: 'inference',
        id: 'inference:local-provider-unavailable',
        label: 'local Ollama provider',
        status: status.providerLane,
        weakness: `Local inference is unavailable (${status.error ?? 'no local models installed'}).${nimReady ? ' The free cloud tier is configured as a fallback.' : ' No cloud escalation is configured, so reasoning has no working lane.'}`,
        evidence: `getOllamaLocalProviderStatus() ollama-local-provider.ts:173 ok=false lane=${status.providerLane}`,
        severity: nimReady ? 'WARN' : 'CRITICAL',
      });
    } else if (onlyTinyModels(status.models)) {
      add({
        layer: 'inference',
        id: 'inference:best-local-model-too-small',
        label: 'local model tier',
        status: status.selectedModel ?? status.models.join(','),
        weakness: `The only installed local models are too small for reliable wisdom (${status.models.join(', ')}); complex answers depend on the cloud fallback.`,
        evidence: `getOllamaLocalProviderStatus() ollama-local-provider.ts:173 models=[${status.models.join(', ')}]`,
        severity: 'WARN',
      });
    }
  } catch (error) {
    markUnreported('inference', 'getOllamaLocalProviderStatus()', 'ollama-local-provider.ts:173', error);
  }
  if (!nimReady) {
    add({
      layer: 'inference',
      id: 'inference:no-cloud-escalation',
      label: 'NVIDIA NIM cloud escalation',
      status: 'nim-unconfigured',
      weakness: 'No NVIDIA NIM key: when the local model cannot answer well, there is no cloud fallback tier.',
      evidence: 'isNimConfigured() nim-provider.ts:24 => false',
      // Optional add-on — local-first is the design; a missing cloud tier is not a broken feature.
      severity: 'INFO',
    });
  }

  // ── permissions (Electron MAIN — derive ONLY from desktop.permissions) ────────────────────────
  if (desktop?.permissions) {
    reported.add('permissions');
    const p = desktop.permissions;
    const checkPerm = (name: 'microphone' | 'accessibility' | 'screen', value: string, severity: WeaknessSeverity): void => {
      if (value && value !== 'granted') {
        add({
          layer: 'permissions',
          id: `permissions:${name}`,
          label: `${name} permission`,
          status: value,
          weakness: `The ${name} permission is "${value}", not granted.`,
          evidence: `input.desktop.permissions.${name}=${value}`,
          severity,
        });
      }
    };
    checkPerm('microphone', p.microphone, 'CRITICAL');
    checkPerm('accessibility', p.accessibility, 'WARN');
    checkPerm('screen', p.screen, 'WARN');
    // Camera is a KNOWN blind spot: it is absent from the capability permission handlers, so it can
    // never be asserted granted. Always surfaced as INFO so it is never silently treated as fine.
    add({
      layer: 'permissions',
      id: 'permissions:camera-unverified',
      label: 'camera permission',
      status: 'unverified',
      weakness: 'Camera permission is not covered by the capability permission handlers; it is a known blind spot and is never asserted granted.',
      evidence: 'no camera handler in the permission service',
      severity: 'INFO',
    });
  } else {
    unknown.add('permissions');
    add({
      layer: 'permissions',
      id: 'permissions:unreported',
      label: 'permissions layer unreported',
      status: 'unreported',
      weakness: 'macOS permissions live in the Electron main process; without a desktop snapshot I cannot report mic/accessibility/screen — I will not assume they are granted.',
      evidence: 'input.desktop.permissions absent (cross-process)',
      severity: 'INFO',
    });
  }

  // ── runtime-health ────────────────────────────────────────────────────────────────────────────
  // Disk floor (disk-floor-guard.ts): on the 8 GB box a system volume under the floor means swap cannot grow,
  // so background heavy work is waiting for space. Read from the guardrail monitor's last reading — no probe.
  const diskFloor = diskFloorDeferral();
  if (diskFloor) {
    add({
      layer: 'runtime-health',
      id: 'runtime-health:disk-floor',
      label: 'disk space',
      status: `${Math.floor((diskFloor.freeBytes ?? 0) / 1024 ** 3)} GB free`,
      weakness: diskFloorWarningLine(diskFloor),
      evidence: `diskFloorDeferral() disk-floor-guard.ts statfs ${diskFloor.path} free=${diskFloor.freeBytes} floor=${diskFloor.floorBytes}`,
      severity: 'WARN',
    });
  }
  try {
    const rss = await withTimeout(resolveRuntimeSystemState({ skipConnectorProbes: true }), 4000);
    reported.add('runtime-health');
    if (rss.systemMode === 'SAFE_MODE') {
      add({
        layer: 'runtime-health',
        id: 'runtime-health:safe-mode',
        label: 'runtime system mode',
        status: 'SAFE_MODE',
        weakness: rss.safeModeReason ?? 'The runtime is in SAFE MODE.',
        evidence: 'resolveRuntimeSystemState() system-state.ts:127 systemMode=SAFE_MODE',
        // The operator's own security posture, not a failure.
        severity: 'INFO',
      });
    }
    for (const flag of rss.warningFlags ?? []) {
      add({
        layer: 'runtime-health',
        id: `runtime-health:flag:${flag}`,
        label: `runtime flag ${flag}`,
        status: flag,
        weakness: `Runtime warning flag active: ${flag}.`,
        evidence: 'resolveRuntimeSystemState().warningFlags system-state.ts:127',
        severity: !OPERATOR_SECURITY_FLAGS.has(flag) && /FAILED|OFFLINE|UNAVAILABLE/.test(flag) ? 'WARN' : 'INFO',
      });
    }
    try {
      const release = buildReleaseReadinessStatus({
        operatorAuth: rss.operatorAuth,
        licenseActivation: rss.licenseActivation,
        connectorSummary: rss.connectorSummary,
      });
      for (const blocker of release.blockers ?? []) {
        add({
          layer: 'runtime-health',
          id: `runtime-health:release-blocker:${blocker}`,
          label: `release blocker ${blocker}`,
          status: blocker,
          weakness: `Release-readiness blocker: ${blocker}.`,
          evidence: 'buildReleaseReadinessStatus().blockers release-readiness.ts:120',
          severity: 'INFO',
        });
      }
    } catch { /* release readiness is additive; a throw never invents readiness */ }
    try {
      // Keystone A (self-extend competence) is env-derived and reported here. Keystone B (voice
      // maturity) is intentionally owned by the voice layer above, to avoid asserting a fabricated
      // 0-turn immaturity when voice itself is unreported (cross-process honesty).
      const completion = assessStandaloneCompletion({
        selfExtend: { modelName: env.SOLOMON_LOCAL_CODING_MODEL, changeProduced: false, repoTestsPassed: false },
        voice: {
          liveCompletedTurns: desktop?.voice?.liveCompleted ?? 0,
          liveFailedTurns: desktop?.voice?.liveFailed ?? 0,
        },
      });
      if (!completion.keystoneA.ready) {
        add({
          layer: 'runtime-health',
          id: 'runtime-health:self-extend-unproven',
          label: 'self-extend (Keystone A)',
          status: completion.keystoneA.competence,
          weakness: completion.keystoneA.reason,
          evidence: 'assessStandaloneCompletion() completion-readiness.ts:95 keystoneA',
          severity: 'INFO',
        });
      }
    } catch { /* completion is additive */ }
  } catch (error) {
    markUnreported('runtime-health', 'resolveRuntimeSystemState()', 'system-state.ts:127', error);
  }

  // ── route-answer ──────────────────────────────────────────────────────────────────────────────
  try {
    const gap = readGapReport();
    reported.add('route-answer');
    if (gap === null) {
      add({
        layer: 'route-answer',
        id: 'route-answer:legacy-gap-report-static-only',
        label: 'legacy static gap-report',
        status: 'no-static-report',
        weakness: 'No static gap-report is present; the legacy route-answer introspection source is static-only and is superseded by this live self-assessment.',
        evidence: 'readGapReport() self-inspection-engine.ts:56 => null',
        severity: 'INFO',
      });
    }
  } catch (error) {
    markUnreported('route-answer', 'readGapReport()', 'self-inspection-engine.ts:56', error);
  }

  // ── posture ───────────────────────────────────────────────────────────────────────────────────
  // Fail-honest: a layer we could NOT read is UNKNOWN, and UNKNOWN is never HEALTHY. Any expected (core)
  // layer that is explicitly unknown — or was never reported — forbids HEALTHY; the honest read is at
  // least DEGRADED ("I could not verify these"), NOT a fabricated WARN/CRITICAL. This is the normal
  // server-only path for the Electron-MAIN layers (voice, permissions) that this process cannot see:
  // previously they were INFO 'unreported' weaknesses, yet posture read only WARN/CRITICAL and so said
  // HEALTHY while core layers were explicitly unknown.
  // Defense in depth: whatever a layer reported, a non-actionable fact is never a failure.
  for (const w of weaknesses) if (w.severity !== 'INFO' && isNonActionableWeakness(w)) w.severity = 'INFO';

  const EXPECTED_LAYERS: readonly WeaknessLayer[] = [
    'capabilities', 'voice', 'grounding', 'inference', 'permissions', 'runtime-health', 'route-answer',
  ];
  const unverifiedLayers = EXPECTED_LAYERS.filter((layer) => unknown.has(layer) || !reported.has(layer));

  const layersReported = [...reported].sort();
  // Surface EVERY core layer we could not verify — the explicitly-unknown ones plus any expected layer never reached.
  const layersUnknown = [...new Set<WeaknessLayer>([...unknown, ...unverifiedLayers])].sort();

  const hasCritical = weaknesses.some((w) => w.severity === 'CRITICAL');
  const hasWarn = weaknesses.some((w) => w.severity === 'WARN');
  const posture: SolomonSelfAssessment['posture'] = computeSelfAssessmentPosture(hasCritical, hasWarn, unverifiedLayers.length);

  // A compact facts block for a model to narrate — posture + each weakness as "[status] label — weakness".
  const summaryText = [
    `Solomon self-assessment posture: ${posture}.`,
    `${weaknesses.length} weakness(es) across ${layersReported.length} reported layer(s); ${layersUnknown.length} layer(s) unreported (${layersUnknown.join(', ') || 'none'}).`,
    ...weaknesses.map((w) => `[${w.status}] ${w.label} — ${w.weakness}`),
  ].join('\n');

  // A never-silent floor sentence: worst blocker + its layer + the next signal to check.
  const worst = [...weaknesses].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])[0];
  const deterministicSpoken = worst
    ? `My posture is ${posture}. The most serious issue is in my ${worst.layer} layer: ${worst.weakness} The next signal to check is ${worst.evidence}.`
    : unverifiedLayers.length > 0
      ? `My posture is ${posture}. I found no active weaknesses, but I could not verify ${unverifiedLayers.length} core layer(s) (${unverifiedLayers.join(', ')}), so I will not call myself healthy.`
      : `I ran a full self-check across ${layersReported.length} layer(s) and found no active weaknesses; my posture is healthy.`;

  return {
    generatedAt: new Date().toISOString(),
    posture,
    weaknesses,
    layersReported,
    layersUnknown,
    summaryText,
    deterministicSpoken,
  };
}

/**
 * Rank the assessment's weaknesses by relevance to a transcript, reusing the query-term scoring
 * pattern from self-inspection-engine.ts. Returns the top `limit` (default 3); when nothing matches
 * (or the transcript has no usable terms), returns the first `limit` as an overview.
 */
export function focusWeaknesses(a: SolomonSelfAssessment, transcript: string, limit = 3): Weakness[] {
  const terms = queryTerms(transcript);
  if (terms.length === 0) return a.weaknesses.slice(0, limit);
  const scored = a.weaknesses
    .map((w) => ({ w, score: scoreWeakness(w, terms) }))
    .sort((x, y) => y.score - x.score);
  const matched = scored.filter((s) => s.score > 0).slice(0, limit).map((s) => s.w);
  return matched.length > 0 ? matched : a.weaknesses.slice(0, limit);
}

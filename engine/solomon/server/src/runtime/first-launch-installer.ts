// ── FIRST-LAUNCH INSTALLER + hardware-elastic auto-config (the native-install
// walkthrough for Solomon, modelled on a "Tools for Native Modules" step).
//
// This is the DECISION brain a Solomon first launch runs BEFORE it opens: detect the
// real hardware, turn the knowledge bases into a sequential consent-gated pre-launch
// install list, auto-configure settings to the device (full capacity when the box
// meets the standard, an auto-adjusted safe floor with a clear warning when it does
// not), and reach LAUNCH — failing CLOSED if a required knowledge base does not install.
//
// It INVENTS NOTHING it can reuse. Hardware sizing is delegated to the existing
// runtime capacity planner (runtime-capacity-plan.ts → apple-silicon-capacity.ts —
// the single source of truth for host memory → residency ceiling, execution mode,
// llama threads, and the largest fitting model). GPU/VRAM comes from the existing
// gpu-probe.ts. The device tiers are the existing router's DeviceTier. And the actual
// knowledge-base download is NOT re-implemented here: the executor delegates every
// install to an injected `installField` seam, which in production is a thin wire over
// the existing consent-gated provisioning path (desktop/knowledge-provision.mjs's
// runKnowledgeProvision + its 24 GB approval surface). This module only adds the
// tier-aware sequencing / auto-config / launch-gate layer on top of those primitives.
//
// Pure and deterministic over its inputs (host facts, GPU probe, field lists and the
// injected installer are all supplied), so the elastic behaviour can be proven against
// three faked device tiers without touching real hardware or the network.

import { buildRuntimeCapacityPlan } from './runtime-capacity-plan.js';
import type { LocalModelCandidate, AppleSiliconCapacityPlan } from './apple-silicon-capacity.js';
import type { GpuProbe } from './gpu-probe.js';
import { nominalHostMemoryBytes, resolveCurrentDeviceTier, type CurrentDeviceTier, type DeviceTier } from './device-tier-capability-router.js';

export const FIRST_LAUNCH_INSTALLER_VERSION = 'solomon-first-launch-installer-v1' as const;

const GIB = 1024 ** 3;

/**
 * The documented "required standard" for FULL capacity, in bytes. A box at or above this
 * gets its FULL detected capacity by default; a box below it is auto-adjusted DOWN to the
 * safe floor with a warning (never a hard fail). 16 GiB is the standard-desktop line —
 * it sits below the 24 GiB SERIALIZED→BOUNDED_CONCURRENT flip the capacity planner already
 * uses, so a standard box still runs FULL (just serialized), and only genuinely thin
 * hardware degrades.
 */
export const STANDARD_MEMORY_BYTES = 16 * GIB;

/**
 * The safe floor Solomon degrades to on below-standard hardware — the exact tag and
 * think setting the sovereign Ollama orchestrator already pins for small hosts
 * (qwen3:0.6b, thinking disabled), so a thin box runs the fast, cool, resident model
 * instead of a heavy one that would swap and crash it.
 */
export const SAFE_FLOOR_MODEL = 'qwen3:0.6b' as const;
export const SAFE_FLOOR_THINK = false as const;

/** The two — and only two — startup paths first launch offers. Item 4: every startup
 *  control other than Safe Local Mode was non-functional, so the surface is reduced to
 *  the working install→launch series plus the one alternate, Safe Local Mode. */
export const FIRST_LAUNCH_STARTUP_PATHS = ['INSTALL_THEN_LAUNCH', 'SAFE_LOCAL_MODE'] as const;
export type FirstLaunchStartupPath = (typeof FIRST_LAUNCH_STARTUP_PATHS)[number];

/** Real, detected host facts. Injected so the planner is pure and testable. */
export interface FirstLaunchHostFacts {
  totalMemoryBytes: number;
  performanceCores: number;
  /** Installed local models with real on-disk sizes — fed straight to the capacity planner. */
  installedModels: LocalModelCandidate[];
  gpu: GpuProbe;
  diskFreeBytes: number;
  /** The host OS (defaults to process.platform) — decides how the reported memory maps to its nominal size. */
  platform?: string;
}

export interface FirstLaunchPlanInput {
  host: FirstLaunchHostFacts;
  /** The complete, ordered knowledge-base field ids to provision before launch
   *  (production: the knowledge contract's non-optional fields, targetFields()). */
  knowledgeFields: string[];
  /** The subset of knowledgeFields that are MANDATORY — a failure here fails the launch closed. */
  requiredFields: string[];
  /** Override the FULL-capacity standard (defaults to STANDARD_MEMORY_BYTES). */
  standardMemoryBytes?: number;
  /** The environment the install runs under (defaults to process.env) — read ONLY for a declared
   *  SOLOMON_DEVICE_TIER, exactly as the runtime device router reads it. */
  env?: NodeJS.ProcessEnv;
}

export type CapacityProfile = 'FULL' | 'ADJUSTED';

export interface FirstLaunchAutoConfig {
  capacityProfile: CapacityProfile;
  selectedModel: string | null;
  think: boolean;
  executionMode: AppleSiliconCapacityPlan['executionMode'];
  llamaThreads: number;
  maxResidentModelGb: number;
}

export interface FirstLaunchInstallItem {
  order: number;
  field: string;
  required: boolean;
}

export interface FirstLaunchPlan {
  schemaVersion: typeof FIRST_LAUNCH_INSTALLER_VERSION;
  detected: {
    totalMemoryGb: number;
    performanceCores: number;
    gpuKind: GpuProbe['gpuKind'];
    gpuMemoryGb: number;
    diskFreeGb: number;
    tier: DeviceTier;
    /** ENV: declared by SOLOMON_DEVICE_TIER. HOST_MEMORY: classified from the host's nominal memory. Same as the router. */
    tierSource: CurrentDeviceTier['source'];
  };
  meetsStandard: boolean;
  standardMemoryGb: number;
  autoConfig: FirstLaunchAutoConfig;
  warnings: string[];
  installSequence: FirstLaunchInstallItem[];
  startupPaths: readonly FirstLaunchStartupPath[];
  reason: string;
}

/** Classify the host into the router's existing device tiers from real memory. Ordering
 *  matches the router's PHONE < DESKTOP < SERVER budget ordering; the 24 GiB concurrency
 *  flip the capacity planner uses sits inside the DESKTOP band, so tiering and the plan
 *  never disagree about which side of "big box" a host is on. */
export function classifyDeviceTier(totalMemoryBytes: number): DeviceTier {
  const gib = totalMemoryBytes / GIB;
  if (gib < 8) return 'PHONE';
  if (gib < 32) return 'DESKTOP';
  return 'SERVER';
}

/**
 * Build the first-launch plan from real host facts. Pure/deterministic: same inputs →
 * identical plan. Hardware sizing is delegated to buildRuntimeCapacityPlan (the source of
 * truth); this layer only decides FULL vs auto-adjusted, orders the KB install list, and
 * fixes the two startup paths.
 */
export function buildFirstLaunchPlan(input: FirstLaunchPlanInput): FirstLaunchPlan {
  const { host } = input;
  const standardMemoryBytes = input.standardMemoryBytes ?? STANDARD_MEMORY_BYTES;

  // Delegate all host→capability sizing to the existing planner (never re-derived here).
  const plan = buildRuntimeCapacityPlan({
    totalMemoryBytes: host.totalMemoryBytes,
    performanceCores: host.performanceCores,
    models: host.installedModels,
  });

  // The standard is judged on the machine's NOMINAL memory — the same rule the runtime device router uses
  // (nominalHostMemoryBytes). Linux/Windows report less than is installed (kernel/firmware reservations): a
  // 16 GB PC reports ~15.7 GiB and an 8 GB PC ~7.7 GiB, which the raw comparison turned into "below the 16 GB
  // standard" (safe floor) and a PHONE. The detected figure is still reported as-is.
  const platform = host.platform ?? process.platform;
  const nominalMemoryBytes = nominalHostMemoryBytes(host.totalMemoryBytes, platform);
  // The tier the plan DISPLAYS is the tier the router GATES the lanes with: one function
  // (resolveCurrentDeviceTier), so a declared SOLOMON_DEVICE_TIER wins here exactly as it does there, and the
  // memory rule is never re-derived. Before, the plan classified memory alone and could say DESKTOP on a box
  // declared PHONE (whose router refuses the Blender, Godot and video lanes), or the reverse.
  const current = resolveCurrentDeviceTier(input.env ?? process.env, host.totalMemoryBytes, platform);
  const tier = current.tier;
  const meetsStandard = nominalMemoryBytes >= standardMemoryBytes;
  const totalMemoryGb = round1(host.totalMemoryBytes / GIB);
  const standardMemoryGb = round1(standardMemoryBytes / GIB);
  const warnings: string[] = [];

  let autoConfig: FirstLaunchAutoConfig;
  if (meetsStandard) {
    // Meets the standard → default to the device's FULL detected capacity: the largest
    // fitting model, the planner's execution mode, and every performance core.
    autoConfig = {
      capacityProfile: 'FULL',
      selectedModel: plan.selectedModel,
      think: true,
      executionMode: plan.executionMode,
      llamaThreads: plan.llamaThreads,
      maxResidentModelGb: round2(plan.maxResidentModelBytes / GIB),
    };
  } else {
    // Below the standard → NEVER hard-fail. Auto-adjust down to the safe floor and warn
    // clearly: the fast resident small model, thinking off, heavy engines serialized, and
    // a capped thread count so the thin box stays responsive instead of swapping.
    warnings.push(
      `Below the ${standardMemoryGb} GB standard (detected ${totalMemoryGb} GB). ` +
        `Settings auto-adjusted down to the safe floor (${SAFE_FLOOR_MODEL}, think:${SAFE_FLOOR_THINK}, serialized heavy engines). ` +
        `Solomon still runs — heavy engines are throttled to fit this device.`,
    );
    autoConfig = {
      capacityProfile: 'ADJUSTED',
      selectedModel: SAFE_FLOOR_MODEL,
      think: SAFE_FLOOR_THINK,
      executionMode: 'SERIALIZED_HEAVY_ENGINES',
      llamaThreads: Math.min(2, plan.llamaThreads),
      maxResidentModelGb: round2(plan.maxResidentModelBytes / GIB),
    };
  }

  const requiredSet = new Set(input.requiredFields);
  const installSequence: FirstLaunchInstallItem[] = input.knowledgeFields.map((field, index) => ({
    order: index + 1,
    field,
    required: requiredSet.has(field),
  }));

  const reason = meetsStandard
    ? `${tier} host meets the ${standardMemoryGb} GB standard → FULL capacity (${autoConfig.executionMode}, model ${autoConfig.selectedModel ?? 'none installed'}). ${installSequence.length} knowledge bases queued before launch.`
    : `${tier} host is below the ${standardMemoryGb} GB standard → auto-adjusted to the safe floor (${SAFE_FLOOR_MODEL}). ${installSequence.length} knowledge bases queued before launch.`;

  return {
    schemaVersion: FIRST_LAUNCH_INSTALLER_VERSION,
    detected: {
      totalMemoryGb,
      performanceCores: host.performanceCores,
      gpuKind: host.gpu.gpuKind,
      gpuMemoryGb: round1(host.gpu.gpuMemoryGb),
      diskFreeGb: round1(host.diskFreeBytes / GIB),
      tier,
      tierSource: current.source,
    },
    meetsStandard,
    standardMemoryGb,
    autoConfig,
    warnings,
    installSequence,
    startupPaths: FIRST_LAUNCH_STARTUP_PATHS,
    reason,
  };
}

// ── Executor ────────────────────────────────────────────────────────────────────────

export interface FirstLaunchProgress {
  phase: 'consent-required' | 'installing' | 'item-done' | 'blocked' | 'launched' | 'safe-local';
  order?: number;
  field?: string;
  itemsDone: number;
  itemsTotal: number;
  required?: boolean;
  message: string;
}

export interface FirstLaunchInstallResult {
  ok: boolean;
  reason?: string;
  field?: string;
}

export interface RunFirstLaunchOptions {
  plan: FirstLaunchPlan;
  /** The chosen startup path. SAFE_LOCAL_MODE skips all KB installs and launches at the safe floor. */
  path: FirstLaunchStartupPath;
  /** The explicit operator approval from the 24 GB consent surface. Required for INSTALL_THEN_LAUNCH. */
  consentGranted: boolean;
  /**
   * Install ONE knowledge-base field. Injected seam — in production a thin wire over the
   * existing consent-gated provisioner (runKnowledgeProvision), NOT a second downloader.
   */
  installField: (item: FirstLaunchInstallItem) => Promise<FirstLaunchInstallResult>;
  onProgress?: (p: FirstLaunchProgress) => void;
}

export interface FirstLaunchOutcome {
  launched: boolean;
  path: FirstLaunchStartupPath;
  awaitingConsent?: boolean;
  blocked?: boolean;
  failedField?: string;
  installedFields: string[];
  skippedOptionalFields: string[];
  autoConfig: FirstLaunchAutoConfig;
  reason: string;
}

/**
 * Run the first launch: sequence the pre-launch installs (consent-gated, per-item
 * progress), auto-configure to the device, and reach LAUNCH — or fail CLOSED if a
 * required knowledge base does not install. Never runs an install without consent, and
 * an optional-KB failure degrades gracefully (skipped) rather than blocking launch.
 */
export async function runFirstLaunch(options: RunFirstLaunchOptions): Promise<FirstLaunchOutcome> {
  const { plan, path, consentGranted, installField } = options;
  const onProgress = options.onProgress ?? (() => {});
  const itemsTotal = plan.installSequence.length;

  // Safe Local Mode — the one alternate path. Launches immediately at the safe floor with
  // no knowledge-base provisioning (the app is fully usable without the library).
  if (path === 'SAFE_LOCAL_MODE') {
    const safeConfig: FirstLaunchAutoConfig = {
      capacityProfile: 'ADJUSTED',
      selectedModel: SAFE_FLOOR_MODEL,
      think: SAFE_FLOOR_THINK,
      executionMode: 'SERIALIZED_HEAVY_ENGINES',
      llamaThreads: Math.min(2, plan.autoConfig.llamaThreads),
      maxResidentModelGb: plan.autoConfig.maxResidentModelGb,
    };
    onProgress({ phase: 'safe-local', itemsDone: 0, itemsTotal, message: 'Safe Local Mode — launching without the knowledge library.' });
    return {
      launched: true,
      path,
      installedFields: [],
      skippedOptionalFields: [],
      autoConfig: safeConfig,
      reason: 'Launched in Safe Local Mode at the safe floor; no knowledge bases provisioned.',
    };
  }

  // INSTALL_THEN_LAUNCH — the consent surface (24 GB approval) must approve first.
  if (!consentGranted) {
    onProgress({ phase: 'consent-required', itemsDone: 0, itemsTotal, message: 'Awaiting operator approval on the knowledge-library install.' });
    return {
      launched: false,
      path,
      awaitingConsent: true,
      installedFields: [],
      skippedOptionalFields: [],
      autoConfig: plan.autoConfig,
      reason: 'FIRST_LAUNCH_AWAITING_CONSENT: no knowledge base installs without the operator’s explicit approval.',
    };
  }

  const installedFields: string[] = [];
  const skippedOptionalFields: string[] = [];

  for (const item of plan.installSequence) {
    onProgress({ phase: 'installing', order: item.order, field: item.field, required: item.required, itemsDone: installedFields.length, itemsTotal, message: `Installing ${item.field} (${item.order}/${itemsTotal})` });
    const result = await installField(item);
    if (result.ok) {
      installedFields.push(item.field);
      onProgress({ phase: 'item-done', order: item.order, field: item.field, required: item.required, itemsDone: installedFields.length, itemsTotal, message: `Installed ${item.field}` });
      continue;
    }
    if (item.required) {
      // Fail CLOSED: a mandatory knowledge base did not install → do NOT launch.
      onProgress({ phase: 'blocked', order: item.order, field: item.field, required: true, itemsDone: installedFields.length, itemsTotal, message: `Required knowledge base ${item.field} failed to install — launch blocked.` });
      return {
        launched: false,
        path,
        blocked: true,
        failedField: item.field,
        installedFields,
        skippedOptionalFields,
        autoConfig: plan.autoConfig,
        reason: `FAIL_CLOSED_REQUIRED_KB: required knowledge base "${item.field}" failed to install (${result.reason ?? 'unknown'}); refusing to launch without it.`,
      };
    }
    // Optional KB failure → degrade gracefully, keep going.
    skippedOptionalFields.push(item.field);
    onProgress({ phase: 'item-done', order: item.order, field: item.field, required: false, itemsDone: installedFields.length, itemsTotal, message: `Optional knowledge base ${item.field} skipped (${result.reason ?? 'unavailable'})` });
  }

  onProgress({ phase: 'launched', itemsDone: installedFields.length, itemsTotal, message: `Launching at ${plan.autoConfig.capacityProfile} capacity (${plan.autoConfig.selectedModel ?? 'no model'}).` });
  return {
    launched: true,
    path,
    installedFields,
    skippedOptionalFields,
    autoConfig: plan.autoConfig,
    reason: `Launched: ${installedFields.length}/${itemsTotal} knowledge bases installed${skippedOptionalFields.length ? `, ${skippedOptionalFields.length} optional skipped` : ''}; every required knowledge base present.`,
  };
}

function round1(n: number): number { return Math.round(n * 10) / 10; }
function round2(n: number): number { return Math.round(n * 100) / 100; }

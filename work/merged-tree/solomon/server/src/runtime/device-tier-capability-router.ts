// ── Device-tier capability router — does this capability fit THIS device? ─────────────────────────
//
// Doctrine (operator, 2026-09-25): Solomon is keyed to the device it is installed on and uses only that
// device's compute. There is no offload to a peer — other devices stream the home base; they never run
// its work. So for any governed capability request and the CURRENT device's tier (phone / desktop /
// server), this decides one of three things, deterministically, from a per-tier weight budget:
//
//   LOCAL    the capability fits this device's budget — run it here.
//   DEGRADE  it does not fit, but a lighter variant does — run THAT here (never the over-budget one).
//   BLOCKED  neither fits — refuse, fail closed. A thin device is never thrashed by running an
//            over-budget capability; the honest answer is "this device can't", not a slow crash.
//
// (The OFFLOAD-to-a-trusted-peer branch and its mesh transport were removed with the compute mesh.)

import { totalmem } from 'node:os';
import { classifyDeviceTier } from './first-launch-installer.js';

export const DEVICE_TIER_CAPABILITY_ROUTER_VERSION = 'solomon-device-tier-capability-router-v2' as const;

/** The three device tiers Runtime Law names (phone first-class, desktop primary, server = the home base). */
export type DeviceTier = 'PHONE' | 'DESKTOP' | 'SERVER';

/**
 * Deterministic per-tier weight budget, in tier-budget units (capability-agnostic — a capability declares
 * its own cost in the same units). Ordering only: PHONE < DESKTOP < SERVER.
 */
export const TIER_WEIGHT_BUDGET: Readonly<Record<DeviceTier, number>> = {
  PHONE: 2,
  DESKTOP: 8,
  SERVER: 32,
};

export interface CapabilityRequest {
  capabilityId: string;
  /** Declared cost of running this capability at full fidelity, in tier-budget units. */
  weight: number;
  /** Cost of a lighter-fidelity variant, if this capability has one. Omit if it cannot degrade. */
  degradedWeight?: number;
}

export type CapabilityLocus = 'LOCAL' | 'DEGRADE' | 'BLOCKED';

export interface CapabilityRouteDecision {
  schemaVersion: typeof DEVICE_TIER_CAPABILITY_ROUTER_VERSION;
  capabilityId: string;
  tier: DeviceTier;
  requestedWeight: number;
  /** The weight actually run (equals requestedWeight unless DEGRADE). */
  routedWeight: number;
  budget: number;
  locus: CapabilityLocus;
  reason: string;
}

function fitsTier(weight: number, tier: DeviceTier): boolean {
  return Number.isFinite(weight) && weight >= 0 && weight <= TIER_WEIGHT_BUDGET[tier];
}

/**
 * Route one capability request on the CURRENT device. Pure and deterministic: same (request, tier) always
 * yields the same decision — no clock, no randomness, no host probing.
 */
export function resolveCapabilityRoute(request: CapabilityRequest, tier: DeviceTier): CapabilityRouteDecision {
  const budget = TIER_WEIGHT_BUDGET[tier];
  const base = { schemaVersion: DEVICE_TIER_CAPABILITY_ROUTER_VERSION, capabilityId: request.capabilityId, tier, requestedWeight: request.weight, budget };

  if (fitsTier(request.weight, tier)) {
    return { ...base, routedWeight: request.weight, locus: 'LOCAL', reason: `${request.capabilityId} (weight ${request.weight}) fits the ${tier} budget (${budget}).` };
  }
  if (request.degradedWeight !== undefined && fitsTier(request.degradedWeight, tier)) {
    return { ...base, routedWeight: request.degradedWeight, locus: 'DEGRADE', reason: `${request.capabilityId} (weight ${request.weight}) exceeds the ${tier} budget (${budget}); runs as its lighter variant (weight ${request.degradedWeight}) on this device.` };
  }
  return { ...base, routedWeight: request.weight, locus: 'BLOCKED', reason: `FAIL_CLOSED: ${request.capabilityId} (weight ${request.weight}) exceeds the ${tier} budget (${budget}) and has no lighter variant that fits, so this device will not run it.` };
}

/**
 * Execute a route decision on this device. LOCAL/DEGRADE run via `runLocal` (DEGRADE passes the routed,
 * lighter weight — never the original over-budget one). BLOCKED never executes.
 */
export async function executeCapabilityRoute(
  decision: CapabilityRouteDecision,
  runLocal: (capabilityId: string, weight: number) => Promise<unknown>,
): Promise<{ capabilityId: string; weight: number; payload: unknown }> {
  if (decision.locus === 'BLOCKED') throw new Error(decision.reason);
  return { capabilityId: decision.capabilityId, weight: decision.routedWeight, payload: await runLocal(decision.capabilityId, decision.routedWeight) };
}

// ── IN THE GOVERNED TURN — which capabilities carry a device-tier requirement, and this device's tier ─────────
//
// The router above is pure. route-dispatch.planRoute consults it at the capability-routing step (before any
// engine is planned) for the lanes that run a heavy LOCAL engine, so a BLOCKED capability is refused and said
// plainly before anything starts, and a DEGRADE runs its lighter variant (never the over-budget one) with the
// substitution spoken before execution. Lanes not listed here (chat, CRM, research, vector logo design, …) carry no
// device-tier requirement and are not gated.
//
// Weights are in the router's tier-budget units (PHONE 2 < DESKTOP 8 < SERVER 32). They are declared so that the
// target 8 GB desktop (DESKTOP) runs every lane it runs today — the heavy slot already SEQUENCES those jobs on
// it — while a PHONE-tier device (nominal < 8 GB) refuses the Blender/Godot/diffusion lanes and runs the vector
// poster in place of photoreal diffusion. They are ordering estimates, not measurements (like the budget floors).
// "Nominal" matters: the tier is classified from the machine's NOMINAL memory (nominalHostMemoryBytes), never the
// raw OS report, because an 8 GB Linux/Windows box reports only ~5.8–7.9 GiB (less still with an integrated-GPU
// carve-out) and must not read as a phone.

export interface GovernedCapabilityRequirement extends CapabilityRequest {
  /** What the capability is, in the operator's words. */
  labelPlain: string;
  /** The lighter variant that runs on DEGRADE (only when degradedWeight is declared AND honored by the lane). */
  degradedVariantPlain?: string;
}

export const GOVERNED_CAPABILITY_REQUIREMENTS = {
  'media.video-generation': { capabilityId: 'media.video-generation', weight: 8, labelPlain: 'text-to-video generation on the local video model' },
  'media.image-generation': {
    capabilityId: 'media.image-generation', weight: 6, degradedWeight: 1,
    labelPlain: 'photoreal image generation on the local diffusion model',
    degradedVariantPlain: 'a vector poster design from the deterministic design engine',
  },
  'render.mesh-cluster': { capabilityId: 'render.mesh-cluster', weight: 6, labelPlain: 'the Blender→Godot mesh render' },
  'create.blender-product-render': { capabilityId: 'create.blender-product-render', weight: 5, labelPlain: 'a Blender product render' },
  'create.blender-poster': {
    capabilityId: 'create.blender-poster', weight: 5, degradedWeight: 1,
    labelPlain: 'a poster rendered in Blender',
    degradedVariantPlain: 'a vector poster design from the deterministic design engine',
  },
  'world.walkthrough': { capabilityId: 'world.walkthrough', weight: 7, labelPlain: 'a Blender + Godot fly-through video of a real place' },
  'world.construction-still': { capabilityId: 'world.construction-still', weight: 5, labelPlain: 'a Blender 3-D construction of a real place' },
} as const satisfies Record<string, GovernedCapabilityRequirement>;

export type GovernedCapabilityKey = keyof typeof GOVERNED_CAPABILITY_REQUIREMENTS;

export const DEVICE_TIER_ENV = 'SOLOMON_DEVICE_TIER' as const;

export interface CurrentDeviceTier {
  tier: DeviceTier;
  /** ENV: the install declared it (SOLOMON_DEVICE_TIER). HOST_MEMORY: classified from this host's real RAM. */
  source: 'ENV' | 'HOST_MEMORY';
}

const GIB = 1024 ** 3;
/** Standard installed-memory sizes (GiB) a machine is sold / provisioned with, ascending. */
const NOMINAL_MEMORY_SIZES_GIB = [1, 2, 3, 4, 6, 8, 12, 16, 18, 24, 32, 36, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024] as const;
/**
 * The smallest share of a standard size the OS may report and still be that size. Kernel and firmware reservations
 * are never reported as memory, so a report is always somewhat BELOW the installed size (macOS alone reports it
 * exactly). 0.75 is the general rule; the 8 GB class on a desktop OS has its own, lower line below, because an
 * integrated-GPU carve-out takes a much larger share there.
 */
export const NOMINAL_MEMORY_MIN_REPORTED_FRACTION = 0.75;

/**
 * The 8 GB class on a DESKTOP-class OS: any report from this many GiB up to 8 GiB is a nominal 8 GB machine.
 * An 8 GB laptop whose integrated GPU reserves up to 2 GB of system RAM (common on AMD APUs; Windows then shows
 * "8 GB (5.9 GB usable)") reports ~5.8–6.0 GiB, and the plain rounding rule would call that a 6 GB device —
 * a PHONE, with the Blender, Godot and video lanes refused on the very 8 GB target Solomon is built for.
 * 6 GB is a phone SKU; on a desktop OS the 8 GB class is the only plausible reading of 5.5–8 GiB. Disclosed
 * trade-off: a legacy 6 GB desktop (a 4+2 GB configuration) or a Linux phone in that band also reads DESKTOP —
 * the lesser error (the heavy slot still sequences and defers under memory pressure), and SOLOMON_DEVICE_TIER=PHONE
 * declares such a machine. Below 5.5 GiB the plain rule applies (a 4 GB box stays PHONE).
 */
export const EIGHT_GB_CLASS_MIN_REPORTED_GIB = 5.5;

/** Operating systems Solomon runs on as a desktop/server host. Android (phones, where 6 GB is a real SKU) is not one. */
const DESKTOP_CLASS_PLATFORMS: ReadonlySet<string> = new Set(['linux', 'win32', 'darwin', 'freebsd', 'openbsd', 'netbsd', 'sunos', 'aix']);

/**
 * A host's NOMINAL memory from what its OS reports (a report can only be BELOW the installed size, never above):
 *   * on a desktop-class OS, a report of EIGHT_GB_CLASS_MIN_REPORTED_GIB (5.5) up to 8 GiB is 8 GiB — the 8 GB
 *     class, including one with a 2 GB iGPU carve-out (5.9 → 8);
 *   * otherwise the report rounded UP to the next standard size when it is at least
 *     NOMINAL_MEMORY_MIN_REPORTED_FRACTION of it, else unchanged.
 * Linux/Windows: 7.6 GiB → 8; 5.9 → 8; 15.7 → 16; 4.3 → 4.3 (not ≥ 4.5 of 6). Android: 5.8 → 6 (a 6 GB phone).
 */
export function nominalHostMemoryBytes(reportedBytes: number, platform: string = process.platform): number {
  if (!Number.isFinite(reportedBytes) || reportedBytes <= 0) return reportedBytes;
  const gib = reportedBytes / GIB;
  if (DESKTOP_CLASS_PLATFORMS.has(platform) && gib >= EIGHT_GB_CLASS_MIN_REPORTED_GIB && gib <= 8) return 8 * GIB;
  const next = NOMINAL_MEMORY_SIZES_GIB.find((size) => size >= gib);
  if (next === undefined || gib < next * NOMINAL_MEMORY_MIN_REPORTED_FRACTION) return reportedBytes;
  return next * GIB;
}

/**
 * This device's tier: the install's declared tier (SOLOMON_DEVICE_TIER=PHONE|DESKTOP|SERVER) when set, otherwise
 * the first-launch classifier (classifyDeviceTier: < 8 GiB PHONE, < 32 GiB DESKTOP, else SERVER) over the host's
 * NOMINAL memory (nominalHostMemoryBytes) — never the raw OS report, which undercounts every non-Mac machine and
 * would make a nominal 8 GB desktop a phone. An unrecognised declared value is ignored, never trusted.
 */
export function resolveCurrentDeviceTier(env: NodeJS.ProcessEnv = process.env, totalMemoryBytes: number = totalmem(), platform: string = process.platform): CurrentDeviceTier {
  const declared = String(env[DEVICE_TIER_ENV] ?? '').trim().toUpperCase();
  if (declared in TIER_WEIGHT_BUDGET) return { tier: declared as DeviceTier, source: 'ENV' };
  return { tier: classifyDeviceTier(nominalHostMemoryBytes(totalMemoryBytes, platform)), source: 'HOST_MEMORY' };
}

export interface GovernedDeviceRoute {
  key: GovernedCapabilityKey;
  requirement: GovernedCapabilityRequirement;
  decision: CapabilityRouteDecision;
  tierSource: CurrentDeviceTier['source'];
  /** What the operator hears BEFORE execution (empty for LOCAL — nothing to say). */
  spoken: string;
}

/** Decide a governed capability on this device and phrase the outcome honestly. Pure given (key, tier). */
export function decideGovernedDeviceRoute(key: GovernedCapabilityKey, current: CurrentDeviceTier = resolveCurrentDeviceTier()): GovernedDeviceRoute {
  const requirement: GovernedCapabilityRequirement = GOVERNED_CAPABILITY_REQUIREMENTS[key];
  const decision = resolveCapabilityRoute(requirement, current.tier);
  const tierWord = `${current.tier.toLowerCase()}-class`;
  const why = current.source === 'ENV' ? `declared by this install (${DEVICE_TIER_ENV})` : 'from its memory';
  let spoken = '';
  if (decision.locus === 'BLOCKED') {
    spoken = `This device is ${tierWord} (${why}), and ${requirement.labelPlain} needs more than it can give (weight ${decision.requestedWeight} against a budget of ${decision.budget}) with no lighter version that fits. So I will not run it here, and nothing was started. Solomon only uses the compute of the device it is installed on.`;
  } else if (decision.locus === 'DEGRADE') {
    spoken = `This device is ${tierWord} (${why}), so ${requirement.labelPlain} is over its budget (weight ${decision.requestedWeight} against ${decision.budget}). I will make ${requirement.degradedVariantPlain ?? 'the lighter variant'} instead (weight ${decision.routedWeight}).`;
  }
  return { key, requirement, decision, tierSource: current.source, spoken };
}

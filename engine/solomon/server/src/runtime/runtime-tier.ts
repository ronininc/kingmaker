// ── Runtime capability tier (free public runtime vs full paid runtime) ────────
// The public MOBILE runtime is FREE and proves the marketing is real: it does everything
// ChatGPT/Claude do and more — governed reasoning, INTERNET reach-out for "better context"
// (inbound-only, via the phone's native connection), voice, orchestration, and email/
// connectors. What it deliberately does NOT do is BUILD: CodeGen, Fabrication, Titan (and
// their execution + spatial building) are the FULL runtime, and are paid. The free runtime
// is the on-ramp; unlocking "building" upgrades to the full Solomon.
//
// Axis is CAPABILITY CLASS, orthogonal to the reasoning-depth LicenseMode (DEMO/EVAL/FULL).
// Default FULL so the desktop/full runtime is unaffected; the free build sets
// SOLOMON_RUNTIME_TIER=free.
import type { Request, Response, NextFunction } from 'express';

export type RuntimeTier = 'FREE' | 'FULL';
export type RuntimeCapability = 'reasoning' | 'internet' | 'voice' | 'orchestration' | 'connectors' | 'building';

const FREE_CAPABILITIES: ReadonlySet<RuntimeCapability> = new Set<RuntimeCapability>([
  'reasoning', 'internet', 'voice', 'orchestration', 'connectors',
]);

export function getRuntimeTier(env: NodeJS.ProcessEnv = process.env): RuntimeTier {
  return String(env.SOLOMON_RUNTIME_TIER ?? '').trim().toLowerCase() === 'free' ? 'FREE' : 'FULL';
}

export function tierAllows(capability: RuntimeCapability, tier: RuntimeTier = getRuntimeTier()): boolean {
  return tier === 'FULL' || FREE_CAPABILITIES.has(capability);
}

export function capabilityMatrix(tier: RuntimeTier = getRuntimeTier()): Record<RuntimeCapability, boolean> {
  const caps: RuntimeCapability[] = ['reasoning', 'internet', 'voice', 'orchestration', 'connectors', 'building'];
  return caps.reduce((acc, c) => { acc[c] = tierAllows(c, tier); return acc; }, {} as Record<RuntimeCapability, boolean>);
}

export const UPGRADE_URL = 'https://www.ronininc.org';

/** The governed "this is a paid capability" response — truthful, with an upgrade path. */
export function paidCapabilityResponse(capability: RuntimeCapability) {
  return {
    ok: false,
    error: 'PAID_CAPABILITY',
    tier: getRuntimeTier(),
    capability,
    message: 'Building engines (CodeGen, Fabrication, Titan) are part of the full Solomon runtime. This free runtime gives you governed reasoning, better context from the live internet, voice, orchestration, and email — everything an assistant should. Upgrade to build.',
    upgradeUrl: UPGRADE_URL,
  };
}

/** Express middleware: gate a route class to the FULL runtime tier. */
export function requireCapability(capability: RuntimeCapability) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    if (tierAllows(capability)) { next(); return; }
    res.status(402).json(paidCapabilityResponse(capability));
  };
}

/** Convenience gate for the paid BUILDING engines. */
export const requireBuildingTier = requireCapability('building');

// DESKTOP HEALTH CACHE — the last desktop snapshot (voice / permissions / foundation), per tenant.
//
// The Electron main process posts a DesktopHealthSnapshot when its state CHANGES (voice arm/disarm,
// a finished voice turn, a permission request, a launch stage) — events, not a poll. The health route
// caches it here so EVERY later reader (a voice "what's broken" turn, the CLI, the feature-readiness
// registry) reports the same live desktop truth instead of marking those layers UNREPORTED just
// because that caller did not post a snapshot itself. Each layer carries its own timestamp and
// expires on its own after DESKTOP_SNAPSHOT_TTL_MS, so a closed desktop app never leaves a stale
// "microphone granted" claim standing.

import type { DesktopHealthSnapshot } from './self-assessment-engine.js';

export const DESKTOP_SNAPSHOT_TTL_MS = 90_000;

type CachedDesktopLayer = { value: unknown; at: number };
const desktopSnapshotCache = new Map<string, { voice?: CachedDesktopLayer; permissions?: CachedDesktopLayer; foundation?: CachedDesktopLayer }>();
const listeners = new Set<(tenantId: string) => void>();

export function cacheDesktopLayers(tenantId: string, desktop: DesktopHealthSnapshot, now: number = Date.now()): void {
  const entry = desktopSnapshotCache.get(tenantId) ?? {};
  if (desktop.voice) entry.voice = { value: desktop.voice, at: now };
  if (desktop.permissions) entry.permissions = { value: desktop.permissions, at: now };
  if (desktop.foundation) entry.foundation = { value: desktop.foundation, at: now };
  desktopSnapshotCache.set(tenantId, entry);
  for (const l of [...listeners]) { try { l(tenantId); } catch { /* observation never breaks the post */ } }
}

export function freshCachedDesktop(tenantId: string, now: number = Date.now()): DesktopHealthSnapshot | undefined {
  const entry = desktopSnapshotCache.get(tenantId);
  if (!entry) return undefined;
  const snap: Record<string, unknown> = {};
  for (const layer of ['voice', 'permissions', 'foundation'] as const) {
    const cached = entry[layer];
    if (cached && now - cached.at <= DESKTOP_SNAPSHOT_TTL_MS) snap[layer] = cached.value;
  }
  return Object.keys(snap).length ? (snap as DesktopHealthSnapshot) : undefined;
}

/** Newest fresh snapshot across tenants — for tenant-agnostic readers (the feature-readiness registry). */
export function freshestCachedDesktop(now: number = Date.now()): DesktopHealthSnapshot | undefined {
  let best: { at: number; tenantId: string } | null = null;
  for (const [tenantId, entry] of desktopSnapshotCache) {
    const at = Math.max(entry.voice?.at ?? 0, entry.permissions?.at ?? 0, entry.foundation?.at ?? 0);
    if (at && (!best || at > best.at)) best = { at, tenantId };
  }
  return best ? freshCachedDesktop(best.tenantId, now) : undefined;
}

/** Fires when a desktop snapshot lands (an EVENT — the registry invalidates on it). */
export function onDesktopSnapshot(listener: (tenantId: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function __resetDesktopHealthCache(): void {
  desktopSnapshotCache.clear();
}

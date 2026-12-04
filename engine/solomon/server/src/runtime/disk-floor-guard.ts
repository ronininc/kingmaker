// ── DISK FLOOR — free disk is a memory input on the 8 GB box ─────────────────────────────────────────
//
// macOS keeps swap on the system volume (APFS: /System/Volumes/VM shares its container's free space with the
// data volume). On an 8 GB Mac swap is what lets a spike survive; once the disk is nearly full the swap file
// cannot grow, so the next spike is a stall instead of a slowdown. Disk used to be checked only at install
// time (SETUP.md, the setup scripts). This reads free space on the system volume at runtime with statfs — the
// same call desktop/knowledge-provision.mjs diskFreeBytes uses — and, on an 8 GB-class machine below the floor
// (default 20 GB, SOLOMON_DISK_FLOOR_GB; 0 turns it off), feeds the memory-pressure guardrail:
//
//   • BATCH FIRST — background-lane heavy jobs (renders, diffusion, coder and model loads queued on the
//     background lane) are refused DEFERRED with a plain reason until space is freed. Swap cannot grow, so the
//     box cannot afford a GB-class spike nobody is waiting on.
//   • VOICE NEVER — the live lane, the pinned voice model and the guardrail's own pressure deferral window
//     (heavyJobsDeferred, which the voice-side guards read) are untouched by this signal.
//   • ONE LINE — the operator gets one plain warning on the tenant feed (and the log), at most once per
//     DISK_FLOOR_WARNING_INTERVAL_MS while the floor stays breached.
//
// Read-only: nothing here deletes, moves or quits anything. What to clear is the operator's call; the
// read-only report in desktop/mac-disk-report.mjs lists it. Cross-platform: a volume statfs cannot read is
// skipped, and no readable volume means "unknown", which never defers anything.

import { statfsSync } from 'node:fs';
import { homedir, platform as osPlatform, totalmem } from 'node:os';
import { localConsoleTenantIds, publishTurnEvent } from './turn-feed.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import { logger } from '../utils/logging.js';

const GiB = 1024 ** 3;

export const DISK_FLOOR_ENV = 'SOLOMON_DISK_FLOOR_GB';
/** Low end of the 20–30 GB breathing room an 8 GB Mac needs for swap. */
export const DEFAULT_DISK_FLOOR_GB = 20;
/** Installed RAM (whole GB, the solomon-ram-tiers.mjs rounding) at or below which the floor applies. */
export const DISK_FLOOR_RAM_CLASS_GB = 8;
/** How often the guardrail's monitor re-reads free space. statfs is one syscall; a minute is plenty. */
export const DISK_FLOOR_SAMPLE_MS = 60_000;
/** A reading older than this is unknown, never "low": a stopped monitor cannot hold batch work forever. */
export const DISK_FLOOR_STALE_MS = 10 * DISK_FLOOR_SAMPLE_MS;
/** One warning line per breach, then at most one more every six hours while it lasts. */
export const DISK_FLOOR_WARNING_INTERVAL_MS = 6 * 60 * 60_000;
/** The feed id the warning line is published under (meta.kind 'disk-floor'). */
export const DISK_FLOOR_FEED_ID = 'host-disk-floor';
/** Shown in the warning line: where the operator finds what is using the space. */
export const DISK_REPORT_COMMAND = 'node desktop/mac-disk-report.mjs';

export type StatfsReader = (path: string) => { bavail: number | bigint; bsize: number | bigint; blocks?: number | bigint };

/** The floor in bytes. Unset/blank/invalid → the 20 GB default; 0 turns the floor off. */
export function resolveDiskFloorBytes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[DISK_FLOOR_ENV];
  if (raw == null || String(raw).trim() === '') return DEFAULT_DISK_FLOOR_GB * GiB;
  const n = Number(String(raw).trim());
  return Number.isFinite(n) && n >= 0 ? Math.round(n * GiB) : DEFAULT_DISK_FLOOR_GB * GiB;
}

/** 8 GB-class: installed RAM rounded to whole GB is at most 8 (the M3 floor machine reports exactly 8). */
export function isEightGbClass(totalMemBytes: number = totalmem()): boolean {
  return Number.isFinite(totalMemBytes) && totalMemBytes > 0 && Math.round(totalMemBytes / GiB) <= DISK_FLOOR_RAM_CLASS_GB;
}

/** Where swap lives, most specific first; the first one statfs can read is measured. */
export function systemVolumeCandidates(platform: string = osPlatform(), env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env.HOME || env.USERPROFILE || homedir();
  if (platform === 'darwin') return ['/System/Volumes/VM', '/System/Volumes/Data', '/', home];
  if (platform === 'win32') return [`${env.SystemDrive || 'C:'}\\`, home];
  return ['/', home];
}

export interface SystemDiskFree { path: string; freeBytes: number; totalBytes: number | null }

/** Free bytes on the system volume (statfs bavail × bsize), or null when no candidate is readable. Never throws. */
export function readSystemDiskFree(opts: { platform?: string; env?: NodeJS.ProcessEnv; statfs?: StatfsReader } = {}): SystemDiskFree | null {
  const statfs = opts.statfs ?? (statfsSync as unknown as StatfsReader);
  for (const path of systemVolumeCandidates(opts.platform, opts.env)) {
    if (!path) continue;
    try {
      const s = statfs(path);
      const bsize = Number(s.bsize);
      const freeBytes = Number(s.bavail) * bsize;
      if (!Number.isFinite(freeBytes) || freeBytes < 0) continue;
      const totalBytes = s.blocks != null && Number.isFinite(Number(s.blocks) * bsize) ? Number(s.blocks) * bsize : null;
      return { path, freeBytes, totalBytes };
    } catch { /* unreadable on this platform — try the next */ }
  }
  return null;
}

export interface DiskFloorReading {
  /** Free bytes on the system volume, or null when no candidate could be read. */
  freeBytes: number | null;
  totalBytes: number | null;
  path: string | null;
  floorBytes: number;
  totalMemBytes: number;
  /** The floor applies: an 8 GB-class machine with a non-zero floor. */
  applies: boolean;
  /** Applies AND the measured free space is under the floor: background heavy work is deferred. */
  low: boolean;
  checkedAt: number;
}

/** Pure: is the floor breached? Unknown free space is never "low". */
export function evaluateDiskFloor(input: { freeBytes: number | null; totalBytes?: number | null; path?: string | null; floorBytes: number; totalMemBytes: number; now: number }): DiskFloorReading {
  const applies = input.floorBytes > 0 && isEightGbClass(input.totalMemBytes);
  const known = typeof input.freeBytes === 'number' && Number.isFinite(input.freeBytes);
  return {
    freeBytes: known ? input.freeBytes : null,
    totalBytes: input.totalBytes ?? null,
    path: input.path ?? null,
    floorBytes: input.floorBytes,
    totalMemBytes: input.totalMemBytes,
    applies,
    low: applies && known && (input.freeBytes as number) < input.floorBytes,
    checkedAt: input.now,
  };
}

const gb = (bytes: number): number => Math.floor(bytes / GiB);

/** The one plain line the operator reads. */
export function diskFloorWarningLine(r: Pick<DiskFloorReading, 'freeBytes' | 'floorBytes' | 'totalMemBytes'>): string {
  const ramGb = Math.round(r.totalMemBytes / GiB);
  return `Disk space is low: ${gb(r.freeBytes ?? 0)} GB free, under the ${gb(r.floorBytes)} GB this ${ramGb} GB machine keeps for swap. `
    + 'Background renders, builds and model loads wait until space is freed; voice keeps working. '
    + `To see what is using the space: ${DISK_REPORT_COMMAND}`;
}

// ── State (one reading, refreshed by the memory-pressure monitor) ───────────────────────────────────
let _reading: DiskFloorReading | null = null;
let _lastWarnAt: number | null = null;

export interface DiskFloorDeps {
  statfs?: StatfsReader;
  platform?: string;
  env?: NodeJS.ProcessEnv;
  totalMemBytes?: number;
  now?: () => number;
  /** Where the warning line goes. Default: the log plus the tenant feed of every console on this machine. */
  notify?: (line: string, reading: DiskFloorReading) => void;
}

/** Log it, and publish it on the tenant feed of each console open on this machine (else the local owner's). */
function notifyOperator(line: string, reading: DiskFloorReading): void {
  try { logger.warn('disk-floor', line, { freeBytes: reading.freeBytes, floorBytes: reading.floorBytes, path: reading.path }); } catch { /* a log line never breaks the monitor */ }
  const tenants = new Set(localConsoleTenantIds());
  if (!tenants.size) tenants.add(LOCAL_PRIMARY_TENANT);
  for (const tenantId of tenants) {
    try {
      publishTurnEvent(DISK_FLOOR_FEED_ID, 'answered', line, {
        tenantId,
        meta: { kind: 'disk-floor', freeGB: gb(reading.freeBytes ?? 0), floorGB: gb(reading.floorBytes), backgroundDeferred: true, report: DISK_REPORT_COMMAND },
      });
    } catch { /* observation never breaks the monitor */ }
  }
}

/** One sample: read free space, keep the reading, and warn (rate-limited) while the floor is breached. Never throws. */
export function sampleDiskFloor(deps: DiskFloorDeps = {}): DiskFloorReading {
  const now = deps.now?.() ?? Date.now();
  const env = deps.env ?? process.env;
  const disk = readSystemDiskFree({ platform: deps.platform, env, statfs: deps.statfs });
  const reading = evaluateDiskFloor({
    freeBytes: disk?.freeBytes ?? null,
    totalBytes: disk?.totalBytes ?? null,
    path: disk?.path ?? null,
    floorBytes: resolveDiskFloorBytes(env),
    totalMemBytes: deps.totalMemBytes ?? totalmem(),
    now,
  });
  _reading = reading;
  if (reading.low && (_lastWarnAt === null || now - _lastWarnAt >= DISK_FLOOR_WARNING_INTERVAL_MS)) {
    _lastWarnAt = now;
    try { (deps.notify ?? notifyOperator)(diskFloorWarningLine(reading), reading); } catch { /* a warning never breaks the monitor */ }
  }
  return reading;
}

/** The last reading, or null before the first sample. */
export function currentDiskFloor(): DiskFloorReading | null {
  return _reading;
}

/**
 * The reading that defers background heavy work right now, or null. Only a fresh, breached reading defers;
 * a stale one (the monitor stopped) is unknown. Live / voice paths never call this.
 */
export function diskFloorDeferral(now: number = Date.now()): DiskFloorReading | null {
  if (!_reading?.low) return null;
  return now - _reading.checkedAt <= DISK_FLOOR_STALE_MS ? _reading : null;
}

/** Test-only reset. Never used by the runtime. */
export function __resetDiskFloor(): void {
  _reading = null;
  _lastWarnAt = null;
}

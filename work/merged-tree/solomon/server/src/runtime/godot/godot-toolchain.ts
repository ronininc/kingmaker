/**
 * Solomon Twin Renderer — Godot toolchain discovery ("doctor").
 *
 * Never claims Godot is AVAILABLE from configuration alone. It resolves the
 * executable, INVOKES a safe version command, parses the actual reported
 * version, checks it against the machine-readable pin, and reports a truthful
 * status. Capture support is not asserted here — it is proven only by an actual
 * render (Godot --headless cannot capture images; real capture needs a GPU).
 */

import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { resolveGodot } from '../godot-resolver.js';

const HERE = dirname(fileURLToPath(import.meta.url));

export type GodotToolchainStatus =
  | 'AVAILABLE'
  | 'DEGRADED'
  | 'CONFIG_HOLD'
  | 'UNAVAILABLE'
  | 'VERSION_MISMATCH'
  | 'FAILED_VALIDATION';

export interface GodotToolchainPin {
  engine: string;
  pinnedVersion: string;
  acceptedMajor: number;
  minMinor: number;
  executableEnvOverride: string;
  /** Informational only: the executable is resolved by the shared resolver (godot-resolver.ts), not this list. */
  defaultCandidates: string[];
  project: string;
  contractSchemaVersion: string;
}

export interface GodotToolchainReport {
  status: GodotToolchainStatus;
  binary: string | null;
  reportedVersion: string | null;
  parsed: { major: number; minor: number } | null;
  pinnedVersion: string;
  acceptedMajor: number;
  minMinor: number;
  compatible: boolean;
  reason: string;
  captureModeNote: string;
  projectPath: string | null;
  contractSchemaVersion: string;
  probedAt: string;
}

function firstExisting(paths: Array<string | null | undefined>): string | null {
  for (const p of paths) {
    const v = String(p ?? '').trim();
    if (v && existsSync(v)) return v;
  }
  return null;
}

/** Locate contracts/godot-twin-renderer/toolchain.json across src/dist/cwd layouts. */
export function resolveToolchainPinPath(): string | null {
  const rel = 'contracts/godot-twin-renderer/toolchain.json';
  let dir = HERE;
  for (let depth = 0; depth < 10; depth += 1) {
    const candidate = join(dir, rel);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return firstExisting([join(process.cwd(), rel), join(process.cwd(), '..', rel)]);
}

const FALLBACK_PIN: GodotToolchainPin = {
  engine: 'Godot',
  pinnedVersion: '4.7.stable',
  acceptedMajor: 4,
  minMinor: 3,
  executableEnvOverride: 'SOLOMON_GODOT_BIN',
  defaultCandidates: ['/Applications/Godot.app/Contents/MacOS/Godot', 'godot', 'godot4', '/usr/local/bin/godot', '/opt/homebrew/bin/godot'],
  project: 'godot/solomon-twin-renderer',
  contractSchemaVersion: '1.0.0',
};

export function loadToolchainPin(): GodotToolchainPin {
  const path = resolveToolchainPinPath();
  if (!path) return FALLBACK_PIN;
  try {
    return { ...FALLBACK_PIN, ...JSON.parse(readFileSync(path, 'utf8')) };
  } catch {
    return FALLBACK_PIN;
  }
}

/**
 * Resolve the Godot executable through THE shared Godot resolver (godot-resolver.ts `resolveGodot`, also used by
 * the render/export lanes, the build loop, the worker and the engine inventory): the SOLOMON_GODOT_BIN override,
 * then the install locations, then `godot` / `godot4` on PATH. This module no longer keeps its own candidate list;
 * `pin.defaultCandidates` is informational. The version probe below stays here — it runs on the path the shared
 * resolver returns. A pin that names a different override variable is honoured by mapping it onto the shared one.
 */
export function resolveGodotBinary(pin: GodotToolchainPin = loadToolchainPin()): string | null {
  const overrideName = String(pin.executableEnvOverride ?? '').trim();
  if (overrideName && overrideName !== 'SOLOMON_GODOT_BIN' && String(process.env[overrideName] ?? '').trim()) {
    return resolveGodot({ ...process.env, SOLOMON_GODOT_BIN: process.env[overrideName] });
  }
  return resolveGodot(process.env);
}

export function parseGodotVersion(raw: string): { major: number; minor: number } | null {
  const m = String(raw ?? '').trim().match(/(\d+)\.(\d+)/);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]) };
}

/** Locate the Godot renderer project directory. */
export function resolveRendererProjectPath(pin: GodotToolchainPin = loadToolchainPin()): string | null {
  let dir = HERE;
  for (let depth = 0; depth < 10; depth += 1) {
    const candidate = join(dir, pin.project, 'project.godot');
    if (existsSync(candidate)) return join(dir, pin.project);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const cwdCandidate = join(process.cwd(), pin.project);
  return existsSync(join(cwdCandidate, 'project.godot')) ? cwdCandidate : null;
}

export function getGodotToolchainReport(): GodotToolchainReport {
  const pin = loadToolchainPin();
  const projectPath = resolveRendererProjectPath(pin);
  const base = {
    binary: null as string | null,
    reportedVersion: null as string | null,
    parsed: null as { major: number; minor: number } | null,
    pinnedVersion: pin.pinnedVersion,
    acceptedMajor: pin.acceptedMajor,
    minMinor: pin.minMinor,
    compatible: false,
    captureModeNote: 'Godot --headless cannot capture images; real capture requires a GPU/windowing session. Capture is proven by an actual render, not by this report.',
    projectPath,
    contractSchemaVersion: pin.contractSchemaVersion,
    probedAt: new Date().toISOString(),
  };

  const binary = resolveGodotBinary(pin);
  if (!binary) {
    return { ...base, status: 'UNAVAILABLE', reason: `No Godot executable resolved. Set ${pin.executableEnvOverride} or install Godot ${pin.pinnedVersion}.` };
  }

  const versionCall = spawnSync(binary, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (versionCall.status !== 0 && !versionCall.stdout) {
    return { ...base, binary, status: 'FAILED_VALIDATION', reason: `Godot executable did not return a version: ${String(versionCall.stderr ?? '').trim() || `exit ${versionCall.status}`}` };
  }
  const reportedVersion = String(versionCall.stdout ?? '').trim().split(/\r?\n/).find(Boolean) ?? null;
  const parsed = reportedVersion ? parseGodotVersion(reportedVersion) : null;
  if (!parsed) {
    return { ...base, binary, reportedVersion, status: 'FAILED_VALIDATION', reason: `Could not parse Godot version from: ${String(reportedVersion)}` };
  }

  if (parsed.major !== pin.acceptedMajor) {
    return { ...base, binary, reportedVersion, parsed, status: 'VERSION_MISMATCH', reason: `Godot major ${parsed.major} != accepted ${pin.acceptedMajor}` };
  }
  if (parsed.minor < pin.minMinor) {
    return { ...base, binary, reportedVersion, parsed, status: 'VERSION_MISMATCH', reason: `Godot ${parsed.major}.${parsed.minor} below minimum ${pin.acceptedMajor}.${pin.minMinor}` };
  }
  if (!projectPath) {
    return { ...base, binary, reportedVersion, parsed, compatible: true, status: 'CONFIG_HOLD', reason: 'Godot is compatible but the Twin Renderer project was not found on disk.' };
  }

  return {
    ...base,
    binary,
    reportedVersion,
    parsed,
    compatible: true,
    status: 'AVAILABLE',
    reason: `Godot ${parsed.major}.${parsed.minor} resolved and compatible with pin ${pin.pinnedVersion}.`,
  };
}

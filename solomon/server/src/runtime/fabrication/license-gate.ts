// License gate — backs the `license_scope_verified` proof with the INSTALLED packages' own
// declarations instead of hardcoded strings.
//
// For each named dependency it locates node_modules/<name>/package.json (walking up from the
// supplied roots), reads `license` (SPDX expression) or the legacy `licenses` array, and checks
// it against a permissive allowlist. SPDX `OR` passes if ANY alternative is allowed; `AND`
// requires EVERY term. A package that cannot be found, or whose license is missing/unknown,
// FAILS the gate — it is never assumed permissive.
//
// TRANSITIVE: with `transitive` (the default) it then walks every installed package's
// `dependencies` (and `optionalDependencies` / `peerDependencies` when installed), resolving each
// one the way Node does — from the DEPENDENT's own directory up through parent node_modules — and
// applies the same check to the whole tree. A missing REQUIRED dependency is a blocker; an absent
// optional/peer dependency is reported but not shipped, so it does not block. The report hash
// (reportSha256) covers the direct AND transitive verdicts; verifyLicenseScopeReport re-derives it.
//
// HONEST SCOPE: this reads what each package DECLARES in its manifest. It does not audit bundled
// third-party code inside a package, vendored sources, or the LICENSE file text, and it does not
// cover native binaries (OpenSCAD/Blender) or the Python venv — those are separate toolchains.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalSha256 } from './seeded-rng.js';

export const PERMISSIVE_LICENSE_ALLOWLIST: readonly string[] = [
  'MIT',
  'MIT-0',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Zlib',
  '0BSD',
  'BlueOak-1.0.0',
  'Unlicense',
  'CC0-1.0',
  'Python-2.0',
];

export type LicenseDependencyStatus = 'ALLOWED' | 'DENIED' | 'UNKNOWN' | 'NOT_FOUND';

export interface LicenseDependencyReport {
  name: string;
  version: string | null;
  declared: string | null;
  status: LicenseDependencyStatus;
  packageJsonPath: string | null;
}

export interface TransitiveLicenseReport extends LicenseDependencyReport {
  /** The dependency chain that pulled this package in, from a direct dependency down (inclusive). */
  via: string[];
  kind: 'dependency' | 'optional' | 'peer';
  /** An absent optional/peer dependency is not shipped, so it does not block. */
  blocking: boolean;
}

export interface LicenseScopeReport {
  license_scope_verified: boolean;
  allowlist: readonly string[];
  /** The DIRECT dependencies named by the caller. */
  dependencies: LicenseDependencyReport[];
  /** Every package reachable from them (excluding the direct ones), de-duplicated by install location. */
  transitive: TransitiveLicenseReport[];
  /** True when the full dependency tree was walked (not just the named packages). */
  transitiveAudited: boolean;
  /** True when the walk stopped at maxPackages before finishing (then the scope is NOT verified). */
  truncated: boolean;
  blockers: string[];
  reportSha256: string;
  disclosure: string;
}

const ALLOWED = new Set(PERMISSIVE_LICENSE_ALLOWLIST.map((entry) => entry.toLowerCase()));

/** Evaluate an SPDX expression (OR / AND / parentheses / WITH exceptions) against the allowlist. */
export function spdxExpressionAllowed(expression: string): boolean | null {
  const tokens = expression.replace(/[()]/g, (paren) => ` ${paren} `).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  let index = 0;
  const parsePrimary = (): boolean | null => {
    const token = tokens[index++];
    if (token === undefined) return null;
    if (token === '(') {
      const inner = parseOr();
      if (tokens[index++] !== ')') return null;
      return inner;
    }
    let id = token.replace(/\+$/, '');
    if (tokens[index]?.toUpperCase() === 'WITH') { index += 2; } // exceptions only relax terms
    id = id.toLowerCase();
    if (id === 'unlicensed' || id.startsWith('see license in')) return false;
    return ALLOWED.has(id);
  };
  const parseAnd = (): boolean | null => {
    let value = parsePrimary();
    while (tokens[index]?.toUpperCase() === 'AND') { index += 1; const rhs = parsePrimary(); value = value === null || rhs === null ? null : value && rhs; }
    return value;
  };
  const parseOr = (): boolean | null => {
    let value = parseAnd();
    while (tokens[index]?.toUpperCase() === 'OR') { index += 1; const rhs = parseAnd(); value = value === null || rhs === null ? null : value || rhs; }
    return value;
  };
  const result = parseOr();
  return index === tokens.length ? result : null;
}

function declaredLicense(manifest: Record<string, unknown>): string | null {
  if (typeof manifest.license === 'string' && manifest.license.trim()) return manifest.license.trim();
  if (manifest.license && typeof manifest.license === 'object' && typeof (manifest.license as { type?: unknown }).type === 'string') {
    return String((manifest.license as { type: string }).type).trim();
  }
  if (Array.isArray(manifest.licenses)) {
    const types = manifest.licenses
      .map((entry) => (typeof entry === 'string' ? entry : typeof (entry as { type?: unknown })?.type === 'string' ? (entry as { type: string }).type : ''))
      .filter(Boolean);
    return types.length ? (types.length === 1 ? types[0] : `(${types.join(' OR ')})`) : null;
  }
  return null;
}

function defaultRoots(): string[] {
  const roots: string[] = [process.cwd()];
  try { roots.push(path.dirname(fileURLToPath(import.meta.url))); } catch { /* non-file module URL */ }
  return roots;
}

function findPackageJson(name: string, roots: string[]): string | null {
  if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name)) return null;
  for (const root of roots) {
    let dir = path.resolve(root);
    for (let depth = 0; depth < 32; depth += 1) {
      const candidate = path.join(dir, 'node_modules', ...name.split('/'), 'package.json');
      if (existsSync(candidate)) return candidate;
      const serverCandidate = path.join(dir, 'server', 'node_modules', ...name.split('/'), 'package.json');
      if (existsSync(serverCandidate)) return serverCandidate;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

/** Node-style resolution of `name` as required FROM a package directory: its node_modules, then each parent's. */
function resolveFromPackageDir(name: string, fromDir: string): string | null {
  if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name)) return null;
  let dir = path.resolve(fromDir);
  for (let depth = 0; depth < 64; depth += 1) {
    const candidate = path.join(dir, 'node_modules', ...name.split('/'), 'package.json');
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function readManifest(packageJsonPath: string): Record<string, unknown> | null {
  try { return JSON.parse(readFileSync(packageJsonPath, 'utf8')) as Record<string, unknown>; } catch { return null; }
}

function judge(name: string, packageJsonPath: string | null): LicenseDependencyReport {
  if (!packageJsonPath) return { name, version: null, declared: null, status: 'NOT_FOUND', packageJsonPath: null };
  const manifest = readManifest(packageJsonPath);
  if (!manifest) return { name, version: null, declared: null, status: 'UNKNOWN', packageJsonPath };
  const declared = declaredLicense(manifest);
  const allowed = declared ? spdxExpressionAllowed(declared) : null;
  return {
    name,
    version: typeof manifest.version === 'string' ? manifest.version : null,
    declared,
    status: allowed === null ? 'UNKNOWN' : allowed ? 'ALLOWED' : 'DENIED',
    packageJsonPath,
  };
}

function dependencyNames(manifest: Record<string, unknown>, field: string): string[] {
  const value = manifest[field];
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value as Record<string, unknown>).sort() : [];
}

export const DEFAULT_MAX_LICENSE_PACKAGES = 5000;

function reportBody(report: Omit<LicenseScopeReport, 'reportSha256' | 'disclosure'>) {
  const strip = <T extends { packageJsonPath: string | null }>(entry: T) => { const { packageJsonPath: _omit, ...rest } = entry; return rest; };
  return {
    license_scope_verified: report.license_scope_verified,
    allowlist: report.allowlist,
    dependencies: report.dependencies.map(strip),
    transitive: report.transitive.map(strip),
    transitiveAudited: report.transitiveAudited,
    truncated: report.truncated,
    blockers: report.blockers,
  };
}

export function evaluateLicenseScope(
  dependencies: string[],
  options: { searchRoots?: string[]; transitive?: boolean; maxPackages?: number } = {},
): LicenseScopeReport {
  const roots = options.searchRoots?.length ? options.searchRoots : defaultRoots();
  const transitiveWalk = options.transitive !== false;
  const maxPackages = Math.max(1, Math.floor(options.maxPackages ?? DEFAULT_MAX_LICENSE_PACKAGES));
  const direct: LicenseDependencyReport[] = [...new Set(dependencies.map(String))].sort().map((name) => judge(name, findPackageJson(name, roots)));
  const transitive: TransitiveLicenseReport[] = [];
  let truncated = false;
  if (transitiveWalk) {
    const seen = new Set<string>(direct.map((entry) => entry.packageJsonPath).filter((p): p is string => !!p));
    // Breadth-first so the recorded `via` is a shortest chain.
    const queue: Array<{ packageJsonPath: string; via: string[] }> = direct
      .filter((entry) => entry.packageJsonPath)
      .map((entry) => ({ packageJsonPath: entry.packageJsonPath as string, via: [entry.name] }));
    while (queue.length > 0) {
      const { packageJsonPath, via } = queue.shift()!;
      const manifest = readManifest(packageJsonPath);
      if (!manifest) continue;
      const fromDir = path.dirname(packageJsonPath);
      const edges: Array<{ name: string; kind: TransitiveLicenseReport['kind'] }> = [
        ...dependencyNames(manifest, 'dependencies').map((name) => ({ name, kind: 'dependency' as const })),
        ...dependencyNames(manifest, 'optionalDependencies').map((name) => ({ name, kind: 'optional' as const })),
        ...dependencyNames(manifest, 'peerDependencies').map((name) => ({ name, kind: 'peer' as const })),
      ];
      for (const { name, kind } of edges) {
        const resolved = resolveFromPackageDir(name, fromDir);
        if (resolved && seen.has(resolved)) continue;
        if (!resolved) {
          // Record each missing edge once per (dependent, name).
          const key = `missing:${via.join('>')}>${name}`;
          if (seen.has(key)) continue;
          seen.add(key);
        } else {
          seen.add(resolved);
        }
        if (transitive.length >= maxPackages) { truncated = true; break; }
        const verdict = judge(name, resolved);
        const blocking = !(verdict.status === 'NOT_FOUND' && kind !== 'dependency');
        transitive.push({ ...verdict, via: [...via, name], kind, blocking });
        if (resolved) queue.push({ packageJsonPath: resolved, via: [...via, name] });
      }
      if (truncated) break;
    }
  }
  const blockers = [
    ...direct.filter((entry) => entry.status !== 'ALLOWED').map((entry) => `LICENSE_${entry.status}:${entry.name}${entry.declared ? `(${entry.declared})` : ''}`),
    ...transitive.filter((entry) => entry.blocking && entry.status !== 'ALLOWED')
      .map((entry) => `LICENSE_${entry.status}:${entry.via.join('>')}${entry.declared ? `(${entry.declared})` : ''}`),
    ...(truncated ? [`LICENSE_WALK_TRUNCATED_AT_${maxPackages}_PACKAGES`] : []),
  ];
  const partial = {
    license_scope_verified: blockers.length === 0 && transitiveWalk,
    allowlist: PERMISSIVE_LICENSE_ALLOWLIST,
    dependencies: direct,
    transitive,
    transitiveAudited: transitiveWalk && !truncated,
    truncated,
    blockers: transitiveWalk ? blockers : [...blockers, 'LICENSE_TRANSITIVE_NOT_AUDITED'],
  };
  return {
    ...partial,
    reportSha256: canonicalSha256(reportBody(partial)),
    disclosure: transitiveWalk
      ? 'Declared-manifest license check of the named packages AND their installed dependency tree against a permissive allowlist. Bundled/vendored code and LICENSE file text are not audited; native binaries and the Python venv are separate toolchains.'
      : 'Declared-manifest license check of the named packages only (transitive walk disabled) — NOT sufficient for license_scope_verified.',
  };
}

/** npm packages the fabrication toolchain loads at runtime (manifold-3d is the in-process CSG engine). */
export const FABRICATION_TOOLCHAIN_PACKAGES: readonly string[] = ['manifold-3d'];

/** The license report the real-machine interlock requires: the fabrication toolchain + its full tree. */
export function evaluateFabricationToolchainLicenseScope(options: { searchRoots?: string[] } = {}): LicenseScopeReport {
  return evaluateLicenseScope([...FABRICATION_TOOLCHAIN_PACKAGES], { ...options, transitive: true });
}

export interface LicenseScopeVerification {
  valid: boolean;
  verified: boolean;
  reason: 'OK' | 'LICENSE_REPORT_MALFORMED' | 'LICENSE_REPORT_HASH_MISMATCH' | 'LICENSE_TRANSITIVE_NOT_AUDITED' | 'LICENSE_SCOPE_UNVERIFIED';
}

/** Re-derive the report hash (tamper evidence) and require a verified, fully transitive audit. */
export function verifyLicenseScopeReport(report: unknown): LicenseScopeVerification {
  const candidate = report as Partial<LicenseScopeReport> | null;
  if (!candidate || typeof candidate !== 'object' || typeof candidate.reportSha256 !== 'string' || typeof candidate.license_scope_verified !== 'boolean'
    || !Array.isArray(candidate.dependencies) || !Array.isArray(candidate.transitive) || !Array.isArray(candidate.blockers) || !Array.isArray(candidate.allowlist)) {
    return { valid: false, verified: false, reason: 'LICENSE_REPORT_MALFORMED' };
  }
  let derived: string;
  try { derived = canonicalSha256(reportBody(candidate as LicenseScopeReport)); } catch { return { valid: false, verified: false, reason: 'LICENSE_REPORT_MALFORMED' }; }
  if (derived !== candidate.reportSha256) return { valid: false, verified: false, reason: 'LICENSE_REPORT_HASH_MISMATCH' };
  if (candidate.transitiveAudited !== true || candidate.truncated === true) return { valid: true, verified: false, reason: 'LICENSE_TRANSITIVE_NOT_AUDITED' };
  const verified = candidate.license_scope_verified === true && candidate.blockers.length === 0
    && candidate.dependencies.every((entry) => entry.status === 'ALLOWED')
    && candidate.transitive.every((entry) => !entry.blocking || entry.status === 'ALLOWED');
  return { valid: true, verified, reason: verified ? 'OK' : 'LICENSE_SCOPE_UNVERIFIED' };
}

import { spawn } from 'node:child_process';
import {
  isAuthorizationValidFor, normalizeScanHost, type SecurityScanAuthorization,
} from './security-scan-authorization.js';
import { logger } from '../utils/logging.js';

// ── SECURITY-SCAN RUNNER — Nuclei, detection only, authorization required ────────
//
// Runs Nuclei against a target and returns what it found. Two hard properties, each the reason
// a line here exists:
//
//   IT CANNOT RUN WITHOUT AUTHORIZATION. runSecurityScan takes a SecurityScanAuthorization the
//   caller cannot forge (branded symbol, minted only by security-scan-authorization) and
//   re-verifies it covers this exact host before spawning anything. No authorization → refusal,
//   before any packet leaves the machine. This is the CFAA firewall in code.
//
//   IT DETECTS, IT DOES NOT EXPLOIT. Intrusive, DoS and fuzzing templates are excluded, a
//   conservative rate limit and per-request timeout are set, out-of-band interaction is off, and
//   there is a hard wall-clock ceiling. The deliverable is "here is what you have exposed", not
//   an attack. A finding is evidence for a pitch, never a breach.

export type ScanSeverity = 'info' | 'low' | 'medium' | 'high' | 'critical';

export interface ScanFinding {
  templateId: string;
  name: string;
  severity: ScanSeverity;
  /** Where the issue was observed. */
  matchedAt: string;
  host: string;
  description?: string;
  reference?: string[];
}

export type ScanStatus = 'COMPLETED' | 'UNAUTHORIZED' | 'TOOL_MISSING' | 'TIMED_OUT' | 'FAILED';

export interface ScanResult {
  status: ScanStatus;
  host: string;
  basis: SecurityScanAuthorization['basis'] | null;
  findings: ScanFinding[];
  /** Highest severity present, for the pitch and the summary line. */
  topSeverity: ScanSeverity | null;
  counts: Record<ScanSeverity, number>;
  durationMs: number;
  reason: string;
}

export interface ScanOptions {
  /** Lowest severity to report. Default 'low' — 'info' is noise for a pitch. */
  minSeverity?: ScanSeverity;
  timeoutMs?: number;
  rateLimit?: number;
  /** Injected in tests so the contract is provable without spawning nuclei or touching a host. */
  runner?: (args: string[], timeoutMs: number) => Promise<{ code: number; stdout: string; stderr: string }>;
}

export const DEFAULT_SCAN_TIMEOUT_MS = 180_000; // 3 min ceiling; a scan is not a live turn.
export const DEFAULT_RATE_LIMIT = 50;
const SEVERITY_ORDER: ScanSeverity[] = ['info', 'low', 'medium', 'high', 'critical'];
const MAX_STDOUT_BYTES = 16 * 1024 * 1024;

const zeroCounts = (): Record<ScanSeverity, number> =>
  ({ info: 0, low: 0, medium: 0, high: 0, critical: 0 });

/** Parse Nuclei's `-jsonl` output into normalised findings, tolerant of progress/non-JSON lines. */
export function parseNucleiJsonl(stdout: string): ScanFinding[] {
  const findings: ScanFinding[] = [];
  for (const line of String(stdout ?? '').split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const row = JSON.parse(t) as Record<string, any>;
      const info = (row.info ?? {}) as Record<string, any>;
      const severity = String(info.severity ?? 'info').toLowerCase() as ScanSeverity;
      findings.push({
        templateId: String(row['template-id'] ?? row.templateID ?? 'unknown'),
        name: String(info.name ?? row['template-id'] ?? 'finding'),
        severity: SEVERITY_ORDER.includes(severity) ? severity : 'info',
        matchedAt: String(row['matched-at'] ?? row.matched ?? row.host ?? ''),
        host: String(row.host ?? ''),
        description: typeof info.description === 'string' ? info.description.slice(0, 600) : undefined,
        reference: Array.isArray(info.reference) ? info.reference.slice(0, 5).map(String) : undefined,
      });
    } catch { /* a progress line is not a finding */ }
  }
  return findings;
}

const spawnNuclei = (args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> =>
  new Promise((resolve) => {
    let stdout = ''; let stderr = ''; let settled = false;
    const done = (code: number) => { if (!settled) { settled = true; resolve({ code, stdout, stderr }); } };
    let child: ReturnType<typeof spawn>;
    try { child = spawn('nuclei', args, { stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) { resolve({ code: -1, stdout: '', stderr: (error as Error)?.message ?? 'spawn failed' }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } done(-2); }, timeoutMs);
    child.stdout?.on('data', (c) => { if (stdout.length < MAX_STDOUT_BYTES) stdout += String(c); else { try { child.kill('SIGKILL'); } catch { /* gone */ } } });
    child.stderr?.on('data', (c) => { if (stderr.length < 40_000) stderr += String(c); });
    child.on('error', (e) => { clearTimeout(timer); stderr += String(e?.message ?? e); done(-1); });
    child.on('close', (code) => { clearTimeout(timer); done(typeof code === 'number' ? code : -1); });
  });

/** The bounded, detection-only Nuclei argument set for a target. Exposed so a test can assert
 *  the intrusive/DoS exclusions and the rate/timeout bounds are actually present. */
export function buildNucleiArgs(host: string, opts: { minSeverity: ScanSeverity; rateLimit: number; perRequestTimeoutS: number }): string[] {
  const severities = SEVERITY_ORDER.slice(SEVERITY_ORDER.indexOf(opts.minSeverity)).join(',');
  return [
    '-target', host,
    '-jsonl',
    '-severity', severities,
    // DETECTION, NOT EXPLOITATION. These tags are the difference between an assessment and an
    // attack — excluding them keeps the scan to "what is exposed", never "break in".
    '-exclude-tags', 'dos,intrusive,fuzz,fuzzing,brute-force',
    '-rate-limit', String(opts.rateLimit),
    '-timeout', String(opts.perRequestTimeoutS),
    '-retries', '1',
    '-no-interactsh',          // no out-of-band callbacks — keeps the footprint conservative
    '-disable-update-check',
    '-silent',
  ];
}

/**
 * Scan a target that has ALREADY been authorized. The authorization is re-verified here; a caller
 * that reaches this function without a valid one for this exact host gets a refusal, not a scan.
 */
export async function runSecurityScan(
  input: { target: string; authorization: SecurityScanAuthorization | null | undefined },
  opts: ScanOptions = {},
): Promise<ScanResult> {
  const host = normalizeScanHost(input.target) ?? String(input.target ?? '');
  const empty: ScanResult = {
    status: 'UNAUTHORIZED', host, basis: null, findings: [], topSeverity: null,
    counts: zeroCounts(), durationMs: 0, reason: '',
  };

  // THE GATE. Re-verify, do not trust that a caller checked. An authorization that is missing,
  // forged, expired, or for a different host is no authorization at all.
  if (!isAuthorizationValidFor(input.authorization, host)) {
    return { ...empty, reason: `Refused: no valid authorization covers ${host}. A scan needs owned infrastructure or a live written attestation for this exact host.` };
  }

  const minSeverity = opts.minSeverity ?? 'low';
  const timeoutMs = Math.max(5_000, opts.timeoutMs ?? DEFAULT_SCAN_TIMEOUT_MS);
  const rateLimit = Math.max(1, Math.min(opts.rateLimit ?? DEFAULT_RATE_LIMIT, 500));
  const run = opts.runner ?? spawnNuclei;
  const args = buildNucleiArgs(host, { minSeverity, rateLimit, perRequestTimeoutS: 10 });

  const startedAt = Date.now();
  logger.info('security-scan', 'scan started', { host, basis: input.authorization!.basis, minSeverity });
  const { code, stdout, stderr } = await run(args, timeoutMs);
  const durationMs = Date.now() - startedAt;

  if (code === -1 && /ENOENT|not found|spawn/i.test(stderr)) {
    return { ...empty, status: 'TOOL_MISSING', basis: input.authorization!.basis, durationMs, reason: `Nuclei is not installed on this host: ${stderr.slice(0, 160)}` };
  }
  if (code === -2) {
    // A timeout still returns whatever was found before the wall — a partial scan is not a failure.
    const partial = rankFindings(parseNucleiJsonl(stdout), minSeverity);
    return { ...finalize(partial, host, input.authorization!.basis, durationMs), status: 'TIMED_OUT', reason: `Scan hit its ${(timeoutMs / 1000).toFixed(0)}s ceiling; returning ${partial.length} finding(s) gathered so far.` };
  }

  const findings = rankFindings(parseNucleiJsonl(stdout), minSeverity);
  const result = finalize(findings, host, input.authorization!.basis, durationMs);
  if (code !== 0 && !findings.length) {
    return { ...result, status: 'FAILED', reason: `Nuclei exited ${code} with no findings: ${stderr.slice(0, 160) || 'no detail'}` };
  }
  return {
    ...result, status: 'COMPLETED',
    reason: findings.length
      ? `${findings.length} finding(s) on ${host}; highest severity ${result.topSeverity}.`
      : `No issues found on ${host} at severity ${minSeverity} or above.`,
  };
}

function rankFindings(findings: ScanFinding[], minSeverity: ScanSeverity): ScanFinding[] {
  const floor = SEVERITY_ORDER.indexOf(minSeverity);
  return findings
    .filter((f) => SEVERITY_ORDER.indexOf(f.severity) >= floor)
    .sort((a, b) => SEVERITY_ORDER.indexOf(b.severity) - SEVERITY_ORDER.indexOf(a.severity));
}

function finalize(findings: ScanFinding[], host: string, basis: SecurityScanAuthorization['basis'], durationMs: number): ScanResult {
  const counts = zeroCounts();
  for (const f of findings) counts[f.severity]++;
  const topSeverity = findings.length
    ? findings.reduce((top, f) => (SEVERITY_ORDER.indexOf(f.severity) > SEVERITY_ORDER.indexOf(top) ? f.severity : top), 'info' as ScanSeverity)
    : null;
  return { status: 'COMPLETED', host, basis, findings, topSeverity, counts, durationMs, reason: '' };
}

// NUCLEI, BOUNDED TO DETECTION — NEVER EXPLOITATION.
//
// The runner turns an authorized target into "here is what you have exposed". These checks pin
// the boundary that keeps that a security ASSESSMENT and not an attack: intrusive/DoS/fuzzing
// templates excluded, bounded rate and timeout, no out-of-band callbacks, and every failure mode
// degrading to a named status rather than a silent nothing.

import {
  runSecurityScan, parseNucleiJsonl, buildNucleiArgs, DEFAULT_SCAN_TIMEOUT_MS,
} from '../../server/src/runtime/security-scan-runner.js';
import { authorizeOwnedHost, __resetOwnedHostsCache } from '../../server/src/runtime/security-scan-authorization.js';

let pass = 0; let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++; console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`); if (ok) pass++;
}

const OWNED_ENV = { SOLOMON_OWNED_INFRA: 'ronininc.org' } as any;
const auth = () => { __resetOwnedHostsCache(); return authorizeOwnedHost('ronininc.org', OWNED_ENV)!; };

// A representative slice of real Nuclei -jsonl output.
const JSONL = [
  '[INF] a progress line that is not json',
  JSON.stringify({ 'template-id': 'tech-detect', info: { name: 'Technology Detection', severity: 'info' }, host: 'ronininc.org', 'matched-at': 'https://ronininc.org' }),
  JSON.stringify({ 'template-id': 'tls-version', info: { name: 'Deprecated TLS', severity: 'medium', description: 'TLS 1.0 supported' }, host: 'ronininc.org', 'matched-at': 'ronininc.org:443' }),
  JSON.stringify({ 'template-id': 'exposed-panel', info: { name: 'Exposed Admin Panel', severity: 'high', reference: ['https://ref'] }, host: 'ronininc.org', 'matched-at': 'https://ronininc.org/admin' }),
  '{ truncated',
].join('\n');

async function main(): Promise<void> {
  console.log('\n=== SECURITY SCAN RUNNER ===\n');

  // ── DETECTION, NOT EXPLOITATION — the load-bearing flags ────────────────────
  const args = buildNucleiArgs('ronininc.org', { minSeverity: 'low', rateLimit: 50, perRequestTimeoutS: 10 });
  const joined = args.join(' ');
  check('SSR-01', args.includes('-exclude-tags') && /dos.*intrusive.*fuzz|intrusive/.test(args[args.indexOf('-exclude-tags') + 1]),
    `intrusive, DoS and fuzzing templates are excluded (${args[args.indexOf('-exclude-tags') + 1]})`);
  check('SSR-02', args.includes('-rate-limit') && args.includes('-timeout') && args.includes('-retries'),
    'the scan is rate-limited and time-bounded');
  check('SSR-03', args.includes('-no-interactsh'),
    'out-of-band interaction is off — the footprint stays conservative');
  check('SSR-04', /-severity low,medium,high,critical/.test(joined) && !/\binfo\b/.test(args[args.indexOf('-severity') + 1]),
    'info-severity noise is excluded from a low-and-above scan');

  // ── Parsing real -jsonl ─────────────────────────────────────────────────────
  const findings = parseNucleiJsonl(JSONL);
  check('SSR-05', findings.length === 3, `three findings parsed; progress and truncated lines ignored (${findings.length})`);
  check('SSR-06', findings.find((f) => f.templateId === 'exposed-panel')?.severity === 'high',
    'severity, template id and match location survive');

  // ── Refusal is proven in the authorization suite; here, the runner RUNS ─────
  const clean = await runSecurityScan(
    { target: 'ronininc.org', authorization: auth() },
    { runner: (async () => ({ code: 0, stdout: '', stderr: '' })) as any },
  );
  check('SSR-07', clean.status === 'COMPLETED' && clean.findings.length === 0 && /No issues found/i.test(clean.reason),
    'a clean scan completes with an honest "nothing found"');

  const found = await runSecurityScan(
    { target: 'ronininc.org', authorization: auth() },
    { runner: (async () => ({ code: 0, stdout: JSONL, stderr: '' })) as any },
  );
  check('SSR-08', found.status === 'COMPLETED' && found.findings.length === 2 && found.topSeverity === 'high'
    && !found.findings.some((f) => f.severity === 'info'),
    `findings are returned and ranked; the info-level noise is dropped at the default low floor (${found.findings.length}, top ${found.topSeverity})`);
  check('SSR-09', found.findings[0].severity === 'high' && found.counts.high === 1 && found.counts.medium === 1,
    'findings are severity-ordered and counted for the summary');

  // ── Every failure mode is a named status, never a silent empty success ──────
  const missing = await runSecurityScan(
    { target: 'ronininc.org', authorization: auth() },
    { runner: (async () => ({ code: -1, stdout: '', stderr: 'spawn nuclei ENOENT' })) as any },
  );
  check('SSR-10', missing.status === 'TOOL_MISSING' && /not installed/i.test(missing.reason),
    'a missing nuclei binary is reported as TOOL_MISSING, not a clean scan');

  const timedOut = await runSecurityScan(
    { target: 'ronininc.org', authorization: auth() },
    { runner: (async () => ({ code: -2, stdout: JSONL, stderr: '' })) as any },
  );
  check('SSR-11', timedOut.status === 'TIMED_OUT' && timedOut.findings.length === 2,
    'a timeout still returns the partial findings gathered before the wall');

  const failed = await runSecurityScan(
    { target: 'ronininc.org', authorization: auth() },
    { runner: (async () => ({ code: 2, stdout: '', stderr: 'template load error' })) as any },
  );
  check('SSR-12', failed.status === 'FAILED' && /exited 2/.test(failed.reason),
    'a nonzero exit with no findings is FAILED with the exit detail');

  check('SSR-13', DEFAULT_SCAN_TIMEOUT_MS >= 30_000 && DEFAULT_SCAN_TIMEOUT_MS <= 600_000,
    `the default scan ceiling is bounded (${DEFAULT_SCAN_TIMEOUT_MS / 1000}s)`);

  console.log(`\n=== SECURITY SCAN RUNNER: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });

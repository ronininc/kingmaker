// SECURITY FINDINGS BECOME A PITCH — BUT A LEAD NEVER BECOMES A SCAN.
//
// A scan already run on an authorized target is a warranted reason to reach out. These checks pin
// the transform AND its load-bearing invariant: this path is a pure function of a ScanResult that
// already exists, so discovery -> pitch is impossible and only attestation -> scan -> pitch is
// expressible.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// Resolve from THIS file, not cwd: run-all runs suites from server/, where a cwd-relative
// 'server/…' path became server/server/… and the suite could not find its own sources.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
import { securityPitchFromScan, securityPitchBadge, attachSecurityScan } from '../../server/src/runtime/security-pitch.js';
import type { ScanResult } from '../../server/src/runtime/security-scan-runner.js';

let pass = 0; let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++; console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`); if (ok) pass++;
}

const scan = (over: Partial<ScanResult>): ScanResult => ({
  status: 'COMPLETED', host: 'client-shop.com', basis: 'WRITTEN_ATTESTATION',
  findings: [], topSeverity: null, counts: { info: 0, low: 0, medium: 0, high: 0, critical: 0 },
  durationMs: 100, reason: '', ...over,
});

function main(): void {
  console.log('\n=== SECURITY PITCH ===\n');

  // ── A real finding is a real angle ──────────────────────────────────────────
  const withHigh = scan({
    findings: [
      { templateId: 'panel', name: 'Exposed Admin Panel', severity: 'high', matchedAt: 'https://client-shop.com/admin', host: 'client-shop.com' },
      { templateId: 'tls', name: 'Deprecated TLS', severity: 'medium', matchedAt: 'client-shop.com:443', host: 'client-shop.com' },
    ],
    topSeverity: 'high', counts: { info: 0, low: 0, medium: 1, high: 1, critical: 0 },
  });
  const angle = securityPitchFromScan(withHigh);
  check('SP-01', angle.hasAngle && angle.severity === 'high' && angle.urgency === 'high',
    `a high finding is an angle with matching urgency (${angle.urgency})`);
  check('SP-02', angle.hooks.length === 2 && angle.hooks[0].severity === 'high',
    'the specific findings ride along as hooks, most severe first');
  check('SP-03', /client-shop\.com/.test(angle.headline) && /now/i.test(angle.headline),
    `the headline names the host and conveys urgency (${angle.headline.slice(0, 60)})`);
  check('SP-04', angle.provenance === 'authorized-assessment',
    'every angle carries the provenance the outreach must state — it was an authorized assessment');
  check('SP-05', securityPitchBadge(withHigh) === 'SECURITY: 1 high, 1 medium (authorized scan)',
    `the badge summarises the counts (${securityPitchBadge(withHigh)})`);

  // ── A clean or non-actionable scan is NOT an angle ──────────────────────────
  check('SP-06', securityPitchFromScan(scan({})).hasAngle === false,
    'a clean scan is not a pitch — no invented urgency');
  const infoOnly = scan({
    findings: [{ templateId: 'tech', name: 'Tech Detection', severity: 'info', matchedAt: 'client-shop.com', host: 'client-shop.com' }],
    counts: { info: 1, low: 0, medium: 0, high: 0, critical: 0 },
  });
  check('SP-07', securityPitchFromScan(infoOnly).hasAngle === false && securityPitchBadge(infoOnly) === null,
    'an info-only scan is not an angle — "you run nginx" is not a security pitch');

  // ── A scan that did not complete is never an angle ──────────────────────────
  for (const status of ['UNAUTHORIZED', 'TOOL_MISSING', 'FAILED'] as ScanResult['status'][]) {
    check('SP-08', securityPitchFromScan(scan({ status })).hasAngle === false,
      `a ${status} scan produces no angle`);
  }
  check('SP-09', securityPitchFromScan(null).hasAngle === false && securityPitchFromScan(undefined).hasAngle === false,
    'no scan at all is no angle — the default is silence, not a guess');

  // ── A timeout WITH findings still pitches on what was found ──────────────────
  const partial = scan({
    status: 'TIMED_OUT',
    findings: [{ templateId: 'x', name: 'Critical RCE', severity: 'critical', matchedAt: 'client-shop.com/x', host: 'client-shop.com' }],
    counts: { info: 0, low: 0, medium: 0, high: 0, critical: 1 },
  });
  check('SP-10', securityPitchFromScan(partial).hasAngle && securityPitchFromScan(partial).urgency === 'urgent',
    'a partial scan that found a critical still yields an urgent angle');

  // ── THE INVARIANT, ENFORCED AT THE SOURCE LEVEL ─────────────────────────────
  // This module must not be able to cause a scan. The strongest proof is structural: it imports
  // neither the runner nor the authorization minter, so no discovery path can reach a scan
  // through it.
  const source = readFileSync(join(REPO_ROOT, 'server/src/runtime/security-pitch.ts'), 'utf8');
  check('SP-11', !/from '\.\/security-scan-runner\.js'|runSecurityScan|spawn/.test(source.replace(/import type[^;]+;/g, '')),
    'the pitch module imports no runner and can spawn nothing — a lead cannot become a scan through it');
  check('SP-12', !/authorizeOwnedHost|attestExternalTarget|resolveScanAuthorization/.test(source),
    'and it mints no authorization — it can only READ a result that authorization already produced');

  // ── attachSecurityScan: the ONLY writer, and only from a real scan ──────────
  const lead: { securityAngle: string | null } = { securityAngle: null };
  check('SP-13', attachSecurityScan(lead, withHigh) === true && lead.securityAngle === 'SECURITY: 1 high, 1 medium (authorized scan)',
    `an authorized scan attaches its angle to a lead (${lead.securityAngle})`);
  const cleanLead: { securityAngle: string | null } = { securityAngle: null };
  check('SP-14', attachSecurityScan(cleanLead, scan({})) === false && cleanLead.securityAngle === null,
    'a clean scan attaches nothing — a lead with no finding gets no security angle');
  const noScanLead: { securityAngle: string | null } = { securityAngle: null };
  check('SP-15', attachSecurityScan(noScanLead, null) === false && noScanLead.securityAngle === null,
    'no scan attaches nothing — discovery alone can never set a security angle');

  // The discovery/scoring/pipeline modules must not touch securityAngle — proven structurally.
  const discovery = readFileSync(join(REPO_ROOT, 'server/src/apps/leadengine/discovery.ts'), 'utf8');
  const scoring = readFileSync(join(REPO_ROOT, 'server/src/apps/leadengine/scoring.ts'), 'utf8');
  const pipeline = readFileSync(join(REPO_ROOT, 'server/src/apps/leadengine/pipeline.ts'), 'utf8');
  check('SP-16', !/securityAngle|runSecurityScan|attachSecurityScan/.test(discovery + scoring + pipeline),
    'discovery, scoring and pipeline neither set the angle nor invoke a scan — no discovery-to-scan path exists');

  console.log(`\n=== SECURITY PITCH: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main();

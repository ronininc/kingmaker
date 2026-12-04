import type { ScanResult, ScanSeverity } from './security-scan-runner.js';

// ── SECURITY FINDINGS → THE PITCH ────────────────────────────────────────────────
//
// A scan that already ran on an authorized target becomes a concrete reason to reach out: "your
// admin panel is exposed and your TLS is deprecated — we found it in a permitted assessment, and
// we fix it." In the operator's vertical that is the difference between a cold email and a
// warranted one.
//
// THE INVARIANT THAT KEEPS THIS LEGITIMATE: this module is a PURE TRANSFORM of a ScanResult that
// already exists. It imports no runner and takes no target — there is no code path here, or
// reachable from here, that turns a lead into a scan. A prospect being discovered authorizes
// nothing; only a separately-attested, separately-run scan produces a ScanResult, and only then
// does a pitch angle exist. Discovery → pitch is impossible by construction; only
// attestation → scan → pitch is expressible.

export interface SecurityPitchAngle {
  /** True only when there is a real, authorized finding to pitch on. */
  hasAngle: boolean;
  severity: ScanSeverity | null;
  /** One line the operator can lead with. */
  headline: string;
  /** The specific findings that justify the outreach, most severe first. */
  hooks: Array<{ severity: ScanSeverity; name: string; where: string }>;
  /** Set on every angle: the outreach must state the assessment was authorized. */
  provenance: 'authorized-assessment';
  /** The urgency tier, for slotting into the lead's existing priority. */
  urgency: 'none' | 'low' | 'standard' | 'high' | 'urgent';
}

const URGENCY_BY_SEVERITY: Record<ScanSeverity, SecurityPitchAngle['urgency']> = {
  info: 'none', low: 'low', medium: 'standard', high: 'high', critical: 'urgent',
};

const EMPTY: SecurityPitchAngle = {
  hasAngle: false, severity: null, headline: '', hooks: [], provenance: 'authorized-assessment', urgency: 'none',
};

/**
 * Turn a completed, authorized scan into a pitch angle — or nothing when there is nothing to
 * pitch. A clean scan is not an angle; a scan that never completed is not an angle; a scan with
 * only informational output is not an angle. Only real, actionable findings become one.
 */
export function securityPitchFromScan(scan: ScanResult | null | undefined): SecurityPitchAngle {
  if (!scan || scan.status !== 'COMPLETED' && scan.status !== 'TIMED_OUT') return EMPTY;
  const actionable = scan.findings.filter((f) => f.severity !== 'info');
  if (!actionable.length) return EMPTY;

  const top = actionable[0].severity; // findings arrive severity-ordered from the runner
  const hooks = actionable.slice(0, 4).map((f) => ({
    severity: f.severity,
    name: f.name,
    where: f.matchedAt || scan.host,
  }));

  const highOrAbove = actionable.filter((f) => f.severity === 'high' || f.severity === 'critical').length;
  const headline = highOrAbove
    ? `${scan.host}: ${highOrAbove} ${highOrAbove === 1 ? 'issue needs' : 'issues need'} attention now — including ${actionable[0].name.toLowerCase()}.`
    : `${scan.host}: ${actionable.length} security ${actionable.length === 1 ? 'issue' : 'issues'} worth fixing, found in a permitted assessment.`;

  return {
    hasAngle: true,
    severity: top,
    headline,
    hooks,
    provenance: 'authorized-assessment',
    urgency: URGENCY_BY_SEVERITY[top],
  };
}

/** A one-line label for the lead surface, e.g. "SECURITY: 1 high, 1 medium (authorized scan)". */
export function securityPitchBadge(scan: ScanResult | null | undefined): string | null {
  const angle = securityPitchFromScan(scan);
  if (!angle.hasAngle || !scan) return null;
  const parts = (['critical', 'high', 'medium', 'low'] as ScanSeverity[])
    .filter((sev) => scan.counts[sev] > 0)
    .map((sev) => `${scan.counts[sev]} ${sev}`);
  return `SECURITY: ${parts.join(', ')} (authorized scan)`;
}

/**
 * Attach an authorized scan's pitch angle to a lead-shaped record.
 *
 * The ONLY writer of a lead's security angle. It takes a ScanResult — which cannot exist without
 * a prior authorization — so a lead can only gain a security angle AFTER a permitted scan, never
 * from being discovered. Structural (a `securityAngle` field), so this module needs no dependency
 * on the lead engine and the invariant stays one-directional.
 */
export function attachSecurityScan(record: { securityAngle: string | null }, scan: ScanResult | null | undefined): boolean {
  const badge = securityPitchBadge(scan);
  if (!badge) { return false; }
  record.securityAngle = badge;
  return true;
}

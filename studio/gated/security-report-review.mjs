// Offline review of a vulnerability report's metadata before a person files it.
// It checks completeness and scope. It never contacts, tests or submits to a target.
import { sha256 } from './owner-gate.mjs';

const severities = ['none', 'low', 'medium', 'high', 'critical'];
const secrets = /-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:ghp|gho|github_pat|sk|xox[abp])[-_][A-Za-z0-9_-]{16,}|\bAKIA[0-9A-Z]{16}\b|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/;
const inScope = (host, scope) => scope.some(rule => rule.startsWith('*.') ? host.endsWith(rule.slice(1)) && host.length > rule.length - 1 : host === rule);
export function reviewSecurityReport({ report, program }) {
  const problems = [], text = key => typeof report?.[key] === 'string' && report[key].trim().length >= 20;
  if (!Array.isArray(program?.inScope) || !program.inScope.length || !Array.isArray(program.outOfScope)) throw Error('REPORT_PROGRAM_SCOPE_REQUIRED');
  if (typeof report?.title !== 'string' || report.title.trim().length < 10) problems.push('TITLE');
  for (const key of ['summary', 'impact', 'reproduction', 'remediation']) if (!text(key)) problems.push(key.toUpperCase());
  if (!severities.includes(report?.severity)) problems.push('SEVERITY');
  if (!/^CWE-\d{1,5}$/.test(report?.weakness ?? '')) problems.push('WEAKNESS');
  let host = '';
  try { const url = new URL(report.asset); host = url.hostname; if (url.protocol !== 'https:' || url.username || url.password) problems.push('ASSET'); } catch { problems.push('ASSET'); }
  if (host && (!inScope(host, program.inScope) || inScope(host, program.outOfScope))) problems.push('OUT_OF_SCOPE');
  if (report?.authorization !== 'program-rules-read') problems.push('AUTHORIZATION');
  const body = JSON.stringify(report ?? null);
  if (secrets.test(body)) problems.push('CONTAINS_SECRET');
  return { schema: 'kingmaker.security-report-review/1', ok: !problems.length, problems, reportSha256: sha256(body), submitted: false, findingVerified: false };
}

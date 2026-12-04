// src/reports.mjs — conclusion reports: the ONLY thing that travels between daemons.
//
// Report chaining doctrine: each stage concludes, writes its report, and the
// next daemon's wake condition consumes it. Operational data stays local;
// conclusions travel. That separation is enforced here, structurally:
//
//   - a report carries conclusions (strings) + artifact REFERENCES only;
//   - payload-shaped fields (payload / data / bulk / body / raw / input) are
//     REFUSED at validation — a report that tries to smuggle bulk data throws;
//   - a report has a hard serialized size cap, so "conclusions" cannot quietly
//     become a data dump.

import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const REPORT_SCHEMA = 'kingmaker.box/report/1';
export const REPORT_MAX_BYTES = 16384;
export const REPORT_VERDICTS = Object.freeze(['pass', 'fail', 'parked', 'info']);
const FORBIDDEN_KEYS = Object.freeze(['payload', 'data', 'bulk', 'body', 'raw', 'input', 'operationalData']);

export function validateReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('a report is an object');
  for (const key of FORBIDDEN_KEYS) {
    if (key in report) throw new Error(`report refuses field "${key}": reports carry conclusions and artifact refs only — operational data stays local`);
  }
  if (typeof report.pipeline !== 'string' || !report.pipeline) throw new Error('a report names its pipeline');
  if (typeof report.daemon !== 'string' || !report.daemon) throw new Error('a report names its daemon');
  if (!Number.isInteger(report.stage) || report.stage < 0) throw new Error('a report names its stage (integer >= 0)');
  if (!REPORT_VERDICTS.includes(report.verdict)) throw new Error(`a report verdict is one of ${REPORT_VERDICTS.join('/')}`);
  if (!Array.isArray(report.conclusions) || report.conclusions.some((c) => typeof c !== 'string')) {
    throw new Error('report conclusions is an array of strings');
  }
  const artifacts = report.artifacts ?? [];
  if (!Array.isArray(artifacts)) throw new Error('report artifacts is an array of refs');
  for (const a of artifacts) {
    const ref = typeof a === 'string' ? a : a?.ref;
    if (typeof ref !== 'string' || !ref) throw new Error('each artifact is a ref string or { ref } — a reference, never the artifact bytes');
    if (a && typeof a === 'object') {
      for (const key of FORBIDDEN_KEYS) if (key in a) throw new Error(`artifact ref refuses field "${key}": references only`);
    }
  }
  const bytes = Buffer.byteLength(JSON.stringify(report), 'utf8');
  if (bytes > REPORT_MAX_BYTES) throw new Error(`report is ${bytes} bytes, over the ${REPORT_MAX_BYTES}-byte cap — conclusions only, no bulk payload`);
  return report;
}

/** Atomically write a validated report into a daemon's report inbox. Returns { file, report }. */
export function writeReport(inboxDir, report, { now = Date.now } = {}) {
  const stamped = { schema: REPORT_SCHEMA, createdAt: now(), ...report, artifacts: report.artifacts ?? [] };
  validateReport(stamped);
  mkdirSync(inboxDir, { recursive: true });
  const name = `report-${stamped.pipeline}-s${stamped.stage}-${randomBytes(6).toString('base64url')}.report.json`;
  const tmp = join(inboxDir, `.${name}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(stamped, null, 2)}\n`);
  renameSync(tmp, join(inboxDir, name)); // atomic arrival: a consumer never reads a half-written report
  return { file: name, report: stamped };
}

/** Read every report currently sitting in an inbox dir (oldest name order is NOT assumed; sorted by file name). */
export function readReports(inboxDir) {
  let names = [];
  try { names = readdirSync(inboxDir).filter((n) => n.endsWith('.report.json')).sort(); } catch { return []; }
  return names.map((name) => {
    const report = JSON.parse(readFileSync(join(inboxDir, name), 'utf8'));
    validateReport(report);
    return { file: name, report };
  });
}

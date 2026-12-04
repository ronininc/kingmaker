#!/usr/bin/env tsx
// ─────────────────────────────────────────────────────────────────────────────
// SOLOMON INTERNET SYNTHESIS REGRESSION SUITE
//
// GREEN MEANS A REAL LIVE RUN. By default this suite REGENERATES the live-internet
// synthesis artifact in-process (SearXNG discovery → native SSRF-guarded fetch →
// SOURCE_EXTRACTED proof → governed source-attribution synthesis) and then validates
// it. It FAILS LOUD — it does not silently "partially pass" — when the artifact is
// missing, produced by an incompatible generator (schema drift), not a PASS, or
// STALE (older than the freshness window). The old failure mode was reading a
// month-old "…_FAILED" packaged-runtime artifact and reporting a confusing 12/14.
//
// Set SOLOMON_INTERNET_SYNTHESIS_NO_REGEN=1 to validate an EXISTING artifact instead
// of regenerating — used to prove the fail-loud-on-stale behaviour against a stale
// or missing file.
// ─────────────────────────────────────────────────────────────────────────────
import { readFileSync, existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import {
  generateLiveInternetSynthesisArtifact,
  LIVE_SYNTHESIS_ARTIFACT_RELATIVE,
  LIVE_SYNTHESIS_SCHEMA_VERSION,
  LIVE_SYNTHESIS_PASS,
} from './generate.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];
const root = process.cwd();
const artifactPath = join(root, LIVE_SYNTHESIS_ARTIFACT_RELATIVE);
// A freshly generated artifact is seconds old. One hour tolerates sequential
// run-all ordering while still refusing a day-old proof.
const FRESHNESS_WINDOW_MS = 60 * 60 * 1000;

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function fail(message: string): never {
  console.error(`\n[internet-synthesis] REFUSING TO PASS: ${message}`);
  console.error('[internet-synthesis] Regenerate a fresh live artifact with: npm run solomon:live-internet-synthesis');
  console.error('[internet-synthesis] (requires the operator\'s local SearXNG on 127.0.0.1:8888 and internet enabled)');
  process.exit(1);
}

// ── Honest prereq-absent self-skip (repo convention: exit 2 = SKIP, not a pass) ──
// This suite proves the LIVE path (SearXNG discovery → native fetch → attributed
// synthesis) and, on a host WHERE the operator's local SearXNG runs, still fails
// loud on any regression. Its one declared prerequisite is that local SearXNG
// (127.0.0.1:<SOLOMON_SEARXNG_PORT>, default 8888). When that operator service is
// genuinely absent — a host/env-bound condition, not a regression — the repo's own
// convention (see tests/run-all-status.ts: "exit 2 = SKIP (prereqs absent — a
// suite that did NOT run, not a pass)") is to self-skip, exactly as the gated
// wake/godot/packaged suites do. This suite was the one live suite missing that
// honest self-skip path, so an offline/CI host mislabeled the absent prerequisite
// as a hard FAIL (exit 1). Adds ONLY the missing probe; weakens no assertion.
const SEARXNG_HOST = '127.0.0.1';
const SEARXNG_PORT = Number(process.env.SOLOMON_SEARXNG_PORT || '8888');

function searxngPrereqReachable(timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* already closed */ }
      resolve(ok);
    };
    const socket = createConnection({ host: SEARXNG_HOST, port: SEARXNG_PORT });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function skipMissingPrereq(): never {
  console.log(`\n[internet-synthesis] SKIP (exit 2): operator's local SearXNG discovery service is not reachable at ${SEARXNG_HOST}:${SEARXNG_PORT}.`);
  console.log('[internet-synthesis] This is a host/env-bound prerequisite (an operator-run local service), not a regression.');
  console.log('[internet-synthesis] The live suite did NOT run and is NOT counted as a pass; disclosed as SKIP per tests/run-all-status.ts (exit 2 = SKIP).');
  console.log('[internet-synthesis] On a host where SearXNG runs, this suite runs fully and still fails loud on any regression.');
  console.log('  1 SKIPPED (unverified prerequisite: local SearXNG absent)');
  process.exit(2);
}

// ── The fail-loud freshness gate. Pure so it can be unit-proven below. ──────────
type FreshnessVerdict =
  | 'FRESH_PASS'
  | 'MISSING'
  | 'MALFORMED'
  | 'SCHEMA_MISMATCH'
  | 'NOT_PASS'
  | 'NO_CHECKS'
  | 'STALE_TIMESTAMP'
  | 'FUTURE_TIMESTAMP'
  | 'FOREIGN_HOST';

function artifactFreshnessVerdict(
  report: unknown,
  nowMs: number,
  currentHost: string,
): { verdict: FreshnessVerdict; reason: string } {
  if (!report || typeof report !== 'object') return { verdict: 'MALFORMED', reason: 'artifact is not an object' };
  const r = report as Record<string, unknown>;
  if (r.schemaVersion !== LIVE_SYNTHESIS_SCHEMA_VERSION) {
    return { verdict: 'SCHEMA_MISMATCH', reason: `schemaVersion=${String(r.schemaVersion)} (expected ${LIVE_SYNTHESIS_SCHEMA_VERSION}) — produced by an incompatible generator` };
  }
  if (r.status !== LIVE_SYNTHESIS_PASS) {
    return { verdict: 'NOT_PASS', reason: `status=${String(r.status)} — the live run did not pass` };
  }
  if (!Array.isArray(r.checks) || r.checks.length === 0) {
    return { verdict: 'NO_CHECKS', reason: 'artifact recorded zero checks — nothing was actually run' };
  }
  const completedAt = typeof r.completedAt === 'string' ? Date.parse(r.completedAt) : NaN;
  if (!Number.isFinite(completedAt)) return { verdict: 'MALFORMED', reason: 'completedAt is missing or unparseable' };
  if (completedAt - nowMs > 5 * 60 * 1000) return { verdict: 'FUTURE_TIMESTAMP', reason: 'completedAt is in the future' };
  if (nowMs - completedAt > FRESHNESS_WINDOW_MS) {
    return { verdict: 'STALE_TIMESTAMP', reason: `artifact is ${Math.round((nowMs - completedAt) / 60000)} min old (window ${FRESHNESS_WINDOW_MS / 60000} min)` };
  }
  const generatedBy = (r.generatedBy && typeof r.generatedBy === 'object') ? r.generatedBy as Record<string, unknown> : {};
  if (String(generatedBy.host ?? '') !== currentHost) {
    return { verdict: 'FOREIGN_HOST', reason: `generatedBy.host=${String(generatedBy.host)} ≠ this host ${currentHost} — not produced by this machine` };
  }
  return { verdict: 'FRESH_PASS', reason: 'fresh, passing, schema-matched, this-host artifact' };
}

function findCheck(report: Record<string, unknown>, name: string): Record<string, unknown> | undefined {
  const checks = Array.isArray(report.checks) ? report.checks : [];
  return checks.find((c) => (c as Record<string, unknown>)?.name === name) as Record<string, unknown> | undefined;
}

function materialsHaveRealProof(materials: unknown): boolean {
  return Array.isArray(materials)
    && materials.length > 0
    && materials.every((raw) => {
      const m = raw as Record<string, unknown>;
      return typeof m.url === 'string'
        && typeof m.fetchedUrl === 'string'
        && typeof m.proofId === 'string' && m.proofId.length > 0
        && typeof m.sourceHash === 'string' && m.sourceHash.length > 0
        && typeof m.timestamp === 'string' && m.timestamp.length > 0
        && m.extractionState === 'SOURCE_EXTRACTED'
        && !String(m.url).includes('example.com')
        && !String(m.fetchedUrl).includes('example.com');
    });
}

function materialsHaveHonestScreenshots(materials: unknown): boolean {
  return Array.isArray(materials)
    && materials.length > 0
    && materials.every((raw) => {
      const m = raw as Record<string, unknown>;
      const status = String(m.screenshotStatus ?? '');
      if (!/^(CAPTURED|NOT_CAPTURED|FAILED|UNSUPPORTED)$/.test(status)) return false;
      if (status === 'CAPTURED') return Boolean(m.screenshotPath) && Boolean(m.previewUrl || m.screenshotUrl);
      if (status === 'FAILED' || status === 'UNSUPPORTED') return typeof m.screenshotFailureReason === 'string' && m.screenshotFailureReason.length > 0;
      return true;
    });
}

const ENE = /Executive Summary[\s\S]*Narrated Summary[\s\S]*Evidence Summary/i;
const GENERIC = /Business Growth Framework|generic business|generic governance template|Internet-backed decision synthesis/i;

function checkSynthesis(report: Record<string, unknown>, name: string, extra?: (c: Record<string, unknown>) => void): void {
  const c = findCheck(report, name);
  check(`${name} passed`, c?.status === 'PASS' && c?.passed === true, `status=${String(c?.status ?? 'missing')}`);
  const materials = c?.sourceMaterials;
  check(`${name} has real source proof`, materialsHaveRealProof(materials), `sources=${Array.isArray(materials) ? materials.length : 0}`);
  check(`${name} has honest screenshot metadata`, materialsHaveHonestScreenshots(materials), `stats=${JSON.stringify(c?.screenshotStats ?? {})}`);
  const answerPreview = String(c?.answerPreview ?? '');
  check(`${name} uses governed Executive/Narrated/Evidence synthesis`, ENE.test(answerPreview) && !GENERIC.test(answerPreview), answerPreview.slice(0, 140).replace(/\s+/g, ' '));
  if (extra) extra(c ?? {});
}

// ── Prove the gate REFUSES a stale artifact (deterministic, no file needed). ────
function proveStaleArtifactsAreRefused(): void {
  const now = Date.now();
  const host = hostname();
  const freshPass = {
    schemaVersion: LIVE_SYNTHESIS_SCHEMA_VERSION,
    status: LIVE_SYNTHESIS_PASS,
    completedAt: new Date(now - 1000).toISOString(),
    generatedBy: { host },
    checks: [{ name: 'x', passed: true }],
  };
  check('gate accepts a fresh, passing, this-host artifact', artifactFreshnessVerdict(freshPass, now, host).verdict === 'FRESH_PASS', 'FRESH_PASS');

  const monthOld = { ...freshPass, completedAt: new Date(now - 40 * 24 * 60 * 60 * 1000).toISOString() };
  check('gate REFUSES a month-old artifact', artifactFreshnessVerdict(monthOld, now, host).verdict === 'STALE_TIMESTAMP', artifactFreshnessVerdict(monthOld, now, host).verdict);

  const failed = { ...freshPass, status: 'LIVE_INTERNET_VALIDATION_FAILED' };
  check('gate REFUSES a FAILED-status artifact', artifactFreshnessVerdict(failed, now, host).verdict === 'NOT_PASS', artifactFreshnessVerdict(failed, now, host).verdict);

  const oldSchema = { ...freshPass, schemaVersion: 'live-internet-validation' };
  check('gate REFUSES an incompatible-schema artifact', artifactFreshnessVerdict(oldSchema, now, host).verdict === 'SCHEMA_MISMATCH', artifactFreshnessVerdict(oldSchema, now, host).verdict);

  const noChecks = { ...freshPass, checks: [] };
  check('gate REFUSES a zero-check artifact', artifactFreshnessVerdict(noChecks, now, host).verdict === 'NO_CHECKS', artifactFreshnessVerdict(noChecks, now, host).verdict);

  const foreign = { ...freshPass, generatedBy: { host: 'some-other-machine' } };
  check('gate REFUSES a foreign-host artifact', artifactFreshnessVerdict(foreign, now, host).verdict === 'FOREIGN_HOST', artifactFreshnessVerdict(foreign, now, host).verdict);

  check('gate REFUSES a missing artifact', artifactFreshnessVerdict(undefined, now, host).verdict === 'MALFORMED', 'MALFORMED');
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON INTERNET SYNTHESIS REGRESSION SUITE');
  console.log('============================================================\n');

  const regen = process.env.SOLOMON_INTERNET_SYNTHESIS_NO_REGEN !== '1';
  // Live regeneration REQUIRES the operator's local SearXNG. If that host-bound
  // prerequisite is genuinely unreachable, self-skip (exit 2) rather than hard-fail
  // (exit 1) — the absence of an operator service is not a regression. The explicit
  // NO_REGEN path validates an existing artifact and is left to its own fail-loud
  // gate (it deliberately proves stale/missing refusal without needing the service).
  if (regen && !(await searxngPrereqReachable())) {
    skipMissingPrereq();
  }
  if (regen) {
    console.log('  Generating a FRESH live-internet synthesis artifact (SearXNG discovery + native fetch + governed synthesis)...');
    const generated = await generateLiveInternetSynthesisArtifact();
    console.log(`  Generation complete: status=${generated.status}, checks=${generated.checks.length}, blockers=${generated.blockers.length}\n`);
  } else {
    console.log('  SOLOMON_INTERNET_SYNTHESIS_NO_REGEN=1 — validating the EXISTING artifact (no regeneration).\n');
  }

  // FAIL LOUD if the artifact is missing entirely — never fall through to a partial pass.
  if (!existsSync(artifactPath)) {
    fail(`live-internet synthesis artifact missing: ${artifactPath}`);
  }

  let report: Record<string, unknown>;
  try {
    report = JSON.parse(readFileSync(artifactPath, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    fail(`artifact is unreadable/corrupt: ${error instanceof Error ? error.message : String(error)}`);
  }

  // FAIL LOUD if the artifact is stale, failed, schema-drifted, empty, or foreign.
  const verdict = artifactFreshnessVerdict(report, Date.now(), hostname());
  if (verdict.verdict !== 'FRESH_PASS') {
    fail(`stale/invalid artifact (${verdict.verdict}): ${verdict.reason}`);
  }
  check('artifact is fresh, passing, and this-host', true, `completedAt=${String(report.completedAt)} host=${String((report.generatedBy as Record<string, unknown>)?.host)}`);

  // Discovery source must be the operator's live SearXNG.
  const discovery = (report.discoverySource && typeof report.discoverySource === 'object') ? report.discoverySource as Record<string, unknown> : {};
  check('discovery source is the live local SearXNG', discovery.service === 'searxng' && discovery.ok === true, `service=${String(discovery.service)} ok=${String(discovery.ok)} port=${String(discovery.port)}`);

  // 1. SearXNG discovery returned relevant live results.
  const searxngCheck = findCheck(report, 'searxng discovery source');
  const searxngQueries = Array.isArray(searxngCheck?.queries) ? searxngCheck!.queries as Array<Record<string, unknown>> : [];
  check('searxng discovery returned relevant live results',
    searxngCheck?.passed === true && searxngQueries.length >= 2 && searxngQueries.every((q) => q.relevant === true && Number(q.hits) >= 3),
    `queries=${searxngQueries.length} hits=${searxngQueries.map((q) => q.hits).join(',')}`);

  // 2. SearXNG discovery fed a live governed fetch end-to-end.
  const discoveredFetch = findCheck(report, 'searxng-discovered live fetch');
  check('searxng-discovered page produced a live SOURCE_EXTRACTED proof',
    discoveredFetch?.passed === true && materialsHaveRealProof(discoveredFetch?.sourceMaterials),
    `discoverySourceUrl=${String(discoveredFetch?.discoverySourceUrl ?? 'none')}`);

  // 3 & 4. Live governed synthesis over stable authoritative sources.
  checkSynthesis(report, 'live governed synthesis (rfc-editor)');
  checkSynthesis(report, 'live governed synthesis (iana)');

  // 5. Release-decision synthesis carries the governed release-boundary clause.
  checkSynthesis(report, 'installed release decision internet prompt', (c) => {
    check('release decision prompt carries the release-boundary clause', c.releaseClausePresent === true, `releaseClausePresent=${String(c.releaseClausePresent)}`);
  });

  // 6. Unavailable URL fails closed without source reuse.
  const unavailable = findCheck(report, 'unavailable-url-fail-closed');
  check('unavailable URL fails closed without source reuse',
    unavailable?.passed === true
      && unavailable?.internetUsed !== true
      && Number(unavailable?.sourceMaterialsCount ?? -1) === 0
      && /INTERNET_UNAVAILABLE|LIMITED EVIDENCE|No external sources/i.test(String(unavailable?.answerPreview ?? '')),
    `internetUsed=${String(unavailable?.internetUsed)} sources=${String(unavailable?.sourceMaterialsCount)}`);

  // 7. Source-attribution question returns the exact accepted materials.
  const sourceQuestion = findCheck(report, 'installed source attribution prompt');
  check('source attribution prompt returns exact source materials',
    sourceQuestion?.passed === true
      && materialsHaveRealProof(sourceQuestion?.sourceMaterials)
      && materialsHaveHonestScreenshots(sourceQuestion?.sourceMaterials),
    `sources=${Array.isArray(sourceQuestion?.sourceMaterials) ? (sourceQuestion!.sourceMaterials as unknown[]).length : 0}`);

  // The fail-loud gate itself is proven to refuse stale/invalid artifacts.
  proveStaleArtifactsAreRefused();

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  INTERNET SYNTHESIS: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

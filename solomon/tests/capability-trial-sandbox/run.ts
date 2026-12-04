#!/usr/bin/env tsx
// CAPABILITY TRIAL SANDBOX — acceptance proof.
//
// A GitHub capability candidate runs CONTAINED (sandbox-exec on macOS, bwrap on Linux — never a VM) against
// its gap's acceptance test. This proves: refusals happen before anything is fetched or run; the shared OS
// sandbox kept the self-build profile byte-for-byte; a passing fixture passes with network denied, the
// checkout read-only and scratch writable; a leaked probe voids the trial; over-budget, timeout, static-scan
// block and registry-only installs all fail honestly; every receipt lands on the audit trail; and the
// Never loop swaps only on a proving receipt.
//
// Hermetic: temp SOLOMON_DATA_DIR, local fixture tarballs, no network (fetch is injected). The containment
// cases need a usable OS sandbox; without one they print SKIP and the suite exits 2 (not a pass).

import { join, dirname } from 'node:path';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-capability-trial-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import type { CandidateRecord, GapSpec, OwnerTapReason, TrialReceipt } from '../../server/src/runtime/github-capability-contracts.js';
import type { CapabilityTrialDeps } from '../../server/src/runtime/capability-trial-sandbox.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const SHA_CANDIDATE = 'a'.repeat(40);
const SHA_NEEDS_DEPS = 'b'.repeat(40);
const SHA_WEIGHTS = 'c'.repeat(40);
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

function gapFor(key: string, command: string[], overrides: Partial<GapSpec> = {}, testOverrides: Partial<GapSpec['acceptanceTest']> = {}): GapSpec {
  return {
    key,
    capability: 'trial fixture capability',
    searchTerms: ['fixture'],
    topics: [],
    languages: ['JavaScript'],
    minStars: 0,
    maxMonthsSincePush: 24,
    tier: '8gb-mac',
    memoryBudgetMb: 256,
    platforms: ['darwin', 'linux'],
    acceptanceTest: { description: 'fixture acceptance', command, timeoutMs: 20_000, ...testOverrides },
    ...overrides,
  };
}

function candidateFor(gapKey: string, fullName: string, pinnedSha: string, overrides: Partial<CandidateRecord> = {}): CandidateRecord {
  return {
    gapKey,
    fullName,
    url: `https://github.com/${fullName}`,
    defaultBranch: 'main',
    pinnedSha,
    spdx: 'MIT',
    licenceClass: 'permissive',
    stars: 10,
    forks: 1,
    pushedAt: '2026-09-01T00:00:00Z',
    archived: false,
    inactive: false,
    sizeKb: 4,
    primaryLanguage: 'JavaScript',
    openAdvisories: [],
    scorecard: null,
    platformFit: 'fits',
    score: 1,
    scoreReasons: [],
    snapshotSha256: '0'.repeat(64),
    ...overrides,
  };
}

/** Build a codeload-shaped tarball (single top-level "<repo>-<sha>/" directory) from a fixture directory. */
function makeArchive(sourceDir: string, fullName: string, sha: string, extraFiles: Record<string, string> = {}): string {
  const staging = mkdtempSync(join(tmpdir(), 'solomon-trial-archive-'));
  const top = `${fullName.split('/')[1]}-${sha}`;
  cpSync(sourceDir, join(staging, top), { recursive: true });
  for (const [name, content] of Object.entries(extraFiles)) writeFileSync(join(staging, top, name), content);
  const archive = join(staging, `${top}.tar.gz`);
  execFileSync('tar', ['-czf', archive, '-C', staging, top], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return archive;
}

async function main(): Promise<void> {
  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const trial = await import('../../server/src/runtime/capability-trial-sandbox.js');
  const sandbox = await import('../../server/src/runtime/os-command-sandbox.js');
  const never = await import('../../server/src/runtime/never-twin-sandbox.js');
  const { CAPABILITY_SEARCH_AUDIT, CAPABILITY_SEARCH_ENTITY } = await import('../../server/src/runtime/github-capability-contracts.js');
  initDb();
  let passed = 0;
  const pass = (line: string) => { passed += 1; console.log(`PASS ${line}`); };

  const auditRow = (receiptId: string) => getGovernanceStorage().read('capability-trial-proof', (db) => db.prepare(`
    SELECT mutationType, entityType, payloadJson FROM governed_mutation_events WHERE entityId = ?
  `).get(receiptId)) as { mutationType: string; entityType: string; payloadJson: string } | undefined;
  const assertAudited = (receipt: TrialReceipt) => {
    const row = auditRow(receipt.receiptId);
    assert.ok(row, `audit row missing for ${receipt.receiptId}`);
    assert.equal(row.mutationType, CAPABILITY_SEARCH_AUDIT.trial);
    assert.equal(row.entityType, CAPABILITY_SEARCH_ENTITY);
    assert.ok(receipt.auditEventId, 'receipt carries its audit event id');
    const payload = JSON.parse(row.payloadJson) as { passed: boolean; isolation: string };
    assert.equal(payload.passed, receipt.passed);
    assert.equal(payload.isolation, 'contained');
  };

  // ── TRIAL-01 the shared OS sandbox still emits the self-build profile byte-for-byte ──
  const workspace = '/work/space "q"\\x';
  const legacyMac = sandbox.buildOsSandboxInvocation('macos-sandbox-exec', { profile: 'self-build-workspace', workspace }, ['npm', 'run', 'build']);
  assert.equal(legacyMac.executable, '/usr/bin/sandbox-exec');
  assert.deepEqual(legacyMac.args, [
    '-p',
    '(version 1) (deny default) (allow process*) (allow file-read*) (allow file-write* (subpath "/work/space \\"q\\"\\\\x") (subpath "/private/tmp") (subpath "/tmp")) (deny network*)',
    'npm', 'run', 'build',
  ]);
  const legacyLinux = sandbox.buildOsSandboxInvocation('linux-bwrap', { profile: 'self-build-workspace', workspace: '/w' }, ['npm', 'run', 'build']);
  assert.equal(legacyLinux.executable, 'bwrap');
  assert.deepEqual(legacyLinux.args, [
    '--die-with-parent', '--unshare-net', '--ro-bind', '/', '/',
    '--bind', '/w', '/w', '--tmpfs', '/tmp', '--dev', '/dev', '--proc', '/proc',
    '--chdir', '/w', 'npm', 'run', 'build',
  ]);
  const trialPolicy = sandbox.trialSandboxExecPolicy({ writable: ['/s'], readOnly: ['/c'], hidden: ['/d'] });
  assert.match(trialPolicy, /\(deny network\*\)$/);
  assert.ok(trialPolicy.includes('(allow file-write* (subpath "/s") (literal "/dev/null"))'), 'trial writes only scratch');
  assert.ok(!trialPolicy.includes('/private/tmp'), 'trial profile never opens the system temp dirs');
  assert.ok(trialPolicy.includes('(deny file-read-data (subpath "/d"))') && trialPolicy.includes('(allow file-read-data (subpath "/c") (subpath "/s"))'));
  assert.throws(() => sandbox.buildOsSandboxInvocation('linux-bwrap', { profile: 'trial', cwd: 'relative', writable: [], readOnly: [], hidden: [] }, ['x']), /FAIL_CLOSED/);
  pass('TRIAL-01 self-build sandbox profile unchanged; trial profile writes only scratch and denies network');

  // ── TRIAL-02 host selection: local containment only, never uncontained ──
  const fakeSandbox = (kind: 'macos-sandbox-exec' | 'linux-bwrap' | null) => () => kind;
  const mac = trial.selectTrialHost({ platform: 'darwin', detectSandbox: fakeSandbox('macos-sandbox-exec') });
  assert.ok(mac.available && mac.containment === 'macos-sandbox-exec' && mac.memoryEnforcement === 'rss-watchdog' && mac.location === 'local');
  const linux = trial.selectTrialHost({ platform: 'linux', detectSandbox: fakeSandbox('linux-bwrap') });
  assert.ok(linux.available && linux.containment === 'linux-bwrap');
  assert.equal(trial.selectTrialHost({ platform: 'linux', detectSandbox: fakeSandbox(null) }).available, false);
  assert.equal(trial.selectTrialHost({ platform: 'win32', detectSandbox: fakeSandbox('linux-bwrap') }).available, false);
  pass('TRIAL-02 host selection is bwrap on Linux, sandbox-exec on macOS, otherwise refused');

  // ── TRIAL-03 refusals: nothing fetched, nothing run, every refusal audited ──
  let fetchCalls = 0;
  const countingFetch = async () => { fetchCalls += 1; throw new Error('fetch must not be called for a refusal'); };
  const refusalDeps: CapabilityTrialDeps = { platform: 'darwin', detectSandbox: fakeSandbox('macos-sandbox-exec'), fetchArchive: countingFetch };
  const refusalGap = gapFor('refusal-gap', [process.execPath, 'accept.mjs']);
  const refuse = async (candidate: CandidateRecord, expected: RegExp, extra: Partial<CapabilityTrialDeps> = {}, ownerTaps?: { reasons: OwnerTapReason[]; ownerId: string; pinnedSha: string }) => {
    const receipt = await trial.runCapabilityTrial({ gap: refusalGap, candidate, ownerTaps }, { ...refusalDeps, ...extra });
    assert.equal(receipt.passed, false);
    assert.equal(receipt.executed, false, 'a refusal executes nothing');
    assert.equal(receipt.stage, 'admission');
    assert.equal(receipt.isolation, 'contained');
    assert.ok(receipt.reasons.some((reason) => expected.test(reason)), `expected ${expected} in ${receipt.reasons.join(' | ')}`);
    assertAudited(receipt);
    return receipt;
  };
  const base = candidateFor('refusal-gap', 'fixture-owner/refused', SHA_CANDIDATE);
  await refuse({ ...base, pinnedSha: '' }, /no pinned commit/);
  await refuse({ ...base, pinnedSha: 'abc123' }, /40-hex/);
  await refuse({ ...base, archived: true }, /archived — needs the owner's tap/);
  await refuse({ ...base, archived: true }, /archived — needs the owner's tap/, {}, { reasons: ['ARCHIVED'], ownerId: 'owner', pinnedSha: 'd'.repeat(40) });
  await refuse({ ...base, inactive: true }, /inactive — needs the owner's tap/);
  await refuse({ ...base, openAdvisories: [{ id: 'GHSA-xxxx-yyyy-zzzz', severity: 'high', summary: 'data', url: 'https://github.com/advisories/GHSA-xxxx-yyyy-zzzz', source: 'github' }] }, /open security advisory \(GHSA-xxxx-yyyy-zzzz\)/);
  await refuse({ ...base, spdx: 'GPL-3.0-only', licenceClass: 'copyleft' }, /licence is copyleft/);
  await refuse({ ...base, spdx: 'NOASSERTION', licenceClass: 'permissive' }, /licence is unknown/);
  await refuse(base, /no supported OS sandbox on win32/, { platform: 'win32' });
  await refuse(base, /exceeds this host's trial ceiling/, { totalMemBytes: 256 * 1024 * 1024 });
  await refuse({ ...base, gapKey: 'another-gap' }, /different gap/);
  assert.equal(fetchCalls, 0, 'no refusal reached the fetch step');
  const tapped = trial.admitCapabilityTrial(
    { gap: refusalGap, candidate: { ...base, archived: true, openAdvisories: [{ id: 'GHSA-1', severity: 'low', summary: 's', url: 'u', source: 'osv' }] }, ownerTaps: { reasons: ['ARCHIVED', 'OPEN_ADVISORY'], ownerId: 'owner', pinnedSha: SHA_CANDIDATE } },
    mac, 4096,
  );
  assert.equal(tapped.admitted, true, "the owner's tap for this exact commit admits an archived candidate with an advisory");
  assert.deepEqual(tapped.tapsUsed, ['ARCHIVED', 'OPEN_ADVISORY']);
  pass('TRIAL-03 missing/invalid sha, archived, inactive, advisory, licence, host and budget refusals run nothing and are audited');

  // ── TRIAL-04 the Never loop swaps only on a proving receipt ──
  const proving: TrialReceipt = {
    receiptId: 'trial_fixture', gapKey: 'g', fullName: 'o/r', pinnedSha: SHA_CANDIDATE, passed: true, exitCode: 0, timedOut: false,
    peakRssMb: 50, memoryBudgetMb: 256, withinBudget: true, networkDenied: true, logsSha256: sha256('log'), isolation: 'contained',
    containment: 'macos-sandbox-exec', host: { platform: 'darwin', arch: 'arm64', totalMemMb: 8192 }, startedAt: new Date().toISOString(),
    durationMs: 1, reasons: [],
  };
  assert.equal(never.trialReceiptProvesSwap(proving).proven, true);
  assert.equal(never.trialReceiptProvesSwap({ ...proving, withinBudget: false }).proven, false);
  assert.equal(never.trialReceiptProvesSwap({ ...proving, networkDenied: false }).proven, false);
  assert.equal(never.trialReceiptProvesSwap({ ...proving, passed: false }).proven, false);
  const branch = never.openNeverTwinRefactor({ tenantId: 'primary', userId: 'owner', correction: 'swap the capability', activeSurfaceKind: 'capability' });
  const activated: string[] = [];
  await never.runNeverTwinRefactorLoop({
    branch,
    correction: 'swap the capability',
    handlers: {
      buildDelta: async ({ branch: snapshot }) => ({ attempt: snapshot.attempt }),
      validateDelta: never.trialReceiptValidator(async ({ attempt }) => (attempt === 1 ? { ...proving, withinBudget: false } : proving)),
      activateDelta: async ({ candidate }) => { activated.push(JSON.stringify(candidate)); return { activatedState: candidate }; },
    },
  });
  assert.equal(branch.status, 'ACTIVATED');
  assert.equal(branch.attempt, 2, 'the over-budget receipt was discarded, the proving one swapped');
  assert.equal(activated.length, 1);
  assert.equal(branch.activationAuthority, 'USER');
  pass('TRIAL-04 never-twin validate step accepts only passed + within budget + network denied');

  // ── Containment cases ──
  const host = trial.selectTrialHost();
  if (!host.available) {
    console.log(`SKIP TRIAL-10..17 containment cases: ${host.reason}`);
    console.log(`CAPABILITY_TRIAL_SANDBOX_PARTIAL · ${passed} hermetic checks passed · containment cases SKIPPED (exit 2, not a pass)`);
    process.exitCode = 2;
    return;
  }

  const archives: Record<string, string> = {
    [`fixture-owner/trial-candidate@${SHA_CANDIDATE}`]: makeArchive(join(FIXTURES, 'candidate'), 'fixture-owner/trial-candidate', SHA_CANDIDATE),
    [`fixture-owner/trial-needs-deps@${SHA_NEEDS_DEPS}`]: makeArchive(join(FIXTURES, 'needs-deps'), 'fixture-owner/trial-needs-deps', SHA_NEEDS_DEPS),
    [`fixture-owner/trial-weights@${SHA_WEIGHTS}`]: makeArchive(join(FIXTURES, 'candidate'), 'fixture-owner/trial-weights', SHA_WEIGHTS, { 'weights.pkl': 'not a real pickle' }),
  };
  let fixtureFetches = 0;
  const fixtureFetch = async (request: { fullName: string; pinnedSha: string; destination: string }) => {
    fixtureFetches += 1;
    const source = archives[`${request.fullName}@${request.pinnedSha}`];
    if (!source) throw new Error(`no fixture archive for ${request.fullName}`);
    copyFileSync(source, request.destination);
    return { archivePath: request.destination, sha256: sha256(readFileSync(request.destination)), url: `fixture:${request.fullName}` };
  };
  const deps: CapabilityTrialDeps = { fetchArchive: fixtureFetch };
  const runFixture = (gap: GapSpec, fullName = 'fixture-owner/trial-candidate', sha = SHA_CANDIDATE, extraDeps: Partial<CapabilityTrialDeps> = {}) =>
    trial.runCapabilityTrial({ gap, candidate: candidateFor(gap.key, fullName, sha) }, { ...deps, ...extraDeps });

  // TRIAL-10 a passing candidate
  const ok = await runFixture(gapFor('trial-pass', [process.execPath, 'accept.mjs'], {}, { expectStdoutIncludes: 'TRIAL_ACCEPT_OK' }));
  assert.equal(ok.passed, true, `passing fixture failed: ${ok.reasons.join(' | ')}`);
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.executed, true);
  assert.equal(ok.stage, 'complete');
  assert.equal(ok.isolation, 'contained');
  assert.equal(ok.containment, host.containment);
  assert.equal(ok.networkDenied, true);
  assert.equal(ok.networkProbe.outcome, 'denied');
  assert.equal(ok.withinBudget, true);
  assert.ok(ok.peakRssMb !== null && ok.peakRssMb > 0 && ok.peakRssMb <= 256, `peak ${ok.peakRssMb}`);
  assert.notEqual(ok.peakRssSource, 'none');
  assert.equal(ok.memoryEnforcement, 'rss-watchdog');
  assert.equal(ok.install.status, 'not-needed');
  assert.ok(ok.staticScan && ok.staticScan.hardDetections.length === 0);
  const logsDir = join(process.env.SOLOMON_DATA_DIR as string, 'capability-search', 'trials', 'trial-pass', ok.receiptId, 'logs');
  assert.equal(ok.logsDir, logsDir);
  const acceptanceLog = readFileSync(join(logsDir, 'acceptance.log'));
  assert.equal(ok.logsSha256, sha256(acceptanceLog), 'logsSha256 addresses the captured stdout+stderr');
  assert.ok(acceptanceLog.toString('utf8').includes('TRIAL_ACCEPT_OK'));
  const saved = JSON.parse(readFileSync(join(logsDir, 'receipt.json'), 'utf8')) as TrialReceipt;
  assert.equal(saved.receiptId, ok.receiptId);
  assert.ok(!JSON.stringify(saved).toLowerCase().includes('vm-isolated'), 'no receipt claims VM isolation');
  assert.equal(existsSync(join(logsDir, '..', 'checkout')), false, 'checkout is dropped after the trial');
  assertAudited(ok);
  pass(`TRIAL-10 passing fixture: exit 0, marker seen, checkout read-only, scratch writable, network denied, peak ${ok.peakRssMb} MB (${ok.peakRssSource}), audited`);

  // TRIAL-11 the candidate's own connect attempt is refused inside containment
  const netGap = gapFor('trial-net', [process.execPath, 'net.mjs'], {}, { expectStdoutIncludes: 'CANDIDATE_NET_REFUSED' });
  const net = await runFixture(netGap);
  assert.equal(net.passed, true, `network fixture: ${net.reasons.join(' | ')}`);
  assert.equal(fixtureFetches, 1, 'the second trial at the same pinned commit reused the quarantined archive');
  pass('TRIAL-11 a candidate connecting out is refused by the kernel inside the trial');

  // TRIAL-12 a probe that connects voids the trial; no candidate code runs
  const leak = await runFixture(gapFor('trial-leak', [process.execPath, 'accept.mjs']), undefined, undefined, {
    networkProbeArgv: [process.execPath, '-e', "console.log('PROBE:CONNECTED')"],
  });
  assert.equal(leak.passed, false);
  assert.equal(leak.networkDenied, false);
  assert.equal(leak.stage, 'network-probe');
  assert.equal(leak.exitCode, null, 'the acceptance test never ran');
  assert.ok(leak.reasons.some((reason) => /containment leaked network/.test(reason)));
  assertAudited(leak);
  pass('TRIAL-12 a network probe that connects voids the trial before candidate code runs');

  // TRIAL-13 over the memory budget
  const hog = await runFixture(gapFor('trial-hog', [process.execPath, 'hog.mjs'], { memoryBudgetMb: 96 }));
  assert.equal(hog.passed, false);
  assert.equal(hog.withinBudget, false);
  assert.ok(hog.peakRssMb === null || hog.peakRssMb > 0);
  assert.ok(hog.reasons.some((reason) => /memory cap|over the 96 MB budget/.test(reason)), hog.reasons.join(' | '));
  assertAudited(hog);
  pass(`TRIAL-13 over-budget fixture rejected (withinBudget false, peak ${hog.peakRssMb} MB)`);

  // TRIAL-14 timeout
  const slow = await runFixture(gapFor('trial-slow', [process.execPath, 'slow.mjs'], {}, { timeoutMs: 1_500 }));
  assert.equal(slow.passed, false);
  assert.equal(slow.timedOut, true);
  assert.ok(slow.reasons.some((reason) => /timed out after 1500 ms/.test(reason)));
  assertAudited(slow);
  pass('TRIAL-14 a test that never finishes is killed at its timeout');

  // TRIAL-15 the static scanner's block stops the trial
  const weights = await runFixture(gapFor('trial-weights', [process.execPath, 'accept.mjs']), 'fixture-owner/trial-weights', SHA_WEIGHTS);
  assert.equal(weights.passed, false);
  assert.equal(weights.stage, 'static-scan');
  assert.equal(weights.exitCode, null);
  assert.ok(weights.reasons.some((reason) => /UNSAFE_MODEL_WEIGHT_FORMAT/.test(reason)), weights.reasons.join(' | '));
  assertAudited(weights);
  pass('TRIAL-15 a pickle-family weight file blocks the trial at the static scan');

  // TRIAL-16 dependencies only a registry can supply: honest "not approved"
  const needs = await runFixture(gapFor('trial-deps', [process.execPath, 'accept.mjs'], {}, { expectStdoutIncludes: 'TRIAL_DEPS_OK' }), 'fixture-owner/trial-needs-deps', SHA_NEEDS_DEPS);
  assert.equal(needs.passed, false);
  assert.equal(needs.install.status, 'blocked-needs-registry');
  assert.ok(needs.reasons.includes('install needs registry network — not approved'), needs.reasons.join(' | '));
  assertAudited(needs);
  pass('TRIAL-16 an install that needs registry network is recorded as not approved, never fetched');

  console.log(`CAPABILITY_TRIAL_SANDBOX_PASS · ${passed} checks · contained (${host.containment}), no VM · refusals run nothing · network denied · memory watchdog · audited`);
}

main().then(() => {
  // Exit on our own only if some imported module left a handle open; never cut stdout short otherwise.
  setTimeout(() => process.exit(process.exitCode ?? 0), 2_000).unref();
}).catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Isolated runtime root (vault, data, logs) BEFORE the scout/vault modules load;
// everything below is imported dynamically so it opens under this root.
const runtimeRoot = initMetaGovernanceTestRuntime('capability-scout-');
delete process.env.GITHUB_TOKEN;
delete process.env.SOLOMON_CAPABILITY_SCOUT_ENABLED;

async function main(): Promise<void> {
  const { CORE_CAPABILITY_TARGETS, licenseMayAcquire, licenseMayAutoStage, scoutLicenceOwnerReview, startLaunchCapabilityScout } = await import('../../server/src/runtime/capability-scout.js');
  const { isOpenSourceMaintenanceTarget } = await import('../../server/src/runtime/internet-governance.js');

  assert.equal(licenseMayAutoStage('MIT'), true);
  assert.equal(licenseMayAutoStage('Apache-2.0'), true);
  // One licence truth (candidateLicenceClass → classifyCodeLicence): weak copyleft is never auto-staged as if
  // it were permissive, but it still stages at a file/package boundary (axe-core) and is flagged for review.
  assert.equal(licenseMayAutoStage('MPL-2.0'), false);
  assert.equal(licenseMayAutoStage('GPL-3.0'), false);
  assert.equal(licenseMayAutoStage('NOASSERTION'), false);
  assert.equal(licenseMayAutoStage(undefined), false);
  assert.equal(licenseMayAcquire('MPL-2.0', false), true, 'axe-core (MPL-2.0) still stages at a file boundary');
  assert.equal(licenseMayAcquire('GPL-3.0', true), true);
  assert.equal(licenseMayAcquire('AGPL-3.0', true), true, 'AGPL services still stage across a process boundary');
  assert.equal(licenseMayAcquire('GPL-3.0', false), false);
  assert.equal(licenseMayAcquire('NOASSERTION', true), false, 'an unread licence is never acquired');
  assert.equal(scoutLicenceOwnerReview('MIT'), null);
  assert.equal(scoutLicenceOwnerReview('MPL-2.0')?.licenceClass, 'weak-copyleft');
  assert.equal(scoutLicenceOwnerReview('AGPL-3.0')?.licenceClass, 'copyleft');
  assert.equal(scoutLicenceOwnerReview(undefined)?.licenceClass, 'unknown');
  assert.equal(isOpenSourceMaintenanceTarget('https://api.github.com/repos/openaleph/openaleph'), true);
  assert.equal(isOpenSourceMaintenanceTarget('https://codeload.github.com/openaleph/openaleph/tar.gz/main'), true);
  assert.equal(isOpenSourceMaintenanceTarget('https://github.com/openaleph/openaleph'), false);
  assert.equal(isOpenSourceMaintenanceTarget('https://example.com/api.github.com'), false);

  assert.ok(CORE_CAPABILITY_TARGETS.some((target) => target.id === 'ltx-video' && target.heavyweight));
  assert.ok(CORE_CAPABILITY_TARGETS.some((target) => target.id === 'cogvideox-fun' && target.heavyweight));
  assert.ok(CORE_CAPABILITY_TARGETS.some((target) => target.id === 'openaleph' && target.heavyweight));
  assert.ok(CORE_CAPABILITY_TARGETS.some((target) => target.id === 'mempalace'
    && target.repository === 'MemPalace/mempalace'
    && target.engine === 'memory-retrieval'
    && target.heavyweight !== true));
  for (const id of ['promptfoo','dangerzone','opentelemetry-js','axe-core','lighthouse']) {
    assert.ok(CORE_CAPABILITY_TARGETS.some((target) => target.id === id), `missing approved ${id} capability target`);
  }
  assert.ok(CORE_CAPABILITY_TARGETS.some((target) => target.id === 'dangerzone' && target.heavyweight));
  assert.ok(CORE_CAPABILITY_TARGETS.some((target) => target.id === 'lighthouse' && target.heavyweight));
  assert.ok(CORE_CAPABILITY_TARGETS.every((target) => /^[^/]+\/[^/]+$/.test(target.repository)));

  // --- GitHub token resolution: vault → legacy scope → GITHUB_TOKEN → anonymous ---
  // fetch is stubbed (no network): every repo answers archived, so nothing downloads.
  // Assertions compare values but never print them, so a failure cannot leak a token.
  const { initDb } = await import('../../server/src/storage/db.js');
  initDb();
  const { storeGithubCredential } = await import('../../server/src/connectors/live-capability-probes.js');
  const { LOCAL_PRIMARY_TENANT } = await import('../../server/src/runtime/tenant-constants.js');

  const VAULT_TOKEN = 'ghp_' + 'V'.repeat(36);
  const ENV_TOKEN = 'ghp_' + 'E'.repeat(36);

  const seen: Array<string | null> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get('authorization'));
    if (String(input).includes('/search/repositories')) return Response.json({ items: [] });
    return Response.json({ archived: true, license: { spdx_id: 'MIT' }, default_branch: 'main', pushed_at: '2026-01-01T00:00:00Z' });
  }) as typeof fetch;

  let captured = '';
  const tap = (stream: NodeJS.WriteStream) => {
    const write = stream.write.bind(stream);
    stream.write = ((chunk: unknown, ...rest: unknown[]) => { captured += String(chunk); return (write as (...args: unknown[]) => boolean)(chunk, ...rest); }) as typeof stream.write;
  };
  tap(process.stdout);
  tap(process.stderr);

  async function scanAuthorizations(): Promise<Array<string | null>> {
    seen.length = 0;
    await startLaunchCapabilityScout();
    return [...seen];
  }

  const expectedRequests = CORE_CAPABILITY_TARGETS.length + 1;

  const anonymous = await scanAuthorizations();
  assert.ok(anonymous.length === expectedRequests, 'scout made one request per target plus discovery');
  assert.ok(anonymous.every((value) => value === null), 'no token anywhere: scout sends no Authorization header');

  process.env.GITHUB_TOKEN = ENV_TOKEN;
  const fromEnv = await scanAuthorizations();
  assert.ok(fromEnv.length === expectedRequests && fromEnv.every((value) => value === `Bearer ${ENV_TOKEN}`), 'GITHUB_TOKEN is the last-resort fallback');

  storeGithubCredential({ tenantId: LOCAL_PRIMARY_TENANT, token: VAULT_TOKEN, actorId: 'capability-scout-test' });
  const fromVault = await scanAuthorizations();
  assert.ok(fromVault.length === expectedRequests && fromVault.every((value) => value === `Bearer ${VAULT_TOKEN}`), 'vault-sealed token is sent as Bearer and outranks GITHUB_TOKEN');

  // Nothing the scout logged or persisted carries either token in clear text.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const leaked = (text: string) => text.includes(VAULT_TOKEN) || text.includes(ENV_TOKEN);
  assert.ok(!leaked(captured), 'scout console output never contains a token');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
  const leakingFiles = files(runtimeRoot).filter((path) => leaked(readFileSync(path, 'latin1')));
  assert.ok(leakingFiles.length === 0, `token found in clear text on disk: ${leakingFiles.join(', ')}`);

  console.log(`CAPABILITY_SCOUT_PASS · ${CORE_CAPABILITY_TARGETS.length} curated capability tracks · governed open-source staging · GitHub token vault→env→anonymous, never logged`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

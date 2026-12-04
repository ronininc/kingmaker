import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixtureRoot = mkdtempSync(join(tmpdir(), 'solomon-self-build-source-'));
const dataRoot = mkdtempSync(join(tmpdir(), 'solomon-self-build-data-'));
const workspacesRoot = mkdtempSync(join(tmpdir(), 'solomon-self-build-workspaces-'));
mkdirSync(join(fixtureRoot, 'server'), { recursive: true });
writeFileSync(join(fixtureRoot, 'server', 'package.json'), JSON.stringify({
  private: true,
  type: 'module',
  scripts: { build: 'node verify.mjs' },
}, null, 2));
writeFileSync(join(fixtureRoot, 'server', 'engine.mjs'), 'export const ready = false;\n');
writeFileSync(join(fixtureRoot, 'server', 'verify.mjs'), `
const { ready } = await import('./engine.mjs?proof=' + Date.now());
if (ready !== true) {
  console.error('engine is not ready');
  process.exit(1);
}
console.log('fixture engine build PASS');
`);

const git = (args: string[]) => execFileSync('git', args, { cwd: fixtureRoot, stdio: 'ignore' });
git(['init', '-q']);
git(['config', 'user.email', 'solomon-self-build@test.invalid']);
git(['config', 'user.name', 'Solomon Self Build Test']);
git(['add', '-A']);
git(['commit', '-q', '-m', 'fixture baseline']);

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = dataRoot;
process.env.SOLOMON_SELF_BUILD_REPO_ROOT = fixtureRoot;
process.env.SOLOMON_SELF_BUILD_WORKSPACES_DIR = workspacesRoot;
process.env.SOLOMON_SELF_BUILD_ALLOW_UNCONTAINED_TESTS = 'true';
process.env.SOLOMON_SELF_BUILD_LIFECYCLE = 'CONSTRUCTION';
process.env.SOLOMON_SELF_BUILD_AUTHORITY_MODE = 'LOCAL_OWNER';
process.env.SOLOMON_SELF_BUILD_RETRY_MS = '10';

async function main() {
const runtime = await import('../../server/src/runtime/self-build-runtime.js');

async function waitForState(runId: string, expected: string[], tenantId = 'tenant-a', userId = 'owner-a') {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const run = runtime.getSelfBuildRun(tenantId, userId, runId);
    if (expected.includes(run.state)) return run;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${expected.join(', ')}.`);
}

const local = runtime.startSelfBuildRun({
  tenantId: 'tenant-a',
  userId: 'owner-a',
  objective: 'Repair the fixture engine so its required build proof passes.',
  affectedFiles: ['server/engine.mjs'],
  validationProfiles: ['server-build'],
  operatorChanges: { 'server/engine.mjs': 'export const ready = true;\n' },
});
const localValidated = await waitForState(local.runId, ['CANDIDATE_VALIDATED', 'BLOCKED']);
assert.equal(localValidated.state, 'CANDIDATE_VALIDATED');
assert.equal(localValidated.recentPasses[0]?.validationPassed, true);
assert.equal(localValidated.recentPasses[0]?.changedFiles.join(','), 'server/engine.mjs');
assert.ok(localValidated.patchSha256);
console.log('PASS SB-01 candidate changes happen in a detached workspace and must pass executable validation');

assert.throws(
  () => runtime.getSelfBuildRun('tenant-b', 'owner-a', local.runId),
  /not found|does not belong/i,
);
assert.throws(
  () => runtime.promoteSelfBuildRun('tenant-a', 'owner-a', local.runId, { operatorConfirmed: false }),
  /confirmation is required/i,
);
const promoted = runtime.promoteSelfBuildRun('tenant-a', 'owner-a', local.runId, { operatorConfirmed: true });
assert.equal(promoted.state, 'PROMOTED');
assert.match(readFileSync(join(fixtureRoot, 'server', 'engine.mjs'), 'utf8'), /ready = true/);
const rolledBack = runtime.rollbackPromotedSelfBuildRun('tenant-a', 'owner-a', local.runId, { operatorConfirmed: true });
assert.equal(rolledBack.state, 'ROLLED_BACK');
assert.match(readFileSync(join(fixtureRoot, 'server', 'engine.mjs'), 'utf8'), /ready = false/);
console.log('PASS SB-02 tenant isolation, explicit promotion, exact file hashes, and rollback are enforced');

process.env.SOLOMON_SELF_BUILD_LIFECYCLE = 'KINGMAKER_SEALED';
process.env.SOLOMON_RUNTIME_IDENTITY = 'SOLOMON';
assert.throws(() => runtime.startSelfBuildRun({
  tenantId: 'tenant-a',
  userId: 'owner-a',
  objective: 'Attempt to replace the self-build authority boundary itself.',
  affectedFiles: ['server/src/runtime/self-build-runtime.ts'],
  operatorChanges: { 'server/src/runtime/self-build-runtime.ts': 'export {};\n' },
}), /authority boundary is sealed/i);
process.env.SOLOMON_SELF_BUILD_LIFECYCLE = 'CONSTRUCTION';
console.log('PASS SB-03 authority files remain upgradeable during construction and become immutable only after explicit commissioning');

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
process.env.SOLOMON_SELF_BUILD_AUTHORITY_MODE = 'KINGMAKER_ONLY';
process.env.SOLOMON_KINGMAKER_APPROVAL_PUBLIC_KEY_BASE64 = Buffer.from(
  publicKey.export({ type: 'spki', format: 'pem' }),
).toString('base64');
const kingmaker = runtime.startSelfBuildRun({
  tenantId: 'tenant-a',
  userId: 'owner-a',
  objective: 'Repair the fixture under Kingmaker-only promotion authority.',
  affectedFiles: ['server/engine.mjs'],
  validationProfiles: ['server-build'],
  operatorChanges: { 'server/engine.mjs': 'export const ready = true;\n' },
});
const kingmakerValidated = await waitForState(kingmaker.runId, ['CANDIDATE_VALIDATED', 'BLOCKED']);
assert.equal(kingmakerValidated.state, 'CANDIDATE_VALIDATED');
assert.throws(
  () => runtime.promoteSelfBuildRun('tenant-a', 'owner-a', kingmaker.runId, { operatorConfirmed: true }),
  /valid Kingmaker signature/i,
);
const promoteSignature = sign(
  null,
  Buffer.from(runtime.buildKingmakerApprovalPayload(kingmakerValidated, 'PROMOTE')),
  privateKey,
).toString('base64');
const kingmakerPromoted = runtime.promoteSelfBuildRun('tenant-a', 'owner-a', kingmaker.runId, {
  kingmakerSignatureBase64: promoteSignature,
});
assert.equal(kingmakerPromoted.state, 'PROMOTED');
const rollbackSignature = sign(
  null,
  Buffer.from(runtime.buildKingmakerApprovalPayload(kingmakerPromoted, 'ROLLBACK')),
  privateKey,
).toString('base64');
const kingmakerRolledBack = runtime.rollbackPromotedSelfBuildRun('tenant-a', 'owner-a', kingmaker.runId, {
  kingmakerSignatureBase64: rollbackSignature,
});
assert.equal(kingmakerRolledBack.state, 'ROLLED_BACK');
console.log('PASS SB-04 Kingmaker-only mode requires an Ed25519 signature bound to the exact patch and action');

process.env.SOLOMON_SELF_BUILD_LIFECYCLE = 'KINGMAKER_SEALED';
process.env.SOLOMON_RUNTIME_IDENTITY = 'KINGMAKER';
process.env.SOLOMON_SELF_BUILD_AUTHORITY_MODE = 'LOCAL_OWNER';
assert.equal(runtime.resolveSelfBuildAuthorityMode(), 'SELF_MODIFICATION_DISABLED');
assert.throws(() => runtime.startSelfBuildRun({
  tenantId: 'tenant-a',
  userId: 'owner-a',
  objective: 'A Kingmaker clone must never be able to rewrite itself.',
  affectedFiles: ['server/engine.mjs'],
  operatorChanges: { 'server/engine.mjs': 'export const ready = true;\n' },
}), /self-modification disabled/i);
console.log('PASS SB-05 KINGMAKER runtime identity overrides configuration and cannot self-modify');

console.log(JSON.stringify({
  status: 'SELF_BUILD_RUNTIME_PASS',
  checks: 5,
  sourceMutationByModelDirectly: false,
  automaticCommitPushDeploy: false,
  kingmakerSelfModification: false,
}));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

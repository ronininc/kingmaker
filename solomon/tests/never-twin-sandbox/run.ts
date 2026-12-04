import assert from 'node:assert/strict';
import { openNeverTwinRefactor, readNeverTwinWebEvidence, rollBackNeverTwinRefactor, runNeverTwinRefactorLoop } from '../../server/src/runtime/never-twin-sandbox.js';
import { gatherRuntimeEngineContributions } from '../../server/src/runtime/runtime-engine-ensemble.js';

async function main(): Promise<void> {
const branch = openNeverTwinRefactor({ tenantId: 'primary', userId: 'operator', correction: 'Keep the layout, but rebuild the navigation around voice.', activeSurfaceKind: 'website', activeState: { version: 1, nav: 'click' } });
assert.equal(branch.liveStateFrozen, true);
assert.equal(branch.rollbackAvailable, true);
assert.match(branch.sandboxInstanceId, /^never_sandbox_/);
assert.match(branch.checkpointDigest, /^[a-f0-9]{64}$/);
assert.equal(branch.correctionIsAuthority, true);
assert.equal(branch.webContentAuthority, 'EVIDENCE_ONLY');
assert.equal(branch.mutationMode, 'TESTED_DELTA_ONLY');
assert.equal(branch.activationAuthority, 'USER');

const ensemble = gatherRuntimeEngineContributions('change that', { neverTwinRefactor: branch });
assert.equal(ensemble.contributions.find((item) => item.engineId === 'digital-twin')?.relevance, 1);
assert.equal(ensemble.contributions.find((item) => item.engineId === 'sandbox')?.relevance, 1);
assert.equal(ensemble.contributions.find((item) => item.engineId === 'evidence')?.relevance, 1);

await readNeverTwinWebEvidence(branch, ['https://public.example/design', 'http://127.0.0.1/private'], async (url) => url.includes('127.0.0.1')
  ? { ok: false, code: 'PRIVATE_ADDRESS', reason: 'private address refused', url }
  : { ok: true, url, requestedUrl: url, status: 200, contentType: 'text/html', body: '<main>Voice navigation pattern</main>', truncated: false, redirectChain: [], resolvedIp: '203.0.113.8', byteLength: 37 });
assert.equal(branch.evidence.length, 2);
assert.equal(branch.evidence[0]?.accepted, true);
assert.equal(branch.evidence[1]?.refusalCode, 'PRIVATE_ADDRESS');
assert.equal(branch.evidence[0]?.excerpt?.includes('Voice navigation pattern'), true, 'public page content must enter the twin as bounded evidence text');

const frozenCheckpoint = branch.checkpointDigest;
const discarded: string[] = [];
await runNeverTwinRefactorLoop({
  branch,
  correction: 'Keep the layout, but rebuild the navigation around voice.',
  handlers: {
    buildDelta: async ({ evidence, branch: snapshot }) => ({ nav: 'voice', sourceCount: evidence.filter((item) => item.accepted).length, sandbox: snapshot.sandboxInstanceId, attempt: snapshot.attempt }),
    validateDelta: async ({ attempt, candidate }) => ({ passed: attempt === 2, proof: { attempt, voiceTarget: candidate.nav === 'voice' }, reason: 'first candidate missed the spoken focus loop' }),
    discardDelta: async ({ reason }) => { discarded.push(reason); },
    activateDelta: async ({ candidate }) => ({ activatedState: candidate }),
  },
});
assert.equal(branch.status, 'ACTIVATED');
assert.equal(branch.attempt, 2);
assert.equal(discarded.length, 1);
assert.equal(branch.checkpointDigest, frozenCheckpoint, 'the live checkpoint must survive failed candidates and activation');
assert.notEqual(branch.activatedDigest, branch.checkpointDigest);

rollBackNeverTwinRefactor(branch);
assert.equal(branch.status, 'ROLLED_BACK');
assert.equal(branch.activatedDigest, branch.checkpointDigest);

console.log('NEVER_TWIN_SANDBOX_PASS · barge-in opens a separate sandbox, reads screened public web evidence, loops failed deltas, activates proof, and rolls back');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

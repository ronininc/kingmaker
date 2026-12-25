// Tests for the pin registry contract. The method that uses it, and the gate in front of a local model, are JavaScript here
// (lib/abliterate-model.mjs, lib/governance-spine.mjs) and are tested in test/heretic-contract.test.mjs.

import {
  createEmptyPinRegistry,
  pinModelVersion,
  resolvePinnedModel,
  revokeModelPin,
} from '../contracts/model-pin-registry';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`  ok: ${msg}`);
}

async function testPinRegistry(): Promise<void> {
  console.log('pin registry:');
  let reg = createEmptyPinRegistry();

  // No pin -> unresolvable. Kingmaker must refuse unpinned weights.
  assert(resolvePinnedModel(reg, 'writer-27b-altered') === null, 'unpinned modelId resolves to null');

  reg = pinModelVersion(reg, {
    modelId: 'writer-27b-altered',
    pinnedSha256: 'aaa111',
    baseModelSha256: 'base999',
    baseModelSource: 'maker/writer-27b',
    pinnedAt: '2026-10-16T00:00:00Z',
    pinnedBy: 'FOUNDER',
    tapReference: 'tap-001',
    engagementJustification: 'pen-test engagement 7',
    hardwareDesignation: 'spark-01',
    toolVersion: 'heretic-llm 1.4.0',
  });

  const pin = resolvePinnedModel(reg, 'writer-27b-altered');
  assert(pin !== null && pin.pinnedSha256 === 'aaa111', 'active pin resolves');

  // Pinning a new version supersedes the old one — exactly one ACTIVE pin.
  reg = pinModelVersion(reg, {
    modelId: 'writer-27b-altered',
    pinnedSha256: 'bbb222',
    baseModelSha256: 'base999',
    baseModelSource: 'maker/writer-27b',
    pinnedAt: '2026-10-17T00:00:00Z',
    pinnedBy: 'FOUNDER',
    tapReference: 'tap-002',
    engagementJustification: 'pen-test engagement 8',
    hardwareDesignation: 'spark-01',
    toolVersion: 'heretic-llm 1.4.0',
  });
  const pin2 = resolvePinnedModel(reg, 'writer-27b-altered');
  assert(pin2 !== null && pin2.pinnedSha256 === 'bbb222', 'new pin supersedes old');
  const activeCount = reg.pins.filter(
    (p) => p.modelId === 'writer-27b-altered' && p.status === 'ACTIVE',
  ).length;
  assert(activeCount === 1, 'exactly one ACTIVE pin per modelId');

  // Revocation makes the model unloadable.
  reg = revokeModelPin(reg, 'writer-27b-altered');
  assert(resolvePinnedModel(reg, 'writer-27b-altered') === null, 'revoked pin resolves to null');
}

async function main(): Promise<void> {
  await testPinRegistry();
  console.log('\nAll pin registry tests passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

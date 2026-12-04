#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { executeGovernedSandbox, verifySandboxArtifacts } from '../../server/src/runtime/solomon-sandbox-verification.js';

async function main(): Promise<void> {
  const policy = { profile: 'SECURITY_ANALYSIS' as const, networkMode: 'DENY' as const, allowedTargets: [], maxRuntimeMs: 1000, maxMemoryMb: 512, writableRoots: ['/tmp/bounded'], retainArtifacts: true };
  const blocked = await executeGovernedSandbox({ runId: 'run-sandbox', policy, commandId: 'attack-real-target', inputArtifacts: [], requestedNetworkTargets: ['example.com'], requestedWritableRoots: [] }, async () => ({ status: 'PASSED', outputArtifacts: [], observations: [], elapsedMs: 1 }));
  assert.equal(blocked.status, 'BLOCKED');
  assert.match(blocked.reason ?? '', /NETWORK_DENIED/);
  const scene = { artifactId: 'scene-1', kind: 'SCENE' as const, uri: 'memory://scene' };
  const passed = await executeGovernedSandbox({ runId: 'run-sandbox', policy, commandId: 'bounded-attack', inputArtifacts: [scene], requestedNetworkTargets: [], requestedWritableRoots: ['/tmp/bounded'] }, async () => ({ status: 'PASSED', outputArtifacts: [scene], observations: ['attack stayed inside twin'], elapsedMs: 1 }));
  const unproven = verifySandboxArtifacts({ runId: 'run-sandbox', artifacts: [scene], producedBy: 'GODOT', sandboxReceipt: passed, tests: [{ testId: 'visual', kind: 'VISUAL', required: true, passed: true, evidenceIds: [], detail: 'claimed pass without pixels' }] });
  assert.equal(unproven.verified, false);
  assert.equal(unproven.artifacts[0].truthState, 'TESTED');
  const proven = verifySandboxArtifacts({ runId: 'run-sandbox', artifacts: [scene], producedBy: 'GODOT', sandboxReceipt: passed, tests: [{ testId: 'visual', kind: 'VISUAL', required: true, passed: true, evidenceIds: ['pixel-diff-1'], detail: 'pixels changed as commanded' }, { testId: 'security', kind: 'SECURITY', required: true, passed: true, evidenceIds: ['containment-1'], detail: 'network denied' }] });
  assert.equal(proven.verified, true);
  assert.equal(proven.artifacts[0].truthState, 'VERIFIED');
  assert.equal(proven.artifacts[0].manipulatable, true);
  console.log('SOLOMON_SANDBOX_VERIFICATION PASS · policy containment and evidence-required promotion proven');
}
main().catch((error) => { console.error(error); process.exit(1); });

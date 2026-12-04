#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { executeTitanStack, planTitanStackRun, unavailableTitanAdapter, type TitanStackAdapter } from '../../server/src/runtime/titan-stack-coordinator.js';
import type { TitanStackMember } from '../../contracts/solomon-runtime-architecture.js';

const makeAdapter = (member: TitanStackMember): TitanStackAdapter => ({
  status: () => ({ member, available: true, runtimeId: `runtime-${member}`, capabilities: ['execute'], reason: 'test runtime ready' }),
  execute: async ({ stackRun }) => ({ member, status: 'PRODUCED', artifacts: [{ artifactId: `${member}-artifact`, kind: member === 'GODOT' ? 'SCENE' : 'RUNTIME_MANIFEST', uri: `memory://${member}/${stackRun.titanRunId}` }], observations: [`${member} observed output`], suggestions: [`${member} suggests one revision`] }),
});
async function main(): Promise<void> {
  const bundle = { bundleId: 'bundle-stack', runId: 'run-stack', sourceArtifacts: [], sceneArtifacts: [{ artifactId: 'scene', kind: 'SCENE' as const, uri: '/project/main.tscn' }], engineScriptArtifacts: [], configurationArtifacts: [], testHarnessArtifacts: [], securityHarnessArtifacts: [], targetCapabilityIds: ['codegen','titan-stack','interactive-runtime','investigative-intelligence'], executionInstructions: [], truthConstraints: [] };
  const adapters = [makeAdapter('TITAN'), makeAdapter('BLENDER'), makeAdapter('OPENALEPH'), makeAdapter('GODOT')];
  const plan = planTitanStackRun({ runId: 'run-stack', bundle, adapters });
  assert.deepEqual(plan.selectedEngines.map((engine) => engine.member), ['TITAN','GODOT','OPENALEPH']);
  const executed = await executeTitanStack(plan, bundle, adapters);
  assert.equal(executed.readyForSandboxTesting, true);
  assert.equal(executed.verified, false, 'Titan execution cannot self-verify');
  assert.equal(executed.memberResults[0].member, 'TITAN', 'Titan must coordinate before member execution');
  assert.equal(executed.suggestions.length, 3);

  const unavailable = [makeAdapter('TITAN'), makeAdapter('BLENDER'), unavailableTitanAdapter('OPENALEPH', 'OpenAleph service is not reachable'), makeAdapter('GODOT')];
  const honest = await executeTitanStack(planTitanStackRun({ runId: 'run-stack', bundle, adapters: unavailable }), bundle, unavailable);
  assert.equal(honest.readyForSandboxTesting, false);
  assert.equal(honest.memberResults.find((result) => result.member === 'OPENALEPH')?.status, 'UNAVAILABLE');
  assert.match(honest.memberResults.find((result) => result.member === 'OPENALEPH')?.reason ?? '', /not reachable/);
  console.log('TITAN_STACK_COORDINATOR PASS · parent coordination, multi-engine suggestions, and honest OpenAleph unavailable state proven');
}
main().catch((error) => { console.error(error); process.exit(1); });

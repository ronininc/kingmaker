#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { getSolomonEngineCatalog, resolveSolomonEngineInstallation } from '../../server/src/runtime/engine-installation.js';

function check(id: string, condition: boolean, detail: string): void {
  if (!condition) throw new Error(`${id} failed: ${detail}`);
  console.log(`PASS ${id} ${detail}`);
}

const device = { platform: 'darwin' as const, architecture: 'arm64', memoryGb: 64, gpuAvailable: true };
const catalog = getSolomonEngineCatalog();
const allIds = catalog.engines.map((engine) => engine.id);
const compatibleIds = catalog.engines.filter((engine) => engine.platforms.includes(device.platform)).map((engine) => engine.id);

const full = resolveSolomonEngineInstallation({
  profile: 'DEFAULT_FULL',
  device,
  availableEngineIds: allIds,
});
check('ENG-01', full.engines.every((engine) => engine.selected), 'default profile selects the complete Solomon engine catalog');
check('ENG-02', full.summary.ready === allIds.length, 'installed engines resolve local-ready or distributed-ready without coordinator-only blocking');
check('ENG-03', full.engines.every((engine) => engine.ownership === 'SOLOMON_CORE' || engine.ownership === 'SOLOMON_MANAGED'), 'every engine is owned by the Solomon capability contract');
check('ENG-03A', allIds.includes('titan.stack'), 'Titan parent coordinator is a required core capability');
check('ENG-03B', allIds.includes('intelligence.openaleph'), 'OpenAleph is a first-class shared intelligence engine');
check('ENG-03C', catalog.engines.find((engine) => engine.id === 'intelligence.openaleph')?.domain === 'INTELLIGENCE', 'OpenAleph is not misclassified as a visual renderer');
const godsEyeIntel = catalog.engines.find((engine) => engine.id === 'intelligence.gods-eye');
check('ENG-03D', godsEyeIntel?.domain === 'INTELLIGENCE' && godsEyeIntel?.fallbackEngineId === 'internet.native', "God's Eye geospatial intelligence is an INTELLIGENCE engine that degrades to native internet");
const godsEyeGlobe = catalog.engines.find((engine) => engine.id === 'spatial.gods-eye');
check('ENG-03E', godsEyeGlobe?.domain === 'SPATIAL' && godsEyeGlobe?.fallbackEngineId === 'spatial.babylon', "God's Eye real-Earth globe is a SPATIAL renderer complementary to spatial.godot (both fall back to Babylon)");

const custom = resolveSolomonEngineInstallation({
  profile: 'ADVANCED_CUSTOM',
  selectedEngineIds: ['titan.blender'],
  device,
  availableEngineIds: allIds,
});
check('ENG-04', custom.engines.find((engine) => engine.engineId === 'titan.blender')?.selected === true, 'advanced profile includes explicitly selected optional engines');
check('ENG-05', custom.engines.find((engine) => engine.engineId === 'core.governance')?.selected === true, 'advanced profile cannot remove the governed core');
check('ENG-06', custom.engines.find((engine) => engine.engineId === 'spatial.godot')?.state === 'NOT_SELECTED', 'advanced profile can omit an optional heavyweight engine');

const constrained = resolveSolomonEngineInstallation({
  profile: 'DEFAULT_FULL',
  device: { platform: 'win32', architecture: 'x64', memoryGb: 4, gpuAvailable: false },
  availableEngineIds: allIds,
});
check('ENG-07', constrained.engines.find((engine) => engine.engineId === 'titan.blender')?.state === 'DISTRIBUTED_RUNTIME_READY', 'installed heavyweight engines route to compatible workers instead of being disabled by coordinator hardware');
check('ENG-08', constrained.engines.find((engine) => engine.engineId === 'spatial.dimos')?.state === 'DISTRIBUTED_RUNTIME_READY', 'installed platform-specific engines remain available through compatible distributed workers');
check('ENG-09', constrained.engines.filter((engine) => engine.state === 'BUNDLED_READY' || engine.state === 'MANAGED_RUNTIME_READY').every((engine) => !engine.reasons.some((reason) => /not supported|requires/i.test(reason))), 'local-ready and distributed-ready states remain distinct');

const withoutGodsEye = resolveSolomonEngineInstallation({
  profile: 'DEFAULT_FULL',
  device,
  availableEngineIds: allIds.filter((id) => id !== 'intelligence.gods-eye' && id !== 'spatial.gods-eye'),
});
check('ENG-12', withoutGodsEye.engines.find((engine) => engine.engineId === 'intelligence.gods-eye')?.state === 'DEGRADED_FALLBACK', "an un-provisioned God's Eye preserves geospatial capability through native internet instead of vanishing");
check('ENG-13', withoutGodsEye.engines.find((engine) => engine.engineId === 'spatial.gods-eye')?.state === 'DEGRADED_FALLBACK', "an un-provisioned God's Eye globe preserves spatial evidence rendering through Babylon");

const first = resolveSolomonEngineInstallation({ profile: 'DEFAULT_FULL', device, availableEngineIds: allIds });
const second = resolveSolomonEngineInstallation({ profile: 'DEFAULT_FULL', device, availableEngineIds: [...allIds].reverse() });
assert.equal(first.planDigest, second.planDigest);
check('ENG-10', first.planDigest.length === 64, 'installation plan digest is deterministic');

assert.throws(
  () => resolveSolomonEngineInstallation({ profile: 'ADVANCED_CUSTOM', selectedEngineIds: ['unknown.engine'], device }),
  /UNKNOWN_ENGINE_SELECTION/,
);
check('ENG-11', true, 'unknown engine selections fail closed');

console.log(`\nSOLOMON ENGINE INSTALLATION: 15/15 passed`);

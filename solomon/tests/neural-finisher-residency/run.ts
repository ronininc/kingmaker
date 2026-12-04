// PROOF: neural-finisher residency — LTX-2B is the one PRIMARY finisher; Wan-VACE is MESH_ONLY
// (selectable on a distributed CUDA node, never default-declared on the primary/local node);
// CogVideoX-Fun + AnimateDiff + ControlNet are RETIRED off the primary node by default (not
// probed/installed there) and stay reachable only behind an explicit opt-in env.
//
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/neural-finisher-residency/run.ts
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ADAPTER_RESIDENCY_TIERS,
  RETIRED_VIDEO_ADAPTERS_OPT_IN_ENV,
  defaultResidencyAdapters,
  isPrimaryVideoNode,
  selectDistributedVideoTarget,
  type VideoComputeNode,
  type SovereignVideoTask,
} from '../../server/src/runtime/sovereign-video-engine.js';
import { getLocalAvailableEngineIds } from '../../server/src/runtime/engine-installation.js';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

check('tier map: LTX_VIDEO=PRIMARY, WAN_VACE=MESH_ONLY, Cog/AnimateDiff=RETIRED', () => {
  assert.deepEqual(ADAPTER_RESIDENCY_TIERS, {
    LTX_VIDEO: 'PRIMARY',
    WAN_VACE: 'MESH_ONLY',
    COGVIDEOX_FUN: 'RETIRED',
    ANIMATEDIFF_CONTROLNET: 'RETIRED',
  });
});

check('primary node (darwin/MPS/<9GB) default registry = [LTX_VIDEO] only', () => {
  const primaryNode = { platform: 'darwin' as const };
  assert.equal(isPrimaryVideoNode(primaryNode), true);
  const registry = defaultResidencyAdapters(primaryNode, {});
  assert.deepEqual(registry, ['LTX_VIDEO']);
});

check('mesh node (isolated-cluster) default registry adds WAN_VACE, still excludes retired', () => {
  const meshNode = { platform: 'isolated-cluster' as const };
  assert.equal(isPrimaryVideoNode(meshNode), false);
  const registry = defaultResidencyAdapters(meshNode, {});
  assert.deepEqual(new Set(registry), new Set(['LTX_VIDEO', 'WAN_VACE']));
});

check('retired adapters reachable on ANY node only with explicit opt-in env', () => {
  const primaryNode = { platform: 'darwin' as const };
  const meshNode = { platform: 'isolated-cluster' as const };
  const optedIn = { [RETIRED_VIDEO_ADAPTERS_OPT_IN_ENV]: '1' };
  assert.deepEqual(new Set(defaultResidencyAdapters(primaryNode, optedIn)), new Set(['LTX_VIDEO', 'COGVIDEOX_FUN', 'ANIMATEDIFF_CONTROLNET']));
  assert.deepEqual(new Set(defaultResidencyAdapters(meshNode, optedIn)), new Set(['LTX_VIDEO', 'WAN_VACE', 'COGVIDEOX_FUN', 'ANIMATEDIFF_CONTROLNET']));
});

check('Wan-VACE still selectable via selectDistributedVideoTarget on a distributed CUDA mesh node', () => {
  const task: SovereignVideoTask = {
    taskId: 't-wan-mesh', tenantId: 'tenant-1', operatorId: 'op-1',
    operation: 'LOCALIZED_EDIT', prompt: 'edit the shot', controls: ['MASK', 'KEYFRAME'],
    classified: true, allowNetwork: false, qualityTier: 'FINAL',
  };
  const nodes: VideoComputeNode[] = [
    { nodeId: 'solomon-coordinator', platform: 'darwin', memoryGb: 8, gpuKind: 'MPS', installedAdapters: ['LTX_VIDEO'], materializedAdapters: ['LTX_VIDEO'] },
    {
      nodeId: 'sanctum-gpu-01', platform: 'isolated-cluster', memoryGb: 64, gpuKind: 'CUDA', gpuMemoryGb: 24,
      installedAdapters: ['WAN_VACE'], materializedAdapters: ['WAN_VACE'],
    },
  ];
  const decision = selectDistributedVideoTarget(task, nodes);
  assert.equal(decision.selected, 'WAN_VACE');
  assert.equal(decision.computeNodeId, 'sanctum-gpu-01');
});

// ── engine-installation.ts: the install-probe genuinely skips Cog/AnimateDiff/ControlNet on the
// primary by default, and only probes them (finding real files) once opted in. Real filesystem
// fixtures, not an accidental pass from missing directories. ──────────────────────────────────
const fixtureRoot = mkdtempSync(join(tmpdir(), 'neural-finisher-residency-'));
const cogRoot = join(fixtureRoot, 'videox-fun');
const animateDiffRoot = join(fixtureRoot, 'animatediff');
const controlNetRoot = join(fixtureRoot, 'controlnet');
mkdirSync(cogRoot, { recursive: true });
mkdirSync(join(animateDiffRoot, 'scripts'), { recursive: true });
mkdirSync(join(controlNetRoot, 'cldm'), { recursive: true });
writeFileSync(join(cogRoot, 'pyproject.toml'), '[project]\n');
writeFileSync(join(animateDiffRoot, 'scripts', 'animate.py'), '# stub\n');

const savedEnv = {
  SOLOMON_COGVIDEO_ROOT: process.env.SOLOMON_COGVIDEO_ROOT,
  SOLOMON_ANIMATEDIFF_ROOT: process.env.SOLOMON_ANIMATEDIFF_ROOT,
  SOLOMON_CONTROLNET_ROOT: process.env.SOLOMON_CONTROLNET_ROOT,
  [RETIRED_VIDEO_ADAPTERS_OPT_IN_ENV]: process.env[RETIRED_VIDEO_ADAPTERS_OPT_IN_ENV],
};
process.env.SOLOMON_COGVIDEO_ROOT = cogRoot;
process.env.SOLOMON_ANIMATEDIFF_ROOT = animateDiffRoot;
process.env.SOLOMON_CONTROLNET_ROOT = controlNetRoot;

try {
  check('install-probe: real weights present but RETIRED tier stays unprobed on the primary by default', () => {
    delete process.env[RETIRED_VIDEO_ADAPTERS_OPT_IN_ENV];
    const ids = getLocalAvailableEngineIds();
    assert.equal(ids.includes('video.cogvideox'), false, 'video.cogvideox must not be probed/installed by default');
    assert.equal(ids.includes('video.animatediff-controlnet'), false, 'video.animatediff-controlnet must not be probed/installed by default');
  });

  check('install-probe: same real weights become visible once the opt-in env is set', () => {
    process.env[RETIRED_VIDEO_ADAPTERS_OPT_IN_ENV] = '1';
    const ids = getLocalAvailableEngineIds();
    assert.equal(ids.includes('video.cogvideox'), true);
    assert.equal(ids.includes('video.animatediff-controlnet'), true);
  });
} finally {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete (process.env as Record<string, string | undefined>)[key];
    else process.env[key] = value;
  }
  rmSync(fixtureRoot, { recursive: true, force: true });
}

console.log(`\nNEURAL-FINISHER-RESIDENCY PROOF: ${passed} checks PASS`);

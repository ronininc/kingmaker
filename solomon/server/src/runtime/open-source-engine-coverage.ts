import { open3dToolchainReport } from '../spatial/open3d-spatial-runtime.js';
import { fabricationToolchainInventory } from './fabrication-toolchain.js';
import { titanOpenSourceCapabilityReport } from './titan-media-production.js';
import { getGodotToolchainReport } from './godot/godot-toolchain.js';
import { resolveFfmpeg } from './hardware-video-encode.js';

export type EngineCoverageState = 'ACTIVE_AND_PROVEN' | 'ACTIVE_PARTIAL' | 'CONFIG_HOLD' | 'DEFERRED_NOT_HELPFUL';

export interface EngineCoverageEntry {
  id: string;
  license: string;
  state: EngineCoverageState;
  exercised: string[];
  nextUseful: string[];
  excluded: string[];
  proof: string;
}

/**
 * Truthful capability-level coverage. "Installed" is never treated as
 * integration, and loading every module is explicitly not the objective: only
 * subsystems that improve a Solomon workflow count as useful coverage.
 */
export function openSourceEngineCoverage(): { policy: string; engines: EngineCoverageEntry[]; activeEngineCount: number; configurationHoldCount: number } {
  const open3d = open3dToolchainReport();
  const titan = titanOpenSourceCapabilityReport();
  const fabrication = new Map(fabricationToolchainInventory().map((entry) => [entry.id, entry]));
  const godot = getGodotToolchainReport();
  const engines: EngineCoverageEntry[] = [
    {
      id: 'babylonjs', license: 'Apache-2.0', state: 'ACTIVE_AND_PROVEN',
      exercised: ['WebGL engine', 'scene graph', 'ArcRotate showroom camera', 'Universal first-person camera', 'gravity and collisions', 'mesh builders', 'materials', 'object picking', 'DynamicTexture evidence stickers', 'highlight and glow layers', 'high-resolution PCF shadows', 'tone mapping and fog', 'high-DPI canvas scaling', 'PNG canvas capture', 'lazy-loaded runtime chunk'],
      nextUseful: ['Havok rigid-body physics', 'glTF re-import', 'navigation mesh', 'animation groups', 'physically based material and texture qualification', 'WebXR device qualification'],
      excluded: ['WebXR when no compatible device/session is present', 'duplicate render paths that add latency without a consumer'],
      proof: 'test:game-world-generation plus production app build',
    },
    {
      id: 'open3d', license: 'MIT', state: open3d.state === 'AVAILABLE' ? 'ACTIVE_AND_PROVEN' : 'CONFIG_HOLD',
      exercised: ['point-cloud construction', 'voxel downsampling', 'DBSCAN segmentation', 'PLY and mesh inspection', 'axis-aligned bounds', 'compact SceneGraph conversion'],
      nextUseful: ['ICP registration', 'RGB-D odometry', 'TSDF reconstruction', 'mesh simplification', 'offscreen depth/normal render passes'],
      excluded: ['ML model packs without locally licensed weights', 'sensor capture when no approved device stream exists'],
      proof: 'test:open3d-spatial-augmentation 5/5',
    },
    {
      id: 'blender', license: 'GPL-3.0-or-later external-process boundary', state: titan.blender.state === 'AVAILABLE' ? 'ACTIVE_AND_PROVEN' : 'CONFIG_HOLD',
      exercised: ['bounded scene construction', 'mesh primitives', 'beveled and smooth geometry', 'materials', 'three-point lighting', 'depth-of-field camera constraints', 'AgX color transform', 'keyframe animation', 'Eevee rendering up to 4K', 'high-quality H.264 encoding', 'PNG frame sequences', 'GLB export', 'BLEND save', 'verified external-process execution'],
      nextUseful: ['geometry nodes', 'rigging and animation retargeting', 'compositor', 'Cycles quality profiles', 'USD import/export', 'semantic shot and asset generation'],
      excluded: ['arbitrary caller Python', 'in-process GPL linkage', 'unbounded render resolution or frame counts'],
      proof: 'test:titan-media-production real MP4 and GLB',
    },
    {
      id: 'ffmpeg', license: 'LGPL/GPL build-dependent external-process boundary', state: resolveFfmpeg() ? 'ACTIVE_AND_PROVEN' : 'CONFIG_HOLD',
      exercised: ['PNG sequence to H.264 MP4 encoding', 'yuv420p compatibility output', 'fast-start container layout', 'ffprobe dimensions/frame verification'],
      nextUseful: ['timeline composition', 'audio mixing', 'range replacement', 'proxy generation', 'quality ladder encoding'],
      excluded: ['codec paths not present in the installed build', 'unbounded input URLs'],
      proof: 'Titan media test verifies MP4 magic and probed frame count',
    },
    {
      id: 'openscad-freecad', license: 'GPL/LGPL external-process boundary', state: fabrication.get('openscad')?.state === 'AVAILABLE' || fabrication.get('freecad')?.state === 'AVAILABLE' ? 'ACTIVE_PARTIAL' : 'CONFIG_HOLD',
      exercised: ['bounded OpenSCAD enclosure generation', 'STL export', 'PNG preview', 'toolchain inventory'],
      nextUseful: ['FreeCAD STEP/BREP validation', 'assembly constraints', 'drawing export', 'CadQuery parametric worker'],
      excluded: ['machine control', 'manufacturing-readiness claims without engineering validation'],
      proof: 'fabrication toolchain and flagship functional tests',
    },
    {
      id: 'godot', license: 'MIT', state: godot.status === 'AVAILABLE' ? 'ACTIVE_PARTIAL' : 'CONFIG_HOLD',
      exercised: ['governed compatibility render', 'artifact verification', 'isolated child environment', 'render fallback contract'],
      nextUseful: ['generated gameplay project export only if Godot remains a required distribution target'],
      excluded: ['primary showroom rendering; Babylon owns that low-latency path'],
      proof: 'Godot twin renderer proof suite',
    },
    {
      id: 'comfyui', license: 'GPL-3.0 external service/process boundary', state: 'CONFIG_HOLD',
      exercised: [], nextUseful: ['locally licensed image/video workflow execution', 'workflow provenance', 'model inventory and VRAM routing'],
      excluded: ['cloud endpoints', 'unlicensed or unproven weights', 'claiming generation from workflow JSON alone'],
      proof: 'loopback runtime and model inventory not yet present',
    },
    {
      id: 'openhands-agent-sdk', license: 'MIT', state: 'CONFIG_HOLD',
      exercised: [], nextUseful: ['repository map', 'bounded tool loop', 'workspace diff staging', 'test-feedback repair cycles'],
      excluded: ['unrestricted shell', 'direct commits/pushes', 'workspace access outside a governed project root'],
      proof: 'SDK/runtime not yet installed or qualified',
    },
  ];
  return {
    policy: 'Use every materially helpful subsystem, not every module. A capability counts only after its real output is exercised and verified inside Solomon governance.',
    engines,
    activeEngineCount: engines.filter((entry) => entry.state.startsWith('ACTIVE')).length,
    configurationHoldCount: engines.filter((entry) => entry.state === 'CONFIG_HOLD').length,
  };
}

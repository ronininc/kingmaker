import { createHash } from 'node:crypto';
import { existsSync } from './artifact-read-tracker.js';
import { arch, homedir, platform, totalmem } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import engineCatalogJson from '../../../contracts/solomon-engine-catalog.json' with { type: 'json' };
import { resolveCadBinary } from './cad-binary-resolver.js';
import { resolveBlenderBin } from './blender-resolver.js';
import { resolveGodot } from './godot-resolver.js';
import { detectManifoldAdapter } from './fabrication-manifold.js';
import { godsEyeInstallReady } from './gods-eye-provider.js';
import { resolveOpenToonz } from './opentoonz/opentoonz-resolver.js';

export type SolomonInstallProfile = 'DEFAULT_FULL' | 'ADVANCED_CUSTOM';
export type SolomonPlatform = 'darwin' | 'win32' | 'linux';
export type EngineInstallState =
  | 'BUNDLED_READY'
  | 'MANAGED_RUNTIME_READY'
  | 'DISTRIBUTED_RUNTIME_READY'
  | 'MANAGED_INSTALL_REQUIRED'
  | 'DEGRADED_FALLBACK'
  | 'UNSUPPORTED_DEVICE'
  | 'NOT_SELECTED';

export interface SolomonEngineDefinition {
  id: string;
  label: string;
  domain: string;
  ownership: 'SOLOMON_CORE' | 'SOLOMON_MANAGED';
  required: boolean;
  platforms: SolomonPlatform[];
  minimumMemoryGb: number;
  requiresGpu?: boolean;
  installKind: 'BUNDLED' | 'STAGED_RESOURCE' | 'MANAGED_HOST_RUNTIME';
  fallbackEngineId: string | null;
}

export interface EngineDeviceFacts {
  platform: SolomonPlatform;
  architecture: string;
  memoryGb: number;
  gpuAvailable: boolean | null;
}

export interface ResolveEngineInstallationInput {
  profile?: SolomonInstallProfile;
  selectedEngineIds?: string[];
  device?: Partial<EngineDeviceFacts>;
  availableEngineIds?: string[];
}

export interface EngineInstallationResolution {
  engineId: string;
  label: string;
  domain: string;
  ownership: SolomonEngineDefinition['ownership'];
  selected: boolean;
  required: boolean;
  state: EngineInstallState;
  installKind: SolomonEngineDefinition['installKind'];
  fallbackEngineId: string | null;
  reasons: string[];
}

export interface SolomonEngineInstallationPlan {
  schemaVersion: 'solomon-engine-installation-plan-v1';
  catalogVersion: string;
  catalogDigest: string;
  planDigest: string;
  profile: SolomonInstallProfile;
  device: EngineDeviceFacts;
  engines: EngineInstallationResolution[];
  summary: {
    selected: number;
    ready: number;
    installRequired: number;
    distributed: number;
    degraded: number;
    unsupported: number;
    omitted: number;
  };
  invariants: {
    defaultInstallsEveryCompatibleEngine: true;
    governedCoreCannotBeRemoved: true;
    unavailableHardwareNeverClaimsParity: true;
    managedDependenciesRemainSolomonCapabilities: true;
  };
}

interface EngineCatalog {
  schemaVersion: string;
  defaultProfile: SolomonInstallProfile;
  profiles: Record<SolomonInstallProfile, { label: string; description: string }>;
  engines: SolomonEngineDefinition[];
}

const catalog = engineCatalogJson as EngineCatalog;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonicalize(child)]),
    );
  }
  return value;
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function normalizePlatform(value: string): SolomonPlatform {
  if (value === 'darwin' || value === 'win32' || value === 'linux') return value;
  throw new Error(`UNSUPPORTED_PLATFORM: ${value}`);
}

export function getSolomonEngineCatalog(): EngineCatalog & { catalogDigest: string } {
  return {
    ...catalog,
    engines: catalog.engines.map((engine) => ({ ...engine, platforms: [...engine.platforms] })),
    catalogDigest: digest(catalog),
  };
}

export function getLocalEngineDeviceFacts(): EngineDeviceFacts {
  return {
    platform: normalizePlatform(platform()),
    architecture: arch(),
    memoryGb: Math.max(1, Math.floor(totalmem() / (1024 ** 3))),
    gpuAvailable: null,
  };
}

function executablePresent(override: string | undefined, names: string[], absoluteCandidates: string[] = []): boolean {
  if (override?.trim() && existsSync(override.trim())) return true;
  if (absoluteCandidates.some((candidate) => existsSync(candidate))) return true;
  const pathEntries = String(process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const suffixes = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  return pathEntries.some((entry) => names.some((name) => suffixes.some((suffix) => existsSync(join(entry, `${name}${suffix}`)))));
}

/**
 * Inventory only: this never downloads, starts, or executes a dependency. A managed
 * engine becomes ready only when its runtime artifact is locally observable.
 */
export function getLocalAvailableEngineIds(): string[] {
  const ids = new Set(catalog.engines.filter((engine) => engine.installKind === 'BUNDLED').map((engine) => engine.id));
  const resourceRoot = String(process.env.SOLOMON_RESOURCE_ROOT ?? '').trim();
  const playwrightRoot = String(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '').trim();
  const guardrailsBin = String(process.env.SOLOMON_GUARDRAILS_BIN ?? '').trim();
  const repositoryRoot = repositoryRootForDiscovery();
  const managedDimosRoot = join(homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtimes', 'dimos-venv');

  if ((resourceRoot && existsSync(join(resourceRoot, 'voice-runtime', 'manifest.json')))
    || existsSync(join(repositoryRoot, 'desktop', 'build', 'voice-runtime', 'manifest.json'))) ids.add('voice.local');
  if ((guardrailsBin && existsSync(guardrailsBin))
    || (resourceRoot && existsSync(join(resourceRoot, 'guardrails-runtime', 'solomon-guardrails')))
    || existsSync(join(repositoryRoot, 'desktop', 'build', 'guardrails-runtime', 'solomon-guardrails'))) ids.add('guardrails.nemo');
  if ((playwrightRoot && existsSync(playwrightRoot))
    || (resourceRoot && existsSync(join(resourceRoot, 'server', 'node_modules', 'playwright')))
    || existsSync(join(repositoryRootForDiscovery(), 'server', 'node_modules', 'playwright'))) ids.add('browser.playwright');
  // Godot and Blender come from THE shared resolvers (godot-resolver.ts / blender-resolver.ts: override, install
  // locations, then PATH — filesystem only, nothing executed), the same ones the render lanes, the build loop and
  // the worker use, so the inventory never lists an engine the lanes cannot find, or the reverse.
  if (resolveGodot(process.env)) ids.add('spatial.godot');
  if ((process.env.SOLOMON_OPEN3D_PYTHON?.trim() && existsSync(process.env.SOLOMON_OPEN3D_PYTHON.trim()))
    || existsSync(join(managedDimosRoot, 'bin', 'python'))) ids.add('spatial.open3d');
  if (executablePresent(process.env.SOLOMON_DIMOS_CLI, ['dimos'], [join(managedDimosRoot, 'bin', 'dimos')])) ids.add('spatial.dimos');
  if (resolveBlenderBin(process.env)) ids.add('titan.blender');
  const ltxRoot = String(process.env.SOLOMON_LTX_VIDEO_ROOT ?? join(repositoryRoot, 'engines', 'ltx-video')).trim();
  if (ltxRoot && existsSync(join(ltxRoot, 'inference.py'))) ids.add('video.ltx');
  // RESIDENCY: CogVideoX-Fun and AnimateDiff+ControlNet are RETIRED off the primary node (see
  // ADAPTER_RESIDENCY_TIERS in sovereign-video-engine.ts) — probed, and therefore installable/
  // resident, only when the same opt-in env that reopens them there is set. Off by default so
  // neither is downloaded/resident on the 8GB box.
  const retiredVideoAdaptersOptedIn = ['1', 'true'].includes(
    String(process.env.SOLOMON_ENABLE_RETIRED_VIDEO_ADAPTERS ?? '').trim().toLowerCase(),
  );
  if (retiredVideoAdaptersOptedIn) {
    const cogVideoRoot = String(process.env.SOLOMON_COGVIDEO_ROOT ?? join(repositoryRoot, 'engines', 'videox-fun')).trim();
    if (cogVideoRoot && existsSync(join(cogVideoRoot, 'pyproject.toml'))) ids.add('video.cogvideox');
    const animateDiffRoot = String(process.env.SOLOMON_ANIMATEDIFF_ROOT ?? join(repositoryRoot, 'engines', 'animatediff')).trim();
    const controlNetRoot = String(process.env.SOLOMON_CONTROLNET_ROOT ?? join(repositoryRoot, 'engines', 'controlnet')).trim();
    if (existsSync(join(animateDiffRoot, 'scripts', 'animate.py')) && existsSync(join(controlNetRoot, 'cldm'))) ids.add('video.animatediff-controlnet');
  }
  const openAlephRoot = String(process.env.SOLOMON_OPENALEPH_ROOT ?? process.env.SOLOMON_ALEPH2_ROOT ?? join(repositoryRoot, 'engines', 'openaleph')).trim();
  if (openAlephRoot && existsSync(join(openAlephRoot, 'docker-compose.example.yml'))) ids.add('intelligence.openaleph');
  // God's Eye: present + MIT counts as installed for personal use. The one checkout
  // supplies both the geospatial-intelligence engine and its keyless 2-D canvas
  // real-Earth render surface (no Cesium dependency — see GeospatialEvidenceRenderer.tsx).
  // NonCommercial data is NOT an install gate — it is an output-boundary
  // concern (see gods-eye-provider.ts). Absent, both degrade to their declared
  // fallbacks (internet.native / spatial.babylon) rather than disappearing.
  if (godsEyeInstallReady()) { ids.add('intelligence.gods-eye'); ids.add('spatial.gods-eye'); }
  if (executablePresent(process.env.SOLOMON_FFMPEG_BIN, ['ffmpeg'], ['/opt/homebrew/bin/ffmpeg', '/usr/bin/ffmpeg'])) ids.add('titan.ffmpeg');
  // OpenToonz: the lane's own resolver (filesystem only — tcomposer + its stuff folder + Rosetta where the
  // x86_64 build needs it), so the inventory never lists an install the sprite lane cannot render with.
  if (resolveOpenToonz(process.env).ok) ids.add('animation.opentoonz');
  // Presence-only (no execution) — the inventory contract above. `!== 'NOT_FOUND'` keeps
  // FreeCAD, which is present-but-Gatekeeper-broken on some hosts, in `available` so it stays
  // MANAGED_RUNTIME_READY rather than dropping to its openscad fallback. Runnability is proven
  // in the render lane (fabrication-toolchain.ts), not here.
  if (resolveCadBinary('openscad').state !== 'NOT_FOUND') ids.add('fabrication.openscad');
  if (resolveCadBinary('freecad').state !== 'NOT_FOUND') ids.add('fabrication.freecad');
  // Manifold (manifold-3d WASM, Apache-2.0) is the sovereign headless-CAD floor: an
  // in-process kernel with no subprocess, GPU, or display, so it cannot hang the way a
  // native CAD binary can. Detection is a pure module resolution (never loads the WASM),
  // so on a host with neither OpenSCAD nor FreeCAD the fabrication capability still has a
  // real, always-present fallback rather than an unmet install requirement.
  if (detectManifoldAdapter().available) ids.add('fabrication.manifold');
  if (executablePresent(process.env.SOLOMON_OLLAMA_BIN, ['ollama'], ['/Applications/Ollama.app/Contents/Resources/ollama', '/opt/homebrew/bin/ollama'])) ids.add('reasoning.ollama');
  const comfyRoot = String(process.env.SOLOMON_COMFYUI_ROOT ?? join(repositoryRoot, 'engines', 'comfyui')).trim();
  if (comfyRoot && existsSync(comfyRoot)) ids.add('titan.comfyui');
  return [...ids].sort();
}

function repositoryRootForDiscovery(): string {
  return fileURLToPath(new URL('../../../', import.meta.url));
}

export function getLocalSolomonEngineInstallation(
  input: Omit<ResolveEngineInstallationInput, 'availableEngineIds' | 'device'> = {},
): SolomonEngineInstallationPlan {
  return resolveSolomonEngineInstallation({
    ...input,
    device: getLocalEngineDeviceFacts(),
    availableEngineIds: getLocalAvailableEngineIds(),
  });
}

function resolveDevice(input?: Partial<EngineDeviceFacts>): EngineDeviceFacts {
  const local = getLocalEngineDeviceFacts();
  return {
    platform: input?.platform ? normalizePlatform(input.platform) : local.platform,
    architecture: input?.architecture?.trim() || local.architecture,
    memoryGb: Number.isFinite(input?.memoryGb) && Number(input?.memoryGb) > 0
      ? Math.floor(Number(input?.memoryGb))
      : local.memoryGb,
    gpuAvailable: typeof input?.gpuAvailable === 'boolean' ? input.gpuAvailable : local.gpuAvailable,
  };
}

/**
 * Walks an engine's fallbackEngineId chain to the first link that is actually
 * present (`available`) — e.g. fabrication.freecad -> fabrication.openscad ->
 * fabrication.manifold when neither CAD binary is installed but the in-process
 * WASM kernel is. Each hop is a real, working (if progressively narrower)
 * capability, matching the single-hop DEGRADED_FALLBACK idiom used throughout
 * this catalog; this only extends it to chains longer than one hop instead of
 * silently stopping at the first unavailable link. Cycle-safe.
 */
function resolveFallbackChain(
  startId: string,
  byId: Map<string, SolomonEngineDefinition>,
  available: Set<string>,
): string[] | null {
  const visited = new Set<string>();
  const chain: string[] = [];
  let current: string | null = startId;
  while (current) {
    if (visited.has(current)) return null;
    visited.add(current);
    chain.push(current);
    if (available.has(current)) return chain;
    current = byId.get(current)?.fallbackEngineId ?? null;
  }
  return null;
}

function resolveSelection(
  engine: SolomonEngineDefinition,
  profile: SolomonInstallProfile,
  selected: Set<string>,
): boolean {
  if (engine.required) return true;
  if (profile === 'DEFAULT_FULL') return true;
  return selected.has(engine.id);
}

export function resolveSolomonEngineInstallation(
  input: ResolveEngineInstallationInput = {},
): SolomonEngineInstallationPlan {
  const profile = input.profile ?? catalog.defaultProfile;
  if (!(profile in catalog.profiles)) throw new Error(`INVALID_INSTALL_PROFILE: ${profile}`);

  const knownIds = new Set(catalog.engines.map((engine) => engine.id));
  const selected = new Set(input.selectedEngineIds ?? []);
  const unknownSelections = [...selected].filter((id) => !knownIds.has(id));
  if (unknownSelections.length > 0) {
    throw new Error(`UNKNOWN_ENGINE_SELECTION: ${unknownSelections.sort().join(',')}`);
  }

  const available = new Set(input.availableEngineIds ?? catalog.engines
    .filter((engine) => engine.installKind === 'BUNDLED')
    .map((engine) => engine.id));
  const device = resolveDevice(input.device);
  const byId = new Map(catalog.engines.map((engine) => [engine.id, engine] as const));

  const engines = catalog.engines.map((engine): EngineInstallationResolution => {
    const isSelected = resolveSelection(engine, profile, selected);
    if (!isSelected) {
      return { ...engine, engineId: engine.id, selected: false, state: 'NOT_SELECTED', reasons: ['Omitted by the advanced installation profile.'] };
    }

    const platformSupported = engine.platforms.includes(device.platform);
    const memorySupported = device.memoryGb >= engine.minimumMemoryGb;
    const gpuSupported = engine.requiresGpu !== true || device.gpuAvailable !== false;
    const compatibilityReasons: string[] = [];
    if (!platformSupported) compatibilityReasons.push(`${device.platform} is not supported by this managed runtime.`);
    if (!memorySupported) compatibilityReasons.push(`Requires ${engine.minimumMemoryGb} GB memory; device reports ${device.memoryGb} GB.`);
    if (!gpuSupported) compatibilityReasons.push('A compatible GPU is required and none was reported.');

    if (compatibilityReasons.length > 0 && available.has(engine.id) && engine.ownership === 'SOLOMON_MANAGED') {
      return {
        ...engine,
        engineId: engine.id,
        selected: true,
        state: 'DISTRIBUTED_RUNTIME_READY',
        reasons: [
          'Solomon-managed adapter is installed.',
          ...compatibilityReasons.map((reason) => `Local coordinator constraint: ${reason}`),
          'Execution will be assigned to a compatible local/LAN worker; coordinator limits do not disable the engine.',
        ],
      };
    }

    if (compatibilityReasons.length > 0) {
      const state: EngineInstallState = engine.fallbackEngineId ? 'DEGRADED_FALLBACK' : 'UNSUPPORTED_DEVICE';
      return {
        ...engine,
        engineId: engine.id,
        selected: true,
        state,
        reasons: [
          ...compatibilityReasons,
          ...(engine.fallbackEngineId ? [`I will route this capability through ${engine.fallbackEngineId}.`] : []),
        ],
      };
    }

    if (available.has(engine.id)) {
      return {
        ...engine,
        engineId: engine.id,
        selected: true,
        state: engine.installKind === 'BUNDLED' ? 'BUNDLED_READY' : 'MANAGED_RUNTIME_READY',
        reasons: [engine.installKind === 'BUNDLED'
          ? 'Included in the Solomon runtime.'
          : 'Solomon-managed runtime is present.'],
      };
    }

    if (engine.fallbackEngineId) {
      const chain = resolveFallbackChain(engine.fallbackEngineId, byId, available);
      if (chain) {
        return {
          ...engine,
          engineId: engine.id,
          selected: true,
          state: 'DEGRADED_FALLBACK',
          reasons: [
            'The preferred managed runtime is not present on this coordinator.',
            chain.length === 1
              ? `The installed ${chain[0]} path provides this capability until the preferred adapter is added.`
              : `Routed through ${chain.join(' -> ')} — the installed ${chain[chain.length - 1]} path provides this capability, at reduced tier, until a preferred adapter in the chain is added.`,
          ],
        };
      }
    }

    return {
      ...engine,
      engineId: engine.id,
      selected: true,
      state: 'MANAGED_INSTALL_REQUIRED',
      reasons: ['Selected as a Solomon capability; its managed runtime must be provisioned before use.'],
    };
  });

  const summary = {
    selected: engines.filter((engine) => engine.selected).length,
    ready: engines.filter((engine) => engine.state === 'BUNDLED_READY' || engine.state === 'MANAGED_RUNTIME_READY' || engine.state === 'DISTRIBUTED_RUNTIME_READY').length,
    installRequired: engines.filter((engine) => engine.state === 'MANAGED_INSTALL_REQUIRED').length,
    distributed: engines.filter((engine) => engine.state === 'DISTRIBUTED_RUNTIME_READY').length,
    degraded: engines.filter((engine) => engine.state === 'DEGRADED_FALLBACK').length,
    unsupported: engines.filter((engine) => engine.state === 'UNSUPPORTED_DEVICE').length,
    omitted: engines.filter((engine) => engine.state === 'NOT_SELECTED').length,
  };
  const withoutDigest = {
    schemaVersion: 'solomon-engine-installation-plan-v1' as const,
    catalogVersion: catalog.schemaVersion,
    catalogDigest: digest(catalog),
    profile,
    device,
    engines,
    summary,
    invariants: {
      defaultInstallsEveryCompatibleEngine: true as const,
      governedCoreCannotBeRemoved: true as const,
      unavailableHardwareNeverClaimsParity: true as const,
      managedDependenciesRemainSolomonCapabilities: true as const,
    },
  };
  return { ...withoutDigest, planDigest: digest(withoutDigest) };
}

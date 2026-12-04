// RENDER-ENGINE REGISTRY — Solomon's model-agnostic catalog of the ENGINES that turn a scene/mesh into
// rendered frames (the conductor side of rendering), the sibling of the image/text->3D generator registry
// in three-d-generation.ts. Same doctrine: AGNOSTIC + UPGRADABLE — every render engine is a data row
// behind one honest selector, so when a better engine ships it slots in as an entry, never a rewrite.
//
// This is deliberately SEPARATE from three-d-generation.ts (which makes a mesh) and from
// sovereign-video-engine.ts (LTX/Wan neural video finish). A render engine here is what the canonical
// media conductor names on the blender_godot_roundtrip / video_render / realtime stages
// (see canonical-media-plan.ts CANONICAL_STAGE_ENGINE).
//
// Doctrine is local-loop first, cloud overflow, Solomon always authority
// ([[tss-local-loop-cloud-overflow-authority]]): the selector prefers a PROVEN engine that runs on the
// operator's own box and only surfaces an 'overflow' engine (one needing a rented GPU host) when local
// can't serve the stage AND overflow was explicitly allowed. It is honest about hardware: an engine is
// only offered on a host whose OS/arch it actually supports ([[tss-8gb-systems-cost-map]],
// [[tss-dev-vs-packaged-reality-gate]]). O3DE, for example, is Apache-2.0 and excellent — but its macOS
// support is experimental and there is no ARM guarantee, so it is NEVER offered on darwin/arm64; it is
// catalogued as an x64 linux/windows overflow engine, so the conductor knows it exists and knows it
// cannot run here. No fabrication: nothing is "proven" that Solomon has not actually run green.

export type RenderEngineKind =
  /** Runs on the operator's own machine. */
  | 'local'
  /** Needs a rented/remote GPU host — Solomon renders local by default, overflows only on request. */
  | 'overflow';

/** The canonical pipeline stages a render engine can serve. */
export type RenderStage = 'mesh_roundtrip' | 'video_render' | 'realtime';

/** World up-axis. The shared coordinate primitive: Godot/three.js are y-up, Blender/O3DE are z-up.
 *  Owned here (the foundational module) so the QA gate and the engine contracts share one definition. */
export type UpAxis = 'y' | 'z';

/** How proven the engine is IN THIS SYSTEM — never a marketing claim. */
export type RenderEngineStatus =
  /** Solomon has run it green end-to-end on the target hardware. */
  | 'proven'
  /** Wired and expected to work, but not yet run green here. */
  | 'available'
  /** Catalogued for completeness / overflow — not run here (e.g. wrong platform). */
  | 'reference';

export interface HostProfile {
  os: 'darwin' | 'linux' | 'win32';
  arch: 'arm64' | 'x64';
  ramGb: number;
  vramGb?: number;
}

/** A platform the engine is KNOWN-good on. `arch: 'any'` = both arm64 and x64. */
export interface EnginePlatform {
  os: 'darwin' | 'linux' | 'win32';
  arch: 'arm64' | 'x64' | 'any';
}

export interface RenderEngine {
  id: string;
  label: string;
  kind: RenderEngineKind;
  roles: RenderStage[];
  license: string;
  /** Platforms the engine actually runs on. A host outside this set is never offered the engine. */
  platforms: EnginePlatform[];
  minRamGb?: number;
  minVramGb?: number;
  status: RenderEngineStatus;
  /** Id into engine-context-contracts.ts — how an agent drives this engine to import + render. */
  agentContract?: string;
  notes?: string;
}

// Adding a better engine later = append a row here. Nothing else changes.
export const RENDER_ENGINE_REGISTRY: readonly RenderEngine[] = [
  {
    id: 'godot',
    label: 'Godot 4 (local, MIT)',
    kind: 'local',
    roles: ['mesh_roundtrip', 'video_render', 'realtime'],
    license: 'MIT',
    platforms: [{ os: 'darwin', arch: 'any' }, { os: 'linux', arch: 'any' }, { os: 'win32', arch: 'x64' }],
    minRamGb: 2,
    status: 'proven',
    agentContract: 'godot',
    notes: 'Sovereign default for real-time + Movie Maker h264. MIT => clean for commercial output. Proven ~5.8s scenery ([[tss-titan-blender-godot-seedance-vision]]).',
  },
  {
    id: 'blender',
    label: 'Blender (local, GPL-3.0-or-later)',
    kind: 'local',
    roles: ['mesh_roundtrip', 'video_render'],
    license: 'GPL-3.0-or-later',
    platforms: [{ os: 'darwin', arch: 'any' }, { os: 'linux', arch: 'any' }, { os: 'win32', arch: 'x64' }],
    minRamGb: 4,
    status: 'proven',
    agentContract: 'blender',
    notes: 'Photoreal Cycles GLB+HDRI path and sovereign procedural path ([[tss-blender-two-render-paths]]). GPL tool; its RENDERED OUTPUT is unencumbered — the render is yours.',
  },
  {
    id: 'three-webgpu',
    label: 'three.js / WebGPU (local, MIT)',
    kind: 'local',
    roles: ['realtime'],
    license: 'MIT',
    platforms: [{ os: 'darwin', arch: 'any' }, { os: 'linux', arch: 'any' }, { os: 'win32', arch: 'x64' }],
    minRamGb: 2,
    status: 'proven',
    agentContract: 'three-webgpu',
    notes: 'MIT WebGPU sovereign shader lane; headless-capable on 8GB M3 via ANGLE/Metal ([[tss-vgpu-shader-lane]], [[solomon-3d-hybrid-reel-pipeline]]).',
  },
  {
    id: 'o3de',
    label: 'Open 3D Engine (overflow, Apache-2.0)',
    kind: 'overflow',
    roles: ['realtime', 'video_render'],
    license: 'Apache-2.0',
    // O3DE macOS support is EXPERIMENTAL with no ARM guarantee; min spec is x86-written. Offered only on
    // x64 linux/windows so it is NEVER selected on this darwin/arm64 box. Reference-only until a GPU host.
    platforms: [{ os: 'linux', arch: 'x64' }, { os: 'win32', arch: 'x64' }],
    minRamGb: 16,
    minVramGb: 2,
    status: 'reference',
    agentContract: 'o3de',
    notes: 'AAA Atom renderer, Apache-2.0 (commercially clean). macOS/ARM experimental => cloud-overflow / reference only, never local on the 8GB M3. Value: PBR technique reference for the WebGPU lane + a rentable high-fidelity finisher.',
  },
] as const;

function platformSupports(engine: RenderEngine, host: HostProfile): boolean {
  return engine.platforms.some(
    (p) => p.os === host.os && (p.arch === 'any' || p.arch === host.arch),
  );
}

function meetsHardware(engine: RenderEngine, host: HostProfile): boolean {
  if (engine.minRamGb && host.ramGb > 0 && host.ramGb < engine.minRamGb) return false;
  if (engine.minVramGb && typeof host.vramGb === 'number' && host.vramGb < engine.minVramGb) return false;
  return true;
}

export interface SelectRenderEngineOptions {
  stage: RenderStage;
  host: HostProfile;
  /** Surface an 'overflow' engine (rented GPU host) when local can't serve. Default false = sovereign-only. */
  allowOverflow?: boolean;
  /** Force a specific engine id if the operator asked for it by name (still platform/hardware-checked). */
  preferId?: string;
}

export interface RenderEngineSelection {
  engine: RenderEngine | null;
  kind: RenderEngineKind | null;
  rationale: string;
  /** When engine is null: what would unlock a path (enable overflow / use a supported host). */
  unlocks?: string[];
}

/**
 * Local-first, overflow-on-request, honest when nothing fits. An engine is only a candidate on a host it
 * actually supports and whose hardware it meets — so O3DE never surfaces on darwin/arm64. Among locals,
 * 'proven' beats 'available' beats 'reference'.
 */
export function selectRenderEngine(opts: SelectRenderEngineOptions): RenderEngineSelection {
  const { stage, host } = opts;
  const allowOverflow = opts.allowOverflow ?? false;
  const statusRank: Record<RenderEngineStatus, number> = { proven: 3, available: 2, reference: 1 };

  const serves = RENDER_ENGINE_REGISTRY.filter(
    (e) => e.roles.includes(stage) && platformSupports(e, host) && meetsHardware(e, host),
  );

  const pick = (e: RenderEngine): RenderEngineSelection => ({
    engine: e,
    kind: e.kind,
    rationale: `${e.label} — ${e.kind}, ${e.status}, serves ${stage}`,
  });

  // Operator named an engine: honor it if it can actually run here.
  if (opts.preferId) {
    const forced = serves.find((e) => e.id === opts.preferId);
    if (forced && (forced.kind === 'local' || allowOverflow)) return pick(forced);
  }

  const locals = serves.filter((e) => e.kind === 'local').sort((a, b) => statusRank[b.status] - statusRank[a.status]);
  if (locals.length) return pick(locals[0]);

  if (allowOverflow) {
    const overflow = serves.filter((e) => e.kind === 'overflow').sort((a, b) => statusRank[b.status] - statusRank[a.status]);
    if (overflow.length) return pick(overflow[0]);
  }

  // Nothing selectable — enumerate, per engine that serves this stage, exactly WHY it was filtered.
  const unlocks: string[] = [];
  for (const e of RENDER_ENGINE_REGISTRY.filter((x) => x.roles.includes(stage))) {
    if (!platformSupports(e, host)) {
      unlocks.push(`${e.label} needs ${e.platforms.map((p) => `${p.os}/${p.arch}`).join(' or ')} — not this ${host.os}/${host.arch} host`);
    } else if (!meetsHardware(e, host)) {
      const need: string[] = [];
      if (e.minRamGb) need.push(`${e.minRamGb}GB RAM`);
      if (e.minVramGb) need.push(`${e.minVramGb}GB VRAM`);
      unlocks.push(`${e.label} needs ${need.join(' + ')} (host has ${host.ramGb}GB RAM${typeof host.vramGb === 'number' ? `, ${host.vramGb}GB VRAM` : ''})`);
    } else if (e.kind === 'overflow' && !allowOverflow) {
      unlocks.push(`allow overflow to render ${stage} on a rented GPU host via ${e.label}`);
    }
  }
  return {
    engine: null,
    kind: null,
    rationale: `No render engine serves ${stage} on this ${host.os}/${host.arch} host${allowOverflow ? '' : ' (overflow not allowed)'}.`,
    unlocks,
  };
}

export function summarizeRenderSelection(sel: RenderEngineSelection): string {
  if (!sel.engine) {
    const unlocks = sel.unlocks?.length ? ` Unlocks: ${sel.unlocks.join('; ')}.` : '';
    return `${sel.rationale}${unlocks}`;
  }
  return `Selected ${sel.rationale}.`;
}

/**
 * GAME-ASSET CATALOG — deterministic spec/registry for the sovereign procedural
 * game-asset modeling pipeline (server/voice-sidecar/blender_game_asset_worker.py).
 *
 * This module is PURE: no I/O, no network, no randomness. It maps each supported
 * object type to a parameter schema (with bounds + defaults), a category, a sane
 * poly budget, a pivot convention, and a small PBR material set. `resolveAssetSpec`
 * clamps/defaults caller-supplied params against the schema and returns a fully
 * resolved spec that the server hands to the Blender worker as `--params`.
 *
 * Adding a new object type here + a matching builder in the worker is the whole
 * cost of teaching Solomon to model a new kind of game asset.
 */

export type AssetCategory =
  | 'prop'
  | 'architecture'
  | 'nature'
  | 'mechanical'
  | 'weapon';

export type PivotMode = 'base' | 'center';

export type ParamKind = 'number' | 'int' | 'boolean' | 'enum';

export interface ParamSpec {
  readonly key: string;
  readonly kind: ParamKind;
  readonly label: string;
  /** default value used when the caller omits the param */
  readonly def: number | boolean | string;
  /** inclusive bounds for number/int params */
  readonly min?: number;
  readonly max?: number;
  /** allowed values for enum params */
  readonly options?: readonly string[];
  /** real-world unit hint (metres, degrees, count…) for UI/agents */
  readonly unit?: string;
}

export interface MaterialSpec {
  readonly name: string;
  readonly baseColor: readonly [number, number, number];
  readonly metallic: number;
  readonly roughness: number;
  readonly emissive?: boolean;
}

export interface CatalogEntry {
  readonly objectType: string;
  readonly category: AssetCategory;
  readonly label: string;
  readonly description: string;
  /** upper bound on triangles the builder should stay under (game budget) */
  readonly polyBudget: number;
  readonly pivot: PivotMode;
  readonly materials: readonly MaterialSpec[];
  readonly params: readonly ParamSpec[];
}

export interface ResolvedAssetSpec {
  readonly objectType: string;
  readonly category: AssetCategory;
  readonly pivot: PivotMode;
  readonly polyBudget: number;
  /** fully-defaulted, bounds-clamped params ready for the Blender worker */
  readonly params: Readonly<Record<string, number | boolean | string>>;
  readonly materials: readonly MaterialSpec[];
  /** params the caller supplied that were clamped to their bounds */
  readonly clampedKeys: readonly string[];
  /** keys the caller supplied that are not part of this type's schema */
  readonly ignoredKeys: readonly string[];
}

function m(
  name: string,
  baseColor: readonly [number, number, number],
  metallic: number,
  roughness: number,
  emissive = false,
): MaterialSpec {
  return { name, baseColor, metallic, roughness, emissive };
}

const WOOD = m('Wood', [0.34, 0.2, 0.09], 0, 0.62);
const WOOD_DARK = m('WoodDark', [0.22, 0.12, 0.05], 0, 0.68);
const IRON = m('Iron', [0.09, 0.09, 0.1], 0.85, 0.42);
const STONE = m('Stone', [0.44, 0.43, 0.4], 0, 0.78);
const ROCK = m('Rock', [0.31, 0.3, 0.28], 0, 0.85);
const BARK = m('Bark', [0.26, 0.16, 0.09], 0, 0.72);
const LEAF = m('Leaf', [0.16, 0.34, 0.12], 0, 0.66);
const STEEL = m('Steel', [0.62, 0.63, 0.66], 0.9, 0.22);
const BRASS = m('Brass', [0.62, 0.44, 0.16], 0.85, 0.34);
const LEATHER = m('Leather', [0.16, 0.09, 0.05], 0, 0.6);
const HULL = m('Hull', [0.3, 0.33, 0.37], 0.72, 0.38);
const HULL_DARK = m('HullDark', [0.12, 0.13, 0.15], 0.6, 0.5);
const GLOW = m('Glow', [0.05, 0.5, 0.6], 0, 0.3, true);

/** shared seed param — deterministic variation across every builder */
const SEED: ParamSpec = { key: 'seed', kind: 'int', label: 'Random seed', def: 7, min: 0, max: 1_000_000, unit: 'count' };

export const GAME_ASSET_CATALOG: Readonly<Record<string, CatalogEntry>> = Object.freeze({
  crate: {
    objectType: 'crate',
    category: 'prop',
    label: 'Wooden crate',
    description: 'Plank-slatted wooden crate with corner posts, rails and iron corner brackets.',
    polyBudget: 6000,
    pivot: 'base',
    materials: [WOOD, WOOD_DARK, IRON],
    params: [
      SEED,
      { key: 'width', kind: 'number', label: 'Width', def: 0.9, min: 0.4, max: 1.6, unit: 'm' },
      { key: 'depth', kind: 'number', label: 'Depth', def: 0.9, min: 0.4, max: 1.6, unit: 'm' },
      { key: 'height', kind: 'number', label: 'Height', def: 0.9, min: 0.4, max: 1.6, unit: 'm' },
      { key: 'postThickness', kind: 'number', label: 'Post thickness', def: 0.09, min: 0.05, max: 0.14, unit: 'm' },
      { key: 'planks', kind: 'int', label: 'Plank rows', def: 4, min: 3, max: 6, unit: 'count' },
    ],
  },
  barrel: {
    objectType: 'barrel',
    category: 'prop',
    label: 'Wooden barrel',
    description: 'Bulged staved barrel body with iron hoops.',
    polyBudget: 5000,
    pivot: 'base',
    materials: [WOOD, IRON],
    params: [
      SEED,
      { key: 'height', kind: 'number', label: 'Height', def: 1.05, min: 0.6, max: 1.6, unit: 'm' },
      { key: 'midRadius', kind: 'number', label: 'Mid radius', def: 0.44, min: 0.25, max: 0.7, unit: 'm' },
      { key: 'endRadius', kind: 'number', label: 'End radius', def: 0.35, min: 0.18, max: 0.7, unit: 'm' },
      { key: 'staves', kind: 'int', label: 'Stave count', def: 18, min: 12, max: 28, unit: 'count' },
      { key: 'hoops', kind: 'int', label: 'Hoop count', def: 3, min: 2, max: 4, unit: 'count' },
    ],
  },
  stone_wall: {
    objectType: 'stone_wall',
    category: 'architecture',
    label: 'Stone wall segment',
    description: 'Modular running-bond wall segment of beveled stone blocks with variation.',
    polyBudget: 12000,
    pivot: 'base',
    materials: [STONE],
    params: [
      SEED,
      { key: 'width', kind: 'number', label: 'Segment width', def: 3.0, min: 1.5, max: 4.0, unit: 'm' },
      { key: 'height', kind: 'number', label: 'Height', def: 1.8, min: 0.8, max: 3.0, unit: 'm' },
      { key: 'depth', kind: 'number', label: 'Depth', def: 0.5, min: 0.3, max: 0.8, unit: 'm' },
      { key: 'courses', kind: 'int', label: 'Courses', def: 6, min: 3, max: 10, unit: 'count' },
      { key: 'blockWidth', kind: 'number', label: 'Block width', def: 0.6, min: 0.35, max: 0.9, unit: 'm' },
    ],
  },
  arch_doorway: {
    objectType: 'arch_doorway',
    category: 'architecture',
    label: 'Arched doorway',
    description: 'Stone wall with a boolean-cut arched opening, flanking pillars and a keystone.',
    polyBudget: 10000,
    pivot: 'base',
    materials: [STONE],
    params: [
      SEED,
      { key: 'width', kind: 'number', label: 'Wall width', def: 2.6, min: 1.6, max: 3.4, unit: 'm' },
      { key: 'height', kind: 'number', label: 'Wall height', def: 3.0, min: 2.0, max: 4.0, unit: 'm' },
      { key: 'depth', kind: 'number', label: 'Depth', def: 0.6, min: 0.4, max: 1.0, unit: 'm' },
      { key: 'openingWidth', kind: 'number', label: 'Opening width', def: 1.1, min: 0.7, max: 2.6, unit: 'm' },
      { key: 'openingHeight', kind: 'number', label: 'Opening height', def: 1.9, min: 1.2, max: 3.4, unit: 'm' },
    ],
  },
  rock: {
    objectType: 'rock',
    category: 'nature',
    label: 'Boulder',
    description: 'Low-poly faceted boulder with seeded displacement and a believable silhouette.',
    polyBudget: 2000,
    pivot: 'base',
    materials: [ROCK],
    params: [
      SEED,
      { key: 'radius', kind: 'number', label: 'Radius', def: 0.7, min: 0.3, max: 1.4, unit: 'm' },
      { key: 'subdivisions', kind: 'int', label: 'Subdivisions', def: 2, min: 1, max: 3, unit: 'count' },
      { key: 'roughness', kind: 'number', label: 'Surface gnarl', def: 0.4, min: 0.1, max: 0.7, unit: 'ratio' },
    ],
  },
  tree: {
    objectType: 'tree',
    category: 'nature',
    label: 'Stylized tree',
    description: 'Tapered bent trunk with a cluster of faceted low-poly canopy spheres.',
    polyBudget: 3000,
    pivot: 'base',
    materials: [BARK, LEAF],
    params: [
      SEED,
      { key: 'trunkHeight', kind: 'number', label: 'Trunk height', def: 1.6, min: 0.8, max: 3.0, unit: 'm' },
      { key: 'trunkRadius', kind: 'number', label: 'Trunk radius', def: 0.16, min: 0.08, max: 0.35, unit: 'm' },
      { key: 'canopyRadius', kind: 'number', label: 'Canopy radius', def: 0.85, min: 0.4, max: 1.6, unit: 'm' },
      { key: 'canopyBlobs', kind: 'int', label: 'Canopy blobs', def: 4, min: 2, max: 6, unit: 'count' },
    ],
  },
  scifi_crate: {
    objectType: 'scifi_crate',
    category: 'mechanical',
    label: 'Sci-fi supply crate',
    description: 'Chamfered hull crate with recessed panels, corner ribs, an emissive band and a top hatch.',
    polyBudget: 8000,
    pivot: 'base',
    materials: [HULL, HULL_DARK, GLOW],
    params: [
      SEED,
      { key: 'width', kind: 'number', label: 'Width', def: 1.0, min: 0.6, max: 1.6, unit: 'm' },
      { key: 'depth', kind: 'number', label: 'Depth', def: 0.8, min: 0.5, max: 1.4, unit: 'm' },
      { key: 'height', kind: 'number', label: 'Height', def: 0.8, min: 0.5, max: 1.4, unit: 'm' },
    ],
  },
  sword: {
    objectType: 'sword',
    category: 'weapon',
    label: 'Sword',
    description: 'Tapered double-edged blade, beveled crossguard, wrapped grip and rounded pommel; symmetric.',
    polyBudget: 4000,
    pivot: 'center',
    materials: [STEEL, BRASS, LEATHER],
    params: [
      SEED,
      { key: 'bladeLength', kind: 'number', label: 'Blade length', def: 1.15, min: 0.6, max: 1.6, unit: 'm' },
      { key: 'bladeWidth', kind: 'number', label: 'Blade width', def: 0.11, min: 0.06, max: 0.18, unit: 'm' },
      { key: 'bladeThickness', kind: 'number', label: 'Blade thickness', def: 0.03, min: 0.015, max: 0.05, unit: 'm' },
      { key: 'guardWidth', kind: 'number', label: 'Guard width', def: 0.42, min: 0.25, max: 0.6, unit: 'm' },
      { key: 'gripLength', kind: 'number', label: 'Grip length', def: 0.26, min: 0.16, max: 0.4, unit: 'm' },
    ],
  },
});

export function listObjectTypes(): string[] {
  return Object.keys(GAME_ASSET_CATALOG);
}

export function listByCategory(category: AssetCategory): string[] {
  return listObjectTypes().filter((t) => GAME_ASSET_CATALOG[t].category === category);
}

export function getCatalogEntry(objectType: string): CatalogEntry | undefined {
  return GAME_ASSET_CATALOG[objectType];
}

function clampNumber(spec: ParamSpec, raw: unknown): { value: number; clamped: boolean } {
  const fallback = Number(spec.def);
  // Accept only real numbers or non-empty numeric strings. Anything else
  // (null, undefined, boolean, object, empty string) falls back to the default
  // rather than coercing through Number() to a misleading 0.
  let n: number;
  if (typeof raw === 'number') {
    n = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) {
    n = Number(raw);
  } else {
    return { value: fallback, clamped: false };
  }
  if (!Number.isFinite(n)) {
    return { value: fallback, clamped: false };
  }
  if (spec.kind === 'int') {
    n = Math.round(n);
  }
  let clamped = false;
  if (typeof spec.min === 'number' && n < spec.min) {
    n = spec.min;
    clamped = true;
  }
  if (typeof spec.max === 'number' && n > spec.max) {
    n = spec.max;
    clamped = true;
  }
  if (spec.kind === 'int') {
    n = Math.round(n);
  }
  return { value: n, clamped };
}

function coerce(spec: ParamSpec, raw: unknown): { value: number | boolean | string; clamped: boolean } {
  switch (spec.kind) {
    case 'number':
    case 'int':
      return clampNumber(spec, raw);
    case 'boolean':
      if (typeof raw === 'boolean') return { value: raw, clamped: false };
      if (raw === 'true' || raw === 1) return { value: true, clamped: false };
      if (raw === 'false' || raw === 0) return { value: false, clamped: false };
      return { value: Boolean(spec.def), clamped: false };
    case 'enum': {
      const options = spec.options ?? [];
      if (typeof raw === 'string' && options.includes(raw)) {
        return { value: raw, clamped: false };
      }
      return { value: String(spec.def), clamped: raw !== undefined && raw !== null };
    }
    default:
      return { value: spec.def, clamped: false };
  }
}

/**
 * Resolve an object type + caller params into a fully-defaulted, bounds-clamped
 * spec. Throws on an unknown object type so callers fail loudly rather than
 * dispatching an unbuildable asset. Pure and deterministic.
 */
export function resolveAssetSpec(
  objectType: string,
  params: Readonly<Record<string, unknown>> = {},
): ResolvedAssetSpec {
  const entry = GAME_ASSET_CATALOG[objectType];
  if (!entry) {
    throw new Error(
      `UNKNOWN_OBJECT_TYPE:${objectType} — known types: ${listObjectTypes().join(', ')}`,
    );
  }
  const resolved: Record<string, number | boolean | string> = {};
  const clampedKeys: string[] = [];
  const schemaKeys = new Set<string>();
  for (const spec of entry.params) {
    schemaKeys.add(spec.key);
    const { value, clamped } = coerce(spec, params[spec.key]);
    resolved[spec.key] = value;
    if (clamped) clampedKeys.push(spec.key);
  }
  const ignoredKeys = Object.keys(params).filter((k) => !schemaKeys.has(k));
  return {
    objectType: entry.objectType,
    category: entry.category,
    pivot: entry.pivot,
    polyBudget: entry.polyBudget,
    params: Object.freeze(resolved),
    materials: entry.materials,
    clampedKeys,
    ignoredKeys,
  };
}

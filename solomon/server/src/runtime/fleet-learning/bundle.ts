// IMPROVEMENT BUNDLE v1: what Kingmaker signs and sends down to ONE contributing instance.
//
// Addressed (recipient = that install's pseudonym) and short-lived, so a bundle copied off a contributor
// fails on any unmodified instance that is not its recipient. Closed like the packet: data kinds only
// (fleet-governance.ts ADOPTABLE_ITEM_KINDS). There is no kind for code, config, policy, keys or trust anchors.

import {
  ARG_SLOTS, EVAL_SUITES, FLEET_ENGINES, FLEET_ROUTES, MODEL_FAMILIES, MODEL_QUANTS, MODEL_ROLES, SKILL_CATEGORIES, STEP_OPS,
  validateAgainst, type ArgSlot, type DeviceClass, type EvalSuite, type FieldSpec, type FleetEngine, type FleetRoute, type ModelFamily,
  type ModelQuant, type ModelRole, type SkillCategory, type StepOp,
} from './packet.js';
import { ADOPTABLE_ITEM_KINDS } from './fleet-governance.js';

export const FLEET_BUNDLE_SCHEMA_ID = 'solomon.fleet-bundle.v1' as const;
export const MAX_BUNDLE_BYTES = 512 * 1024;

export interface RoutePriorItem { kind: 'route_prior'; classifier: 'voice-intent-nb-v1'; contributors: number; routes: Array<{ route: FleetRoute; docs: number; tokens: Array<{ t: string; n: number }> }> }
export interface SkillPackageItem {
  kind: 'skill_package'; skillId: string; category: SkillCategory; requires: FleetEngine[];
  steps: Array<{ op: StepOp; engine: FleetEngine; slot?: ArgSlot }>;
  fleet: { contributors: number; medianConsistency: number; medianScore: number };
}
export interface DeviceBaselineItem { kind: 'device_baseline'; deviceClass: DeviceClass; suite: EvalSuite; contributors: number; p50Ms: number; p95Ms: number; passRate: number }
export interface ModelRecommendationItem {
  kind: 'model_recommendation'; deviceClass: DeviceClass; role: ModelRole; family: ModelFamily; paramsB: number; quant: ModelQuant;
  modelDigest: string; contributors: number; tokPerSec: number; passRate: number;
}
export type BundleItem = RoutePriorItem | SkillPackageItem | DeviceBaselineItem | ModelRecommendationItem;

export interface FleetBundle {
  schema: typeof FLEET_BUNDLE_SCHEMA_ID;
  bundleId: string;
  issuer: 'kingmaker-standin';
  keyId: string;
  recipient: string;
  issuedAtMs: number;
  expiresAtMs: number;
  basis: { contributors: number; packets: number };
  items: BundleItem[];
  signature: string;
}

const count = (max: number): FieldSpec => ({ k: 'int', min: 0, max });
const ITEM_VARIANTS = {
  route_prior: { k: 'object', fields: {
    kind: { k: 'const', value: 'route_prior' }, classifier: { k: 'const', value: 'voice-intent-nb-v1' }, contributors: count(1_000_000),
    routes: { k: 'array', max: FLEET_ROUTES.length, of: { k: 'object', fields: {
      route: { k: 'enum', values: FLEET_ROUTES }, docs: { k: 'num', min: 0, max: 200 },
      tokens: { k: 'array', max: 200, of: { k: 'object', fields: { t: { k: 'vocabToken' }, n: { k: 'num', min: 0, max: 20 } } } },
    } } },
  } },
  skill_package: { k: 'object', fields: {
    kind: { k: 'const', value: 'skill_package' }, skillId: { k: 'vocabSlug', maxParts: 6 }, category: { k: 'enum', values: SKILL_CATEGORIES },
    requires: { k: 'array', max: FLEET_ENGINES.length, of: { k: 'enum', values: FLEET_ENGINES } },
    steps: { k: 'array', max: 24, of: { k: 'object', optional: ['slot'], fields: { op: { k: 'enum', values: STEP_OPS }, engine: { k: 'enum', values: FLEET_ENGINES }, slot: { k: 'enum', values: ARG_SLOTS } } } },
    fleet: { k: 'object', fields: { contributors: count(1_000_000), medianConsistency: { k: 'num', min: 0, max: 1 }, medianScore: { k: 'num', min: 0, max: 1 } } },
  } },
  device_baseline: { k: 'object', fields: {
    kind: { k: 'const', value: 'device_baseline' }, deviceClass: { k: 'deviceClass' }, suite: { k: 'enum', values: EVAL_SUITES }, contributors: count(1_000_000),
    p50Ms: count(3_600_000), p95Ms: count(3_600_000), passRate: { k: 'num', min: 0, max: 1 },
  } },
  model_recommendation: { k: 'object', fields: {
    kind: { k: 'const', value: 'model_recommendation' }, deviceClass: { k: 'deviceClass' }, role: { k: 'enum', values: MODEL_ROLES },
    family: { k: 'enum', values: MODEL_FAMILIES }, paramsB: { k: 'num', min: 0, max: 2_000 }, quant: { k: 'enum', values: MODEL_QUANTS },
    modelDigest: { k: 'digest' }, contributors: count(1_000_000), tokPerSec: { k: 'num', min: 0, max: 10_000 }, passRate: { k: 'num', min: 0, max: 1 },
  } },
} as const satisfies Record<(typeof ADOPTABLE_ITEM_KINDS)[number], FieldSpec & { k: 'object' }>;

const UNSIGNED_BUNDLE_SCHEMA = { k: 'object', fields: {
  schema: { k: 'const', value: FLEET_BUNDLE_SCHEMA_ID },
  bundleId: { k: 'hexId', prefix: 'fb', hexLength: 32 },
  issuer: { k: 'const', value: 'kingmaker-standin' },
  keyId: { k: 'hexId', prefix: 'km', hexLength: 16 },
  recipient: { k: 'hexId', prefix: 'fi', hexLength: 32 },
  issuedAtMs: count(Number.MAX_SAFE_INTEGER), expiresAtMs: count(Number.MAX_SAFE_INTEGER),
  basis: { k: 'object', fields: { contributors: count(1_000_000), packets: count(1_000_000_000) } },
  items: { k: 'array', max: 256, of: { k: 'tagged', tag: 'kind', variants: ITEM_VARIANTS } },
} } as const satisfies FieldSpec;

/** Shape check of a bundle minus its signature. Unknown item kinds are refused here, before anything else. */
export function validateBundleShape(unsigned: unknown): string[] {
  return validateAgainst(UNSIGNED_BUNDLE_SCHEMA, unsigned, 'bundle');
}

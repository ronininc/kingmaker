// FLEET CONTRIBUTION PACKET v1: the only shape an instance may send up to Kingmaker.
//
// Every field is CLOSED: an enum, a bounded number, a boolean, a random id, a day, a version, a word from the
// public fleet vocabulary, or a bounded array/object of those. There is no free-text field, so a packet has
// nowhere to carry a transcript, a file, a screen, a contact, a credential or a name. Two guards hold that:
//   1. At build time, PACKET_HAS_NO_FREE_TEXT fails `tsc` if any packet type gains a plain `string` leaf.
//   2. At runtime, validatePacket() refuses anything outside PACKET_SCHEMA (unknown keys included), and the
//      schema DSL has no open-string kind to declare one with (tests/fleet-learning-packet-guard walks it).
// A field that could hold personal data would need real consent, not fine print, so it must fail the build.

import { isFleetVocabularyToken } from './vocabulary.js';

export const FLEET_PACKET_SCHEMA_ID = 'solomon.fleet-contribution.v1' as const;
export const FLEET_SANITIZER_VERSION = 'fleet-sanitizer-v1' as const;

// ── Closed vocabularies ──────────────────────────────────────────────────────────────────────────
export const FLEET_ROUTES = ['showcase', 'codegen', 'fabrication', 'crm', 'project', 'research', 'question', 'decision', 'conversation'] as const;
export const FLEET_ENGINES = ['research', 'reasoning', 'codegen', 'create', 'media', 'crm', 'comms', 'maps', 'voice', 'device'] as const;
export const SKILL_CATEGORIES = [...FLEET_ENGINES, 'meta'] as const;
/** Procedure steps, as the governed process records them. Values never travel, only the step's shape. */
export const STEP_OPS = ['understand', 'plan', 'retrieve', 'search', 'read', 'compute', 'draft', 'render', 'verify', 'cite', 'summarize', 'propose', 'ask_owner', 'commit', 'send', 'pay', 'delete'] as const;
/** A gated op acts on the world. A procedure may contain one only after `propose` and `ask_owner`. */
export const GATED_STEP_OPS = ['commit', 'send', 'pay', 'delete'] as const;
/** Placeholders for what a step works on. The actual value (a name, an address, an amount) is never sent. */
export const ARG_SLOTS = ['query', 'topic', 'place', 'person', 'file', 'amount', 'recipient', 'app', 'url'] as const;
export const EVAL_SUITES = ['engine-research', 'engine-reasoning', 'engine-codegen', 'engine-create', 'engine-media', 'engine-crm', 'engine-comms', 'engine-maps', 'engine-voice', 'doctor-ollama-probe', 'boot-ready', 'turn-latency'] as const;
export const MODEL_FAMILIES = ['qwen3', 'qwen3.5', 'qwen2.5', 'qwen2.5-coder', 'gemma', 'granite-code', 'llama', 'deepseek', 'glm', 'kimi', 'phi', 'mistral', 'nomic-embed', 'moondream', 'other'] as const;
export const MODEL_QUANTS = ['q4', 'q5', 'q8', 'f16', 'other'] as const;
export const MODEL_ROLES = ['chat', 'decision', 'planner', 'classifier', 'codegen', 'vision', 'embed', 'voice'] as const;
export const DEVICE_PLATFORMS = ['darwin', 'linux', 'win32'] as const;
export const DEVICE_ARCHES = ['arm64', 'x64'] as const;
export const DEVICE_MEMORY_BUCKETS_GB = ['8', '16', '24', '32', '48', '64', '96', '128', '192', '256'] as const;
/** Kinds a later slice will add. Named here so a packet carrying one is refused with a plain reason. */
export const RESERVED_ARTIFACT_KINDS = ['lora_delta'] as const;

export type FleetRoute = (typeof FLEET_ROUTES)[number];
export type FleetEngine = (typeof FLEET_ENGINES)[number];
export type SkillCategory = (typeof SKILL_CATEGORIES)[number];
export type StepOp = (typeof STEP_OPS)[number];
export type ArgSlot = (typeof ARG_SLOTS)[number];
export type EvalSuite = (typeof EVAL_SUITES)[number];
export type ModelFamily = (typeof MODEL_FAMILIES)[number];
export type ModelQuant = (typeof MODEL_QUANTS)[number];
export type ModelRole = (typeof MODEL_ROLES)[number];
export type DeviceClass = `${(typeof DEVICE_PLATFORMS)[number]}-${(typeof DEVICE_ARCHES)[number]}-${(typeof DEVICE_MEMORY_BUCKETS_GB)[number]}gb`;

// Branded strings: each is only ever produced by a closed checker below (a random id, a day, a version, a
// vocabulary word). The brand is what lets the build-time guard tell them apart from a plain `string`.
declare const closed: unique symbol;
type Closed<K extends string> = string & { readonly [closed]: K };
export type PacketId = Closed<'packet-id'>;
export type InstallationId = Closed<'installation-id'>;
export type Day = Closed<'day'>;
export type Version = Closed<'version'>;
export type Digest = Closed<'sha256'>;
export type VocabToken = Closed<'vocab-token'>;
export type VocabSlug = Closed<'vocab-slug'>;

// ── Packet types ─────────────────────────────────────────────────────────────────────────────────
export interface RouteStatsArtifact {
  kind: 'route_stats';
  classifier: 'voice-intent-nb-v1';
  /** Naive Bayes sufficient statistics: per route, how many confirmed requests and in how many of them each
   *  vocabulary word appeared. Clipped per contributor so no one instance can swamp the fleet. */
  routes: Array<{ route: FleetRoute; docs: number; tokens: Array<{ t: VocabToken; n: number }> }>;
}
export interface SkillScorecard { runs: number; window: number; cleanStreak: number; consistency: number; meanScore: number; graduated: boolean }
export interface SkillPackageArtifact {
  kind: 'skill_package';
  skillId: VocabSlug;
  category: SkillCategory;
  requires: FleetEngine[];
  steps: Array<{ op: StepOp; engine: FleetEngine; slot?: ArgSlot }>;
  scorecard: SkillScorecard;
}
export interface DeviceEvalArtifact { kind: 'device_eval'; suite: EvalSuite; passed: number; total: number; p50Ms: number; p95Ms: number }
export interface ModelTrialArtifact {
  kind: 'model_trial';
  family: ModelFamily; paramsB: number; quant: ModelQuant; role: ModelRole;
  /** The weights' content digest (Ollama's), not the model's local name: a local tag can be anything. */
  modelDigest: Digest;
  trials: number; tokPerSec: number; passRate: number; peakRssMb: number; loadMs: number;
}
export type FleetArtifact = RouteStatsArtifact | SkillPackageArtifact | DeviceEvalArtifact | ModelTrialArtifact;

export interface ContributionPacket {
  schema: typeof FLEET_PACKET_SCHEMA_ID;
  packetId: PacketId;
  /** Random, generated once per install. Pseudonymous: it identifies the install for reputation and
   *  reciprocity, never the person (no hostname, serial, account or user name). */
  installationId: InstallationId;
  /** Day, not timestamp: a coarse clock gives no activity timeline. */
  day: Day;
  runtimeVersion: Version;
  deviceClass: DeviceClass;
  sanitized: true;
  sanitizerVersion: typeof FLEET_SANITIZER_VERSION;
  artifacts: FleetArtifact[];
}

// ── BUILD-TIME GUARD: no field of a packet may be a plain (open) string ─────────────────────────────
// A string subtype is judged only as a string (a branded string must not be walked as an object: its
// String index signature would read as an open string). Unions distribute, so one open member is enough.
type HasOpenString<T> =
  T extends string ? (string extends T ? true : false)
    : T extends readonly (infer E)[] ? HasOpenString<E>
      : T extends object ? (true extends { [K in keyof T]-?: HasOpenString<T[K]> }[keyof T] ? true : false)
        : false;
/** `true` only when T has no plain-`string` leaf anywhere; otherwise `never`, so the assignment fails. */
export type AssertNoFreeText<T> = [HasOpenString<T>] extends [false] ? true : never;
export const PACKET_HAS_NO_FREE_TEXT: AssertNoFreeText<ContributionPacket> = true;

// ── Runtime schema (the same shape, as data, so it can be walked and enforced) ──────────────────────
export type FieldSpec =
  | { k: 'const'; value: string | boolean }
  | { k: 'enum'; values: readonly string[] }
  | { k: 'int'; min: number; max: number }
  | { k: 'num'; min: number; max: number }
  | { k: 'bool' }
  | { k: 'hexId'; prefix: 'fp' | 'fi' | 'fb' | 'km'; hexLength: 16 | 32 }
  | { k: 'digest' }
  | { k: 'day' }
  | { k: 'version' }
  | { k: 'vocabToken' }
  | { k: 'vocabSlug'; maxParts: number }
  | { k: 'deviceClass' }
  | { k: 'array'; of: FieldSpec; max: number }
  | { k: 'object'; fields: Readonly<Record<string, FieldSpec>>; optional?: readonly string[] }
  | { k: 'tagged'; tag: string; variants: Readonly<Record<string, FieldSpec & { k: 'object' }>>; reserved?: readonly string[] };

/** Leaf kinds that cannot hold free text. A new kind must be added here deliberately, and the guard test
 *  fails on any kind it does not know. */
export const CLOSED_LEAF_KINDS = ['const', 'enum', 'int', 'num', 'bool', 'hexId', 'digest', 'day', 'version', 'vocabToken', 'vocabSlug', 'deviceClass'] as const;

const ARTIFACT_VARIANTS = {
  route_stats: { k: 'object', fields: {
    kind: { k: 'const', value: 'route_stats' },
    classifier: { k: 'const', value: 'voice-intent-nb-v1' },
    routes: { k: 'array', max: FLEET_ROUTES.length, of: { k: 'object', fields: {
      route: { k: 'enum', values: FLEET_ROUTES },
      docs: { k: 'int', min: 0, max: 200 },
      tokens: { k: 'array', max: 200, of: { k: 'object', fields: { t: { k: 'vocabToken' }, n: { k: 'int', min: 1, max: 20 } } } },
    } } },
  } },
  skill_package: { k: 'object', fields: {
    kind: { k: 'const', value: 'skill_package' },
    skillId: { k: 'vocabSlug', maxParts: 6 },
    category: { k: 'enum', values: SKILL_CATEGORIES },
    requires: { k: 'array', max: FLEET_ENGINES.length, of: { k: 'enum', values: FLEET_ENGINES } },
    steps: { k: 'array', max: 24, of: { k: 'object', optional: ['slot'], fields: {
      op: { k: 'enum', values: STEP_OPS }, engine: { k: 'enum', values: FLEET_ENGINES }, slot: { k: 'enum', values: ARG_SLOTS },
    } } },
    scorecard: { k: 'object', fields: {
      runs: { k: 'int', min: 0, max: 100_000 }, window: { k: 'int', min: 1, max: 100 }, cleanStreak: { k: 'int', min: 0, max: 100_000 },
      consistency: { k: 'num', min: 0, max: 1 }, meanScore: { k: 'num', min: 0, max: 1 }, graduated: { k: 'bool' },
    } },
  } },
  device_eval: { k: 'object', fields: {
    kind: { k: 'const', value: 'device_eval' }, suite: { k: 'enum', values: EVAL_SUITES },
    passed: { k: 'int', min: 0, max: 100_000 }, total: { k: 'int', min: 1, max: 100_000 },
    p50Ms: { k: 'int', min: 0, max: 3_600_000 }, p95Ms: { k: 'int', min: 0, max: 3_600_000 },
  } },
  model_trial: { k: 'object', fields: {
    kind: { k: 'const', value: 'model_trial' }, family: { k: 'enum', values: MODEL_FAMILIES },
    paramsB: { k: 'num', min: 0, max: 2_000 }, quant: { k: 'enum', values: MODEL_QUANTS }, role: { k: 'enum', values: MODEL_ROLES },
    modelDigest: { k: 'digest' }, trials: { k: 'int', min: 1, max: 10_000 }, tokPerSec: { k: 'num', min: 0, max: 10_000 },
    passRate: { k: 'num', min: 0, max: 1 }, peakRssMb: { k: 'int', min: 0, max: 1_048_576 }, loadMs: { k: 'int', min: 0, max: 3_600_000 },
  } },
} as const satisfies Record<FleetArtifact['kind'], FieldSpec & { k: 'object' }>;

export const PACKET_SCHEMA = { k: 'object', fields: {
  schema: { k: 'const', value: FLEET_PACKET_SCHEMA_ID },
  packetId: { k: 'hexId', prefix: 'fp', hexLength: 32 },
  installationId: { k: 'hexId', prefix: 'fi', hexLength: 32 },
  day: { k: 'day' },
  runtimeVersion: { k: 'version' },
  deviceClass: { k: 'deviceClass' },
  sanitized: { k: 'const', value: true },
  sanitizerVersion: { k: 'const', value: FLEET_SANITIZER_VERSION },
  artifacts: { k: 'array', max: 64, of: { k: 'tagged', tag: 'kind', variants: ARTIFACT_VARIANTS, reserved: RESERVED_ARTIFACT_KINDS } },
} } as const satisfies FieldSpec;

// ── Closed checkers ──────────────────────────────────────────────────────────────────────────────
const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-(?:alpha|beta|rc|dev)(?:\.\d{1,4})?)?$/;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const DEVICE_CLASS_RE = new RegExp(`^(${DEVICE_PLATFORMS.join('|')})-(${DEVICE_ARCHES.join('|')})-(${DEVICE_MEMORY_BUCKETS_GB.join('|')})gb$`);
export const isHexId = (v: unknown, prefix: string, len = 32): boolean => typeof v === 'string' && new RegExp(`^${prefix}_[a-f0-9]{${len}}$`).test(v);
export const isDay = (v: unknown): v is Day => typeof v === 'string' && DAY_RE.test(v);
export const isVersion = (v: unknown): v is Version => typeof v === 'string' && VERSION_RE.test(v);
export const isDigest = (v: unknown): v is Digest => typeof v === 'string' && DIGEST_RE.test(v);
export const isDeviceClass = (v: unknown): v is DeviceClass => typeof v === 'string' && DEVICE_CLASS_RE.test(v);
export const isVocabSlug = (v: unknown, maxParts = 6): v is VocabSlug => {
  if (typeof v !== 'string' || v.length > 120) return false;
  const parts = v.split('-');
  return parts.length >= 1 && parts.length <= maxParts && parts.every((p) => isFleetVocabularyToken(p));
};

/** Validation errors name the PATH and the rule, never the offending value (it may be the very data the
 *  rule exists to keep out, and errors get logged). */
function check(spec: FieldSpec, value: unknown, path: string, errors: string[]): void {
  if (errors.length >= 50) return;
  switch (spec.k) {
    case 'const': if (value !== spec.value) errors.push(`${path}: must be the constant ${JSON.stringify(spec.value)}`); return;
    case 'enum': if (typeof value !== 'string' || !spec.values.includes(value)) errors.push(`${path}: not one of the ${spec.values.length} allowed values`); return;
    case 'int': if (typeof value !== 'number' || !Number.isInteger(value) || value < spec.min || value > spec.max) errors.push(`${path}: must be an integer ${spec.min}..${spec.max}`); return;
    case 'num': if (typeof value !== 'number' || !Number.isFinite(value) || value < spec.min || value > spec.max) errors.push(`${path}: must be a number ${spec.min}..${spec.max}`); return;
    case 'bool': if (typeof value !== 'boolean') errors.push(`${path}: must be a boolean`); return;
    case 'hexId': if (!isHexId(value, spec.prefix, spec.hexLength)) errors.push(`${path}: must be a random ${spec.prefix}_ id`); return;
    case 'digest': if (!isDigest(value)) errors.push(`${path}: must be a sha256 hex digest`); return;
    case 'day': if (!isDay(value)) errors.push(`${path}: must be a YYYY-MM-DD day`); return;
    case 'version': if (!isVersion(value)) errors.push(`${path}: must be a release version`); return;
    case 'vocabToken': if (!isFleetVocabularyToken(value)) errors.push(`${path}: not a public fleet-vocabulary word`); return;
    case 'vocabSlug': if (!isVocabSlug(value, spec.maxParts)) errors.push(`${path}: must be public fleet-vocabulary words joined by '-'`); return;
    case 'deviceClass': if (!isDeviceClass(value)) errors.push(`${path}: must be a coarse device class`); return;
    case 'array': {
      if (!Array.isArray(value)) { errors.push(`${path}: must be an array`); return; }
      if (value.length > spec.max) { errors.push(`${path}: more than ${spec.max} items`); return; }
      value.forEach((item, i) => check(spec.of, item, `${path}[${i}]`, errors));
      return;
    }
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) { errors.push(`${path}: must be a plain object`); return; }
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) if (!Object.prototype.hasOwnProperty.call(spec.fields, key)) errors.push(`${path}: field not in the packet schema (refused, never stripped silently)`);
      for (const [key, fieldSpec] of Object.entries(spec.fields)) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) { if (!spec.optional?.includes(key)) errors.push(`${path}.${key}: required`); continue; }
        check(fieldSpec, record[key], `${path}.${key}`, errors);
      }
      return;
    }
    case 'tagged': {
      const tag = value && typeof value === 'object' ? (value as Record<string, unknown>)[spec.tag] : undefined;
      if (typeof tag === 'string' && spec.reserved?.includes(tag)) { errors.push(`${path}: '${tag}' is a later slice and is refused in v1`); return; }
      const variant = typeof tag === 'string' && Object.prototype.hasOwnProperty.call(spec.variants, tag) ? spec.variants[tag] : undefined;
      if (!variant) { errors.push(`${path}.${spec.tag}: unknown artifact kind`); return; }
      check(variant, value, path, errors);
      return;
    }
  }
}

/** Check any value against a schema written in this DSL (the bundle format reuses it). */
export function validateAgainst(spec: FieldSpec, value: unknown, rootPath: string): string[] {
  const errors: string[] = [];
  check(spec, value, rootPath, errors);
  return errors;
}

export type PacketVerdict = { ok: true; packet: ContributionPacket } | { ok: false; errors: string[] };

/** Strict: anything outside the schema is refused whole. Used by the instance before it sends and by
 *  Kingmaker on receipt (the same function on both ends of the diode). */
export function validatePacket(raw: unknown): PacketVerdict {
  const errors: string[] = [];
  check(PACKET_SCHEMA, raw, 'packet', errors);
  if (errors.length) return { ok: false, errors };
  const packet = raw as ContributionPacket;
  // Cross-field rules the per-field schema cannot express.
  for (const [i, a] of packet.artifacts.entries()) {
    if (a.kind === 'device_eval' && a.passed > a.total) errors.push(`packet.artifacts[${i}]: passed exceeds total`);
    if (a.kind === 'device_eval' && a.p50Ms > a.p95Ms) errors.push(`packet.artifacts[${i}]: p50 exceeds p95`);
    if (a.kind === 'skill_package' && a.scorecard.cleanStreak > a.scorecard.runs) errors.push(`packet.artifacts[${i}]: clean streak exceeds runs`);
    if (a.kind === 'route_stats') {
      const seen = new Set<string>();
      for (const r of a.routes) {
        if (seen.has(r.route)) errors.push(`packet.artifacts[${i}]: route listed twice`);
        seen.add(r.route);
        if (r.tokens.some((t) => t.n > r.docs)) errors.push(`packet.artifacts[${i}]: a word appears in more requests than the route has`);
        if (new Set(r.tokens.map((t) => t.t)).size !== r.tokens.length) errors.push(`packet.artifacts[${i}]: a word listed twice`);
      }
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, packet };
}

/** Deterministic JSON (sorted keys at every depth) for signing and hashing. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

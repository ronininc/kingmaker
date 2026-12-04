// FLEET SANITIZER: the one function that turns what an instance learned locally into a contribution packet.
//
// Input is LOCAL and may hold anything: the operator's own words from governed routing records, a skill's
// real arguments, model names, the host's details. Output is a ContributionPacket, which can only hold closed
// values (packet.ts). The rules, in order of strength:
//   1. Allowlist, not blocklist. A packet field is built from a closed set (enum, bounded number, public
//      vocabulary word). Whatever does not map onto one is dropped. Nothing is copied through as text.
//   2. Scrub before counting. Free text is stripped of personal-data and secret shapes BEFORE it is split
//      into words, so a fragment of an email address or a key can never be counted as a word.
//   3. Local k-anonymity. A word is counted for a route only when it appears in at least MIN_WORD_SUPPORT
//      separate confirmed requests, and a route is reported only with MIN_ROUTE_EXAMPLES of them, so one
//      unusual request cannot be read back out of the counts.
//   4. Clip. Per-route counts are capped (the schema bounds), so one instance cannot swamp the fleet.
//   5. The report says WHAT KIND of thing was stripped and how many, never the thing itself.
// The packet is validated by validatePacket() before it is returned; a failure is a bug and throws.

import { randomBytes } from 'node:crypto';
import { FLEET_FUNCTION_WORDS, isFleetVocabularyToken } from './vocabulary.js';
import {
  ARG_SLOTS, DEVICE_ARCHES, DEVICE_MEMORY_BUCKETS_GB, DEVICE_PLATFORMS, EVAL_SUITES, FLEET_ENGINES, FLEET_PACKET_SCHEMA_ID,
  FLEET_ROUTES, FLEET_SANITIZER_VERSION, MODEL_FAMILIES, MODEL_ROLES, SKILL_CATEGORIES, STEP_OPS,
  isDigest, isHexId, isVersion, validatePacket,
  type ArgSlot, type ContributionPacket, type Day, type DeviceClass, type FleetArtifact, type FleetEngine, type FleetRoute,
  type InstallationId, type ModelFamily, type ModelQuant, type PacketId, type SkillCategory, type StepOp, type Version, type VocabSlug, type VocabToken,
} from './packet.js';

export const MIN_WORD_SUPPORT = 2;
export const MIN_ROUTE_EXAMPLES = 3;
const MAX_ROUTE_DOCS = 200;
const MAX_WORD_COUNT = 20;
const MAX_WORDS_PER_ROUTE = 200;

// ── Local (unsanitized) input ───────────────────────────────────────────────────────────────────
export interface LocalRoutingExample { transcript: string; route: string; signal: 'confirmed' | 'used' | 'corrected'; correctedRoute?: string }
export interface LocalSkillRecord {
  id: string;
  category: string;
  steps: Array<{ op: string; engine: string; slot?: string; value?: unknown }>;
  history: Array<{ score: number; clean: boolean }>;
  window: number;
  graduated: boolean;
}
export interface LocalEvalRecord { suite: string; passed: number; total: number; latenciesMs: number[] }
export interface LocalModelTrial { model: string; digest?: string; role: string; trials: number; tokPerSec: number; passRate: number; peakRssMb: number; loadMs: number }
export interface LocalLearningDraft {
  installationId: string;
  runtimeVersion: string;
  device: { platform: string; arch: string; totalMemBytes: number; [other: string]: unknown };
  routing?: LocalRoutingExample[];
  skills?: LocalSkillRecord[];
  evals?: LocalEvalRecord[];
  modelTrials?: LocalModelTrial[];
  /** Anything else a caller attaches is ignored: only the fields above are ever read. */
  [other: string]: unknown;
}

export type StripCategory =
  | 'email' | 'phone' | 'payment_card' | 'national_id' | 'ip_address' | 'mac_address' | 'url' | 'file_path' | 'street_address' | 'handle'
  | 'secret_key' | 'jwt' | 'private_key' | 'bearer_token' | 'long_hex_or_base64'
  | 'word_not_in_public_vocabulary' | 'word_below_local_support' | 'route_below_local_minimum' | 'unknown_route'
  | 'skill_id_not_public_words' | 'skill_step_value' | 'skill_step_not_closed' | 'eval_suite_unknown'
  | 'model_local_name' | 'model_without_digest' | 'device_detail' | 'unread_draft_field';

export interface SanitizeReport { stripped: Partial<Record<StripCategory, number>>; heldBack: { skills: number; evals: number; modelTrials: number; routes: number } }
export interface SanitizeResult { packet: ContributionPacket; report: SanitizeReport }

// ── Personal-data and secret shapes (scrubbed out of text before any word is counted) ───────────────
// Order matters: the most specific shapes go first so a key inside a URL is counted as a key.
const SCRUBBERS: Array<[StripCategory, RegExp]> = [
  ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g],
  ['bearer_token', /\b(?:bearer|token|apikey|api[_-]?key|secret|password|passwd|pwd)\s*[:=]?\s*\S{6,}/gi],
  ['secret_key', /\b(?:sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:rk|pk|sk)_(?:live|test)_[A-Za-z0-9]{16,}|hf_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{20})/g],
  ['email', /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi],
  ['url', /\b(?:https?|ftp|file|ssh):\/\/\S+|\bwww\.\S+/gi],
  ['file_path', /(?:~|\/Users|\/home|\/Volumes|\/private|\/var|\/etc|[A-Za-z]:\\)[\\/]\S*/g],
  ['mac_address', /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi],
  ['ip_address', /\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi],
  ['national_id', /\b\d{3}-\d{2}-\d{4}\b/g],
  ['payment_card', /\b(?:\d[ -]?){13,19}\b/g],
  ['phone', /(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g],
  ['street_address', /\b\d{1,6}\s+(?:[A-Za-z]+\s+){0,3}(?:st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pl|place|pkwy|hwy|suite|apt)\b\.?/gi],
  ['handle', /(?:^|\s)@[A-Za-z0-9_.]{2,}/g],
  ['long_hex_or_base64', /\b[A-Fa-f0-9]{32,}\b|\b[A-Za-z0-9+/]{40,}={0,2}/g],
];

function bump(report: SanitizeReport, category: StripCategory, by = 1): void {
  if (by > 0) report.stripped[category] = (report.stripped[category] ?? 0) + by;
}

/** Remove every personal-data and secret shape from text. Returns the remaining text and counts found. */
export function scrubText(text: string, report: SanitizeReport): string {
  let out = typeof text === 'string' ? text : '';
  for (const [category, re] of SCRUBBERS) {
    out = out.replace(re, () => { bump(report, category); return ' '; });
  }
  return out;
}

/** The words of scrubbed text that the public vocabulary allows. Anything else is counted, not kept. */
export function publicWords(text: string, report: SanitizeReport): string[] {
  const words = scrubText(text, report).toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const kept: string[] = [];
  for (const w of words) {
    if (isFleetVocabularyToken(w)) kept.push(w);
    else bump(report, 'word_not_in_public_vocabulary');
  }
  return kept;
}

const memBucket = (bytes: number): (typeof DEVICE_MEMORY_BUCKETS_GB)[number] => {
  const gb = Number.isFinite(bytes) && bytes > 0 ? bytes / 1024 ** 3 : 8;
  // Round down to the nearest bucket so a 7.9 GB report reads as 8 and nothing finer than a bucket leaves.
  const buckets = DEVICE_MEMORY_BUCKETS_GB.map(Number);
  let pick = buckets[0];
  for (const b of buckets) if (gb >= b - 0.5) pick = b;
  return String(pick) as (typeof DEVICE_MEMORY_BUCKETS_GB)[number];
};

function deviceClassOf(device: LocalLearningDraft['device'], report: SanitizeReport): DeviceClass {
  const platform = (DEVICE_PLATFORMS as readonly string[]).includes(device?.platform) ? device.platform : 'darwin';
  const arch = (DEVICE_ARCHES as readonly string[]).includes(device?.arch) ? device.arch : 'arm64';
  const extra = Object.keys(device ?? {}).filter((k) => !['platform', 'arch', 'totalMemBytes'].includes(k)).length;
  bump(report, 'device_detail', extra);
  return `${platform}-${arch}-${memBucket(device?.totalMemBytes)}gb` as DeviceClass;
}

const isRoute = (r: unknown): r is FleetRoute => typeof r === 'string' && (FLEET_ROUTES as readonly string[]).includes(r);

function routeStats(examples: LocalRoutingExample[], report: SanitizeReport): FleetArtifact | null {
  // One example → the route it truly belongs to (the corrected route for a correction, else its own), and the
  // SET of public words in it (presence, not frequency: repeating a word in one request adds nothing).
  const perRoute = new Map<FleetRoute, Array<Set<string>>>();
  for (const ex of examples) {
    const target = ex.signal === 'corrected' ? ex.correctedRoute : ex.route;
    if (!isRoute(target) || (ex.signal === 'corrected' && target === ex.route)) { bump(report, 'unknown_route'); continue; }
    const words = new Set(publicWords(ex.transcript, report).filter((w) => !FLEET_FUNCTION_WORDS.has(w)));
    if (!words.size) continue;
    perRoute.set(target, [...(perRoute.get(target) ?? []), words]);
  }
  const routes: Array<{ route: FleetRoute; docs: number; tokens: Array<{ t: VocabToken; n: number }> }> = [];
  for (const route of FLEET_ROUTES) {
    const docs = perRoute.get(route) ?? [];
    if (!docs.length) continue;
    if (docs.length < MIN_ROUTE_EXAMPLES) { bump(report, 'route_below_local_minimum'); report.heldBack.routes += 1; continue; }
    const counts = new Map<string, number>();
    for (const set of docs) for (const w of set) counts.set(w, (counts.get(w) ?? 0) + 1);
    const tokens: Array<{ t: VocabToken; n: number }> = [];
    for (const [t, n] of [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) {
      if (n < MIN_WORD_SUPPORT) { bump(report, 'word_below_local_support'); continue; }
      if (tokens.length >= MAX_WORDS_PER_ROUTE) break;
      tokens.push({ t: t as VocabToken, n: Math.min(n, MAX_WORD_COUNT) });
    }
    const docCount = Math.min(docs.length, MAX_ROUTE_DOCS);
    routes.push({ route, docs: docCount, tokens: tokens.map((x) => ({ t: x.t, n: Math.min(x.n, docCount) })) });
  }
  return routes.length ? { kind: 'route_stats', classifier: 'voice-intent-nb-v1', routes } : null;
}

const inSet = <T extends string>(set: readonly T[], v: unknown): v is T => typeof v === 'string' && (set as readonly string[]).includes(v);

/** A skill's id leaves only as public words; a local id holding anything else keeps the skill at home. */
function publicSkillId(id: string): VocabSlug | null {
  const parts = String(id || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!parts.length || parts.length > 6 || !parts.every((p) => isFleetVocabularyToken(p))) return null;
  return parts.join('-') as VocabSlug;
}

function skillPackage(skill: LocalSkillRecord, report: SanitizeReport): FleetArtifact | null {
  const skillId = publicSkillId(skill.id);
  if (!skillId) { bump(report, 'skill_id_not_public_words'); return null; }
  if (!inSet<SkillCategory>(SKILL_CATEGORIES, skill.category)) { bump(report, 'skill_step_not_closed'); return null; }
  const steps: Array<{ op: StepOp; engine: FleetEngine; slot?: ArgSlot }> = [];
  for (const step of (skill.steps ?? []).slice(0, 24)) {
    if (step && 'value' in step && step.value !== undefined) bump(report, 'skill_step_value'); // the real argument never travels
    if (!inSet<StepOp>(STEP_OPS, step?.op) || !inSet<FleetEngine>(FLEET_ENGINES, step?.engine)) { bump(report, 'skill_step_not_closed'); return null; }
    steps.push(inSet<ArgSlot>(ARG_SLOTS, step.slot) ? { op: step.op, engine: step.engine, slot: step.slot } : { op: step.op, engine: step.engine });
  }
  if (!steps.length) return null;
  const history = Array.isArray(skill.history) ? skill.history : [];
  const window = Math.max(1, Math.min(100, Math.floor(Number(skill.window) || 5)));
  let cleanStreak = 0;
  for (let i = history.length - 1; i >= 0 && history[i]?.clean; i--) cleanStreak++;
  const recent = history.slice(-window);
  const round3 = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000;
  return {
    kind: 'skill_package', skillId, category: skill.category,
    requires: [...new Set(steps.map((s) => s.engine))],
    steps,
    scorecard: {
      runs: Math.min(history.length, 100_000), window, cleanStreak: Math.min(cleanStreak, 100_000),
      consistency: round3(recent.length ? recent.filter((h) => h?.clean).length / recent.length : 0),
      meanScore: round3(history.length ? history.reduce((s, h) => s + (Number(h?.score) || 0), 0) / history.length : 0),
      graduated: Boolean(skill.graduated),
    },
  };
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

function deviceEval(ev: LocalEvalRecord, report: SanitizeReport): FleetArtifact | null {
  if (!inSet(EVAL_SUITES, ev?.suite)) { bump(report, 'eval_suite_unknown'); return null; }
  const total = Math.floor(Number(ev.total));
  const passed = Math.floor(Number(ev.passed));
  if (!(total >= 1) || !(passed >= 0) || passed > total) return null;
  const lat = (ev.latenciesMs ?? []).map(Number).filter((n) => Number.isFinite(n) && n >= 0).map((n) => Math.min(Math.round(n), 3_600_000)).sort((a, b) => a - b);
  return { kind: 'device_eval', suite: ev.suite, passed: Math.min(passed, 100_000), total: Math.min(total, 100_000), p50Ms: percentile(lat, 0.5), p95Ms: percentile(lat, 0.95) };
}

/** A local model NAME can be anything (a custom tag can carry a person's name), so only what the public
 *  naming says about it leaves: family, size and quantisation, plus the content digest of the weights. */
export function describeModel(name: string): { family: ModelFamily; paramsB: number; quant: ModelQuant } {
  const n = String(name || '').toLowerCase();
  const familyOrder: ModelFamily[] = ['qwen2.5-coder', 'qwen3.5', 'qwen3', 'qwen2.5', 'granite-code', 'nomic-embed', 'moondream', 'gemma', 'llama', 'deepseek', 'glm', 'kimi', 'phi', 'mistral'];
  const family = familyOrder.find((f) => n.includes(f)) ?? 'other';
  const size = /[:\-_](\d+(?:\.\d+)?)b\b/.exec(n);
  const quant: ModelQuant = /q4/.test(n) ? 'q4' : /q5/.test(n) ? 'q5' : /q8/.test(n) ? 'q8' : /f16|fp16/.test(n) ? 'f16' : 'other';
  return { family, paramsB: size ? Math.min(2000, Number(size[1])) : 0, quant };
}

function modelTrial(t: LocalModelTrial, report: SanitizeReport): FleetArtifact | null {
  bump(report, 'model_local_name');
  if (!isDigest(t?.digest)) { bump(report, 'model_without_digest'); return null; }
  if (!inSet(MODEL_ROLES, t.role)) return null;
  const { family, paramsB, quant } = describeModel(t.model);
  const clampN = (v: unknown, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number(v) || 0));
  return {
    kind: 'model_trial', family, paramsB, quant, role: t.role, modelDigest: t.digest,
    trials: Math.round(clampN(t.trials, 1, 10_000)), tokPerSec: Math.round(clampN(t.tokPerSec, 0, 10_000) * 10) / 10,
    passRate: Math.round(clampN(t.passRate, 0, 1) * 1000) / 1000, peakRssMb: Math.round(clampN(t.peakRssMb, 0, 1_048_576)), loadMs: Math.round(clampN(t.loadMs, 0, 3_600_000)),
  };
}

export const newPacketId = (): PacketId => `fp_${randomBytes(16).toString('hex')}` as PacketId;
export const newInstallationId = (): InstallationId => `fi_${randomBytes(16).toString('hex')}` as InstallationId;
const today = (at: Date): Day => at.toISOString().slice(0, 10) as Day;

const READ_DRAFT_FIELDS = new Set(['installationId', 'runtimeVersion', 'device', 'routing', 'skills', 'evals', 'modelTrials']);

/** Build a contribution packet from local learning. Throws only on a programming error (the result failing
 *  its own schema), never on hostile or messy input: that is stripped and counted. */
export function sanitizeForFleet(draft: LocalLearningDraft, opts: { at?: Date; packetId?: PacketId } = {}): SanitizeResult {
  const report: SanitizeReport = { stripped: {}, heldBack: { skills: 0, evals: 0, modelTrials: 0, routes: 0 } };
  if (!isHexId(draft?.installationId, 'fi')) throw new Error('fleet sanitizer: installationId must be a random fi_ id (never a hostname, serial or account)');
  bump(report, 'unread_draft_field', Object.keys(draft).filter((k) => !READ_DRAFT_FIELDS.has(k)).length);

  const artifacts: FleetArtifact[] = [];
  const routing = routeStats(Array.isArray(draft.routing) ? draft.routing : [], report);
  if (routing) artifacts.push(routing);
  for (const s of Array.isArray(draft.skills) ? draft.skills : []) { const a = skillPackage(s, report); if (a) artifacts.push(a); else report.heldBack.skills += 1; }
  for (const e of Array.isArray(draft.evals) ? draft.evals : []) { const a = deviceEval(e, report); if (a) artifacts.push(a); else report.heldBack.evals += 1; }
  for (const m of Array.isArray(draft.modelTrials) ? draft.modelTrials : []) { const a = modelTrial(m, report); if (a) artifacts.push(a); else report.heldBack.modelTrials += 1; }

  const packet: ContributionPacket = {
    schema: FLEET_PACKET_SCHEMA_ID,
    packetId: opts.packetId ?? newPacketId(),
    installationId: draft.installationId as InstallationId,
    day: today(opts.at ?? new Date()),
    runtimeVersion: (isVersion(draft.runtimeVersion) ? draft.runtimeVersion : '0.0.0') as Version,
    deviceClass: deviceClassOf(draft.device, report),
    sanitized: true,
    sanitizerVersion: FLEET_SANITIZER_VERSION,
    artifacts: artifacts.slice(0, 64),
  };
  const verdict = validatePacket(packet);
  if (!verdict.ok) throw new Error(`fleet sanitizer produced an invalid packet (bug): ${verdict.errors.join('; ')}`);
  return { packet, report };
}

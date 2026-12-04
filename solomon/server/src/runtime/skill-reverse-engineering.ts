import { randomUUID } from 'node:crypto';
import { getGovernanceStorage } from '../storage/db.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';
import { licenseMayAutoStage } from './capability-scout.js';

// FIRST SLICE — "learn a skill by reverse-engineering an outcome, under doctrine".
//
// This module does exactly one honest thing: it takes a REAL observed outcome
// (a supplied artifact / description / URL-as-provenance + the operator goal),
// deterministically EXTRACTS a mechanism descriptor from the supplied content,
// and REGISTERS that descriptor as a governed QUARANTINED skill.
//
// Doctrine held here:
//  - It NEVER executes anything it learned. It reverse-engineers a DESCRIPTOR
//    from a REAL supplied artifact; it never invents capability.
//  - No generated code is produced or run (generatedCodeExecuted:false).
//  - Registration is fail-closed on an empty extraction (NO_MECHANISM_EXTRACTED)
//    so a made-up capability can never be quarantined as if it were observed.
//  - Activation is a separate, operator-confirmed step (propose -> confirm) and
//    even when confirmed it does NOT enable execution — execution of a learned
//    skill is out of scope for this slice and stays disabled.

export type MechanismType = 'web-animation' | 'generic';

export interface ObservedOutcomeSource {
  /** How the operator observed the outcome. A `url` is recorded as provenance only — it is never fetched. */
  type: 'artifact' | 'description' | 'url';
  /** The URL, filename, or label the outcome was observed at. */
  reference?: string;
}

export interface ObservedOutcome {
  /** What the operator wants Solomon to be able to reproduce/understand. */
  goal: string;
  /** Optional explicit mechanism kind; inferred from the content when omitted. */
  kind?: MechanismType;
  source: ObservedOutcomeSource;
  /** Supplied CSS of the observed web animation. */
  css?: string;
  /** Supplied HTML of the observed outcome. */
  html?: string;
  /** Supplied plain-language description of a generic observed outcome. */
  description?: string;
  /** SPDX id the operator attributes to the observed source. Governs future activation. */
  license?: string;
}

export interface KeyframeStop { offset: string; declarations: Record<string, string>; }
export interface Keyframe { name: string; stops: KeyframeStop[]; }
export interface AnimationTrigger {
  selector: string;
  event: string;
  animationName?: string;
  duration?: string;
  timingFunction?: string;
}
export interface WebAnimationMechanism {
  mechanismType: 'web-animation';
  keyframes: Keyframe[];
  easing: string[];
  durations: string[];
  triggers: AnimationTrigger[];
}
export interface GenericMechanism {
  mechanismType: 'generic';
  steps: Array<{ index: number; observation: string }>;
  observableSignals: string[];
}
export type MechanismDescriptor = WebAnimationMechanism | GenericMechanism;

// A time value with an explicit s/ms unit (2s, .3s, 250ms). Unitless numbers
// inside cubic-bezier()/steps() are intentionally excluded.
const DURATION_RE = /(?<![\w.])\d*\.?\d+m?s(?![\w])/gi;
const TIMING_RE = /cubic-bezier\([^)]*\)|steps\([^)]*\)|ease-in-out|ease-in|ease-out|ease|linear|step-start|step-end/gi;
const ANIM_KEYWORDS = new Set([
  'infinite', 'normal', 'reverse', 'alternate', 'alternate-reverse', 'none',
  'forwards', 'backwards', 'both', 'running', 'paused',
  'ease', 'ease-in', 'ease-out', 'ease-in-out', 'linear', 'step-start', 'step-end',
]);

function unique(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))];
}

function findBalancedBlock(text: string, openIndex: number): { body: string; end: number } | null {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { body: text.slice(openIndex + 1, i), end: i };
    }
  }
  return null;
}

function parseDeclarations(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of text.split(';')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (prop && val) out[prop] = val;
  }
  return out;
}

function normalizeOffset(selector: string): string {
  const s = selector.toLowerCase().trim();
  if (s === 'from') return '0%';
  if (s === 'to') return '100%';
  return selector.trim();
}

function parseKeyframeStops(body: string): KeyframeStop[] {
  const stops: KeyframeStop[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const declarations = parseDeclarations(m[2]);
    for (const sel of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      stops.push({ offset: normalizeOffset(sel), declarations });
    }
  }
  return stops;
}

function extractKeyframes(css: string): Keyframe[] {
  const out: Keyframe[] = [];
  const re = /@(?:-[a-z]+-)?keyframes\s+([A-Za-z_][\w-]*)\s*\{/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    const openIndex = re.lastIndex - 1;
    const block = findBalancedBlock(css, openIndex);
    if (!block) break;
    out.push({ name: m[1], stops: parseKeyframeStops(block.body) });
    re.lastIndex = block.end + 1;
  }
  return out;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripAtKeyframeBlocks(css: string): string {
  let out = css;
  const re = /@(?:-[a-z]+-)?keyframes\s+[A-Za-z_][\w-]*\s*\{/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(out))) {
    const block = findBalancedBlock(out, re.lastIndex - 1);
    if (!block) break;
    out = out.slice(0, m.index) + out.slice(block.end + 1);
    re.lastIndex = 0;
  }
  return out;
}

function firstMatch(text: string, re: RegExp): string | undefined {
  const found = text.match(re);
  return found && found.length ? found[0].trim() : undefined;
}

function pickAnimationName(shorthand: string): string | undefined {
  const cleaned = shorthand.replace(/(?:cubic-bezier|steps)\([^)]*\)/gi, ' ');
  for (const token of cleaned.trim().split(/\s+/).filter(Boolean)) {
    if (/^\d*\.?\d+m?s$/i.test(token)) continue; // duration / delay
    if (/^\d+$/.test(token)) continue; // iteration count
    if (ANIM_KEYWORDS.has(token.toLowerCase())) continue;
    return token;
  }
  return undefined;
}

function eventFromSelector(selector: string): string {
  const s = selector.toLowerCase();
  if (s.includes(':hover')) return 'hover';
  if (s.includes(':focus')) return 'focus';
  if (s.includes(':active')) return 'active';
  return 'declared';
}

function extractTriggers(css: string, html: string): AnimationTrigger[] {
  const triggers: AnimationTrigger[] = [];
  const rules = stripAtKeyframeBlocks(stripComments(css));
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rules))) {
    const selector = m[1].trim().replace(/\s+/g, ' ');
    if (!selector || selector.startsWith('@')) continue;
    const decls = parseDeclarations(m[2]);
    const shorthand = decls['animation'];
    if (!shorthand && !decls['animation-name']) continue;
    triggers.push({
      selector,
      event: eventFromSelector(selector),
      animationName: decls['animation-name'] ?? (shorthand ? pickAnimationName(shorthand) : undefined),
      duration: decls['animation-duration'] ?? (shorthand ? firstMatch(shorthand, DURATION_RE) : undefined),
      timingFunction: decls['animation-timing-function'] ?? (shorthand ? firstMatch(shorthand, TIMING_RE) : undefined),
    });
  }
  // Inline HTML event handlers are real observable triggers too.
  const handlerRe = /<([a-z][\w-]*)\b[^>]*?\son([a-z]+)\s*=/gi;
  let h: RegExpExecArray | null;
  while ((h = handlerRe.exec(html))) {
    triggers.push({ selector: `<${h[1].toLowerCase()}>`, event: `inline:on${h[2].toLowerCase()}` });
  }
  return triggers;
}

function extractObservableSignals(text: string): string[] {
  const signals: string[] = [];
  for (const m of text.match(/\d*\.?\d+\s?(?:ms|s|px|%|fps|deg|em|rem)/gi) ?? []) signals.push(m.trim());
  for (const m of text.match(/"[^"]+"|'[^']+'/g) ?? []) signals.push(m.slice(1, -1).trim());
  for (const m of text.match(/\b[\w-]+\s*(?:->|→|then|becomes)\s*[\w-]+/gi) ?? []) signals.push(m.replace(/\s+/g, ' ').trim());
  return [...new Set(signals.filter(Boolean))].slice(0, 24);
}

function extractGeneric(description: string): GenericMechanism {
  const raw = description.replace(/\r\n/g, '\n').trim();
  const lines = raw.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const numbered = lines.filter((l) => /^(\d+[.)]|[-*•])\s+/.test(l));
  let items: string[];
  if (numbered.length >= 2) {
    items = numbered.map((l) => l.replace(/^(\d+[.)]|[-*•])\s+/, '').trim());
  } else if (lines.length >= 2) {
    items = lines;
  } else {
    items = raw.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  }
  return {
    mechanismType: 'generic',
    steps: items.map((observation, i) => ({ index: i + 1, observation })),
    observableSignals: extractObservableSignals(raw),
  };
}

function resolveKind(observation: ObservedOutcome): MechanismType {
  if (observation.kind) return observation.kind;
  const css = observation.css ?? '';
  if (/@(?:-[a-z]+-)?keyframes|animation\s*:|animation-name\s*:|transition\s*:/i.test(css)) return 'web-animation';
  if (css.trim()) return 'web-animation';
  return 'generic';
}

/** Deterministically parse a mechanism descriptor from the supplied artifact. Pure — no side effects. */
export function extractMechanism(observation: ObservedOutcome): MechanismDescriptor {
  if (resolveKind(observation) === 'web-animation') {
    const css = observation.css ?? '';
    return {
      mechanismType: 'web-animation',
      keyframes: extractKeyframes(css),
      easing: unique(css.match(TIMING_RE) ?? []),
      durations: unique(css.match(DURATION_RE) ?? []),
      triggers: extractTriggers(css, observation.html ?? ''),
    };
  }
  return extractGeneric(observation.description ?? observation.html ?? observation.css ?? '');
}

function descriptorHasContent(descriptor: MechanismDescriptor): boolean {
  if (descriptor.mechanismType === 'web-animation') {
    return descriptor.keyframes.length > 0 || descriptor.triggers.length > 0
      || descriptor.easing.length > 0 || descriptor.durations.length > 0;
  }
  return descriptor.steps.length > 0;
}

function slugify(goal: string): string {
  const base = goal.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return base || 'reverse-engineered-skill';
}

export interface ReverseEngineeredProvenance {
  sourceType: ObservedOutcomeSource['type'];
  sourceReference: string | null;
  observedBytes: number;
  license: string | null;
  licensePermissive: boolean;
}

export interface ReverseEngineeredSkillRecord {
  id: string;
  tenantId: string;
  name: string;
  goal: string;
  mechanismType: MechanismType;
  descriptor: MechanismDescriptor;
  descriptorDigest: string;
  provenance: ReverseEngineeredProvenance;
  status: 'QUARANTINED' | 'ACTIVATED_DESCRIPTOR_ONLY';
  activationAuthority: 'USER_REQUIRED';
  executionEnabled: false;
  generatedCodeExecuted: false;
  integrityValid: boolean;
  doctrineBlockers: string[];
  createdAt: string;
  updatedAt: string;
  activatedAt: string | null;
}

type Row = {
  id: string; tenantId: string; name: string; goal: string; mechanismType: string;
  descriptorJson: string; descriptorDigest: string; provenanceJson: string; status: string;
  activationAuthority: string; executionEnabled: number; generatedCodeExecuted: number;
  doctrineBlockersJson: string; createdAt: string; updatedAt: string; activatedAt: string | null;
};

let schemaReady = false;
function ensureTable(): void {
  if (schemaReady) return;
  getGovernanceStorage().write('ensureReverseEngineeredSkillsSchema', (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS reverse_engineered_skills (
      id TEXT PRIMARY KEY, tenantId TEXT NOT NULL, name TEXT NOT NULL, goal TEXT NOT NULL,
      mechanismType TEXT NOT NULL, descriptorJson TEXT NOT NULL, descriptorDigest TEXT NOT NULL,
      provenanceJson TEXT NOT NULL, status TEXT NOT NULL, activationAuthority TEXT NOT NULL,
      executionEnabled INTEGER NOT NULL DEFAULT 0, generatedCodeExecuted INTEGER NOT NULL DEFAULT 0,
      doctrineBlockersJson TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, activatedAt TEXT
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_reverse_engineered_skills_tenant ON reverse_engineered_skills(tenantId, status, updatedAt)');
  });
  schemaReady = true;
}

function expose(row: Row): ReverseEngineeredSkillRecord {
  const descriptor = JSON.parse(row.descriptorJson) as MechanismDescriptor;
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    goal: row.goal,
    mechanismType: row.mechanismType as MechanismType,
    descriptor,
    descriptorDigest: row.descriptorDigest,
    provenance: JSON.parse(row.provenanceJson) as ReverseEngineeredProvenance,
    status: row.status as ReverseEngineeredSkillRecord['status'],
    activationAuthority: 'USER_REQUIRED',
    executionEnabled: false,
    generatedCodeExecuted: false,
    integrityValid: sha256(descriptor) === row.descriptorDigest,
    doctrineBlockers: JSON.parse(row.doctrineBlockersJson) as string[],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    activatedAt: row.activatedAt,
  };
}

function normalizeInput(input: unknown): ObservedOutcome {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const goal = typeof raw.goal === 'string' ? raw.goal.trim() : '';
  if (!goal) throw new Error('OPERATOR_GOAL_REQUIRED');
  const sourceRaw = (raw.source && typeof raw.source === 'object' ? raw.source : {}) as Record<string, unknown>;
  const sourceType = sourceRaw.type === 'artifact' || sourceRaw.type === 'description' || sourceRaw.type === 'url'
    ? sourceRaw.type
    : 'artifact';
  const observation: ObservedOutcome = {
    goal,
    kind: raw.kind === 'web-animation' || raw.kind === 'generic' ? raw.kind : undefined,
    source: { type: sourceType, reference: typeof sourceRaw.reference === 'string' ? sourceRaw.reference : undefined },
    css: typeof raw.css === 'string' ? raw.css : undefined,
    html: typeof raw.html === 'string' ? raw.html : undefined,
    description: typeof raw.description === 'string' ? raw.description : undefined,
    license: typeof raw.license === 'string' ? raw.license.trim() : undefined,
  };
  const hasContent = Boolean((observation.css ?? '').trim() || (observation.html ?? '').trim() || (observation.description ?? '').trim());
  if (!hasContent) {
    // A URL alone is provenance, not an observed artifact. I never reach out to
    // fetch it here — the operator must supply the observed content. Fail closed.
    throw new Error('OBSERVED_ARTIFACT_CONTENT_REQUIRED');
  }
  return observation;
}

export interface ReverseEngineerResult extends ReverseEngineeredSkillRecord {
  extractionMechanism: 'DETERMINISTIC_ARTIFACT_PARSE';
  externalActionTaken: false;
  truthBoundary: string;
}

/** Observe -> extract -> quarantined-register. Registers a governed QUARANTINED descriptor. Never executes. */
export function reverseEngineerSkill(tenantId: string, input: unknown): ReverseEngineerResult {
  const observation = normalizeInput(input);
  const descriptor = extractMechanism(observation);
  if (!descriptorHasContent(descriptor)) {
    // Nothing real was extracted from the supplied artifact. Refuse to quarantine an
    // invented capability — capability is only ever derived, never fabricated.
    throw new Error('NO_MECHANISM_EXTRACTED');
  }

  const license = observation.license && observation.license.length ? observation.license : null;
  const licensePermissive = licenseMayAutoStage(license);
  const doctrineBlockers = ['FIRST_SLICE_DESCRIPTOR_ONLY_NO_EXECUTION'];
  if (!licensePermissive) doctrineBlockers.push('LICENSE_NOT_PERMISSIVE_FOR_ACTIVATION');

  const provenance: ReverseEngineeredProvenance = {
    sourceType: observation.source.type,
    sourceReference: observation.source.reference ?? null,
    observedBytes: (observation.css ?? '').length + (observation.html ?? '').length + (observation.description ?? '').length,
    license,
    licensePermissive,
  };

  const now = new Date().toISOString();
  const id = randomUUID();
  const digest = sha256(descriptor);

  ensureTable();
  getGovernanceStorage().write('reverseEngineeredSkill.register', (db) => {
    db.prepare(`INSERT INTO reverse_engineered_skills
      (id,tenantId,name,goal,mechanismType,descriptorJson,descriptorDigest,provenanceJson,status,activationAuthority,executionEnabled,generatedCodeExecuted,doctrineBlockersJson,createdAt,updatedAt,activatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,0,0,?,?,?,NULL)`)
      .run(
        id, tenantId, slugify(observation.goal), observation.goal, descriptor.mechanismType,
        canonicalJson(descriptor), digest, canonicalJson(provenance), 'QUARANTINED', 'USER_REQUIRED',
        canonicalJson(doctrineBlockers), now, now,
      );
  });

  return {
    id,
    tenantId,
    name: slugify(observation.goal),
    goal: observation.goal,
    mechanismType: descriptor.mechanismType,
    descriptor,
    descriptorDigest: digest,
    provenance,
    status: 'QUARANTINED',
    activationAuthority: 'USER_REQUIRED',
    executionEnabled: false,
    generatedCodeExecuted: false,
    integrityValid: true,
    doctrineBlockers,
    createdAt: now,
    updatedAt: now,
    activatedAt: null,
    extractionMechanism: 'DETERMINISTIC_ARTIFACT_PARSE',
    externalActionTaken: false,
    truthBoundary: 'Solomon deterministically parsed a mechanism descriptor from the supplied artifact and quarantined it. Nothing was executed, no code was generated, and no capability was invented. Activation still requires explicit operator confirmation and never enables execution in this slice.',
  };
}

export function listReverseEngineeredSkills(tenantId: string): ReverseEngineeredSkillRecord[] {
  ensureTable();
  return getGovernanceStorage().read('reverseEngineeredSkill.list', (db) => {
    const rows = db.prepare('SELECT * FROM reverse_engineered_skills WHERE tenantId=? ORDER BY updatedAt DESC').all(tenantId) as unknown as Row[];
    return rows.map(expose);
  });
}

export function getReverseEngineeredSkill(tenantId: string, id: string): ReverseEngineeredSkillRecord | null {
  ensureTable();
  return getGovernanceStorage().read('reverseEngineeredSkill.get', (db) => {
    const row = db.prepare('SELECT * FROM reverse_engineered_skills WHERE id=? AND tenantId=?').get(id, tenantId) as unknown as Row | undefined;
    return row ? expose(row) : null;
  });
}

export interface ActivateResult extends ReverseEngineeredSkillRecord {
  executionBoundary: string;
}

/**
 * Operator-confirmed activation (the "confirm" half of propose -> confirm). Fail-closed:
 * requires operatorConfirmed, verifies descriptor integrity, and refuses on any non
 * FIRST_SLICE doctrine blocker (e.g. a non-permissive license). Even on success it marks
 * the descriptor approved-for-reference ONLY — executionEnabled stays false; nothing runs.
 */
export function activateReverseEngineeredSkill(tenantId: string, id: string, operatorConfirmed: boolean): ActivateResult {
  if (!operatorConfirmed) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
  ensureTable();
  return getGovernanceStorage().write('reverseEngineeredSkill.activate', (db) => {
    const row = db.prepare('SELECT * FROM reverse_engineered_skills WHERE id=? AND tenantId=?').get(id, tenantId) as unknown as Row | undefined;
    if (!row) throw new Error('SKILL_NOT_FOUND');
    const item = expose(row);
    if (!item.integrityValid) throw new Error('DESCRIPTOR_INTEGRITY_FAILED');
    const blocking = item.doctrineBlockers.filter((b) => b !== 'FIRST_SLICE_DESCRIPTOR_ONLY_NO_EXECUTION');
    if (blocking.length) throw new Error(`ACTIVATION_BLOCKED:${blocking.join(',')}`);
    const now = new Date().toISOString();
    db.prepare("UPDATE reverse_engineered_skills SET status='ACTIVATED_DESCRIPTOR_ONLY',updatedAt=?,activatedAt=? WHERE id=? AND tenantId=?")
      .run(now, now, id, tenantId);
    return {
      ...item,
      status: 'ACTIVATED_DESCRIPTOR_ONLY',
      updatedAt: now,
      activatedAt: now,
      executionBoundary: 'Activation marks the reverse-engineered descriptor operator-approved for reference and study. Execution of a learned skill is NOT implemented in this slice — executionEnabled remains false and nothing runs.',
    };
  });
}

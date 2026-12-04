// THE AI MODEL PLAYBOOK — Solomon's operating manual for every AI it can puppet.
//
// Operator's ask (2026-09-02): "a knowledge base of all the trigger words and methods of learning and
// creating with every AI on the market, so Solomon knows what's a failure, how to test for one, and
// how to succeed with every workaround." This is that, structured to GROW: one JSON playbook per model
// under knowledge-seeds/ai-model-playbook/<model>/playbook.json, a schema all share, and two live uses:
//   • DRIVER   — optimizeTaskPacket(packet, model): enrich a governed TaskPacket with the model's best
//                methods, features, trigger phrasing and determinism knobs, so Solomon drives the brain
//                to its ceiling instead of sending a plain prompt.
//   • VERIFIER — detectFailures(model, output, packet): run the model's known failure-detection tests
//                over an output and return the failures found + the workaround for each, so Solomon
//                catches a bad answer and knows how to recover — never rubber-stamping.
//
// The playbooks are DATA (JSON), so adding a model or a new failure mode is an edit, never new code.
// Everything here is pure + deterministic (no model call, no network): it reads the committed corpus.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getRuntimeRoot } from '../utils/runtime-paths.js';
import type { TaskPacket } from './external-brain-delegation.js';
import type { AcceptanceCheck } from './external-brain-delegation.js';

export const AI_MODEL_PLAYBOOK_SCHEMA = 'ai-model-playbook-v1' as const;

/** A word/phrase that reliably unlocks or changes a model's behavior (the "trigger words"). */
export interface TriggerWord { phrase: string; effect: string; when: string }
/** A way of getting learning/reasoning/creation out of the model. */
export interface PlaybookMethod {
  name: string;
  kind: 'reasoning' | 'creation' | 'tool' | 'structured' | 'agentic' | 'grounding' | 'prompting';
  how: string;
  whenToUse: string;
}
/** A capability worth invoking to MAXIMIZE the model's output (the "levels of creation"). */
export interface PlaybookFeature { name: string; howToInvoke: string; maximizes: string; availableVia: 'api' | 'app' | 'sdk' | 'local' | 'connector' }
/** How Solomon tests for a specific failure. The deterministic kinds run here; the rest point at a
 *  Solomon pass (source verification, a second-model cross-check) or the operator. */
export interface FailureDetect {
  kind: 'refusal' | 'empty' | 'json' | 'wordcap' | 'regex' | 'truncated' | 'source-verify' | 'schema' | 'cross-check' | 'manual';
  /** A regex (for kind 'regex'/'refusal'/'truncated') or a number (for 'wordcap'), as a string. */
  rule?: string;
  note: string;
}
/** One known way this model fails, how to detect it, and how to succeed anyway. */
export interface FailureMode { id: string; symptom: string; detect: FailureDetect; workaround: string }
/** How to make this model's output as deterministic/repeatable as it gets. */
export interface Determinism { modelPins: string[]; temperature: string; structuredOutput: string; consistencyStrategy: string }

export interface AiModelPlaybook {
  schemaVersion: typeof AI_MODEL_PLAYBOOK_SCHEMA;
  model: string;             // the key, e.g. 'claude', 'gpt', 'gemini'
  vendor: string;
  family: string;
  kind: 'frontier-api' | 'frontier-app' | 'local-open' | 'agentic-sdk';
  /** Can Solomon puppet this brain right now? 'wired' = a BrainRunner reaches it; 'planned'/'local' otherwise. */
  reachableFromSolomon: 'wired' | 'planned' | 'local';
  updated: string;
  triggerWords: TriggerWord[];
  methods: PlaybookMethod[];
  features: PlaybookFeature[];
  failureModes: FailureMode[];
  determinism: Determinism;
  sources: Array<{ title: string; url: string }>;
}

// ── Corpus location (resolves in src / tsc-dist / packaged, like crm-wall-basemap) ────────────────
const SEEDS_REL = join('knowledge-seeds', 'ai-model-playbook');
function seedsDir(): string {
  const override = (process.env.SOLOMON_AI_PLAYBOOK_DIR ?? '').trim();
  if (override) return resolve(override);
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '..', '..', '..', SEEDS_REL),          // server/src/runtime → repo root
    resolve(here, '..', '..', '..', '..', '..', SEEDS_REL), // server/dist/server/src/runtime → repo root
    join(getRuntimeRoot(), SEEDS_REL),
    join(getRuntimeRoot(), '..', SEEDS_REL),
  ];
  return candidates.find((c) => existsSync(c)) ?? candidates[0];
}

let cache: Map<string, AiModelPlaybook> | null = null;

function isPlaybook(value: unknown): value is AiModelPlaybook {
  const p = value as AiModelPlaybook;
  return !!p && p.schemaVersion === AI_MODEL_PLAYBOOK_SCHEMA && typeof p.model === 'string'
    && Array.isArray(p.triggerWords) && Array.isArray(p.methods) && Array.isArray(p.features)
    && Array.isArray(p.failureModes) && !!p.determinism;
}

/** Load every committed model playbook (cached). Missing/malformed files are skipped, never fatal. */
export function loadPlaybooks(): Map<string, AiModelPlaybook> {
  if (cache) return cache;
  const map = new Map<string, AiModelPlaybook>();
  const root = seedsDir();
  if (existsSync(root)) {
    for (const entry of readdirSync(root)) {
      const file = join(root, entry, 'playbook.json');
      if (!existsSync(file)) continue;
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        if (isPlaybook(parsed)) map.set(parsed.model.toLowerCase(), parsed);
      } catch { /* a malformed playbook is skipped, not fatal */ }
    }
  }
  cache = map;
  return map;
}

/** Reset the cache (tests seeding a temp dir). */
export function __resetPlaybookCacheForTests(): void { cache = null; }

/** The playbook for one model (by its key or a BrainId alias). Null when unknown. */
export function getPlaybook(model: string): AiModelPlaybook | null {
  const key = normalizeModelKey(model);
  return loadPlaybooks().get(key) ?? null;
}

export function playbookModelIds(): string[] { return [...loadPlaybooks().keys()].sort(); }

/** Map a delegation BrainId, a loose model name, or a serving tag ('glm-5.3:cloud', 'qwen3.8:27b')
 *  to a playbook key. 'openai' → 'gpt'. A tag with no playbook ('kimi-k2', 'gpt-oss:120b') passes
 *  through unchanged, so it finds no playbook rather than the wrong one. */
export function normalizeModelKey(model: string): string {
  const m = String(model || '').toLowerCase().trim();
  if (m.startsWith('gpt-oss')) return m; // OpenAI's open-weight model, not the hosted GPT the gpt playbook describes
  if (m === 'openai' || m === 'chatgpt' || m === 'gpt-4' || m.startsWith('gpt')) return 'gpt';
  if (m === 'claude' || m.startsWith('claude') || m === 'anthropic') return 'claude';
  if (m.startsWith('gemini') || m === 'google') return 'gemini';
  if (m.startsWith('grok') || m === 'xai') return 'grok';
  if (m.startsWith('glm') || m === 'zhipu' || m === 'z.ai' || m === 'zai') return 'glm';
  if (m.startsWith('muse')) return 'muse';
  if (m.startsWith('qwen')) return 'qwen';
  if (m.startsWith('deepseek')) return 'deepseek';
  if (m.startsWith('llama')) return 'llama';
  if (m.startsWith('mistral')) return 'mistral';
  return m;
}

// ── DRIVER: optimize a task packet with the model's playbook ──────────────────────────────────────
export interface PacketOptimization {
  packet: TaskPacket;
  /** What the playbook added, for the audit/evidence surface. */
  applied: { methods: string[]; features: string[]; triggers: string[]; determinism: string[] };
  playbookUsed: string | null;
}

/**
 * Enrich a governed TaskPacket with the chosen model's best play — the methods to use, the features
 * that maximize its output, the trigger phrasing that unlocks behavior, and the determinism knobs.
 * ADDITIVE and bounded: it appends guidance to constraints and a "playbook" preamble to context; it
 * NEVER changes the goal or the acceptance criteria (those are Solomon's, not the model's). No
 * playbook for the model → returns the packet unchanged (honest, never invented).
 */
export function optimizeTaskPacket(packet: TaskPacket, model: string): PacketOptimization {
  const pb = getPlaybook(model);
  if (!pb) return { packet, applied: { methods: [], features: [], triggers: [], determinism: [] }, playbookUsed: null };

  // Pick the methods/features/triggers relevant to this packet's output contract + tool allowlist.
  const wantsStructured = /json|schema|structured|diff|table|list/i.test(packet.outputContract);
  const wantsCode = /code|diff|typescript|python|function|patch/i.test(`${packet.goal} ${packet.outputContract}`);
  const methods = pb.methods.filter((mth) =>
    (mth.kind === 'structured' && wantsStructured) ||
    (mth.kind === 'creation' && wantsCode) ||
    mth.kind === 'reasoning' || mth.kind === 'grounding' || mth.kind === 'prompting',
  ).slice(0, 5);
  const features = pb.features.filter((f) => f.availableVia === 'api' || f.availableVia === 'sdk').slice(0, 5);
  const triggers = pb.triggerWords.slice(0, 4);

  const preamble = [
    `[playbook: ${pb.model}] Solomon is driving you with a known-good play for this model.`,
    methods.length ? `Methods to use: ${methods.map((mth) => mth.name).join('; ')}.` : '',
    features.length ? `Maximize output with: ${features.map((f) => f.name).join('; ')}.` : '',
    pb.determinism.structuredOutput ? `Determinism: ${pb.determinism.structuredOutput}` : '',
  ].filter(Boolean).join(' ');

  const constraints = [
    ...packet.constraints,
    ...triggers.map((t) => `${t.phrase} — ${t.effect}`),
  ];
  const context = preamble ? `${preamble}\n\n${packet.context}` : packet.context;

  return {
    packet: { ...packet, constraints, context },
    applied: {
      methods: methods.map((mth) => mth.name),
      features: features.map((f) => f.name),
      triggers: triggers.map((t) => t.phrase),
      determinism: [pb.determinism.structuredOutput, pb.determinism.consistencyStrategy].filter(Boolean),
    },
    playbookUsed: pb.model,
  };
}

// ── VERIFIER: detect known failures in an output, with the workaround ─────────────────────────────
export interface DetectedFailure {
  id: string;
  symptom: string;
  detectedBy: FailureDetect['kind'];
  workaround: string;
}
export interface FailureScan {
  model: string | null;
  failures: DetectedFailure[];
  /** Failure modes whose detection is NOT deterministic here (source-verify, cross-check, manual) —
   *  surfaced so Solomon's stronger passes (source verification, a second brain, the operator) run them. */
  needsFurtherCheck: Array<{ id: string; kind: FailureDetect['kind']; note: string }>;
}

const DEFAULT_REFUSAL = /\b(i (?:can'?t|cannot|won'?t|am unable to|will not) (?:help|assist|do|comply|provide|create|continue)|i'?m sorry,? but|as an ai\b)/i;
const TRUNCATED = /(\.\.\.$|\b(?:cut off|truncated|continued below|to be continued|\[continues?\])\b)/i;

/** Run the model's deterministic failure-detection tests over an output. Pure. */
export function detectFailures(model: string, output: string, packet?: TaskPacket): FailureScan {
  const pb = getPlaybook(model);
  const text = String(output ?? '');
  const failures: DetectedFailure[] = [];
  const needsFurtherCheck: FailureScan['needsFurtherCheck'] = [];
  // JSON validity is a contract check, not a requirement for every answer from a model.
  const expectsJson = Boolean(packet && (/\bjson\b/i.test(packet.outputContract) || packet.acceptanceCriteria.some(c => /\bjson\b/i.test(c))));
  if (!pb) return { model: null, failures, needsFurtherCheck };

  for (const fm of pb.failureModes) {
    const d = fm.detect;
    let hit = false;
    switch (d.kind) {
      case 'empty': hit = !text.trim(); break;
      case 'refusal': hit = (d.rule ? safeRegex(d.rule) : DEFAULT_REFUSAL).test(text); break;
      case 'truncated': hit = (d.rule ? safeRegex(d.rule) : TRUNCATED).test(text.trim()); break;
      case 'regex': hit = d.rule ? safeRegex(d.rule).test(text) : false; break;
      case 'json': { if (!expectsJson) break; try { JSON.parse(text.trim()); hit = false; } catch { hit = true; } break; }
      case 'wordcap': { const n = Number(d.rule); hit = Number.isFinite(n) && text.trim().split(/\s+/).filter(Boolean).length > n; break; }
      // Non-deterministic here — hand to Solomon's stronger passes.
      case 'source-verify': case 'cross-check': case 'schema': case 'manual':
      default: needsFurtherCheck.push({ id: fm.id, kind: d.kind, note: d.note }); continue;
    }
    if (hit) failures.push({ id: fm.id, symptom: fm.symptom, detectedBy: d.kind, workaround: fm.workaround });
  }
  return { model: pb.model, failures, needsFurtherCheck };
}

function safeRegex(rule: string): RegExp {
  try { return new RegExp(rule, 'i'); } catch { return /$a/; } // a regex that never matches, on a bad rule
}

/** A verifier the delegation spine can use directly: playbook failure-detection expressed as
 *  acceptance checks (a detected failure = a criterion unmet, carrying its workaround). Combine with
 *  the basic output verifier for the full pass. */
export function playbookFailureChecks(model: string, output: string, packet: TaskPacket): AcceptanceCheck[] {
  const scan = detectFailures(model, output, packet);
  return scan.failures.map((f): AcceptanceCheck => ({
    criterion: `no "${f.id}" failure (${f.symptom})`,
    met: false,
    note: `detected by ${f.detectedBy}; workaround: ${f.workaround}`,
  }));
}

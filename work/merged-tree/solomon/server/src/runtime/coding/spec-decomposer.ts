/**
 * Solomon Local Coding — SPEC → COMPONENTS decomposition.
 *
 * A small local coder cannot build a program from a paragraph in one shot; it
 * can build one small, named, testable component at a time. This turns a spec
 * into an ORDERED list of components (dependencies first), each with a target
 * file and plain-language acceptance criteria.
 *
 * Two lanes, and the result always says which one produced it:
 *   - MODEL: the sovereign local coder, decoding under SPEC_DECOMPOSITION_FORMAT
 *     (grammar-constrained JSON), run under the coder eviction/mutex contract
 *     (coder-slot.ts), keep_alive '0';
 *   - HEURISTIC: a deterministic split of the spec (bullets / numbered items /
 *     sentences) when no model is configured OR the model's plan fails
 *     validation (unsafe path, duplicate id, unknown dependency, cycle). The
 *     fallback is labelled, never passed off as the model's plan.
 */

import { safeRelativePath } from '../codegen-file-manifest.js';
import { hostDerivedNumCtx, ollamaHttpErrorDetail } from '../ollama-local-provider.js';
import { withCoderSlot } from './coder-slot.js';
import { isSovereignModelEndpoint } from './local-model-provider.js';

export interface SpecComponent {
  id: string;
  name: string;
  purpose: string;
  /** Target source file, relative to the repo root. */
  path: string;
  dependsOn: string[];
  acceptance: string[];
}

export type SpecDecompositionSource = 'MODEL' | 'HEURISTIC' | 'PROVIDED';

export interface SpecDecomposition {
  components: SpecComponent[];
  source: SpecDecompositionSource;
  reason: string;
}

export const SPEC_DECOMPOSITION_FORMAT = {
  type: 'object',
  properties: {
    components: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          purpose: { type: 'string' },
          path: { type: 'string' },
          dependsOn: { type: 'array', items: { type: 'string' } },
          acceptance: { type: 'array', items: { type: 'string' } },
        },
        required: ['id', 'name', 'purpose', 'path', 'dependsOn', 'acceptance'],
      },
    },
  },
  required: ['components'],
} as const;

export const DEFAULT_MAX_COMPONENTS = 8;

function slug(text: string): string {
  return String(text ?? '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'component';
}

export type DecompositionCheck = { ok: true; components: SpecComponent[] } | { ok: false; error: string };

/** Order components dependencies-first (stable: ties keep spec order). Refuses unknown deps and cycles. */
export function orderComponents(components: SpecComponent[]): DecompositionCheck {
  const byId = new Map(components.map((component) => [component.id, component]));
  for (const component of components) {
    for (const dep of component.dependsOn) {
      if (!byId.has(dep)) return { ok: false, error: `UNKNOWN_DEPENDENCY:${component.id}->${dep}` };
      if (dep === component.id) return { ok: false, error: `CYCLE:${component.id}` };
    }
  }
  const ordered: SpecComponent[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (component: SpecComponent, trail: string[]): string | null => {
    const mark = state.get(component.id);
    if (mark === 'done') return null;
    if (mark === 'visiting') return `CYCLE:${[...trail, component.id].join('->')}`;
    state.set(component.id, 'visiting');
    for (const dep of component.dependsOn) {
      const error = visit(byId.get(dep)!, [...trail, component.id]);
      if (error) return error;
    }
    state.set(component.id, 'done');
    ordered.push(component);
    return null;
  };
  for (const component of components) {
    const error = visit(component, []);
    if (error) return { ok: false, error };
  }
  return { ok: true, components: ordered };
}

/** Validate an untrusted (model) plan into safe, ordered components. */
export function validateDecomposition(raw: unknown, maxComponents = DEFAULT_MAX_COMPONENTS): DecompositionCheck {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { components?: unknown }).components)
    ? (raw as { components: unknown[] }).components
    : null;
  if (!list) return { ok: false, error: 'NOT_A_COMPONENT_LIST' };
  if (list.length === 0) return { ok: false, error: 'EMPTY_PLAN' };
  if (list.length > maxComponents) return { ok: false, error: `TOO_MANY_COMPONENTS:${list.length}>${maxComponents}` };
  const components: SpecComponent[] = [];
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') return { ok: false, error: 'COMPONENT_NOT_OBJECT' };
    const record = entry as Record<string, unknown>;
    const id = slug(String(record.id ?? record.name ?? ''));
    if (ids.has(id)) return { ok: false, error: `DUPLICATE_ID:${id}` };
    const path = safeRelativePath(record.path);
    if (!path) return { ok: false, error: `UNSAFE_PATH:${String(record.path ?? '').slice(0, 60)}` };
    if (path.split('/').some((segment) => segment === '.git' || segment === 'node_modules')) return { ok: false, error: `PROTECTED_PATH:${path}` };
    if (paths.has(path)) return { ok: false, error: `DUPLICATE_PATH:${path}` };
    const purpose = String(record.purpose ?? '').trim();
    if (!purpose) return { ok: false, error: `MISSING_PURPOSE:${id}` };
    ids.add(id);
    paths.add(path);
    components.push({
      id,
      name: String(record.name ?? id).trim().slice(0, 80) || id,
      purpose: purpose.slice(0, 600),
      path,
      dependsOn: Array.isArray(record.dependsOn) ? Array.from(new Set(record.dependsOn.map((dep) => slug(String(dep))))) : [],
      acceptance: Array.isArray(record.acceptance) ? record.acceptance.map((line) => String(line).trim().slice(0, 300)).filter(Boolean).slice(0, 8) : [],
    });
  }
  return orderComponents(components);
}

/** A code identifier the spec line names (backticked, or a call like slugify(...)). */
function namedIdentifier(line: string): string | null {
  const backticked = /`([A-Za-z_$][\w$]*)`/.exec(line);
  if (backticked) return backticked[1];
  const call = /\b([A-Za-z_$][\w$]*)\s*\(/.exec(line);
  return call ? call[1] : null;
}

/**
 * Deterministic fallback: one component per bullet / numbered item (or per
 * sentence when the spec has no list), dependencies inferred when an item names
 * another item's identifier. Deliberately simple and labelled as such.
 */
export function heuristicDecomposeSpec(spec: string, opts: { maxComponents?: number; extension?: string } = {}): SpecComponent[] {
  const maxComponents = opts.maxComponents ?? DEFAULT_MAX_COMPONENTS;
  const extension = opts.extension ?? '.js';
  const text = String(spec ?? '').trim();
  const listItems = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^(?:[-*•]|\d+[.)])\s+/.test(line)).map((line) => line.replace(/^(?:[-*•]|\d+[.)])\s+/, ''));
  const items = (listItems.length >= 1 ? listItems : text.split(/(?<=[.;!?])\s+|\s+then\s+/i))
    .map((item) => item.trim().replace(/[.;]+$/, ''))
    .filter((item) => item.split(/\s+/).length >= 2)
    .slice(0, maxComponents);
  const drafts = items.map((item) => {
    const identifier = namedIdentifier(item);
    const id = slug(identifier ?? item.split(/\s+/).slice(0, 4).join(' '));
    return { item, identifier, id };
  });
  const seen = new Set<string>();
  const components: SpecComponent[] = drafts.map((draft) => {
    let id = draft.id;
    let suffix = 2;
    while (seen.has(id)) id = `${draft.id}-${suffix++}`;
    seen.add(id);
    return {
      id,
      name: draft.identifier ?? draft.item.split(/\s+/).slice(0, 6).join(' '),
      purpose: draft.item,
      path: `src/${id}${extension}`,
      dependsOn: [],
      acceptance: [draft.item],
    };
  });
  components.forEach((component, index) => {
    drafts.forEach((other, otherIndex) => {
      if (otherIndex === index || !other.identifier) return;
      if (new RegExp(`\\b${other.identifier.replace(/[$]/g, '\\$')}\\b`).test(drafts[index].item)) component.dependsOn.push(components[otherIndex].id);
    });
  });
  const ordered = orderComponents(components);
  if (ordered.ok) return ordered.components;
  // A mutual mention is not a real cycle in a heuristic plan; drop inferred deps rather than fail.
  return components.map((component) => ({ ...component, dependsOn: [] }));
}

export type StructuredModelCall = (prompt: string, schema: unknown) => Promise<unknown>;

/**
 * The default model lane: the sovereign local coder with a JSON schema, under
 * the coder slot, keep_alive '0'. Returns null when no local model is
 * configured (the caller falls back to the heuristic and says so).
 */
export function defaultDecompositionModel(env: NodeJS.ProcessEnv = process.env): StructuredModelCall | null {
  const model = String(env.SOLOMON_LOCAL_CODING_MODEL ?? '').trim();
  const url = String(env.SOLOMON_LOCAL_CODING_MODEL_URL ?? 'http://localhost:11434').trim().replace(/\/$/, '');
  if (!model || !isSovereignModelEndpoint(url)) return null;
  return async (prompt, schema) => withCoderSlot('spec-decomposer', async () => {
    const res = await fetch(`${url}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model, prompt, stream: false, think: false, format: schema,
        keep_alive: env.SOLOMON_CODEGEN_KEEP_ALIVE ?? '0',
        options: { temperature: 0, num_predict: 1024, num_ctx: hostDerivedNumCtx() },
      }),
    });
    if (!res.ok) throw new Error(`local model ${await ollamaHttpErrorDetail(res)}`);
    const data = (await res.json()) as { response?: string };
    return JSON.parse(String(data.response ?? ''));
  });
}

/** Decompose a spec into ordered components: model lane first, labelled heuristic fallback. */
export async function decomposeSpec(input: { spec: string; maxComponents?: number; extension?: string }, deps: { model?: StructuredModelCall | null } = {}): Promise<SpecDecomposition> {
  const maxComponents = input.maxComponents ?? DEFAULT_MAX_COMPONENTS;
  const fallback = (reason: string): SpecDecomposition => ({
    components: heuristicDecomposeSpec(input.spec, { maxComponents, extension: input.extension }),
    source: 'HEURISTIC',
    reason: `Deterministic heuristic split (one component per list item / sentence) because ${reason}. This plan was NOT produced by a model.`,
  });
  const model = deps.model === undefined ? defaultDecompositionModel() : deps.model;
  if (!model) return fallback('no sovereign local coding model is configured');
  const prompt = [
    `Split this software spec into at most ${maxComponents} small components that can each be built and tested on their own.`,
    `Each component: a short kebab-case id, a name, a one-sentence purpose, ONE target source file path (relative, ${input.extension ?? '.js'}, under src/),`,
    'dependsOn (ids of components it imports), and 1-3 concrete acceptance criteria. List dependencies before dependents. Respond with JSON only.',
    `Spec: ${String(input.spec ?? '').slice(0, 4000)}`,
  ].join(' ');
  let raw: unknown;
  try {
    raw = await model(prompt, SPEC_DECOMPOSITION_FORMAT);
  } catch (error) {
    return fallback(`the model call failed (${error instanceof Error ? error.message : String(error)})`);
  }
  const checked = validateDecomposition(raw, maxComponents);
  if (!checked.ok) return fallback(`the model's plan failed validation (${checked.error})`);
  return { components: checked.components, source: 'MODEL', reason: `Planned by the local coding model into ${checked.components.length} component(s), validated (paths, ids, dependencies, no cycles) and ordered dependencies-first.` };
}

// NATIVE EXTRACTION — appforge Stage 1 (natural-language prompt → app-spec), reimplemented in
// Solomon's TypeScript spine so the capability lives natively in the governed runtime instead of a
// separate Python FastAPI service. This is the proof-of-pattern for SOLOMON_APPS "extract native,
// retire Python": one end-to-end stage taken fully native.
//
// WHAT IT REPLACES. apps/appforge/backend/app/forge/planner.py + model/provider.py. The Python planner
// called an UNGOVERNED brain — `requests.post` to an external OpenAI-compatible URL with a Bearer key
// (model/provider.py), then scraped JSON out of free text with a regex. This native version instead
// routes through Solomon's GOVERNED, local-first inference lane (runOllamaStructuredGeneration), which:
//   • runs on the local Ollama tier — SELF_HOSTED_LOCAL, zero egress, no external key (the governance win);
//   • constrains the model to emit JSON matching APP_SPEC_SCHEMA via Ollama's `format` field, so there is
//     no free-text parsing to trust.
// Model output is STILL validated before use (I never trust a model), and on any miss it falls back to the
// same deterministic heuristic the Python planner used — which never fabricates a field it cannot justify.
//
// FAITHFUL to the Python outcome: the app-spec shape, FIELD_TYPES, PAGE_KINDS, slug disambiguation, and
// default-CRUD-page derivation all mirror apps/appforge/backend/app/forge/spec.py exactly, so a spec this
// produces is interchangeable with one the Python stage produced.
import { runOllamaStructuredGeneration } from '../../runtime/ollama-local-provider.js';

export const FIELD_TYPES = ['string', 'text', 'number', 'boolean', 'date', 'email', 'url'] as const;
export const PAGE_KINDS = ['list', 'form', 'detail', 'dashboard'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export type PageKind = (typeof PAGE_KINDS)[number];

export interface SpecField { name: string; type: FieldType; required?: boolean; slug?: string }
export interface SpecEntity { name: string; fields: SpecField[]; slug?: string }
export interface SpecPage { name: string; entity: string; kind: PageKind }
export interface AppSpec {
  name: string;
  description?: string;
  entities: SpecEntity[];
  auth?: { enabled?: boolean; roles?: string[] };
  pages?: SpecPage[];
}

// JSON Schema handed to the model as Ollama's `format` constraint. Mirrors APP_SPEC_SCHEMA in spec.py
// (draft-2020-12 subset Ollama structured-output honors). `$schema` is dropped — Ollama doesn't need it.
export const APP_SPEC_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['name', 'entities'],
  properties: {
    name: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    entities: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['name', 'fields'],
        properties: {
          name: { type: 'string', minLength: 1 },
          fields: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['name', 'type'],
              properties: {
                name: { type: 'string', minLength: 1 },
                type: { enum: [...FIELD_TYPES] },
                required: { type: 'boolean' },
              },
            },
          },
        },
      },
    },
    auth: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        roles: { type: 'array', items: { type: 'string' } },
      },
    },
    pages: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'entity', 'kind'],
        properties: {
          name: { type: 'string' },
          entity: { type: 'string' },
          kind: { enum: [...PAGE_KINDS] },
        },
      },
    },
  },
};

const SPEC_SYSTEM =
  'You are an application architect. Given a plain-language app description, output ONLY a single JSON ' +
  'object (no prose, no markdown fences) matching this shape: ' +
  '{"name": str, "description": str, "entities": [{"name": str, "fields": [{"name": str, ' +
  '"type": one of ["string","text","number","boolean","date","email","url"], "required": bool}]}], ' +
  '"auth": {"enabled": bool, "roles": [str]}, ' +
  '"pages": [{"name": str, "entity": str, "kind": one of ["list","form","detail","dashboard"]}]}. ' +
  'Model the real entities and fields the description implies. JSON only.';

const FIELD_TYPE_SET = new Set<string>(FIELD_TYPES);
const PAGE_KIND_SET = new Set<string>(PAGE_KINDS);
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/**
 * Dependency-free structural validation mirroring spec.py's _fallback_validate. Returns human-readable
 * errors ([] means valid). Even though the model is schema-constrained, parsed output is validated here
 * before use — the schema constraint is the model's promise, this is Solomon's check.
 */
export function validateSpec(spec: unknown): string[] {
  const errors: string[] = [];
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) return ['(root): not an object'];
  const s = spec as Record<string, unknown>;
  if (!isNonEmptyString(s.name)) errors.push('name: required non-empty string');
  const entities = s.entities;
  if (!Array.isArray(entities) || entities.length === 0) {
    errors.push('entities: required non-empty array');
  } else {
    entities.forEach((ent, i) => {
      if (typeof ent !== 'object' || ent === null || Array.isArray(ent)) { errors.push(`entities/${i}: not an object`); return; }
      const e = ent as Record<string, unknown>;
      if (!isNonEmptyString(e.name)) errors.push(`entities/${i}/name: required non-empty string`);
      const fields = e.fields;
      if (!Array.isArray(fields) || fields.length === 0) { errors.push(`entities/${i}/fields: required non-empty array`); return; }
      fields.forEach((fld, j) => {
        if (typeof fld !== 'object' || fld === null || Array.isArray(fld)) { errors.push(`entities/${i}/fields/${j}: not an object`); return; }
        const f = fld as Record<string, unknown>;
        if (!isNonEmptyString(f.name)) errors.push(`entities/${i}/fields/${j}/name: required non-empty string`);
        if (!FIELD_TYPE_SET.has(String(f.type))) errors.push(`entities/${i}/fields/${j}/type: must be one of ${FIELD_TYPES.join(', ')}`);
      });
    });
  }
  const pages = s.pages;
  if (pages !== undefined) {
    if (!Array.isArray(pages)) {
      errors.push('pages: must be an array');
    } else {
      pages.forEach((pg, k) => {
        if (typeof pg !== 'object' || pg === null || Array.isArray(pg)) { errors.push(`pages/${k}: not an object`); return; }
        const p = pg as Record<string, unknown>;
        for (const key of ['name', 'entity', 'kind'] as const) {
          if (!(key in p)) errors.push(`pages/${k}/${key}: required`);
        }
        if ('kind' in p && !PAGE_KIND_SET.has(String(p.kind))) errors.push(`pages/${k}/kind: must be one of ${PAGE_KINDS.join(', ')}`);
      });
    }
  }
  return errors;
}

export function slug(text: string): string {
  const base = (text || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return base || 'item';
}

/**
 * Deterministically disambiguate slug collisions within a scope, mirroring spec.py._unique_slug. Distinct
 * names that normalize to the same base slug (e.g. "Customer Note" and "Customer-Note") would otherwise
 * share one identifier and silently overwrite each other; suffix _2, _3, … Purely name-and-order derived,
 * so re-running normalizeSpec reproduces the same assignment (idempotent).
 */
function uniqueSlug(text: string, seen: Set<string>): string {
  const base = slug(text);
  let candidate = base;
  let n = 2;
  while (seen.has(candidate)) { candidate = `${base}_${n}`; n += 1; }
  seen.add(candidate);
  return candidate;
}

/** Fill safe defaults + derived slugs + default CRUD pages. Never invents entities/fields. Mirrors spec.py.normalize_spec. */
export function normalizeSpec(spec: AppSpec): AppSpec {
  spec.description = spec.description ?? '';
  const auth = (spec.auth = spec.auth ?? {});
  auth.enabled = auth.enabled ?? true;
  auth.roles = auth.roles ?? ['user'];

  const entitySlugs = new Set<string>();
  for (const ent of spec.entities ?? []) {
    ent.slug = uniqueSlug(ent.name, entitySlugs);
    const fieldSlugs = new Set<string>();
    for (const fld of ent.fields ?? []) {
      fld.required = fld.required ?? false;
      fld.slug = uniqueSlug(fld.name, fieldSlugs);
    }
  }

  if (!spec.pages || spec.pages.length === 0) {
    const pages: SpecPage[] = [];
    for (const ent of spec.entities ?? []) {
      pages.push({ name: `${ent.name} list`, entity: ent.name, kind: 'list' });
      pages.push({ name: `New ${ent.name}`, entity: ent.name, kind: 'form' });
    }
    spec.pages = pages;
  }
  return spec;
}

// Deterministic heuristic fallback — mirrors planner.py. Produces a REAL, simple spec derived from the
// prompt; it never fabricates domain fields it cannot justify.
const ENTITY_HINTS: Array<[string, string]> = [
  ['appointment', 'Appointment'], ['booking', 'Appointment'], ['schedule', 'Appointment'],
  ['task', 'Task'], ['todo', 'Task'], ['project', 'Project'],
  ['customer', 'Customer'], ['client', 'Customer'], ['contact', 'Contact'], ['lead', 'Lead'],
  ['product', 'Product'], ['inventory', 'Product'], ['order', 'Order'], ['invoice', 'Invoice'],
  ['event', 'Event'], ['ticket', 'Ticket'], ['note', 'Note'], ['recipe', 'Recipe'],
  ['listing', 'Listing'], ['property', 'Property'], ['job', 'Job'], ['post', 'Post'],
];
const STOP = new Set(['a', 'an', 'the', 'app', 'for', 'with', 'and', 'that', 'this', 'build', 'make', 'create',
  'my', 'our', 'to', 'of', 'in', 'on', 'me', 'i', 'want', 'need', 'please', 'simple']);

function guessEntity(prompt: string): string {
  const low = prompt.toLowerCase();
  for (const [key, name] of ENTITY_HINTS) if (low.includes(key)) return name;
  for (const word of low.match(/[a-z]{4,}/g) ?? []) if (!STOP.has(word)) return word.charAt(0).toUpperCase() + word.slice(1);
  return 'Item';
}

function guessName(prompt: string): string {
  const words = (prompt.match(/[A-Za-z]+/g) ?? []).filter((w) => !STOP.has(w.toLowerCase()));
  if (words.length === 0) return 'Generated App';
  return words.slice(0, 3).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') + ' App';
}

export function heuristicPlan(prompt: string): AppSpec {
  const entity = guessEntity(prompt);
  const spec: AppSpec = {
    name: guessName(prompt),
    description: prompt.trim().slice(0, 280),
    entities: [
      {
        name: entity,
        fields: [
          { name: 'Title', type: 'string', required: true },
          { name: 'Description', type: 'text', required: false },
          { name: 'Status', type: 'string', required: false },
          { name: 'Date', type: 'date', required: false },
        ],
      },
    ],
    auth: { enabled: true, roles: ['user', 'admin'] },
  };
  return normalizeSpec(spec);
}

// The governed inference seam. Injectable so tests are hermetic (no live model needed) and so an
// alternate governed lane can be supplied; the default is Solomon's local-first structured generator.
export interface StructuredGeneration { ok: boolean; value: unknown | null; model: string; latencyMs: number; providerLane: string; error?: string }
export type StructuredGenerator = (params: { system: string; prompt: string; schema: Record<string, unknown>; timeoutMs?: number }) => Promise<StructuredGeneration>;

const defaultGenerator: StructuredGenerator = async (params) => {
  const r = await runOllamaStructuredGeneration({ system: params.system, prompt: params.prompt, schema: params.schema, timeoutMs: params.timeoutMs });
  return {
    ok: r.ok,
    value: r.value,
    model: r.model,
    latencyMs: r.latencyMs,
    providerLane: r.ok ? 'SELF_HOSTED_LOCAL' : 'LOCAL_PROVIDER_UNAVAILABLE',
    error: r.error,
  };
};

export interface PlanResult {
  spec: AppSpec;
  source: 'model' | 'heuristic';
  providerLane: string;
  model: string | null;
  latencyMs: number | null;
  /** Present only when a governed model DID respond but its spec failed validation — the never-trust-output audit trail. */
  modelValidationErrors?: string[];
  note: string;
}

/**
 * Stage 1 native: natural-language prompt → validated, normalized app-spec, via Solomon's governed local
 * inference with a deterministic heuristic fallback. Equivalent to planner.py.plan(), but the brain is
 * governed and local-first rather than an external Bearer-key POST.
 */
export async function planAppSpec(input: { prompt: string; timeoutMs?: number; generate?: StructuredGenerator }): Promise<PlanResult> {
  const prompt = (input.prompt || '').trim();
  const generate = input.generate ?? defaultGenerator;

  if (prompt) {
    let gen: StructuredGeneration | null = null;
    try { gen = await generate({ system: SPEC_SYSTEM, prompt, schema: APP_SPEC_SCHEMA, timeoutMs: input.timeoutMs }); }
    catch { gen = null; }

    if (gen && gen.ok && gen.value && typeof gen.value === 'object') {
      const errors = validateSpec(gen.value);
      if (errors.length === 0) {
        return {
          spec: normalizeSpec(gen.value as AppSpec),
          source: 'model',
          providerLane: gen.providerLane,
          model: gen.model,
          latencyMs: gen.latencyMs,
          note: 'app-spec produced by the governed local model, schema-validated before use',
        };
      }
      // The model answered but its spec is invalid. Doctrine: never trust model output and never
      // fabricate — fall back to the deterministic heuristic, recording WHY for the audit trail.
      return {
        spec: heuristicPlan(prompt),
        source: 'heuristic',
        providerLane: gen.providerLane,
        model: gen.model,
        latencyMs: gen.latencyMs,
        modelValidationErrors: errors,
        note: 'governed model output failed schema validation; fell back to the deterministic heuristic (no fabricated fields)',
      };
    }

    return {
      spec: heuristicPlan(prompt),
      source: 'heuristic',
      providerLane: gen?.providerLane ?? 'LOCAL_PROVIDER_UNAVAILABLE',
      model: gen?.model ?? null,
      latencyMs: gen?.latencyMs ?? null,
      note: 'no governed local model available; used the deterministic heuristic (no fabricated fields)',
    };
  }

  return {
    spec: heuristicPlan(prompt),
    source: 'heuristic',
    providerLane: 'LOCAL_PROVIDER_UNAVAILABLE',
    model: null,
    latencyMs: null,
    note: 'empty prompt; deterministic minimal spec',
  };
}

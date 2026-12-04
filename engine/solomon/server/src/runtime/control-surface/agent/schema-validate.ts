// A small, dependency-free JSON-Schema validator for tool arguments (WP2).
//
// It covers the subset tool input schemas actually use: type (incl. type arrays and 'integer'), required,
// properties (nested objects), additionalProperties:false, enum, const, minimum/maximum (+ exclusive),
// minLength/maxLength, items, minItems/maxItems, anyOf/oneOf. Unknown keywords are ignored (never
// "validated" into a false pass on a keyword we did not check; the ToolGate re-validates before execution).
import type { JsonSchema } from '../contracts.js';

export type SchemaKeyword =
  | 'type' | 'required' | 'enum' | 'const' | 'minimum' | 'maximum' | 'exclusiveMinimum' | 'exclusiveMaximum'
  | 'minLength' | 'maxLength' | 'additionalProperties' | 'minItems' | 'maxItems' | 'anyOf' | 'oneOf';
export interface SchemaError { path: string; keyword: SchemaKeyword; message: string }

type S = Record<string, unknown>;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}
function typeMatches(v: unknown, t: string): boolean {
  const actual = typeOf(v);
  if (t === 'number') return actual === 'number' || actual === 'integer';
  return actual === t;
}
const join = (path: string, key: string) => (path ? `${path}.${key}` : key);

export function validateAgainstSchema(value: unknown, schema: JsonSchema | undefined, path = ''): SchemaError[] {
  if (!schema || !isObj(schema)) return [];
  const s = schema as S;
  const errors: SchemaError[] = [];
  const err = (keyword: SchemaKeyword, message: string, at = path) => errors.push({ path: at, keyword, message });

  if (Array.isArray(s.anyOf) || Array.isArray(s.oneOf)) {
    const branches = (s.anyOf ?? s.oneOf) as JsonSchema[];
    const passing = branches.filter((b) => validateAgainstSchema(value, b, path).length === 0).length;
    if (s.anyOf && passing === 0) err('anyOf', 'matches none of the allowed shapes');
    if (s.oneOf && passing !== 1) err('oneOf', passing === 0 ? 'matches none of the allowed shapes' : 'matches more than one shape');
  }
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? (s.type as string[]) : [String(s.type)];
    if (!types.some((t) => typeMatches(value, t))) { err('type', `must be ${types.join(' or ')}`); return errors; }
  }
  if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) err('enum', `must be one of ${s.enum.map((e) => JSON.stringify(e)).join(', ')}`);
  if (s.const !== undefined && JSON.stringify(s.const) !== JSON.stringify(value)) err('const', `must be ${JSON.stringify(s.const)}`);

  if (typeof value === 'number') {
    if (typeof s.minimum === 'number' && value < s.minimum) err('minimum', `must be ≥ ${s.minimum}`);
    if (typeof s.maximum === 'number' && value > s.maximum) err('maximum', `must be ≤ ${s.maximum}`);
    if (typeof s.exclusiveMinimum === 'number' && value <= s.exclusiveMinimum) err('exclusiveMinimum', `must be > ${s.exclusiveMinimum}`);
    if (typeof s.exclusiveMaximum === 'number' && value >= s.exclusiveMaximum) err('exclusiveMaximum', `must be < ${s.exclusiveMaximum}`);
  }
  if (typeof value === 'string') {
    const len = [...value].length;
    if (typeof s.minLength === 'number' && len < s.minLength) err('minLength', `must be at least ${s.minLength} characters`);
    if (typeof s.maxLength === 'number' && len > s.maxLength) err('maxLength', `must be at most ${s.maxLength} characters`);
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === 'number' && value.length < s.minItems) err('minItems', `needs at least ${s.minItems} item(s)`);
    if (typeof s.maxItems === 'number' && value.length > s.maxItems) err('maxItems', `allows at most ${s.maxItems} item(s)`);
    if (isObj(s.items)) value.forEach((item, i) => errors.push(...validateAgainstSchema(item, s.items as JsonSchema, `${path}[${i}]`)));
  }
  if (isObj(value)) {
    const props = isObj(s.properties) ? (s.properties as Record<string, JsonSchema>) : {};
    for (const key of Array.isArray(s.required) ? (s.required as string[]) : []) {
      const v = value[key];
      if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) err('required', `${key} is required`, join(path, key));
    }
    for (const [key, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (props[key]) errors.push(...validateAgainstSchema(v, props[key], join(path, key)));
      else if (s.additionalProperties === false) err('additionalProperties', `${key} is not an allowed argument`, join(path, key));
      else if (isObj(s.additionalProperties)) errors.push(...validateAgainstSchema(v, s.additionalProperties as JsonSchema, join(path, key)));
    }
  }
  return errors;
}

/** Required top-level argument names of a tool input schema, in declaration order. */
export function requiredArgs(schema: JsonSchema | undefined): string[] {
  const r = isObj(schema) ? (schema as S).required : undefined;
  return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string') : [];
}

/** The first required argument that is absent/empty in `args` (or null). */
export function firstMissingRequired(schema: JsonSchema | undefined, args: Record<string, unknown> | undefined): string | null {
  for (const key of requiredArgs(schema)) {
    const v = args?.[key];
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) return key;
  }
  return null;
}

/** Compact one-line summary for the planner prompt: "app: string (required); amount?: integer 1..50". */
export function summarizeSchema(schema: JsonSchema | undefined): string {
  if (!isObj(schema)) return '(no arguments)';
  const props = isObj((schema as S).properties) ? ((schema as S).properties as Record<string, S>) : {};
  const required = new Set(requiredArgs(schema));
  const parts = Object.entries(props).map(([key, p]) => {
    const type = Array.isArray(p.type) ? (p.type as string[]).join('|') : String(p.type ?? 'any');
    const extra: string[] = [];
    if (Array.isArray(p.enum)) extra.push(`one of ${p.enum.map((e) => JSON.stringify(e)).join('/')}`);
    if (typeof p.minimum === 'number' || typeof p.maximum === 'number') extra.push(`${p.minimum ?? ''}..${p.maximum ?? ''}`);
    if (typeof p.maxLength === 'number') extra.push(`≤${p.maxLength} chars`);
    return `${key}${required.has(key) ? '' : '?'}: ${type}${extra.length ? ` (${extra.join(', ')})` : ''}`;
  });
  return parts.length ? parts.join('; ') : '(no arguments)';
}

export function formatSchemaErrors(errors: SchemaError[]): string {
  return errors.map((e) => `${e.path || '(root)'}: ${e.message}`).join('; ');
}

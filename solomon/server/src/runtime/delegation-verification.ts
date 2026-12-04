// DELEGATION VERIFICATION — the strong pass that makes a brain's output trustworthy before it reaches
// the operator. The basic verifier (brain-runner.ts) only checks JSON shape + word counts; this adds:
// schema validation (force a shape, re-run on mismatch), a code-shape pre-check, an injectable
// cross-check (a second brain / the local model refutes a claim), and a consistency vote (run N, take
// the agreed answer). Real test-running and real second-brain calls are host-bound, so this provides
// the HOOKS + every deterministic part. Composes WITH basicOutputVerifier, never replaces it. Pure.

import type { AcceptanceCheck, AcceptanceVerifier, TaskPacket } from './external-brain-delegation.js';
import { fetchPublicPage, type FetchOutcome } from './native-web-fetch.js';
import { verifyDelegatedSources, type GroundedDelegation, type SourceCorroboration } from './delegation-grounding.js';

// ── Schema validation (a small, dependency-free JSON-schema subset: type / required / properties) ──
export interface JsonSchema { type?: string; required?: string[]; properties?: Record<string, JsonSchema>; items?: JsonSchema }

export function validateAgainstSchema(output: string, schema: JsonSchema): { valid: boolean; errors: string[] } {
  let parsed: unknown;
  try { parsed = JSON.parse(String(output ?? '').trim()); }
  catch { return { valid: false, errors: ['output is not valid JSON'] }; }
  const errors: string[] = [];
  walk(parsed, schema, '$', errors);
  return { valid: errors.length === 0, errors };
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}
function walk(value: unknown, schema: JsonSchema, path: string, errors: string[]): void {
  if (schema.type) {
    const t = typeOf(value);
    const want = schema.type === 'integer' ? 'number' : schema.type;
    if (t !== want) { errors.push(`${path}: expected ${schema.type}, got ${t}`); return; }
  }
  if (schema.type === 'object' || schema.properties || schema.required) {
    const obj = (value && typeof value === 'object' && !Array.isArray(value)) ? value as Record<string, unknown> : null;
    if (!obj) { errors.push(`${path}: expected object`); return; }
    for (const key of schema.required ?? []) if (!(key in obj)) errors.push(`${path}.${key}: required`);
    for (const [key, sub] of Object.entries(schema.properties ?? {})) if (key in obj) walk(obj[key], sub, `${path}.${key}`, errors);
  }
  if (schema.type === 'array' && schema.items) {
    if (!Array.isArray(value)) { errors.push(`${path}: expected array`); return; }
    value.forEach((el, i) => walk(el, schema.items!, `${path}[${i}]`, errors));
  }
}

// ── Code-shape pre-check (is this actually code/a diff, not prose about code) ──────────────────────
export function looksLikeCode(output: string, lang?: string): { plausible: boolean; note: string } {
  const t = String(output ?? '');
  if (!t.trim()) return { plausible: false, note: 'empty' };
  if (/^\s*(?:here (?:is|'s)|sure[,!]|certainly|i(?:'ll| will)|below is)\b/i.test(t)) return { plausible: false, note: 'starts with prose, not code' };
  if (/^\s*```/.test(t)) return { plausible: false, note: 'wrapped in a markdown fence — strip it' };
  if (/\bdiff\b/i.test(lang ?? '') || /^(?:diff --git|@@ |[+-] )/m.test(t)) {
    return { plausible: /^@@ |^diff --git|^[+-]{1,3} /m.test(t), note: 'diff markers' };
  }
  const opens = (t.match(/[{([]/g) ?? []).length;
  const closes = (t.match(/[})\]]/g) ?? []).length;
  return { plausible: Math.abs(opens - closes) <= 1, note: `bracket balance ${opens}/${closes}` };
}

// ── Consistency vote (run N, take the agreed answer) ──────────────────────────────────────────────
export function consistencyVote(outputs: string[], opts?: { normalize?: (s: string) => string }): { agreed: boolean; answer: string | null; agreement: number } {
  const clean = outputs.map((o) => String(o ?? '')).filter((o) => o.trim());
  if (clean.length === 0) return { agreed: false, answer: null, agreement: 0 };
  const norm = opts?.normalize ?? ((s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase());
  const counts = new Map<string, { n: number; sample: string }>();
  for (const o of clean) { const k = norm(o); const e = counts.get(k) ?? { n: 0, sample: o }; e.n += 1; counts.set(k, e); }
  let best = { n: 0, sample: null as string | null };
  for (const e of counts.values()) if (e.n > best.n) best = { n: e.n, sample: e.sample };
  const agreement = best.n / clean.length;
  return { agreed: best.n > clean.length / 2, answer: agreement > 0.5 ? best.sample : null, agreement };
}

// ── Cross-check (an injected refuter — a second brain or the local model tries to refute a claim) ──
export type Refuter = (claim: string) => Promise<{ refuted: boolean; reason?: string }>;

export async function crossCheckClaims(claims: string[], refuter: Refuter): Promise<{ survivedAll: boolean; refuted: Array<{ claim: string; reason?: string }> }> {
  const refuted: Array<{ claim: string; reason?: string }> = [];
  for (const claim of claims) {
    try { const v = await refuter(claim); if (v.refuted) refuted.push({ claim, reason: v.reason }); }
    catch (error) { refuted.push({ claim, reason: `cross-check errored: ${error instanceof Error ? error.message : String(error)}` }); }
  }
  return { survivedAll: refuted.length === 0, refuted };
}

// ── The composed strong verifier ──────────────────────────────────────────────────────────────────
export interface StrongVerifierOptions {
  jsonSchema?: JsonSchema;
  expectCode?: string;          // language hint; presence means the output must look like code
  refuter?: Refuter;
  claims?: string[];            // claims to cross-check (needs refuter)
}

/** An AcceptanceVerifier that runs schema + code-shape + cross-check, each as a governed check. Every
 *  failure is UNMET with the reason; anything it cannot decide is left to basicOutputVerifier (compose
 *  both). Fail-closed. */
export function makeStrongVerifier(opts: StrongVerifierOptions): AcceptanceVerifier {
  return async (_packet: TaskPacket, output: string): Promise<AcceptanceCheck[]> => {
    const checks: AcceptanceCheck[] = [];
    if (opts.jsonSchema) {
      const r = validateAgainstSchema(output, opts.jsonSchema);
      checks.push({ criterion: 'output conforms to the declared JSON schema', met: r.valid, note: r.valid ? 'schema valid' : r.errors.join('; ') });
    }
    if (opts.expectCode !== undefined) {
      const r = looksLikeCode(output, opts.expectCode);
      checks.push({ criterion: 'output is code, not prose about code', met: r.plausible, note: r.note });
    }
    if (opts.refuter && (opts.claims?.length ?? 0) > 0) {
      const r = await crossCheckClaims(opts.claims!, opts.refuter);
      checks.push({ criterion: 'no claim was refuted by the cross-check', met: r.survivedAll, note: r.survivedAll ? 'all claims survived' : r.refuted.map((x) => `refuted: ${x.claim}`).join('; ') });
    }
    return checks;
  };
}

// ── Delegated-source verification (promote a brain's cited source UNVERIFIED → ONLINE_PROVEN) ───────
//
// A delegated Claude/ChatGPT answer arrives with its cited sources marked UNVERIFIED — the model's word,
// not proof (delegation-grounding.groundDelegatedOutput). This lane lets Solomon INDEPENDENTLY reach each
// source through its OWN governed, SSRF-guarded native-web-fetch path and, for the ones it actually
// corroborates, promote them to ONLINE_PROVEN with a raised confidence. It never invents a network call:
// corroboration is exactly "Solomon's own fetch reached the page (2xx)". The corroborator is injectable
// so a test never opens a socket; the default is the real governed fetch.

/** Turn a native-web-fetch outcome into a corroboration verdict: a page Solomon's OWN fetch reached
 *  (fetchPublicPage returned ok, i.e. a 2xx text/JSON body) corroborates the source; any block, HTTP
 *  error, or refusal leaves it UNCORROBORATED with the stated reason. Pure. */
export function corroborationFromFetch(requestedUrl: string, outcome: FetchOutcome): SourceCorroboration {
  if (outcome.ok) return { url: requestedUrl, corroborated: true, finalUrl: outcome.url };
  return { url: requestedUrl, corroborated: false, reason: `${outcome.code}: ${outcome.reason}` };
}

/** A source corroborator: independently reach a URL and return a verdict. Injectable so the promotion
 *  logic is testable without a socket; the default reaches Solomon's governed native-web-fetch lane. */
export type SourceCorroborator = (url: string) => Promise<SourceCorroboration>;

/** The default corroborator — Solomon's OWN governed, DNS-pinned, SSRF-guarded, inbound-only reader.
 *  Reusing this lane (not a raw fetch) is the point: verification inherits every network defence the
 *  research path already has, and honours the operator's Online-Mode / network posture. */
export const nativeFetchCorroborator: SourceCorroborator = async (url) =>
  corroborationFromFetch(url, await fetchPublicPage(url, { reason: 'delegated-source verification' }));

/** Independently corroborate a delegated answer's cited sources, then promote the corroborated ones
 *  UNVERIFIED → ONLINE_PROVEN (leaving the rest UNVERIFIED) with a raised confidence — the change reaching
 *  BOTH the External-Brains reply and the evidence wall via verifyDelegatedSources. Only sources carrying
 *  a real http(s) URL are checked. The corroborator is injected (default: nativeFetchCorroborator) so this
 *  composes WITH the governed native-web-fetch lane and never opens a second, ungoverned road out. */
export async function corroborateDelegatedSources(
  grounded: GroundedDelegation,
  input: { query: string; brain: string },
  opts: { corroborator?: SourceCorroborator } = {},
): Promise<GroundedDelegation> {
  const corroborator = opts.corroborator ?? nativeFetchCorroborator;
  const targets = Array.from(new Set(
    grounded.sources
      .filter((s) => s.state === 'UNVERIFIED' && typeof s.url === 'string' && /^https?:\/\//i.test(s.url))
      .map((s) => s.url as string),
  ));
  const corroborations = await Promise.all(
    targets.map((url) =>
      corroborator(url).catch((error): SourceCorroboration => ({
        url,
        corroborated: false,
        reason: `corroboration errored: ${error instanceof Error ? error.message : String(error)}`,
      })),
    ),
  );
  return verifyDelegatedSources(grounded, input, corroborations);
}

/** How many times to re-run on a verifier failure — small and bounded (structured tasks retry more). */
export function rerunPolicy(packet: TaskPacket): { maxAttempts: number; reason: string } {
  const structured = /json|schema|diff|code/i.test(packet.outputContract);
  return { maxAttempts: structured ? 3 : 2, reason: structured ? 'structured output: re-run on shape mismatch up to 3x' : 'prose output: one retry' };
}

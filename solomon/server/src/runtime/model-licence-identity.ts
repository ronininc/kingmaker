/**
 * Model licence IDENTITY — the coder licence denylist checked against the weights, not the tag.
 *
 * The non-commercial denylist (NON_COMMERCIAL_MODEL_DENYLIST in sovereign-ollama-orchestrator.ts)
 * matches model NAMES. A name is operator-controlled: `ollama cp qwen2.5-coder:3b mycoder` makes a
 * tag no name rule catches, backed by exactly the same non-commercial weights. So before a coder
 * model is used, this module asks the Ollama that will serve it who the model really is:
 *
 *   1. name           the tag itself is denylisted (the existing rule; no request needed).
 *   2. digest-alias   GET /api/tags: the tag's manifest digest equals the digest of an installed
 *                     tag whose NAME is denylisted (`ollama cp` copies the manifest verbatim).
 *   3. parent-model   POST /api/show: `details.parent_model` names a denylisted model (a Modelfile
 *                     `FROM qwen2.5-coder:3b` build).
 *   4. gguf-licence   /api/show `model_info["general.license.name"]` or the `license` text is a
 *                     non-commercial licence (qwen-research / "Qwen RESEARCH LICENSE AGREEMENT").
 *                     This survives the denied tag being removed after the copy.
 *   5. gguf-identity  /api/show `model_info` basename + size label are those of a denied model
 *                     (Qwen2.5-Coder, 3B).
 *
 * Fail-safe behaviour (documented, and tested):
 *   - Nothing listening at the base URL (ECONNREFUSED), or the tag is not installed on that Ollama:
 *     UNSERVABLE. No weights can be served under that name, so there is nothing to license; the
 *     caller may proceed and its model call fails honestly on its own. This is the only "unknown"
 *     that is let through.
 *   - Ollama reachable but it cannot tell us who the model is (timeout, HTTP error, malformed JSON
 *     from /api/tags or /api/show): UNVERIFIABLE. The weights MAY be served, and a denied digest
 *     cannot be ruled out, so a gate that must never run non-commercial weights refuses.
 *
 * Leaf module: node:http only. The denylist predicate is passed in by the caller (the orchestrator
 * owns the list), so there is no import cycle.
 */

import http from 'node:http';
import https from 'node:https';

export type ModelLicenceVerdictKind = 'ALLOWED' | 'DENIED' | 'UNSERVABLE' | 'UNVERIFIABLE';

export interface ModelLicenceVerdict {
  verdict: ModelLicenceVerdictKind;
  /** Which rule decided: name | digest-alias | parent-model | gguf-licence | gguf-identity | clear | unreachable | not-installed | probe-failed */
  basis: string;
  /** The manifest digest Ollama reported for the tag, when it did. */
  digest: string | null;
  reason: string;
}

/** True when the caller may use the model (never for DENIED or UNVERIFIABLE). */
export function licenceVerdictAllowsUse(v: ModelLicenceVerdict): boolean {
  return v.verdict === 'ALLOWED' || v.verdict === 'UNSERVABLE';
}

/** Licence names (GGUF `general.license.name` / `general.license`) whose weights are non-commercial. */
export const NON_COMMERCIAL_LICENCE_NAMES = ['qwen-research'];
/** Phrases in Ollama's `license` text that mark a non-commercial licence. */
const NON_COMMERCIAL_LICENCE_TEXT = [/qwen\s+research\s+license/i];
/** GGUF identity (basename, size label) of the denied weights. */
const NON_COMMERCIAL_GGUF_IDENTITIES: Array<{ basename: RegExp; sizeLabel: RegExp }> = [
  { basename: /^qwen2\.5[-_ ]?coder$/i, sizeLabel: /^3b$/i },
];

export interface ModelLicenceIdentityOptions {
  /** The name denylist predicate (isNonCommercialModel). */
  isDeniedName: (name: string) => boolean;
  /** Per-request timeout. */
  timeoutMs?: number;
  /** Skip the cache (tests). */
  noCache?: boolean;
}

interface JsonReply { status: number; json: any }
class ProbeError extends Error { constructor(message: string, readonly refused: boolean) { super(message); } }

function requestJson(baseUrl: string, path: string, body: unknown, timeoutMs: number): Promise<JsonReply> {
  return new Promise((resolvePromise, reject) => {
    let url: URL;
    try { url = new URL(path, `${baseUrl.replace(/\/+$/, '')}/`); } catch (error) { reject(new ProbeError(`bad base URL ${baseUrl}`, false)); return; }
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, {
      method: payload ? 'POST' : 'GET',
      timeout: timeoutMs,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {},
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size <= 8 * 1024 * 1024) chunks.push(c); });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: any = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = undefined; }
        resolvePromise({ status: res.statusCode ?? 0, json });
      });
      res.on('error', (e) => reject(new ProbeError(e.message, false)));
    });
    req.on('timeout', () => { req.destroy(new ProbeError(`timed out after ${timeoutMs}ms`, false)); });
    req.on('error', (e: NodeJS.ErrnoException) => {
      if (e instanceof ProbeError) { reject(e); return; }
      reject(new ProbeError(e.message, e.code === 'ECONNREFUSED'));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function sameTag(a: string, b: string): boolean {
  const norm = (s: string) => { const l = s.trim().toLowerCase(); return l.includes(':') ? l : `${l}:latest`; };
  return norm(a) === norm(b);
}

const cache = new Map<string, ModelLicenceVerdict>();
const CACHE_MAX = 64;

/** Test hook. */
export function __resetModelLicenceIdentityCache(): void { cache.clear(); }

/**
 * Resolve who `model` really is on the Ollama at `baseUrl` and whether its weights are denied.
 * Never throws. Definitive verdicts (ALLOWED / DENIED) are cached per base URL + tag + digest, so a
 * re-tag or re-pull (new digest) is re-checked and an unchanged model costs one /api/tags call.
 */
export async function verifyModelLicenceIdentity(model: string, baseUrl: string, options: ModelLicenceIdentityOptions): Promise<ModelLicenceVerdict> {
  const timeoutMs = options.timeoutMs ?? 4_000;
  if (options.isDeniedName(model)) {
    return { verdict: 'DENIED', basis: 'name', digest: null, reason: `${model} is on the non-commercial denylist by name` };
  }

  // 2. Installed tags + digests.
  let tags: JsonReply;
  try {
    tags = await requestJson(baseUrl, '/api/tags', undefined, timeoutMs);
  } catch (error) {
    const e = error as ProbeError;
    return e.refused
      ? { verdict: 'UNSERVABLE', basis: 'unreachable', digest: null, reason: `nothing is listening at ${baseUrl} (${e.message}); no weights can be served as ${model}` }
      : { verdict: 'UNVERIFIABLE', basis: 'probe-failed', digest: null, reason: `could not read ${baseUrl}/api/tags (${e.message}); a denied model behind ${model} cannot be ruled out` };
  }
  if (tags.status >= 400 || !tags.json || !Array.isArray(tags.json.models)) {
    return { verdict: 'UNVERIFIABLE', basis: 'probe-failed', digest: null, reason: `${baseUrl}/api/tags answered HTTP ${tags.status} without a model list; a denied model behind ${model} cannot be ruled out` };
  }
  const rows: Array<{ name: string; digest: string | null }> = tags.json.models.map((m: any) => ({
    name: String(m?.name ?? m?.model ?? ''),
    digest: typeof m?.digest === 'string' && m.digest.trim() ? m.digest.trim().toLowerCase().replace(/^sha256:/, '') : null,
  })).filter((r: { name: string }) => r.name);
  const self = rows.find((r) => sameTag(r.name, model));
  if (!self) {
    return { verdict: 'UNSERVABLE', basis: 'not-installed', digest: null, reason: `${model} is not installed on ${baseUrl}; no weights can be served under that name` };
  }
  const cacheKey = `${baseUrl}|${model.toLowerCase()}|${self.digest ?? '-'}`;
  if (!options.noCache && self.digest && cache.has(cacheKey)) return cache.get(cacheKey)!;
  const remember = (v: ModelLicenceVerdict): ModelLicenceVerdict => {
    if (self.digest && (v.verdict === 'ALLOWED' || v.verdict === 'DENIED')) {
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
      cache.set(cacheKey, v);
    }
    return v;
  };

  if (self.digest) {
    const twin = rows.find((r) => r.digest === self.digest && !sameTag(r.name, model) && options.isDeniedName(r.name));
    if (twin) {
      return remember({ verdict: 'DENIED', basis: 'digest-alias', digest: self.digest, reason: `${model} is an alias of the non-commercial ${twin.name} (same manifest digest ${self.digest.slice(0, 12)})` });
    }
  }

  // 3–5. What the model says about itself.
  let show: JsonReply;
  try {
    show = await requestJson(baseUrl, '/api/show', { model, name: model }, timeoutMs);
  } catch (error) {
    return { verdict: 'UNVERIFIABLE', basis: 'probe-failed', digest: self.digest, reason: `could not read ${baseUrl}/api/show for ${model} (${(error as Error).message}); its weights' identity is unknown` };
  }
  if (show.status >= 400 || !show.json || typeof show.json !== 'object') {
    return { verdict: 'UNVERIFIABLE', basis: 'probe-failed', digest: self.digest, reason: `${baseUrl}/api/show for ${model} answered HTTP ${show.status}; its weights' identity is unknown` };
  }
  const details = show.json.details && typeof show.json.details === 'object' ? show.json.details : {};
  const parent = String(details.parent_model ?? '').trim();
  if (parent && options.isDeniedName(parent)) {
    return remember({ verdict: 'DENIED', basis: 'parent-model', digest: self.digest, reason: `${model} is built FROM the non-commercial ${parent}` });
  }
  const info = show.json.model_info && typeof show.json.model_info === 'object' ? show.json.model_info : {};
  const licenceName = String(info['general.license.name'] ?? info['general.license'] ?? '').trim().toLowerCase();
  if (licenceName && NON_COMMERCIAL_LICENCE_NAMES.includes(licenceName)) {
    return remember({ verdict: 'DENIED', basis: 'gguf-licence', digest: self.digest, reason: `${model}'s weights declare the non-commercial licence "${licenceName}"` });
  }
  const licenceText = String(show.json.license ?? '');
  if (NON_COMMERCIAL_LICENCE_TEXT.some((re) => re.test(licenceText))) {
    return remember({ verdict: 'DENIED', basis: 'gguf-licence', digest: self.digest, reason: `${model}'s licence text is a non-commercial research licence` });
  }
  const basename = String(info['general.basename'] ?? '').trim();
  const sizeLabel = String(info['general.size_label'] ?? '').trim();
  if (basename && NON_COMMERCIAL_GGUF_IDENTITIES.some((id) => id.basename.test(basename) && id.sizeLabel.test(sizeLabel))) {
    return remember({ verdict: 'DENIED', basis: 'gguf-identity', digest: self.digest, reason: `${model}'s weights identify as ${basename} ${sizeLabel} (non-commercial)` });
  }
  return remember({ verdict: 'ALLOWED', basis: 'clear', digest: self.digest, reason: `${model} (digest ${self.digest ? self.digest.slice(0, 12) : 'unknown'}) matches no denied model by name, digest, parent or licence` });
}

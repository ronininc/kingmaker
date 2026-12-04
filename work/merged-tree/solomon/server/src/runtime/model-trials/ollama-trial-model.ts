// MODEL TRIALS — put a verified GGUF into Ollama under its own name, and take it out again.
//
// Naming: `sol-hf/<publisher>--<model>:<quant>` — the model's real name (publisher, model, quant) in Solomon's
// own namespace. Never a stock tag: model-integrity.ts pins every Ollama tag's manifest digest on first sight
// (TOFU), so a trial model sharing a name a later `ollama pull` could overwrite would read as an infection. And
// never a disguise like "solomon-coder": what runs is called what it is.
//
// Import goes over Ollama's local API only (localhost): the verified file is uploaded as a content-addressed
// blob (Ollama re-hashes it and refuses a mismatch), then a model is created from that blob. The GGUF's own
// chat template is what Ollama reads; if it cannot recognise one, the model gets a bare prompt template — that
// is reported (templateDetected:false), because a chat model without its template answers badly.

import { createReadStream, statSync } from 'node:fs';
import { basename } from 'node:path';
import { Readable } from 'node:stream';

export interface OllamaTrialDeps {
  endpoint: string;
  fetchImpl?: typeof fetch;
}

/** `MaziyarPanahi/Yi-Coder-1.5B-Chat-GGUF` + `q4_k_m` → `sol-hf/maziyarpanahi--yi-coder-1.5b-chat:q4_k_m`. */
export function trialModelName(repo: string, quant: string): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-{3,}/g, '--').replace(/^[-._]+|[-._]+$/g, '');
  const [owner = 'unknown', model = 'model'] = repo.split('/');
  const name = clean(model).replace(/[-_.](?:i1[-_.])?gguf$/, '');
  const tag = clean(quant || 'gguf').slice(0, 40) || 'gguf';
  return `sol-hf/${clean(owner).slice(0, 40)}--${name.slice(0, 80)}:${tag}`;
}

export function isTrialModelName(name: string): boolean {
  return /^sol-hf\/[a-z0-9._-]+--[a-z0-9._-]+:[a-z0-9._-]+$/.test(name);
}

async function json(res: Response): Promise<Record<string, unknown>> {
  try { return (await res.json()) as Record<string, unknown>; } catch { return {}; }
}

export interface ImportResult {
  ok: boolean;
  model: string;
  digest: string | null;
  sizeBytes: number | null;
  templateDetected: boolean;
  capabilities: string[];
  /** Licence text/name the GGUF itself carries (general.license), when present. */
  ggufLicence: string | null;
  parameterSize: string | null;
  quantization: string | null;
  error?: string;
}

/** Upload a verified GGUF as a blob and create `model` from it. Idempotent on the blob. */
export async function importGgufToOllama(input: { ggufPath: string; sha256: string; model: string; signal?: AbortSignal }, deps: OllamaTrialDeps): Promise<ImportResult> {
  const f = deps.fetchImpl ?? fetch;
  const base = deps.endpoint.replace(/\/+$/, '');
  const digest = `sha256:${input.sha256.toLowerCase()}`;
  const fail = (error: string): ImportResult => ({ ok: false, model: input.model, digest: null, sizeBytes: null, templateDetected: false, capabilities: [], ggufLicence: null, parameterSize: null, quantization: null, error });
  if (!isTrialModelName(input.model)) return fail(`refusing to create ${input.model}: trial models live under sol-hf/ only`);
  try {
    const head = await f(`${base}/api/blobs/${digest}`, { method: 'HEAD', signal: input.signal });
    if (head.status !== 200) {
      const size = statSync(input.ggufPath).size;
      const body = Readable.toWeb(createReadStream(input.ggufPath)) as unknown as RequestInit["body"];
      const up = await f(`${base}/api/blobs/${digest}`, { method: 'POST', body, headers: { 'content-length': String(size) }, signal: input.signal, duplex: 'half' } as RequestInit);
      if (up.status !== 201 && up.status !== 200) return fail(`Ollama refused the blob upload (HTTP ${up.status}: ${String((await json(up)).error ?? '')})`);
    }
    const created = await f(`${base}/api/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: input.model, files: { [basename(input.ggufPath)]: digest }, stream: false }),
      signal: input.signal,
    });
    if (!created.ok) return fail(`Ollama could not create ${input.model} (HTTP ${created.status}: ${String((await json(created)).error ?? '')})`);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const shown = await showOllamaModel(input.model, deps);
  return { ...shown, ok: shown.digest !== null, error: shown.digest === null ? 'created, but Ollama does not list it' : undefined };
}

/** What Ollama reports about an installed model (template, capabilities, digest, size, GGUF licence). */
export async function showOllamaModel(model: string, deps: OllamaTrialDeps): Promise<ImportResult> {
  const f = deps.fetchImpl ?? fetch;
  const base = deps.endpoint.replace(/\/+$/, '');
  let digest: string | null = null;
  let sizeBytes: number | null = null;
  try {
    const tags = await json(await f(`${base}/api/tags`));
    const row = (Array.isArray(tags.models) ? tags.models : []).map((m) => m as Record<string, unknown>).find((m) => m.name === model || m.model === model);
    if (row) { digest = typeof row.digest === 'string' ? row.digest : null; sizeBytes = typeof row.size === 'number' ? row.size : null; }
  } catch { /* reported as not listed */ }
  let template = '';
  let capabilities: string[] = [];
  let ggufLicence: string | null = null;
  let parameterSize: string | null = null;
  let quantization: string | null = null;
  try {
    const show = await json(await f(`${base}/api/show`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model }) }));
    template = String(show.template ?? '');
    capabilities = Array.isArray(show.capabilities) ? show.capabilities.map(String) : [];
    const info = (show.model_info ?? {}) as Record<string, unknown>;
    const lic = info['general.license'] ?? info['general.license.name'];
    ggufLicence = typeof lic === 'string' ? lic : null;
    const details = (show.details ?? {}) as Record<string, unknown>;
    parameterSize = typeof details.parameter_size === 'string' ? details.parameter_size : null;
    quantization = typeof details.quantization_level === 'string' ? details.quantization_level : null;
  } catch { /* leave defaults */ }
  // A bare "{{ .Prompt }}" means Ollama did not recognise the GGUF's chat template.
  const templateDetected = /\.Messages|<\|im_start\||\[INST\]|<start_of_turn>|<\|start_header_id\|>|<\|user\|>|### Instruction|<｜User｜>/.test(template) || template.replace(/\s+/g, '') !== '{{.Prompt}}' && template.length > 20;
  return { ok: digest !== null, model, digest, sizeBytes, templateDetected, capabilities, ggufLicence, parameterSize, quantization };
}

/** Remove a trial model's Ollama copy. Refuses anything outside sol-hf/ — stock models are never removed here. */
export async function removeTrialModel(model: string, deps: OllamaTrialDeps): Promise<{ ok: boolean; detail: string }> {
  if (!isTrialModelName(model)) return { ok: false, detail: `${model} is not a trial model; only sol-hf/ models are removed by the trial lane` };
  const f = deps.fetchImpl ?? fetch;
  try {
    const res = await f(`${deps.endpoint.replace(/\/+$/, '')}/api/delete`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model }) });
    return res.ok || res.status === 404 ? { ok: true, detail: res.status === 404 ? 'already gone' : 'removed from Ollama' } : { ok: false, detail: `Ollama answered HTTP ${res.status}` };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

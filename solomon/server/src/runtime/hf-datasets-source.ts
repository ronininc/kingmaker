// HUGGING FACE DATASETS SERVER — on-demand access to the rows of thousands of open, curated datasets
// WITHOUT downloading them, through the public (keyless) datasets-server REST API. A genuine new
// knowledge-base capability for Solomon: distinct from its per-field FTS corpus (which holds the
// operator's OWN uploads) — this reaches the world's public datasets by name. Read-only, honest-empty,
// no fabrication. Governed through the same DNS-pinned, SSRF-guarded fetch every other source uses.

import { fetchPublicJson, type FetchOutcome } from './native-web-fetch.js';

export interface HfDatasetQuery {
  dataset: string;
  config?: string;
  split?: string;
  offset?: number;
  length?: number;
}

export interface HfDatasetRow { rowIdx: number; row: Record<string, unknown>; }

export interface HfDatasetResult {
  ok: boolean;
  dataset: string;
  config: string | null;
  split: string | null;
  features: string[];
  rows: HfDatasetRow[];
  /** Total rows in the split when the API reports it (else null). */
  numRowsTotal: number | null;
  failure: string | null;
  source: 'Hugging Face Datasets Server';
}

export type HfFetcher = (url: string, signal?: AbortSignal) => Promise<Record<string, unknown> | null>;

const ROWS_ENDPOINT = 'https://datasets-server.huggingface.co/rows';
const MAX_LENGTH = 100;

/** Deterministic rows URL. length is clamped so one call can never pull an unbounded page. */
export function buildHfRowsUrl(query: HfDatasetQuery): string {
  const length = Math.max(1, Math.min(MAX_LENGTH, Math.floor(query.length ?? 10)));
  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const params = new URLSearchParams({ dataset: query.dataset, split: query.split ?? 'train', offset: String(offset), length: String(length) });
  if (query.config) params.set('config', query.config);
  else params.set('config', 'default');
  return `${ROWS_ENDPOINT}?${params.toString()}`;
}

export const defaultHfFetcher: HfFetcher = async (url, signal) => {
  const outcome: FetchOutcome = await fetchPublicJson(url, { reason: 'Hugging Face open-dataset rows (public, keyless)', signal });
  if (!outcome.ok) return null;
  try { return JSON.parse(outcome.body) as Record<string, unknown>; } catch { return null; }
};

/** Query the rows of a public HF dataset. Read-only, honest-empty, never fabricates rows. */
export async function queryHfDataset(query: HfDatasetQuery, fetcher: HfFetcher = defaultHfFetcher, signal?: AbortSignal): Promise<HfDatasetResult> {
  const base = {
    dataset: query.dataset, config: query.config ?? null, split: query.split ?? 'train',
    features: [] as string[], rows: [] as HfDatasetRow[], numRowsTotal: null as number | null,
    source: 'Hugging Face Datasets Server' as const,
  };
  let data: Record<string, unknown> | null;
  try { data = await fetcher(buildHfRowsUrl(query), signal); }
  catch (error) { return { ...base, ok: false, failure: error instanceof Error ? error.message : 'fetch failed' }; }
  if (!data) return { ...base, ok: false, failure: 'dataset unavailable or blocked' };
  const features = Array.isArray((data as { features?: Array<{ name?: string }> }).features)
    ? (data as { features: Array<{ name?: string }> }).features.map((f) => String(f?.name ?? '')).filter(Boolean)
    : [];
  const rawRows = Array.isArray((data as { rows?: unknown[] }).rows) ? (data as { rows: unknown[] }).rows : [];
  const rows: HfDatasetRow[] = rawRows.map((entry, index) => {
    const e = entry as { row_idx?: number; row?: Record<string, unknown> };
    return { rowIdx: Number.isFinite(Number(e?.row_idx)) ? Number(e.row_idx) : index, row: (e?.row && typeof e.row === 'object') ? e.row : {} };
  });
  const totalRaw = Number((data as { num_rows_total?: unknown }).num_rows_total);
  return { ...base, features, rows, numRowsTotal: Number.isFinite(totalRaw) ? totalRaw : null, ok: rows.length > 0, failure: rows.length ? null : 'no rows returned' };
}

export function summarizeHfDataset(result: HfDatasetResult): string {
  if (!result.ok) return `Could not read ${result.dataset} from the Hugging Face datasets server (${result.failure ?? 'unavailable'}). No rows were invented.`;
  // en-US explicitly: this is an English sentence, and a bare toLocaleString() took the HOST locale
  // (a German/French Mac's Terminal sets LANG from the region) and printed '25.000' / '25 000' in it.
  const total = result.numRowsTotal !== null ? ` of ${result.numRowsTotal.toLocaleString('en-US')}` : '';
  return `${result.dataset}: ${result.rows.length} row${result.rows.length === 1 ? '' : 's'}${total} (${result.split}), fields ${result.features.join(', ') || 'unknown'}. Read-only public dataset access.`;
}

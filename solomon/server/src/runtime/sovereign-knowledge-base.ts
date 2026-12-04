import { createHash } from 'node:crypto';
import { watch, type Dirent, type FSWatcher } from 'node:fs';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import * as lancedb from '@lancedb/lancedb';
import { DuckDBInstance } from '@duckdb/node-api';
import { loadStaticModel, embed as staticEmbed, type StaticModel } from '../intelligence/static-embedding.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { requireVoiceWindowLoadClearance, type VoiceWindowLoadLane } from './voice-window-load-gate.js';
import { TURN_BOOKKEEPING_BUDGET_MS } from './turn-bookkeeping.js';

export const SOVEREIGN_KNOWLEDGE_VERSION = 'solomon-sovereign-knowledge-v1' as const;

export interface KnowledgeSourceReceipt {
  schemaVersion: typeof SOVEREIGN_KNOWLEDGE_VERSION;
  sourceId: string;
  absolutePath: string;
  format: 'MARKDOWN' | 'ORG';
  sha256: string;
  bytes: number;
  links: string[];
  tags: string[];
  ingestedAt: string;
  authority: 'LOCAL_FILE';
}

export interface SovereignKnowledgeTopology {
  sourceOfTruth: 'PLAIN_FILES';
  governedState: 'SQLITE_OR_POSTGRESQL';
  analytics: 'DUCKDB';
  vectorRetrieval: 'LANCEDB';
  investigativeGraph: 'OPENALEPH';
  optionalAdapters: Array<'LOGSEQ' | 'APPFLOWY' | 'ANYTHING_LLM' | 'DIFY' | 'MEMPALACE'>;
  rules: string[];
}

export const SOVEREIGN_KNOWLEDGE_TOPOLOGY: SovereignKnowledgeTopology = Object.freeze<SovereignKnowledgeTopology>({
  sourceOfTruth: 'PLAIN_FILES', governedState: 'SQLITE_OR_POSTGRESQL', analytics: 'DUCKDB',
  vectorRetrieval: 'LANCEDB', investigativeGraph: 'OPENALEPH',
  optionalAdapters: ['LOGSEQ','APPFLOWY','ANYTHING_LLM','DIFY','MEMPALACE'],
  rules: [
    'No derived embedding or index is authoritative over its source file.',
    'Every chunk and vector retains the source SHA-256 and local path receipt.',
    'All derived stores must be rebuildable without a cloud dependency.',
    'Cross-tenant retrieval is denied before vector or analytical queries run.',
    'AnythingLLM and Dify may exchange knowledge but never own Solomon orchestration.',
    'MemPalace contributes scoped memory mechanics through Solomon SQLite and LanceDB; its default Chroma store is not installed.',
  ],
});

function unique(values: string[]): string[] { return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort(); }

export async function inspectKnowledgeSource(filePath: string, clock: () => Date = () => new Date()): Promise<KnowledgeSourceReceipt> {
  const absolutePath = resolve(filePath);
  const extension = extname(absolutePath).toLowerCase();
  if (!['.md','.markdown','.org'].includes(extension)) throw new Error('KNOWLEDGE_SOURCE_FORMAT_NOT_ALLOWED');
  const bytes = await readFile(absolutePath);
  const text = bytes.toString('utf8');
  const links = unique([
    ...[...text.matchAll(/\[\[[^\]]*?\]\[([^\]]+)\]\]|\[\[([^\]]+)\]\]/g)].map((match) => match[1] ?? match[2] ?? ''),
    ...[...text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map((match) => match[1] ?? ''),
  ]);
  const tags = unique([
    ...[...text.matchAll(/(?:^|\s)#([a-zA-Z0-9_/-]+)/g)].map((match) => match[1] ?? ''),
    ...[...text.matchAll(/^#\+FILETAGS:\s*(.+)$/gim)].flatMap((match) => String(match[1] ?? '').split(':')),
  ]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    schemaVersion: SOVEREIGN_KNOWLEDGE_VERSION, sourceId: `knowledge-${sha256.slice(0, 24)}`,
    absolutePath, format: extension === '.org' ? 'ORG' : 'MARKDOWN', sha256, bytes: bytes.byteLength,
    links, tags, ingestedAt: clock().toISOString(), authority: 'LOCAL_FILE',
  };
}

export interface LocalKnowledgeStores {
  root: string;
  lancePath: string;
  duckdbPath: string;
  lance: Awaited<ReturnType<typeof lancedb.connect>>;
  duckdb: DuckDBInstance;
}

export interface KnowledgeChunkRecord {
  tenant_id: string;
  source_id: string;
  source_sha256: string;
  source_path: string;
  chunk_id: string;
  chunk_index: number;
  text: string;
  vector: number[];
}

export interface KnowledgeEmbeddingProvider {
  model: string;
  /** `options.lane` tells a provider that LOADS a model (the Ollama one) whether this is batch work (an ingest)
   *  or a query on a turn's behalf — see voice-window-load-gate.ts. Providers with nothing to load ignore it.
   *  `options.maxWaitMs` overrides how long the Ollama provider may wait on the voice-window load gate
   *  before the call fails with the retryable deferral; the default is EMBED_CLEARANCE_MAX_WAIT_MS for the
   *  batch lane (never the gate's 120 s) and 0 (no wait) for the others. */
  embed(texts: string[], options?: { lane?: VoiceWindowLoadLane; maxWaitMs?: number }): Promise<number[][]>;
}

export interface KnowledgeIngestionResult {
  receipt: KnowledgeSourceReceipt;
  tenantId: string;
  chunkCount: number;
  vectorTable: string;
  openAlephReceipt?: string;
}

let coreStores: LocalKnowledgeStores | null = null;
let coreBootstrapPromise: Promise<SovereignKnowledgeBootstrapStatus> | null = null;
let vaultWatcher: FSWatcher | null = null;

export interface SovereignKnowledgeBootstrapStatus {
  ready: boolean;
  sourceVault: string;
  lancePath: string;
  duckdbPath: string;
  topology: SovereignKnowledgeTopology;
  reason: string;
  engineKnowledgeRoot: string;
}

export const KNOWLEDGE_ENGINE_IDS = ['conductor','evidence','codegen','titan','fabrication','blender','godot','openaleph','sandbox','digital-twin'] as const;
export type KnowledgeEngineId = typeof KNOWLEDGE_ENGINE_IDS[number];
const engineStores = new Map<KnowledgeEngineId, LocalKnowledgeStores>();
let engineKnowledgeRoot = '';

function engineId(value: string): KnowledgeEngineId {
  if (!(KNOWLEDGE_ENGINE_IDS as readonly string[]).includes(value)) throw new Error('KNOWLEDGE_ENGINE_NOT_ALLOWED');
  return value as KnowledgeEngineId;
}

async function getOrCreateEngineStores(value: string): Promise<LocalKnowledgeStores> {
  const id = engineId(value);
  const existing = engineStores.get(id);
  if (existing) return existing;
  if (!engineKnowledgeRoot) await ensureSovereignKnowledgeCoreStores();
  const stores = await initializeLocalKnowledgeStores(join(engineKnowledgeRoot, id, 'derived'));
  engineStores.set(id, stores);
  return stores;
}

export async function initializeLocalKnowledgeStores(rootPath: string): Promise<LocalKnowledgeStores> {
  const root = resolve(rootPath);
  const lancePath = join(root, 'vectors.lance');
  const duckdbPath = join(root, 'analytics.duckdb');
  await mkdir(root, { recursive: true });
  const [lance, duckdb] = await Promise.all([lancedb.connect(lancePath), DuckDBInstance.create(duckdbPath)]);
  const connection = await duckdb.connect();
  await connection.run(`CREATE TABLE IF NOT EXISTS knowledge_receipts (
    tenant_id VARCHAR NOT NULL, source_id VARCHAR NOT NULL, source_sha256 VARCHAR NOT NULL,
    source_path VARCHAR NOT NULL, format VARCHAR NOT NULL, byte_count UBIGINT NOT NULL,
    ingested_at TIMESTAMP NOT NULL, PRIMARY KEY (tenant_id, source_id)
  )`);
  connection.closeSync();
  return { root, lancePath, duckdbPath, lance, duckdb };
}

export async function bootstrapSovereignKnowledgeBase(env: NodeJS.ProcessEnv = process.env): Promise<SovereignKnowledgeBootstrapStatus> {
  const dataRoot = resolve(env.SOLOMON_DATA_DIR ?? join(process.cwd(), 'data'));
  const sourceVault = resolve(env.SOLOMON_CORPUS_DIR ?? join(dataRoot, 'knowledge', 'sources'));
  const derivedRoot = join(dataRoot, 'knowledge', 'derived');
  engineKnowledgeRoot = resolve(env.SOLOMON_ENGINE_KNOWLEDGE_ROOT ?? join(dataRoot, 'knowledge', 'engines'));
  await mkdir(sourceVault, { recursive: true });
  await mkdir(engineKnowledgeRoot, { recursive: true });
  coreStores = await initializeLocalKnowledgeStores(derivedRoot);
  return {
    ready: true, sourceVault, lancePath: coreStores.lancePath, duckdbPath: coreStores.duckdbPath,
    topology: SOVEREIGN_KNOWLEDGE_TOPOLOGY, engineKnowledgeRoot,
    reason: 'Plain-file vault, LanceDB vector store, DuckDB analytics store, and lazy engine-owned knowledge shards initialized locally.',
  };
}

/** Open the heavy native stores only for a request that actually needs them. */
export async function ensureSovereignKnowledgeCoreStores(env: NodeJS.ProcessEnv = process.env): Promise<LocalKnowledgeStores> {
  if (coreStores) return coreStores;
  coreBootstrapPromise ??= bootstrapSovereignKnowledgeBase(env).finally(() => { coreBootstrapPromise = null; });
  await coreBootstrapPromise;
  if (!coreStores) throw new Error('SOVEREIGN_KNOWLEDGE_NOT_BOOTSTRAPPED');
  return coreStores;
}

const FOUNDATION_EXPERTISE: Record<KnowledgeEngineId, { title: string; keywords: string[]; content: string; source: string }> = {
  conductor: { title:'Conductor runtime expertise', keywords:['context','synthesis','governance','engine graph'], content:'Conductor maintains the shared problem state, combines bounded specialist contributions, selects output affordances, and hands proposed execution to governance. It must not confuse a candidate keyword with execution authority.', source:'solomon://runtime/runtime-engine-ensemble' },
  evidence: { title:'Evidence and truth expertise', keywords:['evidence','provenance','retrieval','truth envelope'], content:'Evidence separates observed facts, source-backed claims, assumptions, conflicts, unknowns, and freshness. Current claims require live acquisition; every visible result keeps source and proof identifiers attached.', source:'solomon://runtime/truth-envelope' },
  codegen: { title:'Universal CodeGen expertise', keywords:['code','automation','adapter','test','bundle'], content:'CodeGen supplies executable code, adapters, data transforms, build bundles, tests, and repair loops for every project domain. Generated work remains proposed or tested until runtime receipts verify it.', source:'solomon://runtime/codegen-core' },
  titan: { title:'Titan coordination expertise', keywords:['visual','render','experience','scene','map'], content:'Titan selects and coordinates the richest manipulatable visual experience justified by available data. It coordinates visual engines; it does not replace Blender, Godot, evidence, or CodeGen.', source:'solomon://runtime/titan-stack-coordinator' },
  fabrication: { title:'Fabrication expertise', keywords:['fabrication','cad','manufacturing','materials','toolpath'], content:'Fabrication contributes geometry, material, tolerance, manufacturability, process, safety, and physical-verification constraints. Physical output requires topology and artifact proof.', source:'solomon://runtime/fabrication-toolchain' },
  blender: { title:'Blender production expertise', keywords:['blender','mesh','geometry','material','animation'], content:'Blender contributes procedural geometry, meshes, materials, lighting, rigging, animation, compositing, and offline rendering. Its heavy process runs only when the synthesized output requires those capabilities.', source:'solomon://adapter/blender' },
  godot: { title:'Godot interaction expertise', keywords:['godot','interaction','simulation','physics','world'], content:'Godot contributes live scene graphs, input, navigation, selection, simulation, physics, and voice-manipulatable worlds. A verified runtime or browser spatial fallback must back interactive claims.', source:'solomon://adapter/godot' },
  openaleph: { title:'OpenAleph investigation expertise', keywords:['openaleph','entities','relationships','documents','investigation'], content:'OpenAleph contributes entity extraction, document organization, relationship graphs, cross-source investigation, and case analysis. Its findings remain evidence-linked and tenant isolated.', source:'solomon://adapter/openaleph' },
  sandbox: { title:'Sandbox security expertise', keywords:['sandbox','security','malware','attack','isolation'], content:'Sandbox contributes threat analysis, isolation requirements, network and filesystem boundaries, escape detection, and trusted-state admission rules for supplied or generated artifacts.', source:'solomon://runtime/sovereign-sandbox' },
  'digital-twin': { title:'Digital Twin expertise', keywords:['digital twin','state','time','scenario','projection'], content:'Digital Twin represents people, places, organizations, projects, assets, machines, time, causal relationships, alternatives, assumptions, and uncertainty. Evidence updates state; simulations never overwrite observed reality.', source:'solomon://runtime/general-digital-twin-kernel' },
};

/** Ensure every engine begins with a real, searchable specialist foundation. */
export async function bootstrapEngineExpertise(tenantId: string, embeddingProvider?: KnowledgeEmbeddingProvider): Promise<Array<{ engineId: KnowledgeEngineId; rows: number; seeded: boolean }>> {
  const results: Array<{ engineId: KnowledgeEngineId; rows: number; seeded: boolean }> = [];
  for (const id of KNOWLEDGE_ENGINE_IDS) {
    const stores = await getOrCreateEngineStores(id);
    const tableName = tenantVectorTable(tenantId);
    if ((await stores.lance.tableNames()).includes(tableName)) {
      const rows = await (await stores.lance.openTable(tableName)).countRows();
      if (rows > 0) { results.push({ engineId:id, rows, seeded:false }); continue; }
    }
    const expertise = FOUNDATION_EXPERTISE[id];
    const seeded = await persistEngineKnowledgeContext({
      tenantId, engineId:id, title:expertise.title, question:`What specialist knowledge does ${id} contribute to Solomon?`,
      compiledQuery:expertise.keywords.join(' '), keywords:expertise.keywords, answer:expertise.content,
      sources:[{ title:`Installed Solomon ${id} runtime`, url:expertise.source }], observedAt:new Date().toISOString(),
      embeddingProvider,
    });
    results.push({ engineId:id, rows:seeded.chunkCount, seeded:true });
  }
  return results;
}

export async function engineKnowledgeStatus(tenantId: string): Promise<Array<{ engineId: KnowledgeEngineId; vectorRows: number; sourceReceipts: number; ready: boolean }>> {
  const result = [] as Array<{ engineId: KnowledgeEngineId; vectorRows: number; sourceReceipts: number; ready: boolean }>;
  for (const id of KNOWLEDGE_ENGINE_IDS) {
    const stores = await getOrCreateEngineStores(id);
    const tableName = tenantVectorTable(tenantId);
    const vectorRows = (await stores.lance.tableNames()).includes(tableName) ? await (await stores.lance.openTable(tableName)).countRows() : 0;
    const connection = await stores.duckdb.connect();
    const reader = await connection.runAndReadAll(`SELECT count(*) AS count FROM knowledge_receipts WHERE tenant_id = ${duckString(tenantId)}`);
    const rows = reader.getRowObjects() as Array<{ count?: number | bigint }>;
    connection.closeSync();
    const sourceReceipts = Number(rows[0]?.count ?? 0);
    result.push({ engineId:id, vectorRows, sourceReceipts, ready:vectorRows > 0 && sourceReceipts > 0 });
  }
  return result;
}

/** Index curated packaged runbooks/upstream docs into their owning shards. */
export async function ingestEngineExpertiseCorpus(input: { tenantId:string; foundationRoot:string; embeddingProvider?:KnowledgeEmbeddingProvider }): Promise<Array<{ engineId:KnowledgeEngineId; sources:number; chunks:number }>> {
  const root = resolve(input.foundationRoot);
  const results: Array<{ engineId:KnowledgeEngineId; sources:number; chunks:number }> = [];
  let engineDirectories: Dirent<string>[];
  try { engineDirectories = await readdir(root, { withFileTypes:true }); }
  catch { return results; }
  for (const directory of engineDirectories) {
    if (!directory.isDirectory() || !(KNOWLEDGE_ENGINE_IDS as readonly string[]).includes(directory.name)) continue;
    const id = directory.name as KnowledgeEngineId;
    const entries = await readdir(join(root, directory.name), { withFileTypes:true });
    let chunks = 0; let sources = 0;
    for (const entry of entries) {
      if (!entry.isFile() || !['.md','.markdown','.org'].includes(extname(entry.name).toLowerCase())) continue;
      const ingested = await ingestKnowledgeSource({ tenantId:input.tenantId, filePath:join(root, directory.name, entry.name), engineId:id, embeddingProvider:input.embeddingProvider });
      sources += 1; chunks += ingested.chunkCount;
    }
    results.push({ engineId:id, sources, chunks });
  }
  return results;
}

export function getSovereignKnowledgeCoreStores(): LocalKnowledgeStores {
  if (!coreStores) throw new Error('SOVEREIGN_KNOWLEDGE_NOT_BOOTSTRAPPED');
  return coreStores;
}

function tenantVectorTable(tenantId: string): string {
  const normalized = tenantId.trim();
  if (!normalized) throw new Error('KNOWLEDGE_TENANT_REQUIRED');
  return `knowledge_${createHash('sha256').update(normalized).digest('hex').slice(0, 20)}`;
}

function duckString(value: string): string { return `'${value.replaceAll("'", "''")}'`; }

/**
 * The dimensionality a LanceDB vector table was persisted with, or null when it
 * cannot be determined. Used to detect a stored-vector/embedder MISMATCH: when the
 * shared embedder replaces a differently-sized one (e.g. nomic 768d -> model2vec),
 * an existing table's fixed-size vector column no longer matches new query/insert
 * vectors. Reading the Arrow schema's `vector` FixedSizeList size is exact and cheap.
 */
async function lanceTableVectorDim(table: Awaited<ReturnType<Awaited<ReturnType<typeof lancedb.connect>>['openTable']>>): Promise<number | null> {
  try {
    const schema = await table.schema();
    for (const field of schema.fields ?? []) {
      const type = field.type as { listSize?: number } | undefined;
      if (field.name === 'vector' && typeof type?.listSize === 'number') return type.listSize;
    }
  } catch { /* unknown schema shape — treat as indeterminate */ }
  return null;
}

export function chunkKnowledgeText(text: string, targetCharacters = 1600): string[] {
  const paragraphs = text.replace(/\r\n/g, '\n').split(/\n{2,}/).map((entry) => entry.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  for (const paragraph of paragraphs) {
    if (current && current.length + paragraph.length + 2 > targetCharacters) { chunks.push(current); current = ''; }
    if (paragraph.length <= targetCharacters) current = current ? `${current}\n\n${paragraph}` : paragraph;
    else {
      if (current) { chunks.push(current); current = ''; }
      for (let offset = 0; offset < paragraph.length; offset += targetCharacters) chunks.push(paragraph.slice(offset, offset + targetCharacters));
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * Bound on the /api/embed call itself. The voice-window clearance above bounds the WAIT for
 * permission to load; it says nothing about a hung endpoint — before this bound existed, an
 * Ollama that accepted the connection and never answered held its caller forever (the second
 * half of the 2026-10-28 turn hang: an unbounded fetch on the bookkeeping path). 15 s sits just
 * above the codebase's 12 s network fetch convention (FETCH_TIMEOUT_MS, capability-advisories.ts)
 * to leave room for a cold local model load on the 8 GB floor; a timeout fails the embed, and the
 * palace adapter's fail-soft catch records the memory DEFERRED rather than losing it.
 */
export const EMBED_FETCH_TIMEOUT_MS = Number(process.env.SOLOMON_EMBED_TIMEOUT_MS ?? 15_000);

/**
 * Bound on the batch-lane voice-window CLEARANCE WAIT inside one embed call — the second place the
 * 2026-10-28 stall lived. The clearance's own default is the gate's 120 s (DEFAULT_VOICE_WINDOW_WAIT_MS),
 * which is a bound for a genuine batch JOB that owns its own schedule. An embed is never that job: it is
 * one step inside someone else's work — a governed turn's palace fold, an ingest a request is awaiting —
 * and a caller up that chain may not be wrapped in the bookkeeping budget (the pre-5573a4e turn was not,
 * on the Mac's build; the fold's fan-out waited the full 120 s on the turn's critical path, twice in one
 * day). So the provider's batch wait defaults to the turn bookkeeping budget: past it the embed fails
 * with the retryable VoiceWindowLoadDeferredError, the palace adapter records the memory DEFERRED, and
 * the work is retried as bookkeeping — never as a held turn. A caller that truly owns a batch schedule
 * passes options.maxWaitMs explicitly and gets the long wait it asked for.
 */
export const EMBED_CLEARANCE_MAX_WAIT_MS = Number(process.env.SOLOMON_EMBED_CLEARANCE_WAIT_MS ?? TURN_BOOKKEEPING_BUDGET_MS);

export function createOllamaEmbeddingProvider(env: NodeJS.ProcessEnv = process.env): KnowledgeEmbeddingProvider {
  const baseUrl = String(env.SOLOMON_OLLAMA_URL ?? 'http://127.0.0.1:11434').replace(/\/$/, '');
  const model = String(env.SOLOMON_EMBEDDING_MODEL ?? 'nomic-embed-text');
  return {
    model,
    embed: async (texts, options = {}) => {
      if (!texts.length) return [];
      // Loading the embedding model would evict the voice model while the operator is talking on the 8 GB floor
      // (and is shed under memory pressure): an ingest waits for the pause, bounded by
      // EMBED_CLEARANCE_MAX_WAIT_MS — NOT the gate's 120 s default (see that constant: an embed is a
      // step inside someone else's work, never the batch job itself); a query outside a voice turn
      // does not wait. Either way a hold is a thrown, retryable VoiceWindowLoadDeferredError (voice-window-load-gate.ts).
      const lane = options.lane ?? 'background';
      const maxWaitMs = options.maxWaitMs ?? (lane === 'batch' ? EMBED_CLEARANCE_MAX_WAIT_MS : 0);
      await requireVoiceWindowLoadClearance(model, { lane, caller: 'knowledge-embedding', maxWaitMs });
      const response = await fetch(`${baseUrl}/api/embed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, input: texts }), signal: AbortSignal.timeout(EMBED_FETCH_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`LOCAL_EMBEDDING_HTTP_${response.status}`);
      const payload = await response.json() as { embeddings?: number[][] };
      if (!Array.isArray(payload.embeddings) || payload.embeddings.length !== texts.length) throw new Error('LOCAL_EMBEDDING_RESPONSE_INVALID');
      return payload.embeddings;
    },
  };
}

// ── SHARED text embedder (8GB consolidation) ─────────────────────────────────
// Knowledge dense retrieval used to run its OWN resident stack — nomic-embed-text
// served over HTTP by a local Ollama (createOllamaEmbeddingProvider above). That
// is a second neural text embedder sitting in RAM beside the model2vec static
// embedder that ROUTING and the grounded re-rank already use
// (server/src/intelligence/static-embedding.ts). This collapses the two TEXT
// stacks onto ONE: knowledge now embeds through the SAME frozen model2vec matrix,
// so a single [vocab x dim] Float32Array serves routing + knowledge instead of two
// independent embedders. The reclaimed RAM is what can later keep a coder model
// resident. FTS5 keyword recall (runtime/knowledge-index.ts) is untouched and
// remains the recall safety net whenever the dense lane changes or is unavailable.
//
// The model is loaded ONCE per process and shared — the whole point of the
// consolidation is that it is not re-materialised per call or per subsystem.
let sharedStaticModel: StaticModel | null | undefined; // undefined = not yet attempted
let lastStaticLoadAttempt = 0; // epoch ms of the last MISS — a null load is retried on an interval
const STATIC_RELOAD_MS = 60_000;

/** Resolve the one shared static (model2vec) embedder, or null when its weights are absent. */
export function resolveSharedStaticModel(env: NodeJS.ProcessEnv = process.env): StaticModel | null {
  const now = Date.now();
  if (sharedStaticModel === undefined || (sharedStaticModel === null && now - lastStaticLoadAttempt >= STATIC_RELOAD_MS)) {
    lastStaticLoadAttempt = now;
    sharedStaticModel = null;
    // Same default dir the routing/grounded re-rank use, so `npm run bootstrap:embeddings`
    // activates knowledge dense retrieval on the shared stack with no extra config.
    const dir = env.SOLOMON_STATIC_EMBEDDING_DIR?.trim() || join(getDataRoot(), 'models', 'static-embedding');
    try {
      const loaded = loadStaticModel(dir);
      if (loaded.ok && loaded.model) sharedStaticModel = loaded.model;
    } catch { sharedStaticModel = null; }
  }
  return sharedStaticModel ?? null;
}

/** Reset the cached shared embedder — tests only. */
export function __resetSharedStaticModel(): void { sharedStaticModel = undefined; lastStaticLoadAttempt = 0; }

/**
 * A KnowledgeEmbeddingProvider over the shared static embedder. `model` is injectable
 * so a hermetic test can drive the exact same code path with an in-memory model2vec
 * matrix (no network/weights download). Throws when no shared model is available and
 * none was injected — callers that must degrade gracefully use
 * defaultKnowledgeEmbeddingProvider, which falls back rather than throwing.
 */
export function createStaticEmbeddingProvider(options: { model?: StaticModel; env?: NodeJS.ProcessEnv } = {}): KnowledgeEmbeddingProvider {
  const model = options.model ?? resolveSharedStaticModel(options.env);
  if (!model) throw new Error('SHARED_STATIC_EMBEDDING_UNAVAILABLE');
  return {
    model: `static-embedding-${model.dim}d`,
    embed: async (texts) => texts.map((text) => Array.from(staticEmbed(text, model))),
  };
}

/**
 * The default knowledge dense embedder. Prefers the ONE shared static stack (the
 * consolidation target); falls back to the legacy nomic/Ollama provider ONLY when
 * the static weights are not present, so no capability is removed — the shared
 * embedder is simply the new default, and FTS5 keyword recall covers either way.
 */
export function defaultKnowledgeEmbeddingProvider(env: NodeJS.ProcessEnv = process.env): KnowledgeEmbeddingProvider {
  const shared = resolveSharedStaticModel(env);
  if (shared) return createStaticEmbeddingProvider({ model: shared });
  return createOllamaEmbeddingProvider(env);
}

export async function ingestKnowledgeSource(input: {
  tenantId: string;
  filePath: string;
  embeddingProvider?: KnowledgeEmbeddingProvider;
  openAlephIngest?: (receipt: KnowledgeSourceReceipt, text: string) => Promise<string>;
  engineId?: KnowledgeEngineId;
  /** A label put in front of every chunk (e.g. "[skill: blender-skills/hard-surface — …]"), so each retrieved
   *  chunk says what it came from. Part of the derived index only — the source file is never changed. */
  chunkHeader?: string;
}): Promise<KnowledgeIngestionResult> {
  const stores = input.engineId ? await getOrCreateEngineStores(input.engineId) : await ensureSovereignKnowledgeCoreStores();
  const receipt = await inspectKnowledgeSource(input.filePath);
  const text = await readFile(receipt.absolutePath, 'utf8');
  const header = String(input.chunkHeader ?? '').trim();
  const chunks = chunkKnowledgeText(text).map((chunk) => (header ? `${header}\n${chunk}` : chunk));
  if (!chunks.length) throw new Error('KNOWLEDGE_SOURCE_EMPTY');
  const provider = input.embeddingProvider ?? defaultKnowledgeEmbeddingProvider();
  const vectors = await provider.embed(chunks, { lane: 'batch' }); // an ingest is batch work
  if (!vectors.length || vectors.some((vector) => !Array.isArray(vector) || !vector.length || vector.some((value) => !Number.isFinite(value)))) throw new Error('KNOWLEDGE_EMBEDDING_INVALID');
  if (new Set(vectors.map((vector) => vector.length)).size !== 1) throw new Error('KNOWLEDGE_EMBEDDING_DIMENSION_CONFLICT');
  const newDim = vectors[0].length;
  const tableName = tenantVectorTable(input.tenantId);
  const records: KnowledgeChunkRecord[] = chunks.map((chunk, index) => ({
    tenant_id: input.tenantId, source_id: receipt.sourceId, source_sha256: receipt.sha256, source_path: receipt.absolutePath,
    chunk_id: `${receipt.sourceId}-${index}`, chunk_index: index, text: chunk, vector: vectors[index],
  }));
  const tableNames = await stores.lance.tableNames();
  const lanceRecords = records as unknown as Record<string, unknown>[];
  if (tableNames.includes(tableName)) {
    const table = await stores.lance.openTable(tableName);
    // STORED-VECTOR COMPAT: when the embedder's dimensionality differs from what this
    // tenant table was persisted with (an embedder swap, e.g. nomic 768d -> the shared
    // model2vec), a fresh insert would be a hard schema conflict. Re-embed cleanly by
    // recreating the table under the new dimensionality. Plain files are the source of
    // truth (SOVEREIGN_KNOWLEDGE_TOPOLOGY rule: derived stores are rebuildable), so a
    // subsequent syncKnowledgeVault re-embeds every source — no source content is lost,
    // and stored vectors are never silently queried against a mismatched vector.
    const existingDim = await lanceTableVectorDim(table);
    if (existingDim !== null && existingDim !== newDim) {
      await stores.lance.dropTable(tableName);
      await stores.lance.createTable(tableName, lanceRecords);
    } else {
      await table.delete(`source_id = '${receipt.sourceId.replaceAll("'", "''")}'`);
      await table.add(lanceRecords);
    }
  } else await stores.lance.createTable(tableName, lanceRecords);
  const connection = await stores.duckdb.connect();
  await connection.run(`INSERT OR REPLACE INTO knowledge_receipts VALUES (${duckString(input.tenantId)},${duckString(receipt.sourceId)},${duckString(receipt.sha256)},${duckString(receipt.absolutePath)},${duckString(receipt.format)},${receipt.bytes},TIMESTAMP ${duckString(receipt.ingestedAt)})`);
  connection.closeSync();
  const openAlephReceipt = input.openAlephIngest ? await input.openAlephIngest(receipt, text) : undefined;
  return { receipt, tenantId: input.tenantId, chunkCount: records.length, vectorTable: tableName, openAlephReceipt };
}

export async function searchKnowledge(input: { tenantId: string; query: string; limit?: number; embeddingProvider?: KnowledgeEmbeddingProvider; engineId?: KnowledgeEngineId }): Promise<Array<Omit<KnowledgeChunkRecord, 'vector'> & { distance?: number }>> {
  const stores = input.engineId ? await getOrCreateEngineStores(input.engineId) : await ensureSovereignKnowledgeCoreStores();
  const query = input.query.trim();
  if (!query) throw new Error('KNOWLEDGE_QUERY_REQUIRED');
  const tableName = tenantVectorTable(input.tenantId);
  if (!(await stores.lance.tableNames()).includes(tableName)) return [];
  const [vector] = await (input.embeddingProvider ?? defaultKnowledgeEmbeddingProvider()).embed([query]);
  if (!vector?.length) throw new Error('KNOWLEDGE_QUERY_EMBEDDING_INVALID');
  const table = await stores.lance.openTable(tableName);
  // STORED-VECTOR COMPAT (read side): if this tenant's persisted vectors were embedded
  // at a different dimensionality than the current (shared) embedder produces, the dense
  // search cannot run against them. Fail SAFE to no dense hits rather than throwing — FTS5
  // keyword recall (runtime/knowledge-index.ts) still answers, and the next ingest re-embeds
  // the table under the shared dimensionality (see ingestKnowledgeSource).
  const storedDim = await lanceTableVectorDim(table);
  if (storedDim !== null && storedDim !== vector.length) return [];
  const rows = await table.search(vector).limit(Math.max(1, Math.min(input.limit ?? 8, 50))).toArray();
  return rows.map((row) => ({ tenant_id: String(row.tenant_id), source_id: String(row.source_id), source_sha256: String(row.source_sha256), source_path: String(row.source_path), chunk_id: String(row.chunk_id), chunk_index: Number(row.chunk_index), text: String(row.text), distance: typeof row._distance === 'number' ? row._distance : undefined }));
}

/** Durable source-of-truth record for context acquired by one engine/task. */
export async function persistEngineKnowledgeContext(input: {
  tenantId: string; engineId: KnowledgeEngineId; title: string; question: string;
  compiledQuery: string; keywords: string[]; answer: string;
  sources: Array<{ url: string; title: string }>; observedAt?: string;
  embeddingProvider?: KnowledgeEmbeddingProvider;
}): Promise<KnowledgeIngestionResult> {
  await ensureSovereignKnowledgeCoreStores();
  if (!engineKnowledgeRoot) throw new Error('SOVEREIGN_KNOWLEDGE_NOT_BOOTSTRAPPED');
  const id = engineId(input.engineId);
  const digest = createHash('sha256').update(JSON.stringify({ tenantId: input.tenantId, engineId: id, question: input.question, sources: input.sources })).digest('hex').slice(0, 24);
  const sourceDir = join(engineKnowledgeRoot, id, 'sources', createHash('sha256').update(input.tenantId).digest('hex').slice(0, 16));
  await mkdir(sourceDir, { recursive: true });
  const path = join(sourceDir, `${digest}.md`);
  const temp = `${path}.tmp`;
  const body = [
    `# ${input.title.replace(/\n/g, ' ').slice(0, 180)}`,
    '', `- Engine: ${id}`, `- Observed: ${input.observedAt ?? new Date().toISOString()}`,
    `- Keywords: ${unique(input.keywords).join(', ')}`, `- Compiled query: ${input.compiledQuery.replace(/\n/g, ' ')}`,
    '', '## Operator question', input.question.slice(0, 2000), '', '## Retained context', input.answer.slice(0, 8000),
    '', '## Sources', ...input.sources.slice(0, 30).map((source) => `- [${source.title.replace(/[\]\n]/g, ' ').slice(0, 220)}](${source.url})`), '',
  ].join('\n');
  await writeFile(temp, body, 'utf8');
  await rename(temp, path);
  return ingestKnowledgeSource({ tenantId: input.tenantId, filePath: path, engineId: id, embeddingProvider: input.embeddingProvider });
}

export async function deleteKnowledgeSource(tenantId: string, sourceId: string): Promise<void> {
  const stores = await ensureSovereignKnowledgeCoreStores();
  const tableName = tenantVectorTable(tenantId);
  if ((await stores.lance.tableNames()).includes(tableName)) await (await stores.lance.openTable(tableName)).delete(`source_id = '${sourceId.replaceAll("'", "''")}'`);
  const connection = await stores.duckdb.connect();
  await connection.run(`DELETE FROM knowledge_receipts WHERE tenant_id = ${duckString(tenantId)} AND source_id = ${duckString(sourceId)}`);
  connection.closeSync();
}

/** Remove one source from one ENGINE shard (vectors + receipt) — deleteKnowledgeSource is the core store only. */
export async function deleteEngineKnowledgeSource(tenantId: string, engine: KnowledgeEngineId, sourceId: string): Promise<void> {
  const stores = await getOrCreateEngineStores(engine);
  const tableName = tenantVectorTable(tenantId);
  if ((await stores.lance.tableNames()).includes(tableName)) await (await stores.lance.openTable(tableName)).delete(`source_id = '${sourceId.replaceAll("'", "''")}'`);
  const connection = await stores.duckdb.connect();
  await connection.run(`DELETE FROM knowledge_receipts WHERE tenant_id = ${duckString(tenantId)} AND source_id = ${duckString(sourceId)}`);
  connection.closeSync();
}

export async function syncKnowledgeVault(input: { tenantId: string; sourceVault: string; embeddingProvider?: KnowledgeEmbeddingProvider; openAlephIngest?: (receipt: KnowledgeSourceReceipt, text: string) => Promise<string> }): Promise<KnowledgeIngestionResult[]> {
  const entries = await readdir(resolve(input.sourceVault), { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && ['.md','.markdown','.org'].includes(extname(entry.name).toLowerCase())).map((entry) => join(resolve(input.sourceVault), entry.name)).sort();
  const results: KnowledgeIngestionResult[] = [];
  for (const filePath of files) results.push(await ingestKnowledgeSource({ tenantId: input.tenantId, filePath, embeddingProvider: input.embeddingProvider, openAlephIngest: input.openAlephIngest }));
  return results;
}

export function startSovereignKnowledgeWatcher(input: { tenantId: string; sourceVault: string; onSync?: (result: KnowledgeIngestionResult[] | null, error?: Error) => void; debounceMs?: number }): () => void {
  vaultWatcher?.close();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let syncing = false;
  let queued = false;
  const run = async () => {
    if (syncing) { queued = true; return; }
    syncing = true;
    try { input.onSync?.(await syncKnowledgeVault({ tenantId: input.tenantId, sourceVault: input.sourceVault })); }
    catch (error) { input.onSync?.(null, error instanceof Error ? error : new Error(String(error))); }
    finally { syncing = false; if (queued) { queued = false; void run(); } }
  };
  vaultWatcher = watch(resolve(input.sourceVault), { persistent: false }, (_event, filename) => {
    if (filename && !['.md','.markdown','.org'].includes(extname(String(filename)).toLowerCase())) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(), Math.max(100, input.debounceMs ?? 750));
  });
  return () => { if (timer) clearTimeout(timer); vaultWatcher?.close(); vaultWatcher = null; };
}

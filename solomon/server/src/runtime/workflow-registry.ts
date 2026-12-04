// THE WORKFLOW ALBUM — one registry of every workflow Solomon is running.
//
// Before this, "what is Solomon doing right now" lived in half a dozen separate
// stores (showcase jobs, productions, mission sessions, the comms loop, ...), each
// with its own shape and none of them listable together. This registry is the one
// place a workflow is named, given a spoken handle, and given a status — and at
// LIST time it folds in the existing stores through read-only adapters
// (workflow-adapters.ts), so work started elsewhere still shows up without those
// modules changing.
//
// Cheap on purpose (8 GB host): records live in memory, write-through to one tiny
// SQLite table so a restart does not forget them, and nothing here runs on a timer.

import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getSqliteDir } from '../utils/runtime-paths.js';

export type WorkflowKind =
  | 'website-build' | 'crm-build' | 'deal' | 'wholesale' | 'contract-sale' | 'crm-sale'
  | 'comms' | 'self-improvement' | 'research' | 'codegen' | 'media' | 'mining-monitor' | 'other';

export type WorkflowStatus = 'queued' | 'running' | 'waiting-on-you' | 'blocked' | 'done' | 'failed';

export type WorkflowSourceSystem =
  | 'showcase' | 'mission' | 'build-loop' | 'production' | 'codegen' | 'comms' | 'maintenance' | 'delegation' | 'manual';

export interface WorkflowRecord {
  id: string;
  tenantId: string;
  kind: WorkflowKind;
  title: string;
  /** Short colloquial name the operator would SAY ("taco loco site"). */
  spokenHandle: string;
  status: WorkflowStatus;
  /** 0..1 */
  progress: number;
  startedAt: string;
  updatedAt: string;
  conversationId?: string;
  sourceRef: { system: WorkflowSourceSystem; id: string };
}

export interface UpsertWorkflowInput {
  id?: string;
  tenantId: string;
  kind?: WorkflowKind;
  title: string;
  spokenHandle?: string;
  status?: WorkflowStatus;
  progress?: number;
  startedAt?: string;
  conversationId?: string;
  sourceRef?: { system: WorkflowSourceSystem; id: string };
}

export const WORKFLOW_KINDS: readonly WorkflowKind[] = [
  'website-build', 'crm-build', 'deal', 'wholesale', 'contract-sale', 'crm-sale',
  'comms', 'self-improvement', 'research', 'codegen', 'media', 'mining-monitor', 'other',
];
export const WORKFLOW_STATUSES: readonly WorkflowStatus[] = ['queued', 'running', 'waiting-on-you', 'blocked', 'done', 'failed'];

const MAX_WORKFLOWS_PER_TENANT = 400;

// ---------------------------------------------------------------------------
// Privacy: the album shows BUSINESS-LEVEL labels. Anything shaped like a personal
// identifier (email, SSN, phone, long account-like number) is masked before it
// ever becomes a node label, so a lead/contact workflow never aggregates PII.
// ---------------------------------------------------------------------------
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;
const LONG_NUMBER = /\b\d{6,}\b/g;

export function sanitizeAlbumLabel(value: unknown, max = 80): string {
  const text = String(value ?? '')
    .replace(EMAIL, '[email]')
    .replace(SSN, '[id]')
    .replace(PHONE, '[number]')
    .replace(LONG_NUMBER, '[number]')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const HANDLE_STOP = new Set(['a', 'an', 'the', 'for', 'of', 'to', 'my', 'our', 'and', 'build', 'building', 'new', 'make', 'making', 'create', 'creating', 'please']);

/** "Build the Taco Loco website" → "taco loco site". Deterministic. */
export function deriveSpokenHandle(title: string): string {
  const words = sanitizeAlbumLabel(title, 120).toLowerCase()
    .replace(/\[(email|id|number)\]/g, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !HANDLE_STOP.has(w))
    .map((w) => (w === 'website' || w === 'webpage' ? 'site' : w));
  return words.slice(0, 4).join(' ') || 'workflow';
}

const KIND_RULES: Array<[RegExp, WorkflowKind]> = [
  [/\bcrm\b.*\b(sell|sale|sold|pitch)|\b(sell|selling|pitch)\b.*\bcrm\b/i, 'crm-sale'],
  [/\bcrm\b/i, 'crm-build'],
  [/\b(web ?site|site|landing page|web page)\b/i, 'website-build'],
  [/\bwholesal/i, 'wholesale'],
  [/\b(flip|flipping|arv|deal|acquisition)\b/i, 'deal'],
  [/\bcontract/i, 'contract-sale'],
  [/\b(mining|miner|hashrate|crypto)\b/i, 'mining-monitor'],
  [/\b(email|inbox|reply|comms|message|sms)\b/i, 'comms'],
  [/\b(improve|self[- ]?improv|maintenance|retrain|reindex)\b/i, 'self-improvement'],
  [/\b(video|image|poster|logo|render|commercial|showcase|reel|3d|media)\b/i, 'media'],
  [/\b(code|codegen|app|component|script|function)\b/i, 'codegen'],
  [/\b(research|look up|find out|latest|news)\b/i, 'research'],
];

export function inferWorkflowKind(text: string): WorkflowKind {
  for (const [re, kind] of KIND_RULES) if (re.test(text)) return kind;
  return 'other';
}

function clamp01(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

// ---------------------------------------------------------------------------
// Change notification — the SSE route and the evidence graph share one emitter.
// ---------------------------------------------------------------------------
type AlbumListener = (tenantId: string) => void;
const listeners = new Set<AlbumListener>();
export function onWorkflowAlbumChange(listener: AlbumListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function emitWorkflowAlbumChange(tenantId: string): void {
  for (const listener of listeners) {
    try { listener(tenantId); } catch { /* a broken subscriber never breaks a write */ }
  }
}

/** Monotonic ISO clock so two writes in the same millisecond still order for ?since=. */
let lastStamp = 0;
export function albumNow(): string {
  const now = Math.max(Date.now(), lastStamp + 1);
  lastStamp = now;
  return new Date(now).toISOString();
}

// ---------------------------------------------------------------------------
// Persistence: one table, write-through, opened lazily on first use.
// SOLOMON_WORKFLOW_ALBUM_DB=off keeps it memory-only; =:memory: or a path overrides.
// ---------------------------------------------------------------------------
let handle: DatabaseSync | null | undefined;
function db(): DatabaseSync | null {
  if (handle !== undefined) return handle;
  const configured = String(process.env.SOLOMON_WORKFLOW_ALBUM_DB ?? '').trim();
  if (configured === 'off') { handle = null; return handle; }
  try {
    let file = configured;
    if (!file) {
      const dir = join(getSqliteDir(), 'nodes');
      mkdirSync(dir, { recursive: true });
      file = join(dir, 'workflow-album.db');
    }
    const connection = new DatabaseSync(file);
    if (file !== ':memory:') { try { chmodSync(file, 0o600); } catch { /* best effort */ } }
    connection.exec('PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL;');
    connection.exec(`CREATE TABLE IF NOT EXISTS workflows (
      tenant TEXT NOT NULL, id TEXT NOT NULL, updated_at TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY (tenant, id)
    );`);
    handle = connection;
  } catch {
    handle = null; // persistence is a nicety; the registry still works in memory
  }
  return handle;
}

const byTenant = new Map<string, Map<string, WorkflowRecord>>();

function tenantMap(tenantId: string): Map<string, WorkflowRecord> {
  let map = byTenant.get(tenantId);
  if (map) return map;
  map = new Map();
  byTenant.set(tenantId, map);
  const connection = db();
  if (connection) {
    try {
      const rows = connection.prepare('SELECT value FROM workflows WHERE tenant=? ORDER BY updated_at DESC LIMIT ?')
        .all(tenantId, MAX_WORKFLOWS_PER_TENANT) as Array<{ value: string }>;
      for (const row of rows) {
        const record = JSON.parse(row.value) as WorkflowRecord;
        if (record.tenantId === tenantId) map.set(record.id, record);
      }
    } catch { /* unreadable rows: start empty rather than fail the album */ }
  }
  return map;
}

function persist(record: WorkflowRecord): void {
  const connection = db();
  if (!connection) return;
  try {
    connection.prepare('INSERT INTO workflows (tenant,id,updated_at,value) VALUES (?,?,?,?) ON CONFLICT(tenant,id) DO UPDATE SET updated_at=excluded.updated_at, value=excluded.value')
      .run(record.tenantId, record.id, record.updatedAt, JSON.stringify(record));
  } catch { /* the memory copy is authoritative for this process */ }
}

function forget(tenantId: string, id: string): void {
  const connection = db();
  if (!connection) return;
  try { connection.prepare('DELETE FROM workflows WHERE tenant=? AND id=?').run(tenantId, id); } catch { /* ignore */ }
}

function evictIfNeeded(tenantId: string, map: Map<string, WorkflowRecord>): void {
  if (map.size <= MAX_WORKFLOWS_PER_TENANT) return;
  // Finished work goes first, oldest first; live work is evicted only if the album is ALL live.
  const finished = (s: WorkflowStatus) => (s === 'done' || s === 'failed' ? 0 : 1);
  const ordered = [...map.values()].sort((a, b) => finished(a.status) - finished(b.status) || a.updatedAt.localeCompare(b.updatedAt));
  for (const record of ordered.slice(0, map.size - MAX_WORKFLOWS_PER_TENANT)) {
    map.delete(record.id);
    forget(tenantId, record.id);
  }
}

function requireTenant(tenantId: unknown): string {
  const tenant = String(tenantId ?? '').trim();
  if (!tenant) throw new Error('WORKFLOW_TENANT_REQUIRED');
  return tenant;
}

export function upsertWorkflow(input: UpsertWorkflowInput): WorkflowRecord {
  const tenantId = requireTenant(input.tenantId);
  const map = tenantMap(tenantId);
  const id = String(input.id ?? '').trim() || `wf_${randomUUID()}`;
  const prior = map.get(id);
  const title = sanitizeAlbumLabel(input.title || prior?.title || 'Untitled workflow');
  const now = albumNow();
  const record: WorkflowRecord = {
    id,
    tenantId,
    kind: input.kind && WORKFLOW_KINDS.includes(input.kind) ? input.kind : prior?.kind ?? inferWorkflowKind(title),
    title,
    spokenHandle: sanitizeAlbumLabel(input.spokenHandle || prior?.spokenHandle || deriveSpokenHandle(title), 40).toLowerCase(),
    status: input.status && WORKFLOW_STATUSES.includes(input.status) ? input.status : prior?.status ?? 'queued',
    progress: input.progress === undefined ? prior?.progress ?? 0 : clamp01(input.progress),
    startedAt: prior?.startedAt ?? input.startedAt ?? now,
    updatedAt: now,
    conversationId: input.conversationId ?? prior?.conversationId,
    sourceRef: input.sourceRef ?? prior?.sourceRef ?? { system: 'manual', id },
  };
  map.set(id, record);
  persist(record);
  evictIfNeeded(tenantId, map);
  emitWorkflowAlbumChange(tenantId);
  return record;
}

export function updateWorkflowStatus(tenantId: string, id: string, status: WorkflowStatus, progress?: number): WorkflowRecord | null {
  const tenant = requireTenant(tenantId);
  const map = tenantMap(tenant);
  const record = map.get(id);
  if (!record || !WORKFLOW_STATUSES.includes(status)) return null;
  const next: WorkflowRecord = {
    ...record,
    status,
    progress: progress === undefined ? (status === 'done' ? 1 : record.progress) : clamp01(progress),
    updatedAt: albumNow(),
  };
  map.set(id, next);
  persist(next);
  emitWorkflowAlbumChange(tenant);
  return next;
}

// ---------------------------------------------------------------------------
// Adapters: read EXISTING stores into WorkflowRecords at list time.
// ---------------------------------------------------------------------------
export type WorkflowAdapter = (tenantId: string) => WorkflowRecord[];
export interface AdapterReport { system: string; ok: boolean; count: number; error?: string }

const adapters = new Map<string, WorkflowAdapter>();
export function registerWorkflowAdapter(name: string, adapter: WorkflowAdapter): () => void {
  adapters.set(name, adapter);
  for (const tenantId of byTenant.keys()) emitWorkflowAlbumChange(tenantId);
  return () => {
    if (adapters.get(name) !== adapter) return;
    adapters.delete(name);
    for (const tenantId of byTenant.keys()) emitWorkflowAlbumChange(tenantId);
  };
}

export function listWorkflowsWithReport(tenantId: string): { workflows: WorkflowRecord[]; sources: AdapterReport[] } {
  const tenant = requireTenant(tenantId);
  const merged = new Map<string, WorkflowRecord>();
  const sources: AdapterReport[] = [];
  for (const [name, adapter] of adapters) {
    try {
      // Tenant filter re-applied here: an adapter bug can never leak another tenant's work.
      const found = adapter(tenant).filter((record) => record.tenantId === tenant);
      for (const record of found) merged.set(record.id, record);
      sources.push({ system: name, ok: true, count: found.length });
    } catch (error) {
      sources.push({ system: name, ok: false, count: 0, error: error instanceof Error ? error.message.slice(0, 160) : 'adapter failed' });
    }
  }
  // Explicit registry records win over adapter-derived ones with the same id.
  for (const record of tenantMap(tenant).values()) merged.set(record.id, record);
  const workflows = [...merged.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
  return { workflows, sources };
}

export function listWorkflows(tenantId: string): WorkflowRecord[] {
  return listWorkflowsWithReport(tenantId).workflows;
}

export function getWorkflow(tenantId: string, id: string): WorkflowRecord | null {
  const tenant = requireTenant(tenantId);
  return tenantMap(tenant).get(id) ?? listWorkflows(tenant).find((record) => record.id === id) ?? null;
}

/** Test-only: forget the in-memory copy (the SQLite rows stay) to prove reload. */
export function __dropWorkflowMemoryForTests(): void { byTenant.clear(); }

export function __resetWorkflowRegistryForTests(): void {
  byTenant.clear();
  adapters.clear();
  const connection = db();
  if (connection) { try { connection.exec('DELETE FROM workflows'); } catch { /* ignore */ } }
}

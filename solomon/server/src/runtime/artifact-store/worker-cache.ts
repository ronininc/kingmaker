// Bounded worker cache for model weights and artifacts.
//
// An 8GB Mac worker with limited disk keeps ONLY active weights plus a byte-budgeted LRU cache.
//   * Budget: sum of cached bytes never exceeds budgetBytes. An admission that cannot fit after evicting
//     every evictable entry is refused (CACHE_BUDGET_EXCEEDED) — the cache never overshoots.
//   * Eviction: least-recently-used first, and NEVER a pinned entry or one with an active lease
//     (weights a running job has open).
//   * Miss: reacquire through an injected governed acquisition hook, then verify the sha256 of what
//     arrived against the expected content hash before it is admitted. A mismatch is discarded.
//   * Pins are OPERATOR-EXPLICIT only (pin()/unpin()); nothing pins on acquisition. Weights a job is using
//     are held with a LEASE (lease()/release()), which is process-lifetime by design (a restart has no
//     running job) and never persisted — so once no job holds them, acquired weights are ordinary LRU
//     entries and a full cache evicts the oldest instead of jamming.
//   * Durable pins + LRU order: operator pins and the recency clock are persisted to <dir>/.cache-index.json
//     (atomic, 0600) on every pin/unpin/hit/admit/evict, so a worker restart keeps operator-pinned weights
//     pinned and evicts in the same order it would have before the restart. Without an index file (a cache
//     written by an older build) the order falls back to file mtimes. A version-1 index (written by the
//     build that pinned every acquisition) keeps its LRU order but NOT its pins: those were acquisition-time
//     pins, not operator pins, and honouring them would keep a restarted worker jammed.
//
// Tie-in with the existing governed model-acquisition step: distributed-worker-runtime's
// executeDistributedJob() takes an `acquireModel(node, model)` dependency (its ACQUIRING_MODEL state).
// asDistributedAcquireModel() adapts this cache to that exact signature so a coordinator can route the
// acquisition through cache.lease() (budget + verify + a job lease) instead of an unbounded pull.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { assertHash, assertTenant, atomicWriteFile, fail, sha256File, sha256Hex, tempPathBeside } from './core.js';
import type { LocalArtifactStore } from './local-store.js';

export interface CacheRef {
  tenantId: string;
  /** sha256 of the plaintext bytes the worker needs. */
  contentHash: string;
  name?: string;
  /** Optional expected size, used to refuse before downloading something that cannot fit. */
  sizeBytes?: number;
}

export interface AcquisitionRequest extends CacheRef {
  reason: 'cache-miss' | 'verify-failed';
  /** A path on the cache filesystem the hook may write to (rename-able into the cache). */
  stagingPath: string;
}

export type AcquisitionResult = { filePath: string } | { bytes: Buffer };
export type GovernedAcquisitionHook = (request: AcquisitionRequest) => Promise<AcquisitionResult>;

export type CacheEvent =
  | { type: 'hit'; key: string }
  | { type: 'miss'; key: string }
  | { type: 'admitted'; key: string; sizeBytes: number }
  | { type: 'evicted'; key: string; sizeBytes: number }
  | { type: 'rejected'; key: string; reason: string };

interface Entry {
  key: string;
  tenantId: string;
  hash: string;
  path: string;
  sizeBytes: number;
  lastUsed: number;
}

export interface WorkerCacheOptions {
  dir: string;
  budgetBytes: number;
  acquire: GovernedAcquisitionHook;
  /** Re-hash on every hit (default true). Size is always checked. */
  verifyOnHit?: boolean;
  onEvent?: (event: CacheEvent) => void;
}

const CACHE_INDEX_FILE = '.cache-index.json';
/** v2: pins are operator-explicit. v1 (the build that pinned every acquisition) is read for LRU order only. */
const CACHE_INDEX_VERSION = 2;
const CACHE_KEY = /^[a-z0-9][a-z0-9_-]{0,62}\/[a-f0-9]{64}$/;

export class BoundedWorkerCache {
  private readonly entries = new Map<string, Entry>();
  private readonly pins = new Set<string>();
  private readonly leases = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<string>>();
  private clock = 0;

  constructor(private readonly options: WorkerCacheOptions) {
    if (!Number.isFinite(options.budgetBytes) || options.budgetBytes <= 0) fail('CACHE_CONFIG', 'budgetBytes must be positive');
    mkdirSync(options.dir, { recursive: true });
    this.rescan();
  }

  static key(ref: Pick<CacheRef, 'tenantId' | 'contentHash'>): string {
    return `${assertTenant(ref.tenantId)}/${assertHash(ref.contentHash)}`;
  }

  private indexPath(): string { return join(this.options.dir, CACHE_INDEX_FILE); }

  /** Rebuild the index from disk (worker restart). Stray temp files are removed. Pins and the LRU clock
   *  come back from the persisted index; without one, recency falls back to file mtimes. */
  private rescan(): void {
    const found: Array<Omit<Entry, 'lastUsed'> & { mtimeMs: number }> = [];
    for (const name of readdirSync(this.options.dir)) {
      const tdir = join(this.options.dir, name);
      if (name.startsWith('.tmp-')) { rmSync(tdir, { force: true, recursive: true }); continue; }
      if (!statSync(tdir).isDirectory()) continue;
      for (const file of readdirSync(tdir)) {
        const path = join(tdir, file);
        if (file.startsWith('.tmp-')) { rmSync(path, { force: true }); continue; }
        if (!/^[a-f0-9]{64}$/.test(file)) continue;
        const st = statSync(path);
        found.push({ key: `${name}/${file}`, tenantId: name, hash: file, path, sizeBytes: st.size, mtimeMs: st.mtimeMs });
      }
    }
    const index = this.readIndex();
    if (index) {
      for (const key of index.pins) this.pins.add(key);
      for (const f of found) this.entries.set(f.key, { key: f.key, tenantId: f.tenantId, hash: f.hash, path: f.path, sizeBytes: f.sizeBytes, lastUsed: index.lastUsed[f.key] ?? 0 });
      this.clock = Math.max(index.clock, 0, ...[...this.entries.values()].map((e) => e.lastUsed));
    } else {
      // No persisted order yet: rank by mtime (1..n) so the clock stays a small monotonic counter.
      found.sort((a, b) => a.mtimeMs - b.mtimeMs).forEach((f, i) => {
        this.entries.set(f.key, { key: f.key, tenantId: f.tenantId, hash: f.hash, path: f.path, sizeBytes: f.sizeBytes, lastUsed: i + 1 });
      });
      this.clock = found.length;
    }
  }

  private readIndex(): { clock: number; pins: string[]; lastUsed: Record<string, number> } | null {
    const path = this.indexPath();
    if (!existsSync(path)) return null;
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown; clock?: unknown; pins?: unknown; lastUsed?: unknown };
      if ((raw.version !== 1 && raw.version !== CACHE_INDEX_VERSION) || !Array.isArray(raw.pins) || !raw.lastUsed || typeof raw.lastUsed !== 'object') return null;
      // v1 pins were acquisition-time pins (every acquired model), never operator pins: drop them.
      const pins = raw.version === CACHE_INDEX_VERSION ? raw.pins.filter((k): k is string => typeof k === 'string' && CACHE_KEY.test(k)) : [];
      const lastUsed: Record<string, number> = {};
      for (const [k, v] of Object.entries(raw.lastUsed as Record<string, unknown>)) if (CACHE_KEY.test(k) && typeof v === 'number' && Number.isFinite(v)) lastUsed[k] = v;
      return { clock: typeof raw.clock === 'number' && Number.isFinite(raw.clock) ? raw.clock : 0, pins, lastUsed };
    } catch {
      return null; // a torn/corrupt index degrades to mtime order, never to a crash
    }
  }

  /** Persist pins + recency (atomic, 0600). Best-effort: a failed write never fails the cache operation. */
  private persist(): void {
    try {
      const lastUsed: Record<string, number> = {};
      for (const e of this.entries.values()) lastUsed[e.key] = e.lastUsed;
      atomicWriteFile(this.indexPath(), JSON.stringify({ version: CACHE_INDEX_VERSION, clock: this.clock, pins: [...this.pins].sort(), lastUsed }), 0o600);
    } catch {
      /* the in-memory state stays authoritative for this process */
    }
  }

  private emit(event: CacheEvent): void {
    this.options.onEvent?.(event);
  }

  usedBytes(): number {
    let total = 0;
    for (const entry of this.entries.values()) total += entry.sizeBytes;
    return total;
  }

  /** Operator-explicit pin (persisted): the entry is never evicted until unpin(). Acquisition never pins —
   *  a job holds its weights with lease() instead. */
  pin(ref: CacheRef): void { this.pins.add(BoundedWorkerCache.key(ref)); this.persist(); }
  unpin(ref: CacheRef): void { this.pins.delete(BoundedWorkerCache.key(ref)); this.persist(); }
  /** Keys from least- to most-recently used (the eviction order, ignoring pins/leases). */
  lruOrder(): string[] { return [...this.entries.values()].sort((a, b) => a.lastUsed - b.lastUsed).map((e) => e.key); }
  isPinned(ref: CacheRef): boolean { return this.pins.has(BoundedWorkerCache.key(ref)); }
  has(ref: CacheRef): boolean { return this.entries.has(BoundedWorkerCache.key(ref)); }

  stats() {
    return {
      budgetBytes: this.options.budgetBytes,
      usedBytes: this.usedBytes(),
      entries: [...this.entries.values()].map((e) => ({ key: e.key, sizeBytes: e.sizeBytes, pinned: this.pins.has(e.key), activeLeases: this.leases.get(e.key) ?? 0 })),
    };
  }

  /** Ensure + hold an active lease; the entry cannot be evicted until release() is called. */
  async lease(ref: CacheRef): Promise<{ path: string; release: () => void }> {
    const key = BoundedWorkerCache.key(ref);
    this.leases.set(key, (this.leases.get(key) ?? 0) + 1);
    try {
      const path = await this.ensure(ref);
      let released = false;
      return {
        path,
        release: () => {
          if (released) return;
          released = true;
          const n = (this.leases.get(key) ?? 1) - 1;
          if (n <= 0) this.leases.delete(key); else this.leases.set(key, n);
        },
      };
    } catch (error) {
      const n = (this.leases.get(key) ?? 1) - 1;
      if (n <= 0) this.leases.delete(key); else this.leases.set(key, n);
      throw error;
    }
  }

  /** Return a verified local path for ref, reacquiring through the governed hook on a miss. */
  ensure(ref: CacheRef): Promise<string> {
    const key = BoundedWorkerCache.key(ref);
    const running = this.inflight.get(key);
    if (running) return running;
    const task = this.ensureInner(ref, key).finally(() => this.inflight.delete(key));
    this.inflight.set(key, task);
    return task;
  }

  private async ensureInner(ref: CacheRef, key: string): Promise<string> {
    const existing = this.entries.get(key);
    let reason: AcquisitionRequest['reason'] = 'cache-miss';
    if (existing) {
      const intact = existsSync(existing.path)
        && statSync(existing.path).size === existing.sizeBytes
        && (this.options.verifyOnHit === false || (await sha256File(existing.path)).hash === ref.contentHash);
      if (intact) {
        existing.lastUsed = ++this.clock;
        this.persist();
        this.emit({ type: 'hit', key });
        return existing.path;
      }
      this.entries.delete(key);
      rmSync(existing.path, { force: true });
      this.persist();
      this.emit({ type: 'rejected', key, reason: 'cached copy failed verification' });
      reason = 'verify-failed';
    }
    this.emit({ type: 'miss', key });
    if (ref.sizeBytes !== undefined) this.makeRoom(key, ref.sizeBytes, true);

    const finalPath = join(this.options.dir, ref.tenantId, ref.contentHash);
    mkdirSync(join(finalPath, '..'), { recursive: true });
    const stagingPath = tempPathBeside(finalPath);
    try {
      const result = await this.options.acquire({ ...ref, reason, stagingPath });
      let source: string;
      let actual: { hash: string; sizeBytes: number };
      if ('bytes' in result) {
        atomicWriteFile(stagingPath, result.bytes, 0o600);
        source = stagingPath;
        actual = { hash: sha256Hex(result.bytes), sizeBytes: result.bytes.length };
      } else {
        source = result.filePath;
        actual = await sha256File(result.filePath);
      }
      if (actual.hash !== ref.contentHash) {
        this.emit({ type: 'rejected', key, reason: 'acquired bytes failed hash verification' });
        fail('ACQUISITION_HASH_MISMATCH', `acquired ${ref.name ?? key} hashed to ${actual.hash.slice(0, 12)}…, expected ${ref.contentHash.slice(0, 12)}…`);
      }
      this.makeRoom(key, actual.sizeBytes, false);
      // Only the hook's staging file is moved; a file the hook points at elsewhere is copied, never taken.
      if (source === stagingPath) renameSync(stagingPath, finalPath);
      else copyFileSync(source, finalPath);
      this.entries.set(key, { key, tenantId: ref.tenantId, hash: ref.contentHash, path: finalPath, sizeBytes: actual.sizeBytes, lastUsed: ++this.clock });
      this.persist();
      this.emit({ type: 'admitted', key, sizeBytes: actual.sizeBytes });
      return finalPath;
    } finally {
      rmSync(stagingPath, { force: true });
    }
  }

  /**
   * Evict LRU, unpinned, un-leased entries until `incoming` bytes fit. Throws without evicting anything
   * when even a full sweep of evictable entries would not free enough (never evicts for nothing).
   */
  private makeRoom(incomingKey: string, incoming: number, preflight: boolean): void {
    const budget = this.options.budgetBytes;
    if (incoming > budget) {
      this.emit({ type: 'rejected', key: incomingKey, reason: 'object larger than cache budget' });
      fail('CACHE_BUDGET_EXCEEDED', `object of ${incoming} bytes exceeds the ${budget}-byte cache budget`);
    }
    const evictable = [...this.entries.values()]
      .filter((e) => e.key !== incomingKey && !this.pins.has(e.key) && !this.leases.has(e.key))
      .sort((a, b) => a.lastUsed - b.lastUsed);
    let used = this.usedBytes();
    const freeable = evictable.reduce((s, e) => s + e.sizeBytes, 0);
    if (used - freeable + incoming > budget) {
      this.emit({ type: 'rejected', key: incomingKey, reason: 'pinned/active entries leave no room' });
      fail('CACHE_BUDGET_EXCEEDED', `pinned/active weights occupy the budget; cannot admit ${incoming} bytes`);
    }
    if (preflight) return;
    let evictedAny = false;
    for (const entry of evictable) {
      if (used + incoming <= budget) break;
      rmSync(entry.path, { force: true });
      this.entries.delete(entry.key);
      used -= entry.sizeBytes;
      evictedAny = true;
      this.emit({ type: 'evicted', key: entry.key, sizeBytes: entry.sizeBytes });
    }
    if (evictedAny) this.persist();
  }
}

/** Governed wrapper: every acquisition must pass `authorize` before `fetch` runs. */
export function governedAcquisition(params: {
  authorize: (request: AcquisitionRequest) => { allowed: boolean; reason?: string } | Promise<{ allowed: boolean; reason?: string }>;
  fetch: GovernedAcquisitionHook;
  audit?: (entry: { request: Omit<AcquisitionRequest, 'stagingPath'>; allowed: boolean; reason?: string }) => void;
}): GovernedAcquisitionHook {
  return async (request) => {
    const decision = await params.authorize(request);
    const { stagingPath: _staging, ...rest } = request;
    params.audit?.({ request: rest, allowed: decision.allowed, reason: decision.reason });
    if (!decision.allowed) fail('ACQUISITION_REFUSED', decision.reason ?? 'acquisition not authorized');
    return params.fetch(request);
  };
}

/** Acquisition source backed by an operator-owned artifact store (local disk / imported replica). */
export function artifactStoreSource(store: LocalArtifactStore): GovernedAcquisitionHook {
  return async (request) => {
    const objectHash = store.list(request.tenantId).find((hash) => {
      try { return store.getManifest(request.tenantId, hash).manifest.plaintextHash === request.contentHash; } catch { return false; }
    });
    if (!objectHash) fail('OBJECT_NOT_FOUND', `no artifact with plaintext ${request.contentHash.slice(0, 12)}… for tenant ${request.tenantId}`);
    await store.getToFile(request.tenantId, objectHash, request.stagingPath);
    return { filePath: request.stagingPath };
  };
}

/** A job's hold on acquired weights: the verified cache path plus the lease that keeps it from eviction. */
export interface AcquiredModelHandle {
  path: string;
  ref: CacheRef;
  /** Ends the job's hold (idempotent). The entry stays cached as an ordinary LRU entry afterwards. */
  release: () => void;
}

/**
 * Adapter to distributed-worker-runtime's `acquireModel(node, model)` dependency. `resolve` maps a model
 * name to the content-addressed ref (from a signed manifest / model catalogue). The weights are held with an
 * active LEASE for the job, so they are never evicted underneath it, and the caller MUST release() the handle
 * when the job ends. Nothing is pinned: a pin would outlive the job (and, persisted, the process), so a cache
 * full of once-acquired models would refuse every new one forever.
 */
export function asDistributedAcquireModel(cache: BoundedWorkerCache, resolve: (model: string) => CacheRef | null) {
  // Resolves to the job's handle (assignable to the runtime's `(node, model) => Promise<void>`).
  return async (_node: unknown, model: string): Promise<AcquiredModelHandle> => {
    const ref = resolve(model);
    if (!ref) fail('MODEL_NOT_IN_MANIFEST', `model ${model} has no signed content-addressed ref`);
    const lease = await cache.lease(ref);
    return { path: lease.path, ref, release: lease.release };
  };
}

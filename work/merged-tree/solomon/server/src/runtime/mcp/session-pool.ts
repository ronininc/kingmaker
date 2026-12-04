// MCP HUB — bounded pool of live MCP client sessions (8 GB budget: no resident process per server).
//
//   • At most 3 live sessions (LRU eviction of an idle one; if all are busy the caller waits, bounded).
//   • A session idle for 5 minutes is closed (its stdio child exits).
//   • One breaker per server: 3 consecutive transport-level failures open it for 60 s; while open nothing is
//     sent and the call fails MCP_BREAKER_OPEN. Tool-level failures (isError, a JSON-RPC error answer) and
//     configuration refusals (policy, auth, spawn) never count — they are correct outcomes, not an outage.
//     Nor does MCP_POOL_BUSY (every local slot busy past the wait bound): that is our congestion, not theirs.
//   • shutdown() (the kill switch) closes every session and child process.
import { isMcpError, McpError, toMcpError, type McpErrorCode } from './jsonrpc.js';
import type { McpClientSession } from './client-session.js';

export const MCP_POOL_MAX_LIVE = 3;
export const MCP_POOL_IDLE_MS = 5 * 60_000;
export const MCP_BREAKER_THRESHOLD = 3;
export const MCP_BREAKER_COOLDOWN_MS = 60_000;

/** Failures that mean "the server/transport is unhealthy" (they count toward the breaker). */
const BREAKER_CODES: ReadonlySet<McpErrorCode> = new Set<McpErrorCode>(['MCP_TRANSPORT_CLOSED', 'MCP_TIMEOUT', 'MCP_PROTOCOL', 'MCP_HTTP_ERROR', 'MCP_SESSION_EXPIRED']);
export function countsTowardBreaker(error: unknown): boolean {
  return isMcpError(error) && BREAKER_CODES.has(error.code);
}

export interface PoolKey { tenantId: string; serverId: string }
export type SessionFactory = (key: PoolKey) => Promise<McpClientSession>;

interface Entry { key: PoolKey; session: McpClientSession | null; connecting: Promise<McpClientSession> | null; busy: number; lastUsed: number }
interface Breaker { failures: number; openUntil: number; lastError: string | null }

export interface McpSessionPoolOptions {
  factory: SessionFactory;
  maxLive?: number;
  idleMs?: number;
  breakerThreshold?: number;
  breakerCooldownMs?: number;
  /** Max time a caller waits for a free slot when every live session is busy. */
  slotWaitMs?: number;
  now?: () => number;
}

const keyOf = (key: PoolKey) => `${key.tenantId}::${key.serverId}`;

export class McpSessionPool {
  private readonly entries = new Map<string, Entry>();
  private readonly breakers = new Map<string, Breaker>();
  private readonly waiters: Array<() => void> = [];
  private readonly sweeper: NodeJS.Timeout;
  private shuttingDown = false;
  private readonly maxLive: number;
  private readonly idleMs: number;
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly slotWaitMs: number;
  private readonly now: () => number;

  constructor(private readonly options: McpSessionPoolOptions) {
    this.maxLive = options.maxLive ?? MCP_POOL_MAX_LIVE;
    this.idleMs = options.idleMs ?? MCP_POOL_IDLE_MS;
    this.threshold = options.breakerThreshold ?? MCP_BREAKER_THRESHOLD;
    this.cooldownMs = options.breakerCooldownMs ?? MCP_BREAKER_COOLDOWN_MS;
    this.slotWaitMs = options.slotWaitMs ?? 20_000;
    this.now = options.now ?? Date.now;
    this.sweeper = setInterval(() => { void this.sweepIdle(); }, Math.max(1_000, Math.min(30_000, Math.floor(this.idleMs / 2))));
    this.sweeper.unref();
  }

  breakerState(key: PoolKey): { open: boolean; failures: number; openUntil: number; lastError: string | null } {
    const b = this.breakers.get(keyOf(key));
    const now = this.now();
    return { open: !!b && b.openUntil > now, failures: b?.failures ?? 0, openUntil: b && b.openUntil > now ? b.openUntil : 0, lastError: b?.lastError ?? null };
  }

  isLive(key: PoolKey): boolean {
    const entry = this.entries.get(keyOf(key));
    return !!entry?.session && !entry.session.closed;
  }

  liveCount(): number {
    let n = 0;
    for (const entry of this.entries.values()) if ((entry.session && !entry.session.closed) || entry.connecting) n += 1;
    return n;
  }

  /** Run fn against a connected session for this server (connecting lazily), under the breaker. */
  async use<T>(key: PoolKey, fn: (session: McpClientSession) => Promise<T>): Promise<T> {
    if (this.shuttingDown) throw new McpError('MCP_TRANSPORT_CLOSED', 'the MCP hub is shutting down');
    const breaker = this.breakerState(key);
    if (breaker.open) {
      throw new McpError('MCP_BREAKER_OPEN', `this MCP server failed ${breaker.failures} times in a row; nothing was sent. Retry after ${new Date(breaker.openUntil).toISOString()}.`);
    }
    let entry: Entry | undefined;
    try {
      entry = await this.acquire(key);
      const session = entry.session!;
      const result = await fn(session);
      this.recordSuccess(key);
      return result;
    } catch (error) {
      const mcpError = toMcpError(error, 'MCP_TRANSPORT_CLOSED');
      if (countsTowardBreaker(mcpError)) {
        this.recordFailure(key, mcpError);
        // A transport-level failure leaves the session in an unknown state: drop it.
        if (entry?.session && mcpError.code !== 'MCP_TIMEOUT') await this.close(key);
      }
      throw mcpError;
    } finally {
      if (entry) { entry.busy = Math.max(0, entry.busy - 1); entry.lastUsed = this.now(); this.wake(); }
    }
  }

  private async acquire(key: PoolKey): Promise<Entry> {
    const k = keyOf(key);
    for (;;) {
      let entry = this.entries.get(k);
      if (entry?.session && !entry.session.closed) { entry.busy += 1; entry.lastUsed = this.now(); return entry; }
      if (entry?.connecting) {
        entry.busy += 1;
        try { await entry.connecting; } catch (error) { entry.busy = Math.max(0, entry.busy - 1); throw error; }
        entry.lastUsed = this.now();
        return entry;
      }
      if (this.liveCount() >= this.maxLive && !(await this.evictOrWait())) continue;
      entry = { key, session: null, connecting: null, busy: 1, lastUsed: this.now() };
      this.entries.set(k, entry);
      const created = entry;
      created.connecting = this.options.factory(key).then((session) => { created.session = session; return session; });
      try {
        await created.connecting;
      } catch (error) {
        this.entries.delete(k);
        this.wake();
        throw error;
      } finally {
        created.connecting = null;
      }
      if (this.shuttingDown) { await created.session?.close().catch(() => {}); throw new McpError('MCP_TRANSPORT_CLOSED', 'the MCP hub is shutting down'); }
      return created;
    }
  }

  /** Evict the least-recently-used IDLE session; if every live session is busy, wait for a slot. */
  private async evictOrWait(): Promise<boolean> {
    const idle = [...this.entries.values()].filter((e) => e.busy === 0 && e.session).sort((a, b) => a.lastUsed - b.lastUsed);
    if (idle.length) { await this.close(idle[0].key); return true; }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(done);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new McpError('MCP_POOL_BUSY', `all ${this.maxLive} MCP sessions are busy; nothing was sent (local congestion, not a server failure)`));
      }, this.slotWaitMs);
      timer.unref();
      const done = () => { clearTimeout(timer); resolve(); };
      this.waiters.push(done);
    });
    return false;
  }

  private wake(): void {
    const next = this.waiters.shift();
    if (next) next();
  }

  /** Forget a session that ended on its own (child exit / stream closed). */
  forget(key: PoolKey, session?: McpClientSession): void {
    const entry = this.entries.get(keyOf(key));
    if (entry && (!session || entry.session === session)) { this.entries.delete(keyOf(key)); this.wake(); }
  }

  private recordFailure(key: PoolKey, error: McpError): void {
    const k = keyOf(key);
    const b = this.breakers.get(k) ?? { failures: 0, openUntil: 0, lastError: null };
    b.failures += 1;
    b.lastError = error.message.slice(0, 300);
    if (b.failures >= this.threshold) b.openUntil = this.now() + this.cooldownMs;
    this.breakers.set(k, b);
  }

  private recordSuccess(key: PoolKey): void { this.breakers.delete(keyOf(key)); }

  async close(key: PoolKey): Promise<void> {
    const k = keyOf(key);
    const entry = this.entries.get(k);
    if (!entry) return;
    this.entries.delete(k);
    await entry.session?.close().catch(() => {});
    this.wake();
  }

  private async sweepIdle(): Promise<void> {
    const now = this.now();
    for (const entry of [...this.entries.values()]) {
      if (entry.busy === 0 && entry.session && now - entry.lastUsed >= this.idleMs) await this.close(entry.key);
    }
  }

  /** Test seam: run the idle sweep now. */
  async sweepIdleNow(): Promise<void> { await this.sweepIdle(); }

  /** Kill switch: close every session and child process. The pool stays usable afterwards (lazily). */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    try {
      await Promise.all([...this.entries.values()].map((entry) => this.close(entry.key)));
      while (this.waiters.length) this.wake();
    } finally {
      this.shuttingDown = false;
    }
  }

  /** Stop the idle sweeper (process teardown / tests). */
  dispose(): void { clearInterval(this.sweeper); }
}

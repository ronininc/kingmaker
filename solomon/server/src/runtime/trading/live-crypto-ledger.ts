// LIVE CRYPTO LEDGER — what Solomon's live desk did with real money, append-only and hash-chained (one JSON line per
// event under <data root>/trading/live-crypto-ledger.jsonl). The book (positions, realized P&L, the set-aside) is
// derived from the FILLS recorded here, so the desk only ever manages coin it bought itself: anything else in the
// owner's Robinhood account is invisible to it. No secret is ever written here.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { getDataRoot } from '../../utils/runtime-paths.js';
import type { LiveBook, LiveSettings } from './live-crypto-governor.js';

export type LiveMode = 'off' | 'dry-run' | 'live' | 'halted';

export type LedgerEntry =
  | { kind: 'mode'; mode: LiveMode; actor: string; note: string; confirmed?: boolean }
  | { kind: 'settings'; settings: LiveSettings; actor: string }
  | { kind: 'keys'; publicKeyB64: string; apiKeySet: boolean; actor: string }
  | { kind: 'verify'; ok: boolean; accountStatus: string | null; buyingPowerUsd: number | null; error: string | null; actor: string }
  | { kind: 'order'; clientOrderId: string; orderId: string | null; side: 'buy' | 'sell'; symbol: string; usd: number | null; qty: number | null; limitPrice: string; dryRun: boolean; state: string; reason: string }
  | { kind: 'fill'; clientOrderId: string; orderId: string; side: 'buy' | 'sell'; symbol: string; qty: number; avgPrice: number; usd: number; day: string }
  | { kind: 'order_closed'; clientOrderId: string; state: string; note: string }
  | { kind: 'save'; day: string; dayRealizedUsd: number; savedUsd: number; note: string }
  | { kind: 'stop'; stop: string; reason: string }
  | { kind: 'plan'; mode: LiveMode; actions: string[] }
  | { kind: 'anomaly'; reason: string };

export type LedgerRow = LedgerEntry & { seq: number; at: number; prev: string; hash: string };

const GENESIS = '0'.repeat(64);
const hashOf = (row: Omit<LedgerRow, 'hash'>) => createHash('sha256').update(JSON.stringify(row)).digest('hex');

export class LiveCryptoLedger {
  private rows: LedgerRow[] | null = null;
  constructor(readonly file: string = join(getDataRoot(), 'trading', 'live-crypto-ledger.jsonl'), private readonly clock: () => number = () => Math.floor(Date.now() / 1000)) {}

  all(): LedgerRow[] {
    if (!this.rows) {
      this.rows = existsSync(this.file) ? readFileSync(this.file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as LedgerRow) : [];
    }
    return this.rows;
  }

  append(entry: LedgerEntry): LedgerRow {
    const rows = this.all();
    const last = rows[rows.length - 1];
    const body = { ...entry, seq: (last?.seq ?? 0) + 1, at: this.clock(), prev: last?.hash ?? GENESIS } as Omit<LedgerRow, 'hash'>;
    const row = { ...body, hash: hashOf(body) } as LedgerRow;
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, `${JSON.stringify(row)}\n`, { mode: 0o600 });
    rows.push(row);
    return row;
  }

  /** The chain from the first line: each row's hash covers its content and the previous row's hash. */
  verify(): { ok: boolean; rows: number; brokenAt: number | null } {
    let prev = GENESIS;
    for (const row of this.all()) {
      const { hash, ...body } = row;
      if (row.prev !== prev || hashOf(body as Omit<LedgerRow, 'hash'>) !== hash) return { ok: false, rows: this.all().length, brokenAt: row.seq };
      prev = hash;
    }
    return { ok: true, rows: this.all().length, brokenAt: null };
  }

  latest<K extends LedgerEntry['kind']>(kind: K): Extract<LedgerRow, { kind: K }> | null {
    const rows = this.all();
    for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i]!.kind === kind) return rows[i] as Extract<LedgerRow, { kind: K }>;
    return null;
  }

  mode(): LiveMode { return this.latest('mode')?.mode ?? 'off'; }

  /** Orders placed for real that have not been closed out yet. */
  openOrders(): Array<Extract<LedgerRow, { kind: 'order' }>> {
    const closed = new Set(this.all().filter((r) => r.kind === 'order_closed').map((r) => (r as Extract<LedgerRow, { kind: 'order_closed' }>).clientOrderId));
    return this.all().filter((r): r is Extract<LedgerRow, { kind: 'order' }> => r.kind === 'order' && !r.dryRun && r.orderId != null && !closed.has(r.clientOrderId));
  }

  /** The book from the fills: average cost per coin, realized P&L on sells, the peak, the set-aside, today's closes. */
  book(today: string, marks: Record<string, number | null> = {}): LiveBook & { savedDays: Set<string>; realizedByDay: Map<string, number> } {
    const held = new Map<string, { qty: number; cost: number }>();
    let realized = 0, peak = 0;
    const realizedByDay = new Map<string, number>();
    for (const r of this.all()) {
      if (r.kind !== 'fill') continue;
      const h = held.get(r.symbol) ?? { qty: 0, cost: 0 };
      if (r.side === 'buy') { h.qty += r.qty; h.cost += r.usd; }
      else {
        const sold = Math.min(r.qty, h.qty);
        const basis = h.qty > 0 ? (h.cost * sold) / h.qty : 0;
        const pnl = r.usd - basis;
        h.qty -= sold; h.cost -= basis;
        let dust = 0;
        // A sell rounded down to the coin's increment leaves dust worth less than a cent: written off, the position closes.
        if (h.qty < 1e-12 || h.cost < 0.01) { dust = Math.max(0, h.cost); h.qty = 0; h.cost = 0; }
        realized += pnl - dust;
        peak = Math.max(peak, realized);
        realizedByDay.set(r.day, (realizedByDay.get(r.day) ?? 0) + pnl - dust);
      }
      held.set(r.symbol, h);
    }
    const saves = this.all().filter((r): r is Extract<LedgerRow, { kind: 'save' }> => r.kind === 'save');
    const pending = this.openOrders().filter((o) => o.side === 'buy');
    return {
      realizedUsd: realized,
      peakRealizedUsd: peak,
      savedUsd: saves.reduce((a, s) => a + s.savedUsd, 0),
      dayRealizedUsd: realizedByDay.get(today) ?? 0,
      positions: [...held.entries()].filter(([, h]) => h.qty > 0).map(([symbol, h]) => ({ symbol, qty: h.qty, costUsd: h.cost, markUsd: marks[symbol] == null ? null : marks[symbol]! * h.qty })),
      pendingBuyUsd: pending.reduce((a, o) => a + (o.usd ?? 0), 0),
      pendingBuySymbols: pending.map((o) => o.symbol),
      savedDays: new Set(saves.map((s) => s.day)),
      realizedByDay,
    };
  }
}

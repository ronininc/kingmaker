// RONIN SUPPLY — store accounting. HARD RULE: stock held for the store is
// INVENTORY. It is never booked as, near, or alongside an investment.
//
//   - The store's chart of accounts has NO investment account. Every posting is
//     validated against this chart, so stock cannot land anywhere else.
//   - Buying stock to hold:  Dr 1200 Inventory           / Cr 1000 Cash (or 2000 AP)
//   - Selling held stock:    Dr 1000 Cash                 / Cr 4000 Sales revenue
//                            Dr 5000 Cost of goods sold   / Cr 1200 Inventory   (FIFO cost)
//   - Selling supplier-direct (dropship): the store never holds the item, so it
//     never touches Inventory: the supplier's landed cost goes straight to COGS.
//                            Dr 1000 Cash                 / Cr 4000 Sales revenue
//                            Dr 5000 Cost of goods sold   / Cr 2000 AP (supplier)
//   - Test payments are never posted. They are not revenue.
//
// The P&L reports revenue, COGS, and gross profit; the balance-sheet view carries
// Inventory as a current asset; the CSV export carries each line's account type
// and classification so an accountant's import cannot reclassify it by guesswork.
// Cost flow is FIFO (first bought, first sold), in exact integer cents.

import { getNodeRecords, putNodeRecord } from '../../storage/db.js';
import { RONIN_SUPPLY_NODE } from './store.js';
import type { FulfillmentMode } from './sourcing.js';

export type AccountType = 'ASSET' | 'LIABILITY' | 'REVENUE' | 'EXPENSE';
export type AccountClassification = 'CASH' | 'INVENTORY' | 'ACCOUNTS_PAYABLE' | 'SALES_REVENUE' | 'COST_OF_GOODS_SOLD';

export interface StoreAccount {
  code: string;
  name: string;
  type: AccountType;
  classification: AccountClassification;
  statement: 'BALANCE_SHEET' | 'PROFIT_AND_LOSS';
  /** Balance-sheet grouping. Inventory is a CURRENT asset. */
  group?: 'CURRENT_ASSET' | 'CURRENT_LIABILITY';
}

export const STORE_CHART_OF_ACCOUNTS: Readonly<Record<string, StoreAccount>> = Object.freeze({
  '1000': { code: '1000', name: 'Cash and payment-processor balances', type: 'ASSET', classification: 'CASH', statement: 'BALANCE_SHEET', group: 'CURRENT_ASSET' },
  '1200': { code: '1200', name: 'Inventory (merchandise held for sale)', type: 'ASSET', classification: 'INVENTORY', statement: 'BALANCE_SHEET', group: 'CURRENT_ASSET' },
  '2000': { code: '2000', name: 'Accounts payable (suppliers)', type: 'LIABILITY', classification: 'ACCOUNTS_PAYABLE', statement: 'BALANCE_SHEET', group: 'CURRENT_LIABILITY' },
  '4000': { code: '4000', name: 'Sales revenue', type: 'REVENUE', classification: 'SALES_REVENUE', statement: 'PROFIT_AND_LOSS' },
  '5000': { code: '5000', name: 'Cost of goods sold', type: 'EXPENSE', classification: 'COST_OF_GOODS_SOLD', statement: 'PROFIT_AND_LOSS' },
});

export const INVENTORY_ACCOUNT = '1200';
export const COGS_ACCOUNT = '5000';

export class InventoryClassificationError extends Error {}

const INVESTMENT_WORDING = /invest|securit(?:y|ies)|portfolio|equity\s*holding|marketable/i;

/**
 * The hard rule as code. Any attempt to classify store stock as anything other
 * than INVENTORY, including a caller-supplied "investment" label, is refused.
 */
export function assertStockIsInventory(classification: unknown): 'INVENTORY' {
  if (classification === undefined || classification === null || classification === 'INVENTORY') return 'INVENTORY';
  const label = String(classification);
  throw new InventoryClassificationError(
    INVESTMENT_WORDING.test(label)
      ? `Refused: store stock is INVENTORY, never an investment (got "${label}").`
      : `Refused: store stock is classified INVENTORY only (got "${label}").`,
  );
}

export interface JournalLine {
  account: string;
  debitMinor: number;
  creditMinor: number;
}

export interface JournalEntry {
  entryId: string;
  tenantId: string;
  seq: number;
  date: string;
  kind: 'INVENTORY_PURCHASE' | 'SALE_OWN_STOCK' | 'SALE_SUPPLIER_DIRECT' | 'SUPPLIER_PAYMENT';
  reference: string;
  productId?: string;
  quantity?: number;
  /** Per-unit cost of a purchase lot, for FIFO replay. */
  unitCostMinor?: number;
  memo: string;
  lines: JournalLine[];
}

function positiveInt(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) throw new Error(`${field} must be a positive integer.`);
  return Number(value);
}

function nonNegativeInt(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error(`${field} must be a non-negative integer.`);
  return Number(value);
}

/** Balanced, chart-only lines. A line on an unknown account, investment or otherwise, is refused. */
function validateLines(lines: JournalLine[]): void {
  let debits = 0;
  let credits = 0;
  for (const line of lines) {
    const account = STORE_CHART_OF_ACCOUNTS[line.account];
    if (!account) throw new InventoryClassificationError(`Refused: account ${line.account} is not in the store chart of accounts.`);
    if (INVESTMENT_WORDING.test(account.name)) throw new InventoryClassificationError(`Refused: ${account.name} reads as an investment account.`);
    debits += nonNegativeInt(line.debitMinor, 'debitMinor');
    credits += nonNegativeInt(line.creditMinor, 'creditMinor');
  }
  if (debits !== credits || debits === 0) throw new Error(`Journal entry does not balance (debits ${debits}, credits ${credits}).`);
}

interface FifoLot { remaining: number; unitCostMinor: number }

/**
 * An append-only journal with FIFO inventory derived by replaying it. Pure: the
 * durable wrappers below load and persist entries; this class does the bookkeeping.
 */
export class StoreLedger {
  private readonly entries: JournalEntry[];

  constructor(readonly tenantId: string, entries: JournalEntry[] = []) {
    this.entries = [...entries].sort((a, b) => a.seq - b.seq);
  }

  list(): JournalEntry[] {
    return [...this.entries];
  }

  private has(entryId: string): boolean {
    return this.entries.some((e) => e.entryId === entryId);
  }

  private append(entry: Omit<JournalEntry, 'seq' | 'tenantId'>): JournalEntry {
    if (this.has(entry.entryId)) throw new Error(`Entry ${entry.entryId} is already on the books.`);
    validateLines(entry.lines);
    const full: JournalEntry = { ...entry, tenantId: this.tenantId, seq: (this.entries.at(-1)?.seq ?? 0) + 1 };
    this.entries.push(full);
    return full;
  }

  /** FIFO lots per product, replayed from the journal. */
  lots(): Map<string, FifoLot[]> {
    const lots = new Map<string, FifoLot[]>();
    for (const entry of this.entries) {
      if (!entry.productId || !entry.quantity) continue;
      if (entry.kind === 'INVENTORY_PURCHASE') {
        const list = lots.get(entry.productId) ?? [];
        list.push({ remaining: entry.quantity, unitCostMinor: entry.unitCostMinor ?? 0 });
        lots.set(entry.productId, list);
      } else if (entry.kind === 'SALE_OWN_STOCK') {
        consume(lots.get(entry.productId) ?? [], entry.quantity);
      }
    }
    return lots;
  }

  unitsOnHand(productId: string): number {
    return (this.lots().get(productId) ?? []).reduce((sum, lot) => sum + lot.remaining, 0);
  }

  /** Stock bought to HOLD. Always Inventory, never an investment. */
  postInventoryPurchase(input: {
    reference: string;
    productId: string;
    quantity: number;
    unitCostMinor: number;
    paidWith?: 'CASH' | 'PAYABLE';
    classification?: unknown;
    date?: string;
  }): JournalEntry {
    assertStockIsInventory(input.classification);
    const quantity = positiveInt(input.quantity, 'quantity');
    const unitCostMinor = positiveInt(input.unitCostMinor, 'unitCostMinor');
    const total = quantity * unitCostMinor;
    const reference = String(input.reference ?? '').trim();
    if (!reference) throw new Error('A purchase reference (supplier invoice or order number) is required.');
    return this.append({
      entryId: `purchase:${reference}`,
      date: input.date ?? new Date().toISOString(),
      kind: 'INVENTORY_PURCHASE',
      reference,
      productId: input.productId,
      quantity,
      unitCostMinor,
      memo: `${quantity} x ${input.productId} bought into inventory`,
      lines: [
        { account: INVENTORY_ACCOUNT, debitMinor: total, creditMinor: 0 },
        { account: input.paidWith === 'PAYABLE' ? '2000' : '1000', debitMinor: 0, creditMinor: total },
      ],
    });
  }

  /**
   * A sale. Own stock relieves Inventory into COGS at FIFO cost; supplier-direct
   * books the supplier's landed cost to COGS without ever touching Inventory.
   * Selling own stock the books do not hold is refused rather than driven negative.
   */
  postSale(input: {
    orderId: string;
    productId: string;
    quantity: number;
    revenueMinor: number;
    fulfillment: FulfillmentMode;
    /** Required for SUPPLIER_DIRECT: landed cost for the whole order line. */
    supplierCostMinor?: number;
    isTestPayment: boolean;
    date?: string;
  }): JournalEntry {
    if (input.isTestPayment) throw new Error('Test payments are not revenue and are never posted.');
    const quantity = positiveInt(input.quantity, 'quantity');
    const revenueMinor = positiveInt(input.revenueMinor, 'revenueMinor');
    const date = input.date ?? new Date().toISOString();
    const revenueLines: JournalLine[] = [
      { account: '1000', debitMinor: revenueMinor, creditMinor: 0 },
      { account: '4000', debitMinor: 0, creditMinor: revenueMinor },
    ];
    if (input.fulfillment === 'OWN_STOCK') {
      const onHand = this.unitsOnHand(input.productId);
      if (onHand < quantity) {
        throw new Error(`Inventory shows ${onHand} unit(s) of ${input.productId}; cannot relieve ${quantity}. Record the stock purchase first.`);
      }
      const cogs = fifoCost([...(this.lots().get(input.productId) ?? []).map((l) => ({ ...l }))], quantity);
      return this.append({
        entryId: `sale:${input.orderId}`,
        date,
        kind: 'SALE_OWN_STOCK',
        reference: input.orderId,
        productId: input.productId,
        quantity,
        memo: `${quantity} x ${input.productId} sold from inventory (FIFO cost ${cogs})`,
        lines: [...revenueLines, { account: COGS_ACCOUNT, debitMinor: cogs, creditMinor: 0 }, { account: INVENTORY_ACCOUNT, debitMinor: 0, creditMinor: cogs }],
      });
    }
    if (input.fulfillment !== 'SUPPLIER_DIRECT') throw new Error('fulfillment must be SUPPLIER_DIRECT or OWN_STOCK.');
    const supplierCost = positiveInt(input.supplierCostMinor, 'supplierCostMinor');
    return this.append({
      entryId: `sale:${input.orderId}`,
      date,
      kind: 'SALE_SUPPLIER_DIRECT',
      reference: input.orderId,
      productId: input.productId,
      quantity,
      memo: `${quantity} x ${input.productId} sold supplier-direct (not held in inventory)`,
      lines: [...revenueLines, { account: COGS_ACCOUNT, debitMinor: supplierCost, creditMinor: 0 }, { account: '2000', debitMinor: 0, creditMinor: supplierCost }],
    });
  }

  /** Paying a supplier what the store owes: Dr AP / Cr Cash. */
  postSupplierPayment(input: { reference: string; amountMinor: number; date?: string }): JournalEntry {
    const amount = positiveInt(input.amountMinor, 'amountMinor');
    const reference = String(input.reference ?? '').trim();
    if (!reference) throw new Error('A payment reference is required.');
    return this.append({
      entryId: `payment:${reference}`,
      date: input.date ?? new Date().toISOString(),
      kind: 'SUPPLIER_PAYMENT',
      reference,
      memo: 'Supplier paid',
      lines: [{ account: '2000', debitMinor: amount, creditMinor: 0 }, { account: '1000', debitMinor: 0, creditMinor: amount }],
    });
  }

  /** Net balance per account (debit-positive for assets/expenses, credit-positive otherwise). */
  balances(range: { from?: string; to?: string } = {}): Record<string, number> {
    const out: Record<string, number> = Object.fromEntries(Object.keys(STORE_CHART_OF_ACCOUNTS).map((code) => [code, 0]));
    for (const entry of this.entries) {
      if (range.from && entry.date < range.from) continue;
      if (range.to && entry.date > range.to) continue;
      for (const line of entry.lines) {
        const account = STORE_CHART_OF_ACCOUNTS[line.account];
        const debitNormal = account.type === 'ASSET' || account.type === 'EXPENSE';
        out[line.account] += debitNormal ? line.debitMinor - line.creditMinor : line.creditMinor - line.debitMinor;
      }
    }
    return out;
  }

  profitAndLoss(range: { from?: string; to?: string } = {}) {
    const b = this.balances(range);
    const revenueMinor = b['4000'];
    const cogsMinor = b[COGS_ACCOUNT];
    return {
      currency: 'USD' as const,
      range,
      lines: [
        { account: '4000', name: STORE_CHART_OF_ACCOUNTS['4000'].name, classification: 'SALES_REVENUE' as const, amountMinor: revenueMinor },
        { account: COGS_ACCOUNT, name: STORE_CHART_OF_ACCOUNTS[COGS_ACCOUNT].name, classification: 'COST_OF_GOODS_SOLD' as const, amountMinor: cogsMinor },
      ],
      revenueMinor,
      costOfGoodsSoldMinor: cogsMinor,
      grossProfitMinor: revenueMinor - cogsMinor,
      note: 'Gross profit before payment-processor fees, which post once the processor payout is reconciled.',
    };
  }

  balanceSheet(asOf?: string) {
    const b = this.balances({ to: asOf });
    return {
      currency: 'USD' as const,
      asOf: asOf ?? null,
      currentAssets: [
        { account: '1000', name: STORE_CHART_OF_ACCOUNTS['1000'].name, classification: 'CASH' as const, amountMinor: b['1000'] },
        { account: INVENTORY_ACCOUNT, name: STORE_CHART_OF_ACCOUNTS[INVENTORY_ACCOUNT].name, classification: 'INVENTORY' as const, amountMinor: b[INVENTORY_ACCOUNT] },
      ],
      currentLiabilities: [
        { account: '2000', name: STORE_CHART_OF_ACCOUNTS['2000'].name, classification: 'ACCOUNTS_PAYABLE' as const, amountMinor: b['2000'] },
      ],
      inventoryMinor: b[INVENTORY_ACCOUNT],
    };
  }

  /** Accounting export: one row per journal line, with type and classification on every row. */
  exportCsv(): string {
    const header = ['date', 'entry_id', 'reference', 'kind', 'account_code', 'account_name', 'account_type', 'classification', 'statement', 'debit', 'credit', 'memo'];
    const cell = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
    const money = (minor: number) => (minor === 0 ? '' : (minor / 100).toFixed(2));
    const rows = this.entries.flatMap((entry) => entry.lines.map((line) => {
      const account = STORE_CHART_OF_ACCOUNTS[line.account];
      return [entry.date, entry.entryId, entry.reference, entry.kind, account.code, account.name, account.type, account.classification, account.statement, money(line.debitMinor), money(line.creditMinor), entry.memo].map(cell).join(',');
    }));
    return [header.join(','), ...rows].join('\n') + '\n';
  }
}

function consume(lots: FifoLot[], quantity: number): void {
  let left = quantity;
  for (const lot of lots) {
    if (left === 0) break;
    const take = Math.min(lot.remaining, left);
    lot.remaining -= take;
    left -= take;
  }
}

function fifoCost(lots: FifoLot[], quantity: number): number {
  let left = quantity;
  let cost = 0;
  for (const lot of lots) {
    if (left === 0) break;
    const take = Math.min(lot.remaining, left);
    cost += take * lot.unitCostMinor;
    left -= take;
  }
  return cost;
}

// ── Durable wrappers ────────────────────────────────────────────────────────

const JOURNAL = 'journal_entry';

export function loadStoreLedger(tenantId: string): StoreLedger {
  return new StoreLedger(tenantId, getNodeRecords<JournalEntry>(RONIN_SUPPLY_NODE, { tenantId, kind: JOURNAL }));
}

/** Post through a fresh replay of the books, then persist only the new entry. */
export function postToStoreLedger(tenantId: string, post: (ledger: StoreLedger) => JournalEntry): JournalEntry {
  const ledger = loadStoreLedger(tenantId);
  const entry = post(ledger);
  putNodeRecord(RONIN_SUPPLY_NODE, { tenantId, kind: JOURNAL, key: entry.entryId, value: entry });
  return entry;
}

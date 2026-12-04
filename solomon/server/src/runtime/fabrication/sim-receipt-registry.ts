// Server-issued sim-before-real receipts.
//
// A receipt's simReceiptSha256 is tamper EVIDENCE, not a signature: anyone can edit a receipt body
// ("passed:true", "dynamicsModelled:true") and recompute the canonical hash. So a REAL_MACHINE request at
// the HTTP boundary never trusts a receipt from a request body. /robotics/plan registers every receipt the
// server itself computed, per tenant; /adapter/dispatch names a receipt (by its hash) and the interlock is
// handed the SERVER's stored copy — or blocks with SIM_RECEIPT_NOT_SERVER_ISSUED when this tenant was never
// issued that receipt. Tenant-scoped by construction: the lookup key and the on-disk directory are both the
// sanitized tenant segment, so one tenant cannot redeem another tenant's receipt.
//
// ADAPTER BINDING: a receipt is evidence for the robot it was planned FOR, not for any machine. /robotics/plan
// may name the adapterId the plan is for; the registry records every adapter a receipt was issued for, and
// /adapter/dispatch REAL_MACHINE refuses a receipt that was never issued for the dispatching adapter
// (SIM_RECEIPT_NOT_ISSUED_FOR_ADAPTER). The interlock separately compares the receipt's chainSha256 with the
// chain the robot adapter declares, so a receipt for a different arm is refused even in-process.
//
// Storage: a bounded in-process map (always) plus, when the caller persists, one JSON file per receipt under
// <fabrication-previews>/<tenant>/_sim-receipts/<sha256>.json so receipts survive a restart. A stored file
// is re-verified (hash re-derived, name == hash) on every read, so a hand-edited file is refused too.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getFabricationPreviewDir, safeTenantSegment } from '../../utils/runtime-paths.js';
import { verifySimReceipt, type SimBeforeRealReceipt } from './sim-before-real.js';

const MAX_IN_MEMORY_RECEIPTS = 512;
const MAX_BOUND_ADAPTERS_PER_RECEIPT = 32;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export interface IssuedSimReceiptRecord {
  receipt: SimBeforeRealReceipt;
  /** Every adapterId this receipt was issued for at /robotics/plan (empty: planned for no specific adapter). */
  adapterIds: string[];
}

const issued = new Map<string, IssuedSimReceiptRecord>();

function tenantSegment(tenantId: string): string {
  return safeTenantSegment(tenantId, 'default', 80);
}

function receiptPath(tenantId: string, sha: string): string {
  return path.join(getFabricationPreviewDir(), tenantSegment(tenantId), '_sim-receipts', `${sha}.json`);
}

function normalizeAdapterId(adapterId: unknown): string | null {
  if (typeof adapterId !== 'string') return null;
  const trimmed = adapterId.trim().slice(0, 120);
  return trimmed ? trimmed : null;
}

/** Parse a stored file: the bound record, or (legacy) a bare receipt bound to no adapter. Re-verified. */
function readStored(file: string, sha: string): IssuedSimReceiptRecord | null {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<IssuedSimReceiptRecord> & Partial<SimBeforeRealReceipt>;
    const receipt = (parsed && typeof parsed === 'object' && 'receipt' in parsed ? parsed.receipt : parsed) as SimBeforeRealReceipt;
    if (receipt?.simReceiptSha256 !== sha || !verifySimReceipt(receipt).valid) return null;
    const adapterIds = Array.isArray(parsed.adapterIds) ? parsed.adapterIds.map(normalizeAdapterId).filter((id): id is string => id !== null) : [];
    return { receipt, adapterIds };
  } catch {
    return null;
  }
}

export interface IssuedSimReceiptRegistration {
  simReceiptSha256: string;
  persisted: boolean;
  /** Every adapter this receipt is now issued for (the one just named included). */
  adapterIds: string[];
}

/**
 * Record a receipt THIS server computed for this tenant — and, when named, the adapter it was planned for
 * (receipts are deterministic, so re-planning the same motion for another adapter adds that adapter).
 * Refuses anything that does not re-verify.
 */
export function registerIssuedSimReceipt(
  tenantId: string,
  receipt: SimBeforeRealReceipt,
  options: { persist?: boolean; adapterId?: string | null } = {},
): IssuedSimReceiptRegistration | null {
  if (!receipt || !verifySimReceipt(receipt).valid || !SHA256_HEX.test(receipt.simReceiptSha256)) return null;
  const sha = receipt.simReceiptSha256;
  const key = `${tenantSegment(tenantId)}:${sha}`;
  const file = receiptPath(tenantId, sha);
  const previous = issued.get(key) ?? readStored(file, sha);
  const adapterIds = [...(previous?.adapterIds ?? [])];
  const adapterId = normalizeAdapterId(options.adapterId);
  if (adapterId && !adapterIds.includes(adapterId)) adapterIds.push(adapterId);
  while (adapterIds.length > MAX_BOUND_ADAPTERS_PER_RECEIPT) adapterIds.shift();
  const record: IssuedSimReceiptRecord = { receipt, adapterIds };
  issued.delete(key);
  issued.set(key, record);
  while (issued.size > MAX_IN_MEMORY_RECEIPTS) {
    const oldest = issued.keys().next().value;
    if (oldest === undefined) break;
    issued.delete(oldest);
  }
  let persisted = false;
  if (options.persist !== false) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ schema: 'solomon.issued-sim-receipt.v1', receipt, adapterIds }), 'utf8');
    persisted = true;
  }
  return { simReceiptSha256: sha, persisted, adapterIds };
}

/**
 * The server's own record of a receipt it issued to this tenant (receipt + the adapters it was issued for),
 * or null. `sha` comes from a request body and is treated as untrusted: it must be a bare 64-hex digest (no
 * path segments) before it touches disk.
 */
export function resolveIssuedSimReceiptRecord(tenantId: string, sha: unknown): IssuedSimReceiptRecord | null {
  if (typeof sha !== 'string' || !SHA256_HEX.test(sha)) return null;
  const cached = issued.get(`${tenantSegment(tenantId)}:${sha}`);
  if (cached) return cached;
  return readStored(receiptPath(tenantId, sha), sha);
}

/** The server's own copy of a receipt it issued to this tenant, or null (see resolveIssuedSimReceiptRecord). */
export function resolveIssuedSimReceipt(tenantId: string, sha: unknown): SimBeforeRealReceipt | null {
  return resolveIssuedSimReceiptRecord(tenantId, sha)?.receipt ?? null;
}

/** TEST ONLY: forget the in-process registrations (on-disk receipts are left to the test's runtime root). */
export function __resetIssuedSimReceiptsForTests(): void {
  issued.clear();
}

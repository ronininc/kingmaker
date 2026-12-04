// THE CAPABILITY VAULT — the governed store where a GRADUATED Solomon capability is PROMOTED and kept.
// Makes the North Star Lock's "Vault Registry" real. Mirrors ~/Projects/Kingmaker/contracts/vault-registry.ts,
// but Solomon-side and RECONCILED with the Solomon Enterprises LLC JV: a Solomon-derived capability is owned
// by the COMPANY (Ronin 50% + Orosolu 50%), NOT Ronin-sole, so it may not be canonized as Ronin-proprietary
// without a reconciled ownership flag. Hard invariants: customer data NEVER enters the Vault; a contribution
// NEVER increases price; only a GRADUATED capability (see capability-acquisition-loop.ts) may be promoted.
import { readFileSync, appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { decideApproval, type ApprovalIdentity, type ApprovalRefusalCode, type ApprovalSubject } from '../execution/execution-approval-gate.js';
import { enforceCapabilityImport, normaliseSha256Pin, type ImportObservation } from './capability-import-license.js';

export type VaultStatus = 'STAGED' | 'APPROVED' | 'CANON' | 'RELEASED' | 'DEPRECATED';
export type VaultOrigin = 'SOLOMON_ACQUIRED' | 'SOLOMON_FEDERATED' | 'CUSTOMER_CREATED_USING_SOLOMON' | 'FOUNDER_CREATED' | 'IMPORT';

/** Ownership under the JV: Solomon IP belongs to the Company, not Ronin-sole. `reconciledWithJV` gates canon. */
export interface VaultOwnership {
  assignedTo: 'SOLOMON_ENTERPRISES_LLC' | 'RONIN_INC';
  proprietaryToRoninSole: boolean;
  reconciledWithJV: boolean;
  notePlain: string;
}
export interface VaultWatermark {
  roninWatermark: 'Ronin Inc.';
  contributorWatermark?: string;
  creditPlain: string;
  priceIncreaseAllowed: false;
}
export interface VaultEntry {
  vaultId: string;
  capabilityId: string;
  displayName: string;
  descriptionPlain: string;
  version: string;
  status: VaultStatus;
  origin: VaultOrigin;
  graduated: boolean;
  customerDataIncluded: false;
  noPriceIncreaseFromContribution: true;
  ownership: VaultOwnership;
  watermark: VaultWatermark;
  promotedAt: string;
  updatedAt: string;
  /** Present when the entry was promoted by the Kingmaker lifecycle join from a VALIDATED build program. */
  lifecycle?: VaultLifecycleLink;
  /** Who promoted it (the requester side of the separation-of-duties checks below). */
  promotedBy?: string;
  /** For an IMPORT: the VERIFIED SHA256 content pin (pin-by-bytes) retained on the entry
   *  WITH its provenance (source + artifact + receipt), so the governed record carries
   *  proof of exactly which named bytes were admitted and where the digest came from (C4). */
  importPin?: { spdx: string | null; sha256: string; source: string; artifact: string; receiptId?: string };
  approvedBy?: string;
  approvedAt?: string;
  canonizedBy?: string;
  canonizedAt?: string;
  releasedBy?: string;
  releasedAt?: string;
}

/** The trace from a Vault entry back to the governed lifecycle that produced it. Never customer data. */
export interface VaultLifecycleLink {
  tenantId: string;
  lifecycleId: string;
  programId: string;
  validationReceiptId: string;
}

export interface PromoteInput {
  capabilityId: string;
  displayName: string;
  descriptionPlain?: string;
  version?: string;
  origin?: VaultOrigin;
  /** Required when origin is 'IMPORT': the candidate's SPDX id, the SHA256 it is pinned to,
   *  the digest OBSERVED from the trusted fetch/trial receipt (must equal the pin), and the
   *  captured licence/NOTICE text. Runtime licence enforcement refuses a non-permissive,
   *  unpinned, pin-unverified, or notice-undischarged import. */
  importLicence?: {
    spdx: string | null;
    pinnedSha256?: string | null;
    observed?: ImportObservation | null;
    licenceText?: string | null;
    noticeText?: string | null;
    upstreamHasNoNotice?: boolean | null;
    copyrightHolder?: string | null;
    sourceUrl?: string | null;
  };
  graduated: boolean;
  contributorWatermark?: string;
  lifecycle?: VaultLifecycleLink;
  promotedBy?: string;
}

export class VaultPromotionError extends Error {}

// CUSTOMER DATA NEVER ENTERS THE VAULT. A Vault entry is capability metadata only; these are the shapes of
// customer data most likely to leak in through a free-text description or a display name (a brief copied
// from a customer conversation). A match refuses the promotion — it is never silently stripped, so the
// caller sees exactly why and supplies a clean capability description instead.
const CUSTOMER_DATA_PATTERNS: Array<{ id: string; pattern: RegExp }> = [
  { id: 'email address', pattern: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i },
  { id: 'phone number', pattern: /(?:\+?\d{1,2}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/ },
  { id: 'payment card number', pattern: /\b(?:\d[ -]?){13,16}\b/ },
  { id: 'SSN', pattern: /\b\d{3}-\d{2}-\d{4}\b/ },
];

/** Returns the customer-data kinds found in a would-be Vault field (empty = clean). Exported for proof. */
export function detectCustomerData(value: string): string[] {
  return CUSTOMER_DATA_PATTERNS.filter(({ pattern }) => pattern.test(value)).map(({ id }) => id);
}

/** Promote a GRADUATED capability into the Vault (STAGED). Throws if not graduated or if customer data is present. */
export function promoteToVault(input: PromoteInput, at: string = new Date().toISOString()): VaultEntry {
  if (!input.graduated) throw new VaultPromotionError('only a GRADUATED capability may be promoted to the Vault');
  // Runtime licence boundary: an IMPORT must be a permissive licence pinned by SHA256.
  // AGPL/GPL (copyleft), LGPL/MPL (weak-copyleft) and unknown licences never import —
  // they are refused here, not merely in docs. CapabilityImportRefused propagates.
  //
  // Fired whenever the promotion is labelled IMPORT OR any importLicence is supplied, so a
  // caller cannot skip the gate by passing licence data under a non-IMPORT origin. This is
  // necessary-not-sufficient: the vault cannot derive provenance, so whatever ingests
  // EXTERNAL code must classify it as IMPORT and supply importLicence (route-level; a
  // caller that both omits importLicence and mislabels external code as SOLOMON_ACQUIRED
  // is a provenance gap this boundary alone cannot close — see PR #428 thread on C6).
  let importPin: VaultEntry['importPin'] | undefined;
  if ((input.origin ?? 'SOLOMON_ACQUIRED') === 'IMPORT' || input.importLicence !== undefined) {
    const decision = enforceCapabilityImport({
      spdx: input.importLicence?.spdx ?? null,
      pinnedSha256: input.importLicence?.pinnedSha256 ?? null,
      observed: input.importLicence?.observed ?? null,
      licenceText: input.importLicence?.licenceText ?? null,
      noticeText: input.importLicence?.noticeText ?? null,
      upstreamHasNoNotice: input.importLicence?.upstreamHasNoNotice ?? null,
      copyrightHolder: input.importLicence?.copyrightHolder ?? null,
      sourceUrl: input.importLicence?.sourceUrl ?? null,
      name: input.displayName,
    });
    // Retain the VERIFIED pin WITH its provenance on the entry. enforce threw above unless
    // the pin equalled a provenance-tagged observed digest, so this records proven, named
    // bytes — not a bare hash.
    const obs = input.importLicence?.observed;
    if (decision.mayImport && obs) {
      importPin = {
        spdx: decision.spdx,
        sha256: normaliseSha256Pin(obs.sha256),
        source: obs.source,
        artifact: obs.artifact,
        ...(obs.receiptId ? { receiptId: obs.receiptId } : {}),
      };
    }
  }
  const leaked = detectCustomerData([input.capabilityId, input.displayName, input.descriptionPlain ?? '', input.contributorWatermark ?? ''].join('\n'));
  if (leaked.length > 0) {
    throw new VaultPromotionError(`customer data never enters the Vault — refused (${leaked.join(', ')} detected). Promote a clean capability description.`);
  }
  const contributor = input.contributorWatermark;
  return {
    vaultId: randomUUID(),
    capabilityId: input.capabilityId,
    displayName: input.displayName,
    descriptionPlain: input.descriptionPlain ?? '',
    version: input.version ?? '1.0.0',
    status: 'STAGED',
    origin: input.origin ?? 'SOLOMON_ACQUIRED',
    graduated: true,
    customerDataIncluded: false,
    noPriceIncreaseFromContribution: true,
    ownership: {
      assignedTo: 'SOLOMON_ENTERPRISES_LLC',
      proprietaryToRoninSole: false,
      reconciledWithJV: false,
      notePlain: 'Solomon-derived — owned by Solomon Enterprises LLC (Ronin 50% + Orosolu 50%), not Ronin-sole. Reconcile before canonizing.',
    },
    watermark: {
      roninWatermark: 'Ronin Inc.',
      contributorWatermark: contributor,
      creditPlain: contributor ? `Contributed by ${contributor}; canon governed by Ronin Inc.` : 'Governed by Ronin Inc.',
      priceIncreaseAllowed: false,
    },
    promotedAt: at,
    updatedAt: at,
    ...(input.lifecycle ? { lifecycle: { ...input.lifecycle } } : {}),
    ...(input.promotedBy?.trim() ? { promotedBy: input.promotedBy.trim() } : {}),
    ...(importPin ? { importPin } : {}),
  };
}

/** A contribution NEVER lets Ronin charge more. */
export function canChargeAdditionalPriceForVaultContribution(_entry: VaultEntry): false { return false; }

export function hasRequiredWatermarks(entry: VaultEntry): boolean {
  return entry.watermark.roninWatermark === 'Ronin Inc.' && entry.watermark.priceIncreaseAllowed === false;
}

/** Canon is allowed only when graduated, no customer data, no price increase, watermarked, AND JV-reconciled. */
export function canCanonize(entry: VaultEntry): { ok: boolean; blockers: string[] } {
  const blockers: string[] = [];
  if (!entry.graduated) blockers.push('not graduated');
  if (entry.customerDataIncluded !== false) blockers.push('customer data present');
  if (entry.noPriceIncreaseFromContribution !== true) blockers.push('price-increase flag set');
  if (!hasRequiredWatermarks(entry)) blockers.push('missing watermarks');
  if (!entry.ownership.reconciledWithJV) blockers.push('ownership not reconciled with the Solomon Enterprises LLC JV — a Company asset cannot be canonized (esp. not as Ronin-sole) until reconciled');
  return { ok: blockers.length === 0, blockers };
}

/** Governed reconciliation — a founder/Kingmaker step confirms JV ownership so canon can proceed. */
export function reconcileOwnership(entry: VaultEntry, decision: { keepWithCompany: boolean; notePlain: string }, at: string = new Date().toISOString()): VaultEntry {
  return {
    ...entry,
    ownership: {
      assignedTo: decision.keepWithCompany ? 'SOLOMON_ENTERPRISES_LLC' : 'RONIN_INC',
      proprietaryToRoninSole: !decision.keepWithCompany,
      reconciledWithJV: true,
      notePlain: decision.notePlain,
    },
    updatedAt: at,
  };
}

// ── Vault graduation transitions: STAGED → APPROVED → CANON → RELEASED ──────
//
// promoteToVault only ever STAGES. These are the governed steps that move an entry forward:
//   * approveVaultEntry   STAGED   → APPROVED  — an authenticated approver who is NOT the promoter.
//   * canonizeVaultEntry  APPROVED → CANON     — only behind canCanonize (JV ownership reconciled,
//                                                 watermarked, no customer data, no price increase).
//   * releaseVaultEntry   CANON    → RELEASED  — an authenticated releaser who is NOT the promoter.
// Separation of duties reuses the proven `decideApproval` primitive rather than re-deriving it. These are
// pure: they return the next entry (or a refusal) and the caller persists + audits it.

/** TENANT_MISMATCH: a lifecycle-linked entry may only be moved from the tenant whose lifecycle produced it. */
export type VaultTransitionRefusal = ApprovalRefusalCode | 'ILLEGAL_TRANSITION' | 'CANON_BLOCKED' | 'TENANT_MISMATCH';
export type VaultTransitionResult =
  | { ok: true; entry: VaultEntry; fromStatus: VaultStatus; gateReason: string }
  | { ok: false; code: VaultTransitionRefusal; reason: string; blockers?: string[] };

function vaultSubject(entry: VaultEntry, pendingFrom: VaultStatus): ApprovalSubject {
  return {
    actionState: entry.status === pendingFrom ? 'PendingApproval' : entry.status === 'DEPRECATED' ? 'Rejected' : 'Completed',
    // An entry with no recorded promoter was STAGED by the autonomous acquisition loop — that system
    // identity is the requester, so it can never approve or release its own promotion.
    requestedBy: entry.promotedBy ?? 'system-capability-acquisition-loop',
    capacityDecision: 'proceed',
    policyDecision: 'requires_approval',
    approvalState: entry.status === pendingFrom ? 'pending' : entry.status === 'DEPRECATED' ? 'rejected' : 'approved',
  };
}

function gatedStep(entry: VaultEntry, from: VaultStatus, approver: ApprovalIdentity | null): { ok: true; reason: string } | { ok: false; code: VaultTransitionRefusal; reason: string } {
  if (entry.status !== from) {
    // Still run identity first so an unauthenticated caller learns nothing about entry state.
    if (!approver?.approverId?.trim()) return { ok: false, code: 'APPROVER_NOT_AUTHENTICATED', reason: 'An authenticated identity is required.' };
    return { ok: false, code: 'ILLEGAL_TRANSITION', reason: `Vault entry is ${entry.status}; this step requires ${from}.` };
  }
  const gate = decideApproval({ identity: approver, subject: vaultSubject(entry, from) });
  return gate.permitted ? { ok: true, reason: gate.reason } : { ok: false, code: gate.code, reason: gate.reason };
}

export function approveVaultEntry(entry: VaultEntry, approver: ApprovalIdentity | null, at: string = new Date().toISOString()): VaultTransitionResult {
  const step = gatedStep(entry, 'STAGED', approver);
  if (!step.ok) return step;
  return { ok: true, fromStatus: 'STAGED', gateReason: step.reason, entry: { ...entry, status: 'APPROVED', approvedBy: approver!.approverId, approvedAt: at, updatedAt: at } };
}

export function canonizeVaultEntry(entry: VaultEntry, actor: ApprovalIdentity | null, at: string = new Date().toISOString()): VaultTransitionResult {
  if (!actor?.approverId?.trim()) return { ok: false, code: 'APPROVER_NOT_AUTHENTICATED', reason: 'Canonization requires an authenticated identity.' };
  if (entry.status !== 'APPROVED') return { ok: false, code: 'ILLEGAL_TRANSITION', reason: `Vault entry is ${entry.status}; canon requires APPROVED.` };
  // The JV ownership rule is preserved: canon stays behind canCanonize, unchanged.
  const canon = canCanonize(entry);
  if (!canon.ok) return { ok: false, code: 'CANON_BLOCKED', reason: `Canon blocked: ${canon.blockers.join('; ')}`, blockers: canon.blockers };
  return { ok: true, fromStatus: 'APPROVED', gateReason: 'canCanonize passed (graduated, watermarked, no customer data, no price increase, JV-reconciled)', entry: { ...entry, status: 'CANON', canonizedBy: actor.approverId, canonizedAt: at, updatedAt: at } };
}

export function releaseVaultEntry(entry: VaultEntry, releaser: ApprovalIdentity | null, at: string = new Date().toISOString()): VaultTransitionResult {
  const step = gatedStep(entry, 'CANON', releaser);
  if (!step.ok) return step;
  // Re-check the canon invariants at the moment of release: nothing about the entry may have drifted.
  const canon = canCanonize(entry);
  if (!canon.ok) return { ok: false, code: 'CANON_BLOCKED', reason: `Release blocked: ${canon.blockers.join('; ')}`, blockers: canon.blockers };
  return { ok: true, fromStatus: 'CANON', gateReason: step.reason, entry: { ...entry, status: 'RELEASED', releasedBy: releaser!.approverId, releasedAt: at, updatedAt: at } };
}

// ── Durable store (mirrors capability-acquisition-loop.ts adapters) ──────────
// Append-only: an update appends the entry's next version; readers keep the LAST version per vaultId, so the
// JSONL remains a durable, replayable history of every transition rather than being rewritten in place.
export interface VaultStore {
  add(entry: VaultEntry): void;
  /** Persist the next version of an existing entry (same vaultId). Throws if the vaultId is unknown. */
  update(entry: VaultEntry): void;
  get(vaultId: string): VaultEntry | undefined;
  list(): VaultEntry[];
  countByStatus(): Record<string, number>;
}

function tally(rows: VaultEntry[]): Record<string, number> {
  const c: Record<string, number> = {};
  for (const r of rows) c[r.status] = (c[r.status] ?? 0) + 1;
  return c;
}
/** Latest version per vaultId, in first-promotion order. */
function latestVersions(rows: VaultEntry[]): VaultEntry[] {
  const order: string[] = [];
  const latest = new Map<string, VaultEntry>();
  for (const r of rows) {
    if (!latest.has(r.vaultId)) order.push(r.vaultId);
    latest.set(r.vaultId, r);
  }
  return order.map((id) => latest.get(id)!);
}
function readJsonl(path: string): VaultEntry[] {
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); } catch { return []; } // no file yet
  const out: VaultEntry[] = [];
  let damaged = false;
  // Parse record-by-record: keep every valid line and skip only the damaged (usually truncated trailing) one,
  // instead of discarding ALL records when any single line throws — that would hide every promoted capability.
  for (const line of raw.split('\n')) {
    if (!line) continue; // blank line / trailing newline
    try { out.push(JSON.parse(line) as VaultEntry); } catch { damaged = true; }
  }
  // Repair: rewrite only the valid records so a subsequent append starts on a clean newline boundary
  // instead of concatenating onto a partial line (which would corrupt the appended record too).
  if (damaged) {
    try { writeFileSync(path, out.map((r) => JSON.stringify(r) + '\n').join(''), 'utf8'); } catch { /* read-only fs: recovered rows still returned in-memory */ }
  }
  return out;
}

function requireKnown(rows: VaultEntry[], entry: VaultEntry): void {
  if (!rows.some((r) => r.vaultId === entry.vaultId)) throw new VaultPromotionError(`unknown vault entry ${entry.vaultId} — promote before updating`);
}

export function createMemoryVault(): VaultStore {
  const rows: VaultEntry[] = [];
  return {
    add: (e) => { rows.push(e); },
    update: (e) => { requireKnown(rows, e); rows.push(e); },
    get: (id) => latestVersions(rows).find((r) => r.vaultId === id),
    list: () => latestVersions(rows),
    countByStatus: () => tally(latestVersions(rows)),
  };
}

export function vaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.SOLOMON_VAULT_DIR ? resolve(env.SOLOMON_VAULT_DIR) : resolve(process.cwd(), 'data', 'capability-vault');
}
export function createFileVault(dir: string = vaultDataDir()): VaultStore {
  const path = join(dir, 'vault.jsonl');
  const rows: VaultEntry[] = readJsonl(path);
  const append = (e: VaultEntry) => { rows.push(e); mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, JSON.stringify(e) + '\n', 'utf8'); };
  return {
    add: append,
    update: (e) => { requireKnown(rows, e); append(e); },
    get: (id) => latestVersions(rows).find((r) => r.vaultId === id),
    list: () => latestVersions(rows),
    countByStatus: () => tally(latestVersions(rows)),
  };
}

// ── ONE PROCESS-WIDE VAULT ──────────────────────────────────────────────────────────────────────
//
// /api/vault, /api/capability-acquisition and the Kingmaker build worker each used to open their own
// createFileVault() over the SAME vault.jsonl. Each handle caches the rows it read at construction, so an entry
// promoted through one route was invisible to another until a restart (and a transition applied through a stale
// handle was checked against stale state). Every in-process caller now takes the one shared handle for its
// directory. The map is keyed by the resolved vault directory, so a test that points SOLOMON_VAULT_DIR elsewhere
// gets its own shared handle; setSharedVault lets a test inject a store (e.g. createMemoryVault()).
const sharedVaults = new Map<string, VaultStore>();

export function getSharedVault(dir: string = vaultDataDir()): VaultStore {
  const key = resolve(dir);
  let store = sharedVaults.get(key);
  if (!store) {
    store = createFileVault(key);
    sharedVaults.set(key, store);
  }
  return store;
}

/** Test seam: inject the store the shared accessor returns for a directory (default: the configured one). */
export function setSharedVault(store: VaultStore, dir: string = vaultDataDir()): void {
  sharedVaults.set(resolve(dir), store);
}

/** Test seam: forget every shared handle (the next getSharedVault re-reads the JSONL). */
export function resetSharedVaults(): void {
  sharedVaults.clear();
}

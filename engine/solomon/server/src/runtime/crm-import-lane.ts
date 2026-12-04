// ── CRM IMPORT LANE — the operator plan's MAP step, made real ─────────────────────────────────────
//
// Solomon is attached to the operator's CRM as its brain, so an import is: rows from ANY source →
// MAPPED (structured-source-mapping, driven by a spec Solomon proposes from the headers) → the CRM's
// own import tool as a DRY RUN (the CRM owns validation + dedupe; its per-row result IS the diff) →
// the operator confirms → the SAME records are committed → a ledger receipt with the approver.
//
// Doctrine:
//  - The CRM owns truth. Solomon never dedupes or validates against its own copy; it asks the CRM.
//  - Nothing is written without confirmation. propose = dry run only; commit needs the proposal id,
//    the same tenant, and is single-use.
//  - Never fabricated, never silent. Unmapped headers, dropped rows, and sanitised values are all
//    reported; a row the mapper cannot use is skipped with its source row number.
//  - One bad row never blocks the batch: every record is sanitised to the CRM tool's schema first
//    (an invalid status or an over-long field would otherwise reject the whole call).

import { randomUUID } from 'node:crypto';
import { applyMappingSpec, type MappingSpec } from './structured-source-mapping.js';
import {
  resolveRoninCrm,
  RONIN_CONTACT_STATUSES,
  RONIN_CRM_CONNECT_HINT,
  RONIN_CRM_LABEL,
  RONIN_IMPORT_MAX,
  type RoninContactRecord,
  type RoninContactStatus,
  type RoninCrm,
  type RoninImportResult,
  type RoninImportRow,
} from './ronin-crm-mcp.js';
import { executeGeneralProposal, recordGeneralProposalCommitted } from './general-proposal-executor.js';

// ── Header → field spec proposal ─────────────────────────────────────────────────────────────────

type ContactField = 'name' | 'email' | 'phone' | 'status' | 'tags' | 'source';

/** Header synonyms, normalised (lowercase, non-alphanumerics → single spaces). Order = preference. */
const HEADER_SYNONYMS: Record<ContactField, string[]> = {
  name: ['name', 'full name', 'fullname', 'contact name', 'contact', 'customer name', 'customer', 'client name', 'client', 'lead name', 'business name', 'company'],
  email: ['email', 'e mail', 'email address', 'e mail address', 'mail', 'primary email'],
  phone: ['phone', 'phone number', 'mobile', 'mobile phone', 'mobile number', 'cell', 'cell phone', 'telephone', 'tel', 'primary phone', 'number'],
  status: ['status', 'lead status', 'stage', 'lifecycle stage', 'lifecycle'],
  tags: ['tags', 'tag', 'labels', 'label', 'segments', 'groups'],
  source: ['source', 'lead source', 'origin', 'channel'],
};
const FIRST_NAME = ['first name', 'firstname', 'first', 'given name'];
const LAST_NAME = ['last name', 'lastname', 'last', 'surname', 'family name'];
/** The synthetic column the first+last pre-pass writes, so the spec can map it like any other. */
const JOINED_NAME_COLUMN = '__solomon_joined_name';

/** The CRM tool's limits (import_contacts inputSchema). Anything longer rejects the WHOLE call. */
const FIELD_MAX: Record<ContactField, number> = { name: 120, email: 200, phone: 40, status: 20, tags: 200, source: 60 };

function normHeader(h: string): string {
  return String(h ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export interface ContactSpecProposal {
  spec: MappingSpec;
  /** Which source header feeds each CRM field (or "first + last" for the joined name). */
  mapping: Partial<Record<ContactField, string>>;
  /** Source headers the spec does not use — shown to the operator, never silently dropped. */
  unmappedHeaders: string[];
  /** False when no identifying column (name / email / phone) was found — the import cannot proceed. */
  usable: boolean;
  /** When a first+last pair was joined into the name. */
  joinedName: { first: string; last: string } | null;
}

/** Propose a mapping spec from source headers, deterministically. No model; same headers → same spec. */
export function proposeContactMappingSpec(headers: string[]): ContactSpecProposal {
  const byNorm = new Map<string, string>();
  for (const h of headers) { const n = normHeader(h); if (n && !byNorm.has(n)) byNorm.set(n, h); }
  const used = new Set<string>();
  const pick = (candidates: string[]): string | undefined => {
    for (const c of candidates) { const h = byNorm.get(c); if (h && !used.has(h)) { used.add(h); return h; } }
    return undefined;
  };

  const mapping: Partial<Record<ContactField, string>> = {};
  let joinedName: ContactSpecProposal['joinedName'] = null;
  // Specific fields first so a generic synonym ("number", "contact") cannot steal them.
  for (const field of ['email', 'phone', 'status', 'tags', 'source'] as ContactField[]) {
    const h = pick(HEADER_SYNONYMS[field]);
    if (h) mapping[field] = h;
  }
  const first = pick(FIRST_NAME);
  const last = pick(LAST_NAME);
  const full = pick(HEADER_SYNONYMS.name);
  if (full) { mapping.name = full; if (first) used.delete(first); if (last) used.delete(last); }
  else if (first || last) { joinedName = { first: first ?? '', last: last ?? '' }; mapping.name = [first, last].filter(Boolean).join(' + '); }

  const fields: MappingSpec['fields'] = [];
  const add = (to: ContactField, from: string | undefined, transforms: MappingSpec['fields'][number]['transforms']) => {
    if (from) fields.push({ to, from, transforms });
  };
  add('name', joinedName ? JOINED_NAME_COLUMN : mapping.name, ['collapseSpace', 'nonEmpty']);
  add('email', mapping.email, ['trim', 'lower', 'nonEmpty']);
  add('phone', mapping.phone, ['trim', 'nonEmpty']);
  add('status', mapping.status, ['trim', 'lower', 'nonEmpty']);
  add('tags', mapping.tags, ['collapseSpace', 'nonEmpty']);
  add('source', mapping.source, ['collapseSpace', 'nonEmpty']);

  return {
    spec: { id: 'solomon-crm-contacts-v1', description: 'Source rows → Ronin CRM contacts (import_contacts)', fields },
    mapping,
    unmappedHeaders: headers.filter((h) => !used.has(h) && normHeader(h)),
    usable: Boolean(mapping.name || mapping.email || mapping.phone),
    joinedName,
  };
}

// ── Sanitise to the CRM tool schema ──────────────────────────────────────────────────────────────

const STATUS_ALIASES: Record<string, RoninContactStatus> = {
  lead: 'lead', prospect: 'lead', new: 'lead', open: 'lead',
  active: 'active', engaged: 'active', 'in progress': 'active',
  customer: 'customer', client: 'customer', won: 'customer',
  archived: 'archived', inactive: 'archived', lost: 'archived', closed: 'archived',
};

/** Make one mapped record safe for the CRM tool: known status or none, every field within its limit. */
export function sanitizeContactRecord(raw: Record<string, unknown>): { record: RoninContactRecord; notes: string[] } {
  const notes: string[] = [];
  const record: RoninContactRecord = {};
  for (const field of ['name', 'email', 'phone', 'tags', 'source'] as const) {
    const v = raw[field];
    if (v == null || v === '') continue;
    const s = String(v);
    if (s.length > FIELD_MAX[field]) notes.push(`${field} truncated to ${FIELD_MAX[field]} characters`);
    record[field] = s.slice(0, FIELD_MAX[field]);
  }
  if (raw.status != null && raw.status !== '') {
    const status = STATUS_ALIASES[normHeader(String(raw.status))];
    if (status && (RONIN_CONTACT_STATUSES as readonly string[]).includes(status)) record.status = status;
    else notes.push(`status "${String(raw.status).slice(0, 30)}" is not a CRM status — left unset (the CRM defaults to lead)`);
  }
  return { record, notes };
}

// ── Map rows → records, keeping each record's SOURCE row number ─────────────────────────────────

export interface MappedContacts {
  records: RoninContactRecord[];
  /** records[i] came from source row sourceRows[i] (1-based, data rows only). */
  sourceRows: number[];
  /** Source rows the mapper could not use, with why. */
  dropped: Array<{ sourceRow: number; reason: string }>;
  /** Per-source-row sanitisation notes. */
  notes: Array<{ sourceRow: number; note: string }>;
}

export function mapContactRows(rows: Array<Record<string, unknown>>, proposal: ContactSpecProposal): MappedContacts {
  const out: MappedContacts = { records: [], sourceRows: [], dropped: [], notes: [] };
  rows.forEach((row, index) => {
    const sourceRow = index + 1;
    const prepared = proposal.joinedName
      ? { ...row, [JOINED_NAME_COLUMN]: [row[proposal.joinedName.first], row[proposal.joinedName.last]].map((v) => String(v ?? '').trim()).filter(Boolean).join(' ') }
      : row;
    const mapped = applyMappingSpec([prepared], proposal.spec);
    const rec = mapped.mapped[0] as Record<string, unknown> | undefined;
    if (!rec || !(rec.name || rec.email || rec.phone)) {
      out.dropped.push({ sourceRow, reason: mapped.warnings[0]?.replace(/^row \d+: /, '') ?? 'no name, email, or phone after mapping' });
      return;
    }
    const { record, notes } = sanitizeContactRecord(rec);
    notes.forEach((note) => out.notes.push({ sourceRow, note }));
    out.records.push(record);
    out.sourceRows.push(sourceRow);
  });
  return out;
}

// ── Run against the CRM in ≤500-record chunks, re-numbering rows to SOURCE rows ─────────────────

export interface CrmImportRow { sourceRow: number; outcome: RoninImportRow['outcome']; name?: string; contactId?: string; existingId?: string; matchedOn?: 'email' | 'phone'; reason?: string }
export interface CrmImportTotals { create: number; created: number; duplicates: number; skipped: number; dropped: number }

async function runChunked(crm: RoninCrm, mapped: MappedContacts, dryRun: boolean, source: string): Promise<{ rows: CrmImportRow[]; totals: CrmImportTotals; errors: string[] }> {
  const rows: CrmImportRow[] = [];
  const totals: CrmImportTotals = { create: 0, created: 0, duplicates: 0, skipped: 0, dropped: mapped.dropped.length };
  const errors: string[] = [];
  for (let start = 0; start < mapped.records.length; start += RONIN_IMPORT_MAX) {
    const chunk = mapped.records.slice(start, start + RONIN_IMPORT_MAX);
    const result: RoninImportResult = await crm.importContacts(chunk, { dryRun, source });
    totals.create += result.wouldCreate;
    totals.created += result.created;
    totals.duplicates += result.duplicates;
    totals.skipped += result.skipped;
    errors.push(...(result.errors ?? []));
    for (const r of result.rows ?? []) {
      const sourceRow = mapped.sourceRows[start + r.row - 1] ?? start + r.row;
      rows.push({ sourceRow, outcome: r.outcome, ...('name' in r ? { name: r.name } : {}), ...('contactId' in r && r.contactId ? { contactId: r.contactId } : {}), ...('existingId' in r ? { existingId: r.existingId, matchedOn: r.matchedOn } : {}), ...('reason' in r ? { reason: r.reason } : {}) });
    }
  }
  return { rows, totals, errors };
}

// ── CSV source (the common case: an export the operator hands Solomon) ──────────────────────────

/** RFC-4180-ish parse (quoted fields, embedded commas/newlines, "" escapes) → headers + keyed rows. */
export function rowsFromCsv(text: string): { headers: string[]; rows: Array<Record<string, string>> } {
  const s = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const table: string[][] = []; let row: string[] = []; let field = ''; let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else inQ = false; } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); table.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); table.push(row); }
  const nonBlank = table.filter((r) => r.some((cell) => cell.trim()));
  if (nonBlank.length === 0) return { headers: [], rows: [] };
  const headers = nonBlank[0].map((h) => h.trim());
  const rows = nonBlank.slice(1).map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? '').trim()])));
  return { headers, rows };
}

// ── Propose (dry run) → commit (confirmed) ───────────────────────────────────────────────────────

export interface CrmImportPreview {
  proposalId: string;
  crm: string;
  sourceLabel: string;
  mapping: ContactSpecProposal['mapping'];
  unmappedHeaders: string[];
  totals: CrmImportTotals;
  rows: CrmImportRow[];
  dropped: MappedContacts['dropped'];
  notes: MappedContacts['notes'];
  summaryPlain: string;
  expiresAt: string;
}

export type CrmImportProposeResult =
  | { ok: true; preview: CrmImportPreview }
  | { ok: false; code: 'NOT_CONNECTED' | 'UNMAPPABLE' | 'EMPTY' | 'REFUSED' | 'CRM_ERROR'; reason: string };

interface PendingImport {
  tenantId: string;
  requestedBy: string;
  ledgerProposalId: string;
  mapped: MappedContacts;
  sourceLabel: string;
  preview: CrmImportPreview;
  expiresAtMs: number;
}

const PROPOSAL_TTL_MS = 30 * 60 * 1000;
const pending = new Map<string, PendingImport>();

let crmResolver: (tenantId: string) => RoninCrm | null = (tenantId) => resolveRoninCrm(tenantId);
/** Test hook: inject the CRM (a fake MCP) without env/network. Pass null to restore. */
export function __setCrmImportResolverForTests(fn: ((tenantId: string) => RoninCrm | null) | null): void {
  crmResolver = fn ?? ((tenantId) => resolveRoninCrm(tenantId));
  pending.clear();
}

/**
 * Map rows from any source and ask the attached CRM for the diff. Writes NOTHING. Returns a preview
 * the operator reads, and a proposal id only commitCrmImport can spend.
 */
export async function proposeCrmImport(input: {
  tenantId: string;
  requestedBy: string;
  rows: Array<Record<string, unknown>>;
  headers?: string[];
  sourceLabel: string;
}): Promise<CrmImportProposeResult> {
  const crm = crmResolver(input.tenantId);
  if (!crm) return { ok: false, code: 'NOT_CONNECTED', reason: `No CRM is attached for this tenant yet, so there is nowhere to import to. To connect ${RONIN_CRM_LABEL}: ${RONIN_CRM_CONNECT_HINT}` };
  if (!Array.isArray(input.rows) || input.rows.length === 0) return { ok: false, code: 'EMPTY', reason: 'The source has no data rows.' };

  const headers = input.headers?.length ? input.headers : [...new Set(input.rows.flatMap((r) => Object.keys(r ?? {})))];
  const spec = proposeContactMappingSpec(headers);
  if (!spec.usable) return { ok: false, code: 'UNMAPPABLE', reason: `None of the columns (${headers.slice(0, 12).join(', ')}) is a name, email, or phone — nothing identifies a contact.` };

  const mapped = mapContactRows(input.rows, spec);
  if (mapped.records.length === 0) return { ok: false, code: 'EMPTY', reason: `All ${input.rows.length} row(s) were dropped by the mapping — none has a name, email, or phone.` };

  const proposal = executeGeneralProposal({
    category: 'crm',
    provider: 'ronin-crm-mcp',
    action: 'import',
    args: { fullName: `${mapped.records.length} contact(s) from ${input.sourceLabel}` },
    requestedBy: input.requestedBy,
    tenantId: input.tenantId,
    userId: input.requestedBy,
  });
  if (proposal.status !== 'PROPOSED') return { ok: false, code: 'REFUSED', reason: 'reason' in proposal ? String(proposal.reason) : 'The governed proposal was refused.' };

  let dry;
  try {
    dry = await runChunked(crm, mapped, true, 'solomon-import');
  } catch (error) {
    return { ok: false, code: 'CRM_ERROR', reason: error instanceof Error ? error.message : String(error) };
  }

  const proposalId = `crm-import:${randomUUID()}`;
  const expiresAtMs = Date.now() + PROPOSAL_TTL_MS;
  const t = dry.totals;
  const preview: CrmImportPreview = {
    proposalId,
    crm: crm.label,
    sourceLabel: input.sourceLabel,
    mapping: spec.mapping,
    unmappedHeaders: spec.unmappedHeaders,
    totals: t,
    rows: dry.rows,
    dropped: mapped.dropped,
    notes: mapped.notes,
    summaryPlain: `From ${input.sourceLabel}: ${t.create} new contact(s) to add to ${crm.label}, ${t.duplicates} already there, `
      + `${t.skipped + t.dropped} skipped. Nothing has been written — confirm to add the ${t.create}.`,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
  pending.set(proposalId, { tenantId: input.tenantId, requestedBy: input.requestedBy, ledgerProposalId: proposal.proposalId, mapped, sourceLabel: input.sourceLabel, preview, expiresAtMs });
  return { ok: true, preview };
}

export type CrmImportCommitResult =
  | { ok: true; created: number; duplicates: number; skipped: number; previewedCreate: number; drift: boolean; rows: CrmImportRow[]; ledgerReceipt: string; summaryPlain: string }
  | { ok: false; code: 'UNKNOWN_PROPOSAL' | 'EXPIRED' | 'WRONG_TENANT' | 'NOT_CONNECTED' | 'CRM_ERROR'; reason: string; ledgerReceipt?: string };

/**
 * The operator confirmed: commit exactly the previewed records. Single-use and tenant-bound. The CRM
 * re-dedupes at commit, so a contact added between preview and confirm is reported as a duplicate
 * (drift=true), never double-created. A failure records a FAILED receipt — never a fake success.
 */
export async function commitCrmImport(input: { tenantId: string; approvedBy: string; proposalId: string }): Promise<CrmImportCommitResult> {
  const p = pending.get(input.proposalId);
  if (!p) return { ok: false, code: 'UNKNOWN_PROPOSAL', reason: 'No pending import with that id — it was already committed, or never proposed.' };
  if (p.tenantId !== input.tenantId) return { ok: false, code: 'WRONG_TENANT', reason: 'That import was proposed for a different tenant.' };
  pending.delete(input.proposalId); // single-use, even when the commit below fails
  if (Date.now() > p.expiresAtMs) return { ok: false, code: 'EXPIRED', reason: 'That preview expired — propose the import again so the diff is current.' };

  const crm = crmResolver(input.tenantId);
  if (!crm) return { ok: false, code: 'NOT_CONNECTED', reason: 'The CRM is no longer attached for this tenant.' };

  try {
    const done = await runChunked(crm, p.mapped, false, 'solomon-import');
    const t = done.totals;
    const drift = t.created !== p.preview.totals.create;
    const receipt = recordGeneralProposalCommitted({
      tenantId: input.tenantId,
      kind: 'connector-apply',
      adapterId: 'ronin-crm-mcp',
      naturalLanguageRequest: `CRM import from ${p.sourceLabel}: ${t.created} created`,
      approvedBy: input.approvedBy,
      result: 'EXECUTED_OK',
      reason: `Imported ${t.created} contact(s) into ${crm.label} (${t.duplicates} duplicate, ${t.skipped + t.dropped} skipped); proposal ${p.ledgerProposalId}${drift ? `; previewed ${p.preview.totals.create}, the CRM changed in between` : ''}.`,
    });
    return {
      ok: true, created: t.created, duplicates: t.duplicates, skipped: t.skipped + t.dropped,
      previewedCreate: p.preview.totals.create, drift, rows: done.rows, ledgerReceipt: receipt.actionId,
      summaryPlain: `Added ${t.created} contact(s) to ${crm.label}.${drift ? ` (The preview said ${p.preview.totals.create}; the CRM changed in between, so the rest were already there.)` : ''} Ledger receipt ${receipt.actionId}.`,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const receipt = recordGeneralProposalCommitted({
      tenantId: input.tenantId, kind: 'connector-apply', adapterId: 'ronin-crm-mcp',
      naturalLanguageRequest: `CRM import from ${p.sourceLabel}`, approvedBy: input.approvedBy, result: 'EXECUTED_FAILED', reason,
    });
    return { ok: false, code: 'CRM_ERROR', reason, ledgerReceipt: receipt.actionId };
  }
}

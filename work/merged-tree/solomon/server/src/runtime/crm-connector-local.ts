// ── LOCAL CRM BINDING — the first concrete CrmConnector ───────────────────────
//
// The operator's own CRM (Ronin / Orosolu), backed by durable local tables (crm_leads /
// crm_lead_notes / crm_lead_writebacks). It is the reference adapter over the agnostic spine
// (crm-connector.ts): the map's "Accept target" upserts a lead here, the operator's note-reports
// land here as commands, the fulfilment loop pulls the pending ones, and results are written back.
//
// Persistence is behind an injectable LeadStore seam, so the connector is:
//   • REAL in production — SqliteLeadStore over the governed storage (survives restarts).
//   • HERMETIC in tests — InMemoryLeadStore, no DB, no I/O.
// The connector re-applies sanitizeWriteBack as a second fail-closed guard, so even a mis-wired
// caller can never leak dev links / internal pricing onto a non-operator CRM.

import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import {
  assertBindingConsistent,
  registerCrmConnector,
  sanitizeWriteBack,
  type CrmBinding,
  type CrmConnector,
  type CrmLead,
  type LeadNote,
  type LeadUpsertInput,
  type OperableCrmConnector,
  type WriteBackResult,
} from './crm-connector.js';

/** The store trusts an ALREADY-VALIDATED tenant (the route boundary is the tenant authority via
 *  requireBoundTenantIdFromRequest); it only guards against an empty id, so the store stays pure and
 *  hermetically testable rather than re-checking the tenants table. */
function requireNonEmptyTenant(value: string): string {
  const t = String(value ?? '').trim();
  if (!t) throw new Error('LeadStore requires a tenantId (validate it at the route boundary).');
  return t;
}

/** One lead as the mission-breakdown review sidebar shows it: the lead, how many commands are still
 *  pending, and the latest outcome Solomon wrote back. */
export interface LeadReviewRow {
  lead: CrmLead;
  pendingNotes: number;
  lastWriteBack: WriteBackResult | null;
  /** When the record became a lead — "recent leads" orders by this, not by the last touch. */
  createdAt: string;
  updatedAt: string;
}

/** The persistence seam every LocalCrmConnector runs over. Synchronous (node:sqlite is sync);
 *  the connector adapts to the async CrmConnector interface. Scoped to one (tenant, crm). */
export interface LeadStore {
  readonly tenantId: string;
  /** Insert or update a lead (by its id) within a crm; returns the stored lead with its id. */
  upsertLead(crmId: string, lead: LeadUpsertInput): CrmLead;
  /** File a note-report against a lead. It starts UNPROCESSED (a pending command). */
  addNote(crmId: string, note: Omit<LeadNote, 'id'> & { id?: string }): LeadNote;
  /** Leads (with their oldest pending note) whose note-report still awaits dispatch, oldest first. */
  listPendingNotes(crmId: string): Array<{ lead: CrmLead; note: LeadNote }>;
  /** Mark a note dispatched so the fulfilment loop never re-runs it. */
  markNoteProcessed(crmId: string, noteId: string): void;
  /** Record a (already-sanitized) write-back for the mission surface to read. */
  recordWriteBack(result: WriteBackResult): void;
  /** Every lead + its pending-command count + latest outcome, newest first — the review sidebar. */
  listLeadsForReview(crmId: string): LeadReviewRow[];
}

// ── In-memory store (tests + a no-DB fallback) ────────────────────────────────

interface MemLead extends CrmLead { createdAt: string; updatedAt: string; }
interface MemNote extends LeadNote { crmId: string; processedAt: string | null; }

export class InMemoryLeadStore implements LeadStore {
  readonly tenantId: string;
  private leads = new Map<string, MemLead>(); // key: `${crmId}\x00${id}`
  private notes: MemNote[] = [];
  private writebacks: WriteBackResult[] = [];
  constructor(tenantId: string) { this.tenantId = requireNonEmptyTenant(tenantId); }
  private key(crmId: string, id: string): string { return `${crmId}\x00${id}`; }

  upsertLead(crmId: string, lead: LeadUpsertInput): CrmLead {
    const now = new Date().toISOString();
    const id = (lead.id && String(lead.id).trim()) || generateId('crmlead');
    const existing = this.leads.get(this.key(crmId, id));
    const stored: MemLead = { ...lead, id, crmId, createdAt: existing?.createdAt ?? now, updatedAt: now };
    this.leads.set(this.key(crmId, id), stored);
    return { ...stored };
  }
  addNote(crmId: string, note: Omit<LeadNote, 'id'> & { id?: string }): LeadNote {
    const id = (note.id && String(note.id).trim()) || generateId('crmnote');
    const stored: MemNote = {
      id, leadId: note.leadId, text: note.text, authorLabel: note.authorLabel,
      createdAt: note.createdAt || new Date().toISOString(), crmId, processedAt: null,
    };
    this.notes.push(stored);
    return { id: stored.id, leadId: stored.leadId, text: stored.text, authorLabel: stored.authorLabel, createdAt: stored.createdAt };
  }
  listPendingNotes(crmId: string): Array<{ lead: CrmLead; note: LeadNote }> {
    const pending = this.notes
      .filter((n) => n.crmId === crmId && n.processedAt === null)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    const out: Array<{ lead: CrmLead; note: LeadNote }> = [];
    for (const n of pending) {
      const lead = this.leads.get(this.key(crmId, n.leadId));
      if (!lead) continue; // orphan note (lead deleted) — skip
      out.push({ lead: { ...lead }, note: { id: n.id, leadId: n.leadId, text: n.text, authorLabel: n.authorLabel, createdAt: n.createdAt } });
    }
    return out;
  }
  markNoteProcessed(crmId: string, noteId: string): void {
    const n = this.notes.find((x) => x.crmId === crmId && x.id === noteId);
    if (n && n.processedAt === null) n.processedAt = new Date().toISOString();
  }
  recordWriteBack(result: WriteBackResult): void { this.writebacks.push({ ...result }); }
  /** Test inspection only. */
  _writebacks(): WriteBackResult[] { return this.writebacks.map((w) => ({ ...w })); }

  listLeadsForReview(crmId: string): LeadReviewRow[] {
    const rows: LeadReviewRow[] = [];
    for (const lead of this.leads.values()) {
      if (lead.crmId !== crmId) continue;
      const pendingNotes = this.notes.filter((n) => n.crmId === crmId && n.leadId === lead.id && n.processedAt === null).length;
      const wbs = this.writebacks.filter((w) => w.crmId === crmId && w.leadId === lead.id);
      rows.push({ lead: { ...lead }, pendingNotes, lastWriteBack: wbs.length ? { ...wbs[wbs.length - 1] } : null, createdAt: lead.createdAt, updatedAt: lead.updatedAt });
    }
    return rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  }
}

// ── SQLite store (production) ──────────────────────────────────────────────────

interface LeadRow {
  id: string; tenantId: string; crmId: string; name: string; business: string | null; phone: string | null;
  email: string | null; domain: string | null; lat: number | null; lng: number | null; locationLabel: string | null;
  accountRef: string | null; source: string | null; metaJson: string; createdAt: string; updatedAt: string;
}

function rowToLead(row: LeadRow): CrmLead {
  const lead: CrmLead = { id: row.id, crmId: row.crmId, name: row.name };
  if (row.business) lead.business = row.business;
  if (row.phone) lead.phone = row.phone;
  if (row.email) lead.email = row.email;
  if (row.domain) lead.domain = row.domain;
  if (row.lat != null || row.lng != null || row.locationLabel) {
    lead.location = {};
    if (row.lat != null) lead.location.lat = row.lat;
    if (row.lng != null) lead.location.lng = row.lng;
    if (row.locationLabel) lead.location.label = row.locationLabel;
  }
  if (row.accountRef) lead.accountRef = row.accountRef;
  if (row.source) lead.source = row.source;
  try { const m = JSON.parse(row.metaJson || '{}'); if (m && typeof m === 'object' && Object.keys(m).length) lead.meta = m; } catch { /* ignore malformed meta */ }
  return lead;
}

export class SqliteLeadStore implements LeadStore {
  readonly tenantId: string;
  constructor(tenantId: string) { this.tenantId = requireNonEmptyTenant(tenantId); }

  upsertLead(crmId: string, lead: LeadUpsertInput): CrmLead {
    const tenantId = this.tenantId;
    const id = (lead.id && String(lead.id).trim()) || generateId('crmlead');
    const now = new Date().toISOString();
    return getGovernanceStorage().transaction('crmUpsertLead', (db) => {
      const prior = db.prepare('SELECT createdAt FROM crm_leads WHERE tenantId = ? AND crmId = ? AND id = ?').get(tenantId, crmId, id) as { createdAt: string } | undefined;
      const createdAt = prior?.createdAt ?? now;
      db.prepare(`
        INSERT INTO crm_leads (id, tenantId, crmId, name, business, phone, email, domain, lat, lng, locationLabel, accountRef, source, metaJson, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenantId, crmId, id) DO UPDATE SET
          name=excluded.name, business=excluded.business, phone=excluded.phone, email=excluded.email,
          domain=excluded.domain, lat=excluded.lat, lng=excluded.lng, locationLabel=excluded.locationLabel,
          accountRef=excluded.accountRef, source=excluded.source, metaJson=excluded.metaJson, updatedAt=excluded.updatedAt
      `).run(
        id, tenantId, crmId, lead.name, lead.business ?? null, lead.phone ?? null, lead.email ?? null, lead.domain ?? null,
        lead.location?.lat ?? null, lead.location?.lng ?? null, lead.location?.label ?? null,
        lead.accountRef ?? null, lead.source ?? null, JSON.stringify(lead.meta ?? {}), createdAt, now,
      );
      return { ...lead, id, crmId } as CrmLead;
    });
  }

  addNote(crmId: string, note: Omit<LeadNote, 'id'> & { id?: string }): LeadNote {
    const tenantId = this.tenantId;
    const id = (note.id && String(note.id).trim()) || generateId('crmnote');
    const createdAt = note.createdAt || new Date().toISOString();
    return getGovernanceStorage().transaction('crmAddLeadNote', (db) => {
      db.prepare(`
        INSERT INTO crm_lead_notes (id, tenantId, crmId, leadId, text, authorLabel, processedAt, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
      `).run(id, tenantId, crmId, note.leadId, note.text, note.authorLabel ?? null, createdAt);
      return { id, leadId: note.leadId, text: note.text, authorLabel: note.authorLabel, createdAt };
    });
  }

  listPendingNotes(crmId: string): Array<{ lead: CrmLead; note: LeadNote }> {
    const tenantId = this.tenantId;
    return getGovernanceStorage().transaction('crmListPendingNotes', (db) => {
      const notes = db.prepare(`
        SELECT id, leadId, text, authorLabel, createdAt FROM crm_lead_notes
        WHERE tenantId = ? AND crmId = ? AND processedAt IS NULL
        ORDER BY createdAt ASC, id ASC
      `).all(tenantId, crmId) as Array<{ id: string; leadId: string; text: string; authorLabel: string | null; createdAt: string }>;
      const out: Array<{ lead: CrmLead; note: LeadNote }> = [];
      const leadStmt = db.prepare('SELECT * FROM crm_leads WHERE tenantId = ? AND crmId = ? AND id = ?');
      for (const n of notes) {
        const row = leadStmt.get(tenantId, crmId, n.leadId) as LeadRow | undefined;
        if (!row) continue;
        out.push({
          lead: rowToLead(row),
          note: { id: n.id, leadId: n.leadId, text: n.text, authorLabel: n.authorLabel ?? undefined, createdAt: n.createdAt },
        });
      }
      return out;
    });
  }

  markNoteProcessed(crmId: string, noteId: string): void {
    const tenantId = this.tenantId;
    const now = new Date().toISOString();
    getGovernanceStorage().transaction('crmMarkNoteProcessed', (db) => {
      db.prepare('UPDATE crm_lead_notes SET processedAt = ? WHERE tenantId = ? AND crmId = ? AND id = ? AND processedAt IS NULL')
        .run(now, tenantId, crmId, noteId);
    });
  }

  recordWriteBack(result: WriteBackResult): void {
    const tenantId = this.tenantId;
    const id = generateId('crmwb');
    const now = new Date().toISOString();
    getGovernanceStorage().transaction('crmRecordWriteBack', (db) => {
      db.prepare(`
        INSERT INTO crm_lead_writebacks (id, tenantId, crmId, leadId, status, summary, devLinksJson, estimatedMarketPriceUsd, createdAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, tenantId, result.crmId, result.leadId, result.status, result.summary,
        result.devLinks?.length ? JSON.stringify(result.devLinks) : null,
        typeof result.estimatedMarketPriceUsd === 'number' ? result.estimatedMarketPriceUsd : null, now,
      );
    });
  }

  listLeadsForReview(crmId: string): LeadReviewRow[] {
    const tenantId = this.tenantId;
    return getGovernanceStorage().transaction('crmListLeadsForReview', (db) => {
      const leads = db.prepare('SELECT * FROM crm_leads WHERE tenantId = ? AND crmId = ? ORDER BY updatedAt DESC').all(tenantId, crmId) as unknown as LeadRow[];
      const pendStmt = db.prepare('SELECT COUNT(*) AS n FROM crm_lead_notes WHERE tenantId = ? AND crmId = ? AND leadId = ? AND processedAt IS NULL');
      const wbStmt = db.prepare('SELECT status, summary, devLinksJson, estimatedMarketPriceUsd FROM crm_lead_writebacks WHERE tenantId = ? AND crmId = ? AND leadId = ? ORDER BY createdAt DESC LIMIT 1');
      return leads.map((row) => {
        const pendingNotes = (pendStmt.get(tenantId, crmId, row.id) as { n: number }).n;
        const wb = wbStmt.get(tenantId, crmId, row.id) as { status: string; summary: string; devLinksJson: string | null; estimatedMarketPriceUsd: number | null } | undefined;
        let lastWriteBack: WriteBackResult | null = null;
        if (wb) {
          lastWriteBack = { leadId: row.id, crmId, status: wb.status as WriteBackResult['status'], summary: wb.summary };
          if (wb.devLinksJson) { try { const d = JSON.parse(wb.devLinksJson); if (Array.isArray(d) && d.length) lastWriteBack.devLinks = d; } catch { /* ignore */ } }
          if (typeof wb.estimatedMarketPriceUsd === 'number') lastWriteBack.estimatedMarketPriceUsd = wb.estimatedMarketPriceUsd;
        }
        return { lead: rowToLead(row), pendingNotes, lastWriteBack, createdAt: row.createdAt, updatedAt: row.updatedAt };
      });
    });
  }
}

// ── The connector ─────────────────────────────────────────────────────────────

export class LocalCrmConnector implements OperableCrmConnector {
  readonly binding: CrmBinding;
  private store: LeadStore;
  constructor(binding: CrmBinding, store: LeadStore) { this.binding = binding; this.store = store; }

  async pullLeadsWithNewNotes(): Promise<Array<{ lead: CrmLead; note: LeadNote }>> {
    return this.store.listPendingNotes(this.binding.crmId);
  }
  async upsertLead(lead: LeadUpsertInput): Promise<{ id: string }> {
    const stored = this.store.upsertLead(this.binding.crmId, lead);
    return { id: stored.id };
  }
  async writeBack(result: WriteBackResult): Promise<void> {
    // Second fail-closed guard: even if the caller forgot to sanitize, a non-operator CRM cannot
    // receive dev links / internal pricing.
    this.store.recordWriteBack(sanitizeWriteBack(this.binding, result));
  }

  // The note lifecycle (OperableCrmConnector). Async to match the interface a remote (MCP) connector
  // needs; the local store is synchronous, so these resolve immediately.
  async fileNote(note: Omit<LeadNote, 'id'> & { id?: string }): Promise<LeadNote> { return this.store.addNote(this.binding.crmId, note); }
  async markNoteProcessed(noteId: string): Promise<void> { this.store.markNoteProcessed(this.binding.crmId, noteId); }

  /** The mission-breakdown review sidebar: every accepted lead + pending-command count + last outcome. */
  async listLeadsForReview(): Promise<LeadReviewRow[]> { return this.store.listLeadsForReview(this.binding.crmId); }
}

/**
 * Build a LocalCrmConnector for an operator-owned CRM. Defaults to the durable SQLite store; pass an
 * InMemoryLeadStore for tests. Registration validates the binding (assertBindingConsistent) — an
 * inconsistent binding (e.g. owned-but-billed, or a client CRM claiming dev links) throws here.
 */
export function createLocalCrmConnector(binding: CrmBinding, tenantId: string, store?: LeadStore): LocalCrmConnector {
  const connector = new LocalCrmConnector(binding, store ?? new SqliteLeadStore(tenantId));
  registerCrmConnector(connector); // validates + registers into the agnostic registry
  logger.info('crm', `Binding registered: ${binding.crmId} (${binding.party}, ${binding.ownedByOperator ? 'operator-owned' : 'client'})`);
  return connector;
}

// ── Per-tenant runtime resolution ─────────────────────────────────────────────
// The Stage-1 global registry (registerCrmConnector) is keyed by crmId ALONE, so it cannot hold the
// same local binding for two tenants without one clobbering the other. Runtime resolution therefore
// uses a per-(tenant, crmId) cache over durable SqliteLeadStores — a route resolves the connector for
// its already-bound tenant, never a process-wide singleton. Lazily created + validated once.
const localConnectors = new Map<string, LocalCrmConnector>();

/** Resolve (creating + caching on first use) the durable local connector for a tenant. Defaults to
 *  the operator's own Ronin binding. The tenant MUST already be validated at the route boundary. */
export function resolveLocalCrmConnector(tenantId: string, binding: CrmBinding = roninOwnerBinding()): LocalCrmConnector {
  const t = requireNonEmptyTenant(tenantId);
  const key = `${t}\x00${binding.crmId}`;
  let connector = localConnectors.get(key);
  if (!connector) {
    assertBindingConsistent(binding); // reject an inconsistent binding before it is ever cached
    connector = new LocalCrmConnector(binding, new SqliteLeadStore(t));
    localConnectors.set(key, connector);
  }
  return connector;
}

/** Test hook — drop the per-tenant cache (no effect on the durable tables). */
export function __resetLocalConnectorCache(): void { localConnectors.clear(); }

// ── Active-connector resolution (local by default, a remote binding overrides its tenant) ─────────
// A tenant that attaches a remote CRM (e.g. the generic-MCP binding) registers its OperableCrmConnector
// here; the fulfilment routes + drain loop resolve THROUGH this, so the same code path drives whatever
// CRM the tenant runs on. Absent an override, a tenant uses its durable local connector.
const tenantConnectorOverrides = new Map<string, OperableCrmConnector>();

/** Point a tenant's fulfilment spine at a specific connector (e.g. the MCP-backed remote CRM). */
export function registerTenantCrmConnector(tenantId: string, connector: OperableCrmConnector): void {
  tenantConnectorOverrides.set(requireNonEmptyTenant(tenantId), connector);
}

/** The connector the routes/loop drive for a tenant: its registered override, else the local default. */
export function resolveTenantCrmConnector(tenantId: string): OperableCrmConnector {
  return tenantConnectorOverrides.get(requireNonEmptyTenant(tenantId)) ?? resolveLocalCrmConnector(tenantId);
}

/** Test hook — drop remote overrides (tenants fall back to local). */
export function __resetTenantCrmConnectors(): void { tenantConnectorOverrides.clear(); }

/** The operator's own default binding descriptor (Ronin — operator-owned, free, full brain, dev
 *  links + market price on the mission sidebar). Distinct from any client binding. */
export function roninOwnerBinding(): CrmBinding {
  return {
    crmId: 'ronin-local',
    label: 'Ronin Inc CRM (local)',
    party: 'Ronin',
    intake: 'either',
    ownedByOperator: true,
    billing: 'free',
    entitlement: { stacks: ['lead-finder', 'map-data', 'website-build', 'marketing-research', 'game-art'], brain: 'solomon' },
    resultSurface: { target: 'mission-sidebar', attachDevLinks: true, attachMarketPrice: true },
  };
}

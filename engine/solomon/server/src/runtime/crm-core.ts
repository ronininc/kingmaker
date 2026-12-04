import type { DatabaseSync } from 'node:sqlite';
import type {
  CrmCoreSnapshot,
  CrmCustomerCaptureInput,
  CrmCustomerRecord,
  CrmHistoryRecord,
  CrmLocationSummary,
  CrmMessageChannel,
  CrmMessageInput,
  CrmMessageRecord,
  CrmMessageStatus,
  CrmMessageTemplateType,
  CrmQueueEntry,
  CrmQueueInput,
  CrmQueueStatus,
  IndustryProfile,
} from '../../../contracts/types.js';
import { getGovernanceStorage } from '../storage/db.js';
import { appendLedger } from '../storage/ledger.js';
import { getMerchantProfile } from '../storage/merchant-profile.js';
import { generateId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import { normalizeTenantId } from './tenant-context.js';
import { deviceTimezone } from './device-location.js';
import {
  buildLocalizedMessageBody,
  getIndustryLabels,
  normalizeIndustryProfile,
} from './industry-labels.js';

const CRM_USER_ID = 'merchant-runtime';
const DEFAULT_LOCATION_ID = 'solomon-main-location';

interface LocationRow {
  id: string;
  label: string;
  phone: string;
  timezone: string;
  active: number;
  createdAt: string;
  updatedAt: string;
}

interface CustomerRow {
  id: string;
  tenantId: string;
  locationId: string;
  fullName: string;
  phone: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
}

/**
 * QueueRow mirrors the legacy `crm_waitlist_entries` table.
 * DB column names (`partySize`, `seatedAt`) are preserved so existing rows keep
 * working; the public-facing TypeScript model uses the generic names
 * `groupSize` / `completedAt` and the COMPLETED status.
 */
interface QueueRow {
  id: string;
  tenantId: string;
  customerId: string;
  locationId: string;
  partySize: number;
  status: string;
  joinedAt: string;
  readyAt: string | null;
  seatedAt: string | null;
  updatedAt: string;
}

interface MessageRow {
  id: string;
  tenantId: string;
  customerId: string;
  locationId: string;
  templateType: CrmMessageTemplateType;
  channel: CrmMessageChannel;
  body: string;
  status: CrmMessageStatus;
  createdAt: string;
}

interface HistoryRow {
  id: string;
  tenantId: string;
  customerId: string;
  locationId: string;
  eventType: string;
  summary: string;
  detailsJson: string;
  createdAt: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeText(value: unknown, label: string): string {
  const next = typeof value === 'string' ? value.trim() : '';
  if (!next) {
    throw new Error(`FAIL_CLOSED: ${label} is required.`);
  }
  return next;
}

function normalizeOptionalText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizePhone(value: unknown): string {
  const raw = normalizeText(value, 'Customer phone');
  const digits = raw.replace(/[^\d+]/g, '');
  if (digits.length < 7) {
    throw new Error('FAIL_CLOSED: Customer phone must contain at least 7 digits.');
  }
  return raw;
}

function normalizeGroupSize(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 100) {
    throw new Error('FAIL_CLOSED: Group size must be a whole number between 1 and 100.');
  }
  return parsed;
}

function currentIndustryProfile(): IndustryProfile {
  try {
    const profile = getMerchantProfile();
    return normalizeIndustryProfile(profile.industryProfile || profile.industry);
  } catch {
    return 'general';
  }
}

function normalizeStoredStatus(raw: string): CrmQueueStatus {
  const upper = (raw || '').toUpperCase();
  if (upper === 'SEATED') return 'COMPLETED'; // legacy alias
  if (upper === 'WAITING' || upper === 'READY' || upper === 'COMPLETED' || upper === 'CANCELLED') {
    return upper as CrmQueueStatus;
  }
  return 'WAITING';
}

function statusToStoredForm(status: CrmQueueStatus): string {
  return status;
}

function ensureDefaultLocation(): void {
  const timestamp = nowIso();
  getGovernanceStorage().write('ensureDefaultCrmLocation', (db) => {
    db.prepare(`
      INSERT OR IGNORE INTO crm_locations (id, label, phone, timezone, active, createdAt, updatedAt)
      VALUES (?, 'Main Location', 'not configured', ?, 1, ?, ?)
    `).run(DEFAULT_LOCATION_ID, deviceTimezone(), timestamp, timestamp);
  });
}

function resolvedLocationId(locationId?: string): string {
  ensureDefaultLocation();
  const normalized = typeof locationId === 'string' && locationId.trim().length > 0
    ? locationId.trim()
    : DEFAULT_LOCATION_ID;
  return getGovernanceStorage().read('resolveCrmLocationId', (db) => {
    const row = db.prepare(`
      SELECT id
      FROM crm_locations
      WHERE id = ? AND active = 1
      LIMIT 1
    `).get(normalized) as { id: string } | undefined;
    if (!row) {
      throw new Error(`FAIL_CLOSED: CRM location "${normalized}" is not available.`);
    }
    return row.id;
  });
}

function appendCrmAudit(tenantId: string, action: string, requestPayload: Record<string, unknown>, responsePayload: Record<string, unknown>): string {
  const ledger = appendLedger({
    tenantId,
    userId: CRM_USER_ID,
    requestPayload: {
      action,
      ...requestPayload,
    },
    responsePayload,
    recordType: 'ACTION',
  });
  return ledger.hash;
}

function appendHistoryEvent(
  db: DatabaseSync,
  params: {
    tenantId: string;
    customerId: string;
    locationId: string;
    eventType: string;
    summary: string;
    details?: Record<string, unknown>;
  },
): HistoryRow {
  const row: HistoryRow = {
    id: generateId('crmhist'),
    tenantId: params.tenantId,
    customerId: params.customerId,
    locationId: params.locationId,
    eventType: params.eventType,
    summary: params.summary,
    detailsJson: JSON.stringify(params.details ?? {}),
    createdAt: nowIso(),
  };
  db.prepare(`
    INSERT INTO crm_history_events (id, tenantId, customerId, locationId, eventType, summary, detailsJson, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.id,
    row.tenantId,
    row.customerId,
    row.locationId,
    row.eventType,
    row.summary,
    row.detailsJson,
    row.createdAt,
  );
  return row;
}

function mapCustomer(row: CustomerRow, queueStatus: CrmQueueStatus | null): CrmCustomerRecord {
  return {
    id: row.id,
    locationId: row.locationId,
    fullName: row.fullName,
    phone: row.phone,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastMessageAt: row.lastMessageAt,
    activeQueueStatus: queueStatus,
    notes: row.notes,
  };
}

function mapQueueEntry(row: QueueRow, customer: Pick<CustomerRow, 'fullName' | 'phone'>): CrmQueueEntry {
  const joinedMs = Date.parse(row.joinedAt);
  const elapsedMinutes = Number.isFinite(joinedMs)
    ? Math.max(0, Math.round((Date.now() - joinedMs) / 60000))
    : 0;
  return {
    id: row.id,
    customerId: row.customerId,
    locationId: row.locationId,
    customerName: customer.fullName,
    phone: customer.phone,
    groupSize: row.partySize,
    status: normalizeStoredStatus(row.status),
    joinedAt: row.joinedAt,
    readyAt: row.readyAt,
    completedAt: row.seatedAt,
    elapsedMinutes,
  };
}

function mapMessage(row: MessageRow): CrmMessageRecord {
  return {
    id: row.id,
    customerId: row.customerId,
    locationId: row.locationId,
    templateType: row.templateType,
    channel: row.channel,
    body: row.body,
    status: row.status,
    createdAt: row.createdAt,
  };
}

function mapHistory(row: HistoryRow): CrmHistoryRecord {
  return {
    id: row.id,
    customerId: row.customerId,
    locationId: row.locationId,
    eventType: row.eventType,
    summary: row.summary,
    createdAt: row.createdAt,
  };
}

function activeQueueStatusForCustomer(rows: QueueRow[], customerId: string): CrmQueueStatus | null {
  const active = rows
    .map((row) => ({ row, status: normalizeStoredStatus(row.status) }))
    .find(({ row, status }) => row.customerId === customerId && status !== 'CANCELLED' && status !== 'COMPLETED');
  return active?.status ?? null;
}

export function getCrmCoreSnapshot(tenantIdInput: string): CrmCoreSnapshot {
  const tenantId = normalizeTenantId(tenantIdInput);
  ensureDefaultLocation();
  const industryProfile = currentIndustryProfile();
  const labels = getIndustryLabels(industryProfile);

  return getGovernanceStorage().read('getCrmCoreSnapshot', (db) => {
    const locations = db.prepare(`
      SELECT l.id, l.label, l.phone, l.timezone, l.active, l.createdAt, l.updatedAt,
        (SELECT COUNT(*) FROM crm_customers c WHERE c.tenantId=? AND c.locationId=l.id) AS activeCustomers,
        (SELECT COUNT(*) FROM crm_waitlist_entries q WHERE q.tenantId=? AND q.locationId=l.id
          AND UPPER(COALESCE(q.status,'')) NOT IN ('READY','COMPLETED','CANCELLED','SEATED')) AS queuedCount
      FROM crm_locations l
      WHERE l.active = 1
      ORDER BY l.label ASC
    `).all(tenantId, tenantId) as unknown as Array<LocationRow & { activeCustomers: number; queuedCount: number }>;
    const customers = db.prepare(`
      SELECT *
      FROM crm_customers
      WHERE tenantId = ?
      ORDER BY updatedAt DESC, id DESC
      LIMIT 12
    `).all(tenantId) as unknown as CustomerRow[];
    // Active work is the complete queue; bounded recent customers/history must not hide it.
    const queueRows = db.prepare(`
      SELECT q.*, c.fullName AS customerName, c.phone AS customerPhone
      FROM crm_waitlist_entries q
      LEFT JOIN crm_customers c ON c.tenantId=q.tenantId AND c.id=q.customerId
      WHERE q.tenantId = ? AND UPPER(COALESCE(q.status,'')) NOT IN ('COMPLETED','CANCELLED','SEATED')
      ORDER BY q.joinedAt ASC, q.id ASC
    `).all(tenantId) as unknown as Array<QueueRow & { customerName: string | null; customerPhone: string | null }>;
    const messages = db.prepare(`
      SELECT *
      FROM crm_message_events
      WHERE tenantId = ?
      ORDER BY createdAt DESC, id DESC
      LIMIT 12
    `).all(tenantId) as unknown as MessageRow[];
    const history = db.prepare(`
      SELECT *
      FROM crm_history_events
      WHERE tenantId = ?
      ORDER BY createdAt DESC, id DESC
      LIMIT 18
    `).all(tenantId) as unknown as HistoryRow[];

    const locationSummaries: CrmLocationSummary[] = locations.map((location) => ({
      id: location.id,
      label: location.label,
      phone: location.phone,
      timezone: location.timezone,
      activeCustomers: Number(location.activeCustomers),
      queuedCount: Number(location.queuedCount),
    }));

    const recentCustomers = customers.map((customer) =>
      mapCustomer(customer, activeQueueStatusForCustomer(queueRows, customer.id)),
    );
    const activeQueue = queueRows
      .filter((row) => {
        const status = normalizeStoredStatus(row.status);
        return status !== 'COMPLETED' && status !== 'CANCELLED';
      })
      .map((row) => mapQueueEntry(row, {
        fullName: row.customerName ?? 'Unknown Customer',
        phone: row.customerPhone ?? 'Unknown',
      }));

    const summaryPlain = recentCustomers.length > 0
      ? `${recentCustomers.length} recent ${labels.customerTerm.toLowerCase()} records and ${activeQueue.length} active ${labels.queueTerm.toLowerCase()} entries are available in Solomon CRM.`
      : `Solomon CRM is active and ready for ${labels.customerTerm.toLowerCase()} capture, ${labels.queueTerm.toLowerCase()} tracking, and governed messaging.`;

    return {
      alwaysPresent: true,
      industryProfile,
      labels,
      locations: locationSummaries,
      recentCustomers,
      activeQueue,
      recentMessages: messages.map(mapMessage),
      history: history.map(mapHistory),
      summaryPlain,
    };
  });
}

/** Exact customer total; recentCustomers remains a bounded activity sample. */
export function countCrmCustomers(tenantIdInput: string): number {
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().read('countCrmCustomers', (db) =>
    Number((db.prepare('SELECT COUNT(*) AS n FROM crm_customers WHERE tenantId=?').get(tenantId) as { n: number }).n));
}

export function captureCrmCustomer(input: CrmCustomerCaptureInput & { tenantId: string }): { customer: CrmCustomerRecord; auditHash: string } {
  const tenantId = normalizeTenantId(input.tenantId);
  const fullName = normalizeText(input.fullName, 'Customer name');
  const phone = normalizePhone(input.phone);
  const notes = normalizeOptionalText(input.notes);
  const locationId = resolvedLocationId(input.locationId);
  const createdAt = nowIso();
  const customerId = generateId('crmcust');

  return getGovernanceStorage().transaction('captureCrmCustomer', (db) => {
    db.prepare(`
      INSERT INTO crm_customers (id, tenantId, locationId, fullName, phone, notes, createdAt, updatedAt, lastMessageAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(customerId, tenantId, locationId, fullName, phone, notes, createdAt, createdAt);

    appendHistoryEvent(db, {
      tenantId,
      customerId,
      locationId,
      eventType: 'customer_capture',
      summary: `Customer captured: ${fullName}`,
      details: { phone, notes },
    });

    const customer = mapCustomer({
      id: customerId,
      tenantId,
      locationId,
      fullName,
      phone,
      notes,
      createdAt,
      updatedAt: createdAt,
      lastMessageAt: null,
    }, null);
    const auditHash = appendCrmAudit(tenantId, 'crm.customer.capture', { fullName, phone, locationId }, { customer });
    logger.audit('crm', 'Customer captured', { customerId, locationId, auditHash });
    return { customer, auditHash };
  });
}

export function updateCrmCustomer(
  customerId: string,
  input: Partial<CrmCustomerCaptureInput> & { tenantId: string },
): { customer: CrmCustomerRecord; auditHash: string } {
  const tenantId = normalizeTenantId(input.tenantId);
  const normalizedId = normalizeText(customerId, 'Customer id');

  return getGovernanceStorage().transaction('updateCrmCustomer', (db) => {
    const existing = db.prepare(`
      SELECT *
      FROM crm_customers
      WHERE id = ? AND tenantId = ?
      LIMIT 1
    `).get(normalizedId, tenantId) as CustomerRow | undefined;
    if (!existing) {
      throw new Error(`FAIL_CLOSED: CRM customer "${normalizedId}" does not exist.`);
    }

    const fullName = input.fullName !== undefined ? normalizeText(input.fullName, 'Customer name') : existing.fullName;
    const phone = input.phone !== undefined ? normalizePhone(input.phone) : existing.phone;
    const notes = input.notes !== undefined ? normalizeOptionalText(input.notes) : existing.notes;
    const timestamp = nowIso();

    db.prepare(`
      UPDATE crm_customers
      SET fullName = ?, phone = ?, notes = ?, updatedAt = ?
      WHERE id = ? AND tenantId = ?
    `).run(fullName, phone, notes, timestamp, normalizedId, tenantId);

    appendHistoryEvent(db, {
      tenantId,
      customerId: normalizedId,
      locationId: existing.locationId,
      eventType: 'customer_update',
      summary: `Customer updated: ${fullName}`,
      details: { phone, notes },
    });

    const queueRows = db.prepare(`
      SELECT *
      FROM crm_waitlist_entries
      WHERE tenantId = ?
      ORDER BY joinedAt ASC, id ASC
    `).all(tenantId) as unknown as QueueRow[];
    const customer = mapCustomer({
      ...existing,
      fullName,
      phone,
      notes,
      updatedAt: timestamp,
    }, activeQueueStatusForCustomer(queueRows, normalizedId));
    const auditHash = appendCrmAudit(tenantId, 'crm.customer.update', { customerId: normalizedId }, { customer });
    logger.audit('crm', 'Customer updated', { customerId: normalizedId, auditHash });
    return { customer, auditHash };
  });
}

export function addCustomerToQueue(input: CrmQueueInput & { tenantId: string }): { entry: CrmQueueEntry; auditHash: string } {
  const tenantId = normalizeTenantId(input.tenantId);
  const locationId = resolvedLocationId(input.locationId);
  const groupSize = normalizeGroupSize(input.groupSize);
  const timestamp = nowIso();

  return getGovernanceStorage().transaction('addCustomerToQueue', (db) => {
    const customer = db.prepare(`
      SELECT *
      FROM crm_customers
      WHERE id = ? AND tenantId = ?
      LIMIT 1
    `).get(input.customerId, tenantId) as CustomerRow | undefined;
    if (!customer) {
      throw new Error(`FAIL_CLOSED: CRM customer "${input.customerId}" does not exist.`);
    }

    const entryId = generateId('crmq');
    db.prepare(`
      INSERT INTO crm_waitlist_entries (id, tenantId, customerId, locationId, partySize, status, joinedAt, readyAt, seatedAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, 'WAITING', ?, NULL, NULL, ?)
    `).run(entryId, tenantId, customer.id, locationId, groupSize, timestamp, timestamp);

    appendHistoryEvent(db, {
      tenantId,
      customerId: customer.id,
      locationId,
      eventType: 'queue_joined',
      summary: `${customer.fullName} joined the queue (group size ${groupSize}).`,
      details: { groupSize },
    });

    const entry = mapQueueEntry({
      id: entryId,
      tenantId,
      customerId: customer.id,
      locationId,
      partySize: groupSize,
      status: 'WAITING',
      joinedAt: timestamp,
      readyAt: null,
      seatedAt: null,
      updatedAt: timestamp,
    }, customer);
    const auditHash = appendCrmAudit(tenantId, 'crm.queue.add', { customerId: customer.id, locationId, groupSize }, { entry });
    logger.audit('crm', 'Queue entry created', { entryId, customerId: customer.id, auditHash });
    return { entry, auditHash };
  });
}

export function updateQueueStatus(
  entryId: string,
  status: CrmQueueStatus,
  tenantIdInput: string,
): { entry: CrmQueueEntry; auditHash: string } {
  const tenantId = normalizeTenantId(tenantIdInput);
  if (!['WAITING', 'READY', 'COMPLETED', 'CANCELLED'].includes(status)) {
    throw new Error(`FAIL_CLOSED: Unsupported queue status "${String(status)}".`);
  }

  return getGovernanceStorage().transaction('updateQueueStatus', (db) => {
    const row = db.prepare(`
      SELECT *
      FROM crm_waitlist_entries
      WHERE id = ? AND tenantId = ?
      LIMIT 1
    `).get(entryId, tenantId) as QueueRow | undefined;
    if (!row) {
      throw new Error(`FAIL_CLOSED: Queue entry "${entryId}" was not found.`);
    }
    const customer = db.prepare(`
      SELECT *
      FROM crm_customers
      WHERE id = ? AND tenantId = ?
      LIMIT 1
    `).get(row.customerId, tenantId) as CustomerRow | undefined;
    if (!customer) {
      throw new Error(`FAIL_CLOSED: Queue entry "${entryId}" has no customer record.`);
    }

    const timestamp = nowIso();
    const nextReadyAt = status === 'READY' ? timestamp : row.readyAt;
    const nextCompletedAt = status === 'COMPLETED' ? timestamp : row.seatedAt;
    db.prepare(`
      UPDATE crm_waitlist_entries
      SET status = ?, readyAt = ?, seatedAt = ?, updatedAt = ?
      WHERE id = ? AND tenantId = ?
    `).run(
      statusToStoredForm(status),
      nextReadyAt,
      nextCompletedAt,
      timestamp,
      entryId,
      tenantId,
    );

    appendHistoryEvent(db, {
      tenantId,
      customerId: customer.id,
      locationId: row.locationId,
      eventType: `queue_${status.toLowerCase()}`,
      summary: `${customer.fullName} queue status is now ${status}.`,
      details: { status },
    });

    const entry = mapQueueEntry({
      ...row,
      status: statusToStoredForm(status),
      readyAt: nextReadyAt,
      seatedAt: nextCompletedAt,
      updatedAt: timestamp,
    }, customer);
    const auditHash = appendCrmAudit(tenantId, 'crm.queue.status', { entryId, status }, { entry });
    logger.audit('crm', 'Queue status updated', { entryId, status, auditHash });
    return { entry, auditHash };
  });
}

export function sendCrmMessage(input: CrmMessageInput & { tenantId: string }): { message: CrmMessageRecord; auditHash: string } {
  const tenantId = normalizeTenantId(input.tenantId);
  const locationId = resolvedLocationId(input.locationId);
  const profile = currentIndustryProfile();
  return getGovernanceStorage().transaction('sendCrmMessage', (db) => {
    const customer = db.prepare(`
      SELECT *
      FROM crm_customers
      WHERE id = ? AND tenantId = ?
      LIMIT 1
    `).get(input.customerId, tenantId) as CustomerRow | undefined;
    if (!customer) {
      throw new Error(`FAIL_CLOSED: CRM customer "${input.customerId}" does not exist.`);
    }
    const body = normalizeOptionalText(input.customBody)
      || buildLocalizedMessageBody(input.templateType, customer.fullName, profile);
    const messageId = generateId('crmsg');
    const createdAt = nowIso();
    db.prepare(`
      INSERT INTO crm_message_events (id, tenantId, customerId, locationId, templateType, channel, body, status, createdAt)
      VALUES (?, ?, ?, ?, ?, 'sms', ?, 'sent', ?)
    `).run(messageId, tenantId, customer.id, locationId, input.templateType, body, createdAt);

    db.prepare(`
      UPDATE crm_customers
      SET lastMessageAt = ?, updatedAt = ?
      WHERE id = ? AND tenantId = ?
    `).run(createdAt, createdAt, customer.id, tenantId);

    appendHistoryEvent(db, {
      tenantId,
      customerId: customer.id,
      locationId,
      eventType: `message_${input.templateType.toLowerCase()}`,
      summary: `${input.templateType.replace(/_/g, ' ')} message sent to ${customer.fullName}.`,
      details: { body, channel: 'sms' },
    });

    const message = mapMessage({
      id: messageId,
      tenantId,
      customerId: customer.id,
      locationId,
      templateType: input.templateType,
      channel: 'sms',
      body,
      status: 'sent',
      createdAt,
    });
    const auditHash = appendCrmAudit(tenantId, 'crm.message.send', {
      customerId: customer.id,
      locationId,
      templateType: input.templateType,
    }, { message });
    logger.audit('crm', 'CRM message sent', { messageId, customerId: customer.id, auditHash });
    return { message, auditHash };
  });
}

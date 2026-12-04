import { logger } from '../utils/logging.js';
import {
  createGoogleCalendarInboundProvider,
  createGoogleContactsInboundProvider,
  createGoogleDriveMetadataInboundProvider,
  type CalendarKnowledgeItem,
  type DriveMetadataItem,
  type WorkspaceIngestionDeps,
} from './google-workspace-ingestion-adapter.js';
import type { KnownContact } from './comms-triage.js';

// ── GOOGLE WORKSPACE KNOWLEDGE STORE ─────────────────────────────────────────────
// The landing zone the ingestion adapter feeds INBOUND: a tenant-scoped, in-memory
// snapshot of the operator's own Calendar events, Contacts and (optionally) Drive
// file metadata, held for the briefing / knowledge loop to read. This module has no
// write/send/mutate surface toward Google whatsoever — it only ever receives already-
// normalized records from google-workspace-ingestion-adapter.ts's read-only providers
// and stores them for local reads. There is no function here that reaches the
// network.
//
// Each tenant's snapshot is fully replaced on every successful ingestion run (never
// merged), so the store can never accumulate stale records a later read silently
// disagrees with the live source about.

export interface GoogleWorkspaceKnowledgeSnapshot {
  tenantId: string;
  calendarConnected: boolean;
  calendarEvents: CalendarKnowledgeItem[];
  contactsConnected: boolean;
  contacts: KnownContact[];
  driveConnected: boolean;
  driveFiles: DriveMetadataItem[];
  ingestedAt: string; // ISO 8601
}

const snapshotsByTenant = new Map<string, GoogleWorkspaceKnowledgeSnapshot>();

/** Read the last-ingested snapshot for a tenant, or null if nothing has landed yet. */
export function getGoogleWorkspaceKnowledgeSnapshot(tenantId: string): GoogleWorkspaceKnowledgeSnapshot | null {
  return snapshotsByTenant.get(tenantId) ?? null;
}

/** Test/ops-only reset — clears every tenant's snapshot. */
export function clearGoogleWorkspaceKnowledgeStore(): void {
  snapshotsByTenant.clear();
}

export interface RunGoogleWorkspaceIngestionOptions extends WorkspaceIngestionDeps {
  /** Also pull Drive/Docs metadata. Optional per the gap spec; off by default. */
  includeDrive?: boolean;
  /** Clock injected for deterministic tests. */
  now?: () => Date;
}

/**
 * Runs Calendar + Contacts ingestion (and optionally Drive metadata) and writes the
 * normalized result INBOUND into the tenant's knowledge snapshot. This is the single
 * place fixture/live data crosses from the adapter into the store — the acceptance
 * shape the gmail-ingestion adapter already proves for InboxItem[], mirrored here for
 * Calendar/Contacts/Drive. Never throws: a failed lane degrades to
 * connected:false/[] for that lane and the run still records an honest snapshot for
 * whatever did succeed.
 */
export async function runGoogleWorkspaceIngestion(
  tenantId: string,
  options: RunGoogleWorkspaceIngestionOptions = {},
): Promise<GoogleWorkspaceKnowledgeSnapshot> {
  const { includeDrive = false, now = () => new Date(), ...deps } = options;

  const calendarProvider = createGoogleCalendarInboundProvider(deps);
  const contactsProvider = createGoogleContactsInboundProvider(deps);
  const driveProvider = includeDrive ? createGoogleDriveMetadataInboundProvider(deps) : null;

  const [calendar, contacts, drive] = await Promise.all([
    calendarProvider(tenantId).catch(() => ({ connected: false, items: [] as CalendarKnowledgeItem[] })),
    contactsProvider(tenantId).catch(() => ({ connected: false, items: [] as KnownContact[] })),
    driveProvider ? driveProvider(tenantId).catch(() => ({ connected: false, items: [] as DriveMetadataItem[] })) : Promise.resolve({ connected: false, items: [] as DriveMetadataItem[] }),
  ]);

  const snapshot: GoogleWorkspaceKnowledgeSnapshot = {
    tenantId,
    calendarConnected: calendar.connected,
    calendarEvents: calendar.items,
    contactsConnected: contacts.connected,
    contacts: contacts.items,
    driveConnected: drive.connected,
    driveFiles: drive.items,
    ingestedAt: now().toISOString(),
  };

  snapshotsByTenant.set(tenantId, snapshot);
  logger.info('google-workspace-knowledge-store', 'Ingested Google Workspace snapshot', {
    tenantId,
    calendarConnected: snapshot.calendarConnected,
    calendarEventCount: snapshot.calendarEvents.length,
    contactsConnected: snapshot.contactsConnected,
    contactCount: snapshot.contacts.length,
    driveConnected: snapshot.driveConnected,
    driveFileCount: snapshot.driveFiles.length,
  });
  return snapshot;
}

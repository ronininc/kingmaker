import { rememberInPalace, recallFromPalace, type PalaceEntry } from './mempalace-solomon-adapter.js';
import type { KnowledgeEngineId, KnowledgeEmbeddingProvider } from './sovereign-knowledge-base.js';
import { getRegisteredVaultService, type RegisteredVaultService } from './vault-service-registry-bridge.js';
import { logger } from '../utils/logging.js';

// ── AGENT STACKING · MEM-PALACE HANDOFF ─────────────────────────────────────────
// When a new service is added, seed a mem-palace room for it so that every agent
// "stacked" onto that service (multiple governed agents operating the same connector)
// SHARES one governed knowledge space instead of each re-deriving context. The room is
// the service's working domain; the drawer is the orchestrator ('conductor') so stacked
// specialist agents read/write the same shared diary.
//
// HARD BOUNDARY: only NON-SECRET operating context is seeded here (service, masked
// username, capabilities, login URL, connector origin). The credential secret lives in
// the vault and is NEVER written into the mem-palace. Handoff facts are governed memory
// backed by an evidence receipt, exactly like every other palace entry.

// The orchestrator drawer: shared by every stacked agent operating a service.
const HANDOFF_DRAWER: KnowledgeEngineId = 'conductor';

function serviceRoom(service: string): string {
  return `connector:${String(service).trim().toLowerCase()}`;
}

function defaultReceiptIds(service: string, account: string): string[] {
  return [`connector-onboarding:${String(service).trim().toLowerCase()}:${String(account || 'default').trim()}`];
}

function buildSeedVerbatim(input: {
  service: string;
  account: string;
  registered: RegisteredVaultService | null;
  extraFacts: string[];
}): string {
  const lines: string[] = [];
  lines.push(`Shared connector room for "${input.service}" (account: ${input.account || 'default'}).`);
  lines.push('Every agent stacked onto this service reads and writes this room, so knowledge compounds instead of resetting per agent.');
  if (input.registered) {
    lines.push(`Connector origin: ${input.registered.connectorOrigin}.`);
    lines.push(`Operator login (masked): ${input.registered.usernameMasked}.`);
    lines.push(`Login surface: ${input.registered.descriptor.loginUrl}.`);
    lines.push(`Granted capabilities: ${input.registered.connection.capabilities.join(', ') || 'none'}.`);
    lines.push(`Availability status: ${input.registered.connection.status}.`);
  }
  lines.push('The credential secret is held only in the credential vault and is never stored in this room.');
  for (const fact of input.extraFacts) {
    const trimmed = String(fact ?? '').trim();
    if (trimmed) lines.push(`Operating note: ${trimmed}`);
  }
  return lines.join('\n');
}

export interface ServiceHandoffResult {
  service: string;
  account: string;
  room: string;
  drawer: KnowledgeEngineId;
  entry: PalaceEntry;
  connectorOrigin: RegisteredVaultService['connectorOrigin'] | 'UNREGISTERED';
  seeded: true;
}

/**
 * Seed the mem-palace structure for a newly added service so stacked agents share one
 * governed knowledge space. Pulls non-secret operating context from the vault-service
 * registry when the service has already been registered (see registerVaultServicesIntoRegistry).
 *
 * Returns the seeded palace entry. The verbatim seed contains NO secret.
 */
export async function handMemPalaceToService(input: {
  service: string;
  tenantId: string;
  userId: string;
  account?: string;
  room?: string;
  drawer?: KnowledgeEngineId;
  evidenceReceiptIds?: string[];
  seedFacts?: string[];
  embeddingProvider?: KnowledgeEmbeddingProvider;
}): Promise<ServiceHandoffResult> {
  const service = String(input.service ?? '').trim().toLowerCase();
  if (!service) throw new Error('FAIL_CLOSED: mem-palace handoff requires a service.');
  const account = String(input.account ?? 'default').trim() || 'default';
  const room = String(input.room ?? '').trim() || serviceRoom(service);
  const drawer = input.drawer ?? HANDOFF_DRAWER;
  const registered = getRegisteredVaultService(service, account);
  const receiptIds = (input.evidenceReceiptIds && input.evidenceReceiptIds.length > 0)
    ? input.evidenceReceiptIds
    : defaultReceiptIds(service, account);

  const verbatim = buildSeedVerbatim({ service, account, registered, extraFacts: input.seedFacts ?? [] });

  const entry = await rememberInPalace({
    tenantId: input.tenantId,
    userId: input.userId,
    room,
    drawer,
    verbatim,
    evidenceReceiptIds: receiptIds,
    embeddingProvider: input.embeddingProvider,
  });

  logger.audit('service-agent-mempalace-handoff', 'Seeded shared connector room for stacked agents', {
    service, account, room, drawer, memoryId: entry.memoryId, connectorOrigin: registered?.connectorOrigin ?? 'UNREGISTERED',
  });

  return {
    service,
    account,
    room,
    drawer,
    entry,
    connectorOrigin: registered?.connectorOrigin ?? 'UNREGISTERED',
    seeded: true,
  };
}

/**
 * A stacked agent contributes a shared operating note to the service's room. This is how
 * one agent's learning becomes another stacked agent's context — the same governed room,
 * the same drawer. NO secret is accepted; the note is bounded governed memory.
 */
export async function recordServiceAgentNote(input: {
  service: string;
  tenantId: string;
  userId: string;
  note: string;
  account?: string;
  room?: string;
  drawer?: KnowledgeEngineId;
  evidenceReceiptIds?: string[];
  embeddingProvider?: KnowledgeEmbeddingProvider;
}): Promise<PalaceEntry> {
  const service = String(input.service ?? '').trim().toLowerCase();
  if (!service) throw new Error('FAIL_CLOSED: service agent note requires a service.');
  const note = String(input.note ?? '').trim();
  if (!note) throw new Error('FAIL_CLOSED: service agent note requires a note.');
  const account = String(input.account ?? 'default').trim() || 'default';
  const room = String(input.room ?? '').trim() || serviceRoom(service);
  const drawer = input.drawer ?? HANDOFF_DRAWER;
  const receiptIds = (input.evidenceReceiptIds && input.evidenceReceiptIds.length > 0)
    ? input.evidenceReceiptIds
    : [`connector-agent-note:${service}:${account}`];

  return rememberInPalace({
    tenantId: input.tenantId,
    userId: input.userId,
    room,
    drawer,
    verbatim: `Stacked-agent note for "${service}" (account: ${account}): ${note}`,
    evidenceReceiptIds: receiptIds,
    embeddingProvider: input.embeddingProvider,
  });
}

/**
 * Read the shared knowledge a service's stacked agents have accumulated — the proof that
 * agent stacking compounds: what one stacked agent wrote, another can recall.
 */
export async function recallServiceKnowledge(input: {
  service: string;
  tenantId: string;
  query: string;
  account?: string;
  room?: string;
  drawer?: KnowledgeEngineId;
  limit?: number;
  embeddingProvider?: KnowledgeEmbeddingProvider;
  semantic?: boolean;
}): Promise<{ entries: PalaceEntry[]; room: string; drawer: KnowledgeEngineId }> {
  const service = String(input.service ?? '').trim().toLowerCase();
  if (!service) throw new Error('FAIL_CLOSED: service knowledge recall requires a service.');
  const room = String(input.room ?? '').trim() || serviceRoom(service);
  const drawer = input.drawer ?? HANDOFF_DRAWER;
  const recall = await recallFromPalace({
    tenantId: input.tenantId,
    room,
    drawer,
    query: input.query,
    limit: input.limit,
    embeddingProvider: input.embeddingProvider,
    semantic: input.semantic,
  });
  return { entries: recall.entries, room, drawer };
}

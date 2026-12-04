// CRM-AGNOSTIC ASSISTANT BRIDGE.
//
// A CRM may expose its own assistant/context/memory over any transport. Solomon consumes the
// normalized contract below; Ronin, Salesforce, HubSpot, a client D1 CRM, etc. are adapters only.
// Reads never imply authority. Memory writes require an explicit operator confirmation and return
// before/after hashes plus an adapter receipt so the contribution is attributable and replayable.

import { createHash } from 'node:crypto';
import { logger } from '../utils/logging.js';

export type CrmAssistantContributor = 'crm-assistant' | 'solomon' | 'shared';

export interface CrmAssistantContext {
  crmId: string;
  subjectId: string;
  revision: string;
  summary: string;
  facts: Array<{ key: string; value: string; source?: string }>;
  memory: Array<{ id: string; text: string; updatedAt?: string }>;
}

export interface CrmAssistantContribution {
  crmId: string;
  contributor: CrmAssistantContributor;
  answer: string;
  contextRevision: string;
  evidenceIds: string[];
  model?: string;
}

export interface CrmAssistantMemoryWrite {
  subjectId: string;
  text: string;
  source: string;
  idempotencyKey: string;
}

export interface CrmAssistantReceipt {
  crmId: string;
  operation: 'context-read' | 'assistant-contribution' | 'memory-write';
  contributor: CrmAssistantContributor;
  beforeHash: string | null;
  afterHash: string | null;
  adapterReceipt: string | null;
  at: string;
}

export interface CrmAssistantAdapter {
  readonly id: string;
  readonly label: string;
  readContext(subjectId: string): Promise<CrmAssistantContext>;
  contribute(input: { subjectId: string; prompt: string; solomonContext?: string }): Promise<CrmAssistantContribution>;
  writeMemory(input: CrmAssistantMemoryWrite): Promise<{ context: CrmAssistantContext; receipt?: string }>;
}

const adapters = new Map<string, CrmAssistantAdapter>();

function required(value: string, label: string): string {
  const clean = String(value ?? '').trim();
  if (!clean) throw new Error(`CRM_ASSISTANT_${label}_REQUIRED`);
  return clean;
}

function hashContext(context: CrmAssistantContext): string {
  return createHash('sha256').update(JSON.stringify(context)).digest('hex');
}

export function registerCrmAssistantAdapter(tenantId: string, adapter: CrmAssistantAdapter): () => void {
  const tenant = required(tenantId, 'TENANT');
  required(adapter.id, 'ADAPTER_ID');
  adapters.set(tenant, adapter);
  return () => { if (adapters.get(tenant) === adapter) adapters.delete(tenant); };
}

export function resolveCrmAssistantAdapter(tenantId: string): CrmAssistantAdapter | null {
  return adapters.get(required(tenantId, 'TENANT')) ?? null;
}

export async function readCrmAssistantContext(input: { tenantId: string; subjectId: string }): Promise<{ context: CrmAssistantContext; receipt: CrmAssistantReceipt }> {
  const adapter = resolveCrmAssistantAdapter(input.tenantId);
  if (!adapter) throw new Error('CRM_ASSISTANT_NOT_ATTACHED');
  const context = await adapter.readContext(required(input.subjectId, 'SUBJECT'));
  const receipt: CrmAssistantReceipt = { crmId: adapter.id, operation: 'context-read', contributor: 'crm-assistant', beforeHash: null, afterHash: hashContext(context), adapterReceipt: null, at: new Date().toISOString() };
  logger.audit('crm-assistant-bridge', 'CRM assistant context read', receipt);
  return { context, receipt };
}

export async function requestCrmAssistantContribution(input: { tenantId: string; subjectId: string; prompt: string; solomonContext?: string }): Promise<{ contribution: CrmAssistantContribution; receipt: CrmAssistantReceipt }> {
  const adapter = resolveCrmAssistantAdapter(input.tenantId);
  if (!adapter) throw new Error('CRM_ASSISTANT_NOT_ATTACHED');
  const contribution = await adapter.contribute({ subjectId: required(input.subjectId, 'SUBJECT'), prompt: required(input.prompt, 'PROMPT'), ...(input.solomonContext ? { solomonContext: input.solomonContext } : {}) });
  const receipt: CrmAssistantReceipt = { crmId: adapter.id, operation: 'assistant-contribution', contributor: contribution.contributor, beforeHash: null, afterHash: createHash('sha256').update(JSON.stringify(contribution)).digest('hex'), adapterReceipt: null, at: new Date().toISOString() };
  logger.audit('crm-assistant-bridge', 'CRM assistant contribution received', receipt);
  return { contribution, receipt };
}

export async function writeCrmAssistantMemory(input: { tenantId: string; write: CrmAssistantMemoryWrite; operatorConfirmed: boolean }): Promise<{ context: CrmAssistantContext; receipt: CrmAssistantReceipt }> {
  if (input.operatorConfirmed !== true) throw new Error('CRM_ASSISTANT_MEMORY_CONFIRMATION_REQUIRED');
  const adapter = resolveCrmAssistantAdapter(input.tenantId);
  if (!adapter) throw new Error('CRM_ASSISTANT_NOT_ATTACHED');
  const before = await adapter.readContext(required(input.write.subjectId, 'SUBJECT'));
  const result = await adapter.writeMemory({ ...input.write, text: required(input.write.text, 'MEMORY'), source: required(input.write.source, 'SOURCE'), idempotencyKey: required(input.write.idempotencyKey, 'IDEMPOTENCY_KEY') });
  const receipt: CrmAssistantReceipt = { crmId: adapter.id, operation: 'memory-write', contributor: 'shared', beforeHash: hashContext(before), afterHash: hashContext(result.context), adapterReceipt: result.receipt ?? null, at: new Date().toISOString() };
  logger.audit('crm-assistant-bridge', 'Governed CRM assistant memory written', receipt);
  return { context: result.context, receipt };
}

export function __resetCrmAssistantAdapters(): void { adapters.clear(); }

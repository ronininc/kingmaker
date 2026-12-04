import { createHash, randomUUID, verify as verifySignature } from 'node:crypto';
import { getGovernanceStorage } from '../storage/db.js';

export type SovereignExecutionStage = 'INTENT' | 'EVIDENCE' | 'GOVERNANCE' | 'RECOMMENDATION' | 'AUTHORIZATION' | 'EXECUTION' | 'AUDIT';

export interface SovereignExecutionProposal {
  proposalId: string;
  tenantId: string;
  operatorId: string;
  engineId: string;
  intent: string;
  evidenceReceiptIds: string[];
  policyDecision: 'ALLOW' | 'DENY';
  policyReceiptId: string;
  recommendation: string;
  parameters: Record<string, unknown>;
  createdAt: string;
  authorizationPayload: string;
}

export interface SovereignExecutionResult {
  proposalId: string;
  status: 'DENIED' | 'COMPLETED' | 'FAILED';
  output?: Record<string, unknown>;
  outputHash?: string;
  auditHead: string;
  stages: SovereignExecutionStage[];
  error?: string;
}

const stable = (value: unknown): string => JSON.stringify(value, Object.keys(value as object).sort());
const digest = (value: unknown): string => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

export function initSovereignExecutionChain(): void {
  getGovernanceStorage().write('sovereignExecution.init', (db) => db.exec(`CREATE TABLE IF NOT EXISTS sovereign_execution_proposals (
    proposalId TEXT PRIMARY KEY, tenantId TEXT NOT NULL, engineId TEXT NOT NULL, proposalJson TEXT NOT NULL, createdAt TEXT NOT NULL
  ); CREATE TABLE IF NOT EXISTS sovereign_execution_audit (
    eventId TEXT PRIMARY KEY, proposalId TEXT NOT NULL, tenantId TEXT NOT NULL, engineId TEXT NOT NULL,
    stage TEXT NOT NULL, payloadHash TEXT NOT NULL, previousHash TEXT NOT NULL, eventHash TEXT NOT NULL,
    payloadJson TEXT NOT NULL, createdAt TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS idx_sovereign_execution_proposal ON sovereign_execution_audit(proposalId, createdAt);`));
}

function append(proposal: SovereignExecutionProposal, stage: SovereignExecutionStage, payload: unknown): string {
  return getGovernanceStorage().transaction('sovereignExecution.append', (db) => {
    const previous = db.prepare('SELECT eventHash FROM sovereign_execution_audit WHERE proposalId = ? ORDER BY rowid DESC LIMIT 1').get(proposal.proposalId) as { eventHash?: string } | undefined;
    const previousHash = previous?.eventHash ?? 'GENESIS';
    const payloadJson = JSON.stringify(payload);
    const payloadHash = digest(payloadJson);
    const createdAt = new Date().toISOString();
    const eventId = `exec-event-${randomUUID()}`;
    const eventHash = digest([eventId, proposal.proposalId, stage, payloadHash, previousHash, createdAt]);
    db.prepare('INSERT INTO sovereign_execution_audit VALUES (?,?,?,?,?,?,?,?,?,?)').run(eventId, proposal.proposalId, proposal.tenantId, proposal.engineId, stage, payloadHash, previousHash, eventHash, payloadJson, createdAt);
    return eventHash;
  });
}

export function createSovereignExecutionProposal(input: Omit<SovereignExecutionProposal, 'proposalId' | 'createdAt' | 'authorizationPayload'>): SovereignExecutionProposal {
  if (!input.tenantId.trim() || !input.operatorId.trim() || !input.engineId.trim() || !input.intent.trim()) throw new Error('SOVEREIGN_EXECUTION_IDENTITY_AND_INTENT_REQUIRED');
  if (!input.evidenceReceiptIds.length) throw new Error('SOVEREIGN_EXECUTION_EVIDENCE_REQUIRED');
  if (!input.policyReceiptId.trim()) throw new Error('SOVEREIGN_EXECUTION_POLICY_RECEIPT_REQUIRED');
  const createdAt = new Date().toISOString();
  const basis = { tenantId: input.tenantId, operatorId: input.operatorId, engineId: input.engineId, intent: input.intent, evidenceReceiptIds: [...new Set(input.evidenceReceiptIds)].sort(), policyDecision: input.policyDecision, policyReceiptId: input.policyReceiptId, recommendation: input.recommendation, parameters: input.parameters, createdAt };
  const proposalId = `execution-${digest(basis).slice(0, 24)}`;
  const authorizationPayload = stable({ proposalId, ...basis });
  const proposal = { ...basis, proposalId, authorizationPayload };
  getGovernanceStorage().write('sovereignExecution.saveProposal', (db) => db.prepare('INSERT OR REPLACE INTO sovereign_execution_proposals VALUES (?,?,?,?,?)').run(proposalId,proposal.tenantId,proposal.engineId,JSON.stringify(proposal),proposal.createdAt));
  append(proposal, 'INTENT', { intent: proposal.intent, operatorId: proposal.operatorId });
  append(proposal, 'EVIDENCE', { evidenceReceiptIds: proposal.evidenceReceiptIds });
  append(proposal, 'GOVERNANCE', { decision: proposal.policyDecision, policyReceiptId: proposal.policyReceiptId });
  append(proposal, 'RECOMMENDATION', { recommendation: proposal.recommendation, parameters: proposal.parameters });
  return proposal;
}

export function getSovereignExecutionProposal(tenantId: string, proposalId: string): SovereignExecutionProposal | null {
  const row = getGovernanceStorage().read('sovereignExecution.getProposal', (db) => db.prepare('SELECT proposalJson FROM sovereign_execution_proposals WHERE tenantId = ? AND proposalId = ?').get(tenantId,proposalId) as { proposalJson?: string } | undefined);
  return row?.proposalJson ? JSON.parse(row.proposalJson) : null;
}

export function verifySovereignAuthorization(proposal: SovereignExecutionProposal, signatureBase64: string, publicKeyPem: string): boolean {
  if (!signatureBase64.trim() || !publicKeyPem.trim()) return false;
  try { return verifySignature(null, Buffer.from(proposal.authorizationPayload), publicKeyPem, Buffer.from(signatureBase64, 'base64')); }
  catch { return false; }
}

export async function executeSovereignProposal(proposal: SovereignExecutionProposal, authorization: { signatureBase64: string; publicKeyPem: string; authorizationReceiptId: string }, executor: () => Promise<Record<string, unknown>>): Promise<SovereignExecutionResult> {
  const stages: SovereignExecutionStage[] = ['INTENT','EVIDENCE','GOVERNANCE','RECOMMENDATION'];
  if (proposal.policyDecision !== 'ALLOW') {
    const auditHead = append(proposal, 'AUDIT', { status: 'DENIED', reason: 'POLICY_DENIED' });
    return { proposalId: proposal.proposalId, status: 'DENIED', auditHead, stages: [...stages,'AUDIT'], error: 'POLICY_DENIED' };
  }
  if (!authorization.authorizationReceiptId.trim() || !verifySovereignAuthorization(proposal, authorization.signatureBase64, authorization.publicKeyPem)) {
    const auditHead = append(proposal, 'AUDIT', { status: 'DENIED', reason: 'SIGNED_AUTHORIZATION_REQUIRED' });
    return { proposalId: proposal.proposalId, status: 'DENIED', auditHead, stages: [...stages,'AUDIT'], error: 'SIGNED_AUTHORIZATION_REQUIRED' };
  }
  append(proposal, 'AUTHORIZATION', { authorizationReceiptId: authorization.authorizationReceiptId, signatureHash: digest(authorization.signatureBase64) });
  stages.push('AUTHORIZATION');
  try {
    const output = await executor();
    const outputHash = digest(output);
    append(proposal, 'EXECUTION', { status: 'COMPLETED', outputHash });
    const auditHead = append(proposal, 'AUDIT', { status: 'COMPLETED', outputHash });
    return { proposalId: proposal.proposalId, status: 'COMPLETED', output, outputHash, auditHead, stages: [...stages,'EXECUTION','AUDIT'] };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'EXECUTION_FAILED';
    append(proposal, 'EXECUTION', { status: 'FAILED', error: message });
    const auditHead = append(proposal, 'AUDIT', { status: 'FAILED', error: message });
    return { proposalId: proposal.proposalId, status: 'FAILED', auditHead, stages: [...stages,'EXECUTION','AUDIT'], error: message };
  }
}

export function auditSovereignExecution(proposalId: string): Array<{ stage: SovereignExecutionStage; previousHash: string; eventHash: string; payloadHash: string }> {
  return getGovernanceStorage().read('sovereignExecution.audit', (db) => db.prepare('SELECT stage,previousHash,eventHash,payloadHash FROM sovereign_execution_audit WHERE proposalId = ? ORDER BY rowid').all(proposalId) as unknown as Array<{ stage: SovereignExecutionStage; previousHash: string; eventHash: string; payloadHash: string }>);
}

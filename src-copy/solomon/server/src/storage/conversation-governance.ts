import { getGovernanceStorage } from './db.js';
import { appendLedger } from './ledger.js';
import { generateId } from '../utils/ids.js';

export interface GovernedConversationTurnInput {
  conversationId?: string;
  turnId?: string;
  userText: string;
  solomonResponse: string;
  tenantId: string;
  userId: string;
  mode: 'voice' | 'text';
  internetUsed: boolean;
  uploadedContextUsed: boolean;
  memoryUsed: boolean;
  confidence: number;
  sourceProofIds: string[];
  decisionId?: string | null;
  governanceFlags: string[];
  changeMindClause: string;
  // Compact guardrail decision trail (input + semantic + output rails). Persisted into
  // the tamper-evident ledger responsePayload so there is a durable, correlated audit
  // trail of what each rail decided — previously the decisions were returned in the HTTP
  // response but never stored anywhere.
  guardrailDecisions?: unknown[];
  // Deterministic voice-transcript correction provenance. `userText` above is what Solomon ACTED
  // on (corrected); this preserves the RAW transcript exactly as heard plus the substitutions that
  // were applied, so the ledger always shows the original — never a silent rewrite. Absent for
  // typed turns and voice turns that were unchanged.
  transcriptCorrection?: { raw: string; corrected: string; corrections: Array<{ from: string; to: string; rule: string }>; guarded: boolean; guardReason: string | null };
}

export interface GovernedConversationTurnRecord extends GovernedConversationTurnInput {
  conversationId: string;
  turnId: string;
  timestamp: string;
  auditHash: string;
  auditEventId: string;
}

function ensureConversationTable(): void {
  getGovernanceStorage().write('ensureConversationTable', (db) => {
    db.prepare(`
      CREATE TABLE IF NOT EXISTS conversation_turns (
        turnId TEXT PRIMARY KEY,
        conversationId TEXT NOT NULL,
        tenantId TEXT NOT NULL,
        userId TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        mode TEXT NOT NULL,
        userText TEXT NOT NULL,
        solomonResponse TEXT NOT NULL,
        internetUsed INTEGER NOT NULL,
        uploadedContextUsed INTEGER NOT NULL,
        memoryUsed INTEGER NOT NULL,
        confidence REAL NOT NULL,
        sourceProofIdsJson TEXT NOT NULL,
        decisionId TEXT,
        governanceFlagsJson TEXT NOT NULL,
        changeMindClause TEXT NOT NULL,
        auditHash TEXT NOT NULL,
        auditEventId TEXT NOT NULL
      )
    `).run();
  });
}

export function logGovernedConversationTurn(input: GovernedConversationTurnInput): GovernedConversationTurnRecord {
  ensureConversationTable();
  const timestamp = new Date().toISOString();
  const conversationId = input.conversationId || generateId('conv');
  const turnId = input.turnId || generateId('turn');
  const ledger = appendLedger({
    tenantId: input.tenantId,
    userId: input.userId,
    requestPayload: {
      action: 'conversation.turn',
      conversationId,
      turnId,
      mode: input.mode,
      internetUsed: input.internetUsed,
      uploadedContextUsed: input.uploadedContextUsed,
      memoryUsed: input.memoryUsed,
      sourceProofIds: input.sourceProofIds,
      // Raw transcript preserved verbatim (handoff §3): the original the operator said, plus any
      // deterministic homophone corrections applied before routing. Only recorded when a voice
      // correction actually changed the text or a guard suppressed one.
      ...(input.transcriptCorrection && (input.transcriptCorrection.corrections.length || input.transcriptCorrection.guarded)
        ? { transcriptCorrection: input.transcriptCorrection }
        : {}),
    },
    responsePayload: {
      turnId,
      confidence: input.confidence,
      governanceFlags: input.governanceFlags,
      changeMindClause: input.changeMindClause,
      guardrailDecisions: input.guardrailDecisions ?? [],
    },
    recordType: 'ACTION',
  });

  const record: GovernedConversationTurnRecord = {
    ...input,
    conversationId,
    turnId,
    timestamp,
    auditHash: ledger.hash,
    auditEventId: ledger.id,
  };

  getGovernanceStorage().write('logGovernedConversationTurn', (db) => {
    db.prepare(`
      INSERT INTO conversation_turns
        (turnId, conversationId, tenantId, userId, timestamp, mode, userText, solomonResponse,
         internetUsed, uploadedContextUsed, memoryUsed, confidence, sourceProofIdsJson,
         decisionId, governanceFlagsJson, changeMindClause, auditHash, auditEventId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.turnId,
      record.conversationId,
      record.tenantId,
      record.userId,
      record.timestamp,
      record.mode,
      record.userText,
      record.solomonResponse,
      record.internetUsed ? 1 : 0,
      record.uploadedContextUsed ? 1 : 0,
      record.memoryUsed ? 1 : 0,
      record.confidence,
      JSON.stringify(record.sourceProofIds),
      record.decisionId || null,
      JSON.stringify(record.governanceFlags),
      record.changeMindClause,
      record.auditHash,
      record.auditEventId,
    );
  });

  return record;
}

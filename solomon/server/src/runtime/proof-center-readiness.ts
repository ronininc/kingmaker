/**
 * Proof Center readiness — derives every reported capability status from a REAL signal.
 *
 * The Proof Center is the one surface whose entire job is to report what is actually proven, so a
 * status here may never be a literal. Each entry resolves to either the result of a live probe
 * against the governed storage, or the recorded status of a proof artifact that was actually
 * produced by a proof run. Where neither exists for a capability the entry reports UNVERIFIED:
 * a readiness reporter that cannot say "not ready" is decoration, not evidence.
 */
import fs from 'fs';
import path from 'path';
import { getDb, isGovernanceStorageReady, verifyAuditChain } from '../storage/db.js';

export type ProofCenterStatus =
  | 'AVAILABLE'
  | 'UNAVAILABLE'
  | 'UNVERIFIED'
  | 'ENABLED'
  | 'ENABLED_NO_EVENTS_RECORDED'
  | 'CHAIN_BROKEN'
  | 'NO_REPLAYABLE_RECORDS'
  | 'PROOF_FAILED'
  | 'GOVERNED_PLAN_ONLY_VALIDATED'
  | 'GOVERNED_ARTIFACT_ONLY_TESTED';

export interface ProofCenterCapability {
  status: ProofCenterStatus;
  /** What the status was derived FROM — a live probe result or a named proof artifact. */
  basis: string;
  /** True only when a real signal affirmatively backs the capability. */
  proven: boolean;
}

export type ProofCenterCapabilityId =
  | 'decisionConsole'
  | 'merchantRuntime'
  | 'crmGeneralIntake'
  | 'uploadContext'
  | 'fabricationCore'
  | 'codegenCore'
  | 'auditLedger'
  | 'replay';

export interface ProofArtifactReading {
  present: boolean;
  status: string | null;
}

export interface ProofCenterProbes {
  storageReady: boolean;
  /** Table names present in the live governed DB; null when the schema could not be read. */
  tables: ReadonlySet<string> | null;
  /** Result of a real chain verification; null when it could not be run. */
  auditChain: { valid: boolean; checkedEvents: number } | null;
  /** Replayable ledger rows actually on disk; null when the count could not be taken. */
  ledgerRecords: number | null;
  proofArtifacts: Record<string, ProofArtifactReading>;
}

export const FABRICATION_BOUNDARY_PROOF = 'fabrication-execution-boundary-proof.json';
export const CODEGEN_RUNNABLE_PROOF = 'codegen-runnable-proof.json';

const NO_PROBE_POSSIBLE = 'governed storage is not initialized; no runtime probe was possible';

export function proofCenterProjectRoot(): string {
  const cwd = process.cwd();
  return path.basename(cwd).toLowerCase() === 'server' ? path.dirname(cwd) : cwd;
}

function unverified(basis: string): ProofCenterCapability {
  return { status: 'UNVERIFIED', basis, proven: false };
}

/**
 * Schema presence in the LIVE database is a necessary condition a capability cannot fake: if the
 * spine never migrated, the tables are absent and the entry degrades instead of claiming green.
 */
function fromSchema(
  probes: ProofCenterProbes,
  required: readonly string[],
): ProofCenterCapability {
  const tables = probes.tables;
  if (!probes.storageReady || !tables) return unverified(NO_PROBE_POSSIBLE);

  const missing = required.filter((table) => !tables.has(table));
  if (missing.length > 0) {
    return {
      status: 'UNAVAILABLE',
      basis: `live schema probe: missing table(s) ${missing.join(', ')}`,
      proven: false,
    };
  }
  return {
    status: 'AVAILABLE',
    basis: `live schema probe: ${required.join(', ')} present`,
    proven: true,
  };
}

function fromProofArtifact(
  probes: ProofCenterProbes,
  file: string,
  passStatus: string,
  passStatusLabel: ProofCenterStatus,
): ProofCenterCapability {
  const artifact = probes.proofArtifacts[file];
  if (!artifact || !artifact.present) {
    return unverified(`proof artifact ${file} has never been produced`);
  }
  if (artifact.status !== passStatus) {
    return {
      status: 'PROOF_FAILED',
      basis: `proof artifact ${file} recorded ${artifact.status ?? 'no status field'}`,
      proven: false,
    };
  }
  return {
    status: passStatusLabel,
    basis: `proof artifact ${file} recorded ${passStatus}`,
    proven: true,
  };
}

function auditLedgerCapability(probes: ProofCenterProbes): ProofCenterCapability {
  if (!probes.storageReady || !probes.auditChain) return unverified(NO_PROBE_POSSIBLE);

  const { valid, checkedEvents } = probes.auditChain;
  if (!valid) {
    return {
      status: 'CHAIN_BROKEN',
      basis: `audit chain verification failed across ${checkedEvents} governed mutation event(s)`,
      proven: false,
    };
  }
  // An empty chain verifies trivially. Nothing has been recorded, so nothing has been proven.
  if (checkedEvents === 0) {
    return {
      status: 'ENABLED_NO_EVENTS_RECORDED',
      basis: 'audit chain verified, but no governed mutation events exist to verify',
      proven: false,
    };
  }
  return {
    status: 'ENABLED',
    basis: `audit chain verified across ${checkedEvents} governed mutation event(s)`,
    proven: true,
  };
}

function replayCapability(probes: ProofCenterProbes): ProofCenterCapability {
  const schema = fromSchema(probes, ['ledger', 'decisions']);
  if (!schema.proven) return schema;

  // Replay re-runs a stored decision from its ledger record; with no records there is nothing
  // replayable, and reporting AVAILABLE would claim a capability that cannot be exercised.
  if (probes.ledgerRecords === null) {
    return unverified('ledger row count could not be read; replay availability is unknown');
  }
  if (probes.ledgerRecords === 0) {
    return {
      status: 'NO_REPLAYABLE_RECORDS',
      basis: 'live probe: ledger holds 0 replayable records',
      proven: false,
    };
  }
  return {
    status: 'AVAILABLE',
    basis: `live probe: ledger holds ${probes.ledgerRecords} replayable record(s)`,
    proven: true,
  };
}

export function resolveProofCenterCapabilities(
  probes: ProofCenterProbes,
): Record<ProofCenterCapabilityId, ProofCenterCapability> {
  return {
    decisionConsole: fromSchema(probes, ['decisions', 'decision_records']),
    merchantRuntime: fromSchema(probes, ['merchant_profile_state']),
    crmGeneralIntake: fromSchema(probes, ['crm_customers', 'crm_locations']),
    uploadContext: fromSchema(probes, ['file_catalog']),
    fabricationCore: fromProofArtifact(
      probes,
      FABRICATION_BOUNDARY_PROOF,
      'FABRICATION_EXECUTION_BOUNDARY_PROOF_PASS',
      'GOVERNED_PLAN_ONLY_VALIDATED',
    ),
    codegenCore: fromProofArtifact(
      probes,
      CODEGEN_RUNNABLE_PROOF,
      'CODEGEN_RUNNABLE_PROOF_PASS',
      'GOVERNED_ARTIFACT_ONLY_TESTED',
    ),
    auditLedger: auditLedgerCapability(probes),
    replay: replayCapability(probes),
  };
}

function readProofArtifact(file: string): ProofArtifactReading {
  const full = path.join(proofCenterProjectRoot(), '.test-runtime', 'proofs', file);
  if (!fs.existsSync(full)) return { present: false, status: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as { status?: unknown };
    return { present: true, status: typeof parsed.status === 'string' ? parsed.status : null };
  } catch {
    // An unreadable artifact is not a pass. Present-but-unparseable resolves to PROOF_FAILED.
    return { present: true, status: null };
  }
}

export function collectProofCenterProbes(): ProofCenterProbes {
  const storageReady = isGovernanceStorageReady();
  let tables: ReadonlySet<string> | null = null;
  let ledgerRecords: number | null = null;
  let auditChain: { valid: boolean; checkedEvents: number } | null = null;

  if (storageReady) {
    try {
      const db = getDb();
      const rows = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>;
      const present = new Set(rows.map((row) => String(row.name)));
      tables = present;
      if (present.has('ledger')) {
        const row = db.prepare('SELECT COUNT(*) AS n FROM ledger').get() as { n?: number } | undefined;
        ledgerRecords = Number(row?.n ?? 0);
      }
    } catch {
      tables = null;
      ledgerRecords = null;
    }
    try {
      const verification = verifyAuditChain();
      auditChain = { valid: verification.valid, checkedEvents: verification.checkedEvents };
    } catch {
      auditChain = null;
    }
  }

  return {
    storageReady,
    tables,
    ledgerRecords,
    auditChain,
    proofArtifacts: {
      [FABRICATION_BOUNDARY_PROOF]: readProofArtifact(FABRICATION_BOUNDARY_PROOF),
      [CODEGEN_RUNNABLE_PROOF]: readProofArtifact(CODEGEN_RUNNABLE_PROOF),
    },
  };
}

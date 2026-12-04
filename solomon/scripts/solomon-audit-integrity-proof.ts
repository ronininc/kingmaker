import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const proofDir = path.join(root, '.test-runtime', 'proofs');
const runtimeRoot = path.join(root, '.test-runtime', 'audit-integrity-runtime');
fs.mkdirSync(proofDir, { recursive: true });
if (!path.resolve(runtimeRoot).startsWith(path.resolve(root) + path.sep)) {
  throw new Error(`Refusing to reset audit proof runtime outside workspace: ${runtimeRoot}`);
}
fs.rmSync(runtimeRoot, { recursive: true, force: true });
fs.mkdirSync(runtimeRoot, { recursive: true });

process.env.SOLOMON_DATA_DIR = path.join(runtimeRoot, 'data');
process.env.SOLOMON_RUNTIME_DATA_DIR = path.join(runtimeRoot, 'data');
process.env.SOLOMON_SECURE_ROOT = path.join(runtimeRoot, 'secure');
process.env.SOLOMON_KEYS_ROOT = path.join(runtimeRoot, 'secure', 'keys');

const reportPath = path.join(proofDir, 'audit-integrity-proof.json');

function writeReport(report: Record<string, unknown>): void {
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
}

async function main(): Promise<void> {
try {
  const { initDb, getDb } = await import('../server/src/storage/db.js');
  const {
    exportReplayProof,
    verifyAuditChain,
    withGovernedMutation,
  } = await import('../server/src/storage/governance-storage.js');

  initDb();
  const tenantId = 'audit-integrity-proof';
  const db = getDb();

  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_integrity_probe (
      id TEXT PRIMARY KEY,
      payloadJson TEXT NOT NULL,
      createdAt TEXT NOT NULL
    )
  `);

  const mutation = withGovernedMutation({
    tenantId,
    userId: 'audit-proof-runner',
    mutationType: 'AUDIT_INTEGRITY_PROBE_MUTATION',
    entityType: 'audit_integrity_probe',
    entityId: 'probe-001',
    operation: 'solomon:audit-integrity-proof',
    payload: {
      id: 'probe-001',
      assertion: 'governed mutation must create hash chain and merkle proof',
    },
  }, (innerDb, proof) => {
    innerDb.prepare(`
      INSERT OR REPLACE INTO audit_integrity_probe (id, payloadJson, createdAt)
      VALUES (?, ?, ?)
    `).run(
      'probe-001',
      JSON.stringify({ proofEventId: proof.eventId, merkleRoot: proof.merkleRoot }),
      proof.timestamp,
    );
    return { inserted: true, proofEventId: proof.eventId };
  });

  const validBeforeTamper = verifyAuditChain(tenantId);
  const replayProof = exportReplayProof(tenantId);

  db.prepare(`
    UPDATE governed_mutation_events
    SET payloadJson = ?
    WHERE eventId = ?
  `).run(JSON.stringify({ tampered: true }), mutation.auditProof.eventId);

  const validAfterTamper = verifyAuditChain(tenantId);

  const report = {
    status: validBeforeTamper.valid && !validAfterTamper.valid
      ? 'AUDIT_INTEGRITY_PASS'
      : 'AUDIT_INTEGRITY_FAIL',
    runtimeRoot,
    createdGovernedMutation: mutation.result.inserted === true,
    proof: mutation.auditProof,
    hashChainVerified: validBeforeTamper.valid,
    merkleVerified: validBeforeTamper.valid && replayProof.verification.merkleRoot === mutation.auditProof.merkleRoot,
    replayExportIncludesMerkle: replayProof.events.some((event) => event.merkleRoot === mutation.auditProof.merkleRoot),
    tamperDetected: !validAfterTamper.valid && validAfterTamper.brokenAt.length > 0,
    tamperBrokenAt: validAfterTamper.brokenAt,
    cleanup: 'Disposable proof runtime under .test-runtime/audit-integrity-runtime; production/runtime data was not touched.',
    reportPath,
  };
  writeReport(report);

  if (report.status !== 'AUDIT_INTEGRITY_PASS') {
    console.error(`AUDIT_INTEGRITY_FAIL: ${reportPath}`);
    process.exit(1);
  }

  console.log(`AUDIT_INTEGRITY_PASS: ${reportPath}`);
} catch (error) {
  const report = {
    status: 'AUDIT_INTEGRITY_FAIL',
    error: error instanceof Error ? error.message : String(error),
    reportPath,
  };
  writeReport(report);
  console.error(`AUDIT_INTEGRITY_FAIL: ${report.error}`);
  process.exit(1);
}
}

void main();

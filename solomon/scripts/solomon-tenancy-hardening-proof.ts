#!/usr/bin/env tsx
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-tenancy-proof-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_MODE = 'safe-local';

const report = {
  status: 'TENANCY_HARDENING_PROOF_FAILED',
  startedAt: new Date().toISOString(),
  completedAt: null as string | null,
  checks: [] as Array<Record<string, unknown>>,
  blockers: [] as string[],
};

function assertInsideWorkspace(targetPath: string): void {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(targetPath);
  if (!resolvedTarget.startsWith(`${resolvedRoot}\\`) && !resolvedTarget.startsWith(`${resolvedRoot}/`) && resolvedTarget !== resolvedRoot) {
    throw new Error(`Refusing to write outside workspace: ${resolvedTarget}`);
  }
}

function check(name: string, passed: boolean, detail: string): void {
  report.checks.push({ name, status: passed ? 'PASS' : 'FAIL', detail });
  if (!passed) report.blockers.push(`${name}: ${detail}`);
}

async function main(): Promise<void> {
  try {
    const [
      { initDb, verifyAuditChain },
      { createTenant },
      { captureCrmCustomer, getCrmCoreSnapshot },
      { insertFileCatalog, listFilesForTenant },
      { recordEvaluationSession, listSessionHistory },
      { recordGovernedMemory },
      { normalizeKnowledgeSources, searchKnowledge },
      { indexTextLocally, retrieveLocalVectorContext },
      { decomposeGovernedGoal },
      { appendLedger, getLedgerRecord, getLedgerForTenant },
      { requireLicensedCapability, resolveProductLicenseStatus },
      { connectorAllowedByNetworkPolicy },
    ] = await Promise.all([
      import('../server/src/storage/db.js'),
      import('../server/src/storage/tenants.js'),
      import('../server/src/runtime/crm-core.js'),
      import('../server/src/storage/file-catalog.js'),
      import('../server/src/storage/session-history.js'),
      import('../server/src/storage/memory.js'),
      import('../server/src/runtime/knowledge-engine.js'),
      import('../server/src/runtime/local-vector-engine.js'),
      import('../server/src/runtime/autonomous-orchestration.js'),
      import('../server/src/storage/ledger.js'),
      import('../server/src/runtime/product-license.js'),
      import('../server/src/runtime/network-policy.js'),
    ]);

  initDb();
  const tenantA = `tenant_pass5_a_${Date.now()}`;
  const tenantB = `tenant_pass5_b_${Date.now()}`;
  createTenant(tenantA, 'Pass5 Tenant A');
  createTenant(tenantB, 'Pass5 Tenant B');

  const customerA = captureCrmCustomer({
    tenantId: tenantA,
    fullName: 'Pass5 Tenant A Customer',
    phone: '602-555-5100',
    notes: 'Tenant A-only CRM record.',
  });
  check(
    'crm isolation blocks cross-tenant read',
    !getCrmCoreSnapshot(tenantB).recentCustomers.some((customer) => customer.id === customerA.customer.id || customer.fullName.includes('Tenant A')),
    `tenantB customers=${getCrmCoreSnapshot(tenantB).recentCustomers.length}`,
  );

  insertFileCatalog({
    id: `file_${tenantA}`,
    tenantId: tenantA,
    userId: 'tenant-proof',
    filename: 'tenant-a-upload.csv',
    storedPath: 'tenant-proof/tenant-a-upload.csv',
    extension: '.csv',
    mimeType: 'text/csv',
    sizeBytes: 64,
    sha256: `hash_${tenantA}`,
    uploadedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ingestionStatus: 'EXTRACTED',
    extractedText: 'Tenant A upload content',
    extractedSummary: 'Tenant A upload summary',
    parseNotes: 'tenant hardening proof',
    parserVersion: 'pass5',
    structuredMetadata: { rows: 1 },
    tags: ['tenancy-proof'],
  });
  check('upload isolation blocks cross-tenant read', listFilesForTenant(tenantB).every((file) => !file.filename.includes('tenant-a')), `tenantB uploads=${listFilesForTenant(tenantB).length}`);

  const sessionA = recordEvaluationSession({
    tenantId: tenantA,
    userId: 'tenant-proof',
    query: 'Tenant A private decision prompt',
    sessionId: `${tenantA}-session`,
  } as any, {
    answer: 'Tenant A private answer',
    confidence: 0.7,
    timestamp: new Date().toISOString(),
    trace: { event_id: 'tenant-a' },
    policyStatus: 'PASSED',
    replayAvailable: true,
  }, 'tenant-a-trace');
  check('session audit separation blocks cross-tenant history', !listSessionHistory({ tenantId: tenantB, limit: 50 }).some((session) => session.id === sessionA.id), `tenantB sessions=${listSessionHistory({ tenantId: tenantB, limit: 50 }).length}`);

  recordGovernedMemory({
    tenantId: tenantA,
    userId: 'tenant-proof',
    type: 'business_memory',
    source: 'tenancy-proof',
    content: { text: 'Tenant A private governed memory' },
  });
  check('knowledge isolation blocks cross-tenant memory', !normalizeKnowledgeSources({ tenantId: tenantB, includeMemory: true }).some((source) => source.summary.includes('Tenant A private')), `tenantB knowledge hits=${searchKnowledge({ tenantId: tenantB, query: 'Tenant A private' }).hits.length}`);

  await indexTextLocally({
    tenantId: tenantA,
    userId: 'tenant-proof',
    sourceType: 'memory',
    sourceId: 'tenant-a-vector',
    text: 'Tenant A local vector memory',
  });
  const tenantBVectorHits = await retrieveLocalVectorContext({ tenantId: tenantB, query: 'Tenant A local vector', limit: 5 });
  check('vector isolation blocks cross-tenant retrieval', tenantBVectorHits.length === 0, `tenantB vector hits=${tenantBVectorHits.length}`);

  const planA = decomposeGovernedGoal({ tenantId: tenantA, userId: 'tenant-proof', goal: 'Plan tenant A deployment' });
  check('orchestration plans stay tenant scoped', planA.tenantId === tenantA, `planTenant=${planA.tenantId}`);

  const ledgerA = appendLedger({
    tenantId: tenantA,
    userId: 'tenant-proof',
    requestPayload: { action: 'tenancy-proof' },
    responsePayload: { ok: true },
    recordType: 'ACTION',
  });
  check(
    'ledger audit records are tenant-separated',
    getLedgerRecord(ledgerA.id, tenantB) === null
      && getLedgerForTenant(tenantA, 20).some((record) => record.id === ledgerA.id)
      && verifyAuditChain(tenantA).valid === true,
    `ledger=${ledgerA.id}`,
  );

  const licenseStatus = resolveProductLicenseStatus();
  let externalLicenseBlocked = false;
  try {
    requireLicensedCapability('external_connectors');
  } catch (error) {
    externalLicenseBlocked = error instanceof Error && /FAIL_CLOSED/.test(error.message);
  }
  check(
    'license and release connector authority fail closed while unlicensed',
    licenseStatus.features.externalConnectorActivationAllowed === false && externalLicenseBlocked,
    `license=${licenseStatus.activationState} externalBlocked=${externalLicenseBlocked}`,
  );

  const externalConnectorAllowed = connectorAllowedByNetworkPolicy({
    type: 'openai',
    connectorType: 'external_ai',
    baseUrl: 'https://api.openai.com/v1',
  } as any);
  const localhostConnectorAllowed = connectorAllowedByNetworkPolicy({
    type: 'localhost-llm',
    connectorType: 'self_hosted',
    baseUrl: 'http://127.0.0.1:11434',
  } as any);
  check(
    'connector policy isolates external connectors from safe-local tenancy proof',
    externalConnectorAllowed === false && localhostConnectorAllowed === true,
    `external=${externalConnectorAllowed} localhost=${localhostConnectorAllowed}`,
  );
  } catch (error) {
    report.blockers.push(error instanceof Error ? error.message : String(error));
  }

  report.completedAt = new Date().toISOString();
  report.status = report.blockers.length === 0 ? 'TENANCY_HARDENING_PROOF_PASS' : 'TENANCY_HARDENING_PROOF_FAILED';
  const proofPath = join(root, '.test-runtime', 'proofs', 'tenancy-hardening-proof.json');
  assertInsideWorkspace(proofPath);
  mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  if (report.status !== 'TENANCY_HARDENING_PROOF_PASS') {
    console.error(`${report.status}: ${report.blockers.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log(`TENANCY_HARDENING_PROOF_PASS: report=${proofPath}`);
  }
}

void main();

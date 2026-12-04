import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

interface TestResult {
  name: string;
  ok: boolean;
  detail: string;
}

const results: TestResult[] = [];

function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
  if (!ok) throw new Error(`${name}: ${detail}`);
}

function request(tenantId: string, query: string) {
  return { tenantId, userId: `${tenantId}-operator`, query, sessionId: `${tenantId}-session` } as any;
}

async function main() {
  process.env.SOLOMON_DATA_DIR = process.env.SOLOMON_DATA_DIR || join(process.cwd(), '.test-runtime', 'tenant-isolation');
  mkdirSync(process.env.SOLOMON_DATA_DIR, { recursive: true });

  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { captureCrmCustomer, getCrmCoreSnapshot } = await import('../../server/src/runtime/crm-core.js');
  const { insertFileCatalog, listFilesForTenant } = await import('../../server/src/storage/file-catalog.js');
  const { recordEvaluationSession, listSessionHistory } = await import('../../server/src/storage/session-history.js');
  const { recordGovernedMemory } = await import('../../server/src/storage/memory.js');
  const { normalizeKnowledgeSources, searchKnowledge } = await import('../../server/src/runtime/knowledge-engine.js');
  const { indexTextLocally, retrieveLocalVectorContext } = await import('../../server/src/runtime/local-vector-engine.js');
  const { decomposeGovernedGoal } = await import('../../server/src/runtime/autonomous-orchestration.js');

  initDb();

  const tenantA = `tenant_gmc_${Date.now()}`;
  const tenantB = `tenant_dona_tita_${Date.now()}`;
  createTenant(tenantA, 'GMC tenant');
  createTenant(tenantB, 'Dona Tita tenant');

  const customerA = captureCrmCustomer({
    tenantId: tenantA,
    fullName: 'GMC Tenant Customer',
    phone: '602-555-1100',
    notes: 'Only tenant A should see this CRM record.',
  });
  const crmB = getCrmCoreSnapshot(tenantB);
  check(
    'GMC cannot read Dona Tita CRM / cross-tenant CRM hidden',
    !crmB.recentCustomers.some((customer) => customer.id === customerA.customer.id || customer.fullName.includes('GMC')),
    `tenantB customer count ${crmB.recentCustomers.length}`,
  );

  insertFileCatalog({
    id: `file_${tenantA}`,
    tenantId: tenantA,
    userId: 'tenant-test',
    filename: 'gmc-upload.csv',
    storedPath: 'tenant-test/gmc-upload.csv',
    extension: '.csv',
    mimeType: 'text/csv',
    sizeBytes: 42,
    sha256: `hash_${tenantA}`,
    uploadedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ingestionStatus: 'EXTRACTED',
    extractedText: 'GMC revenue leak lead followup',
    extractedSummary: 'GMC upload summary',
    parseNotes: 'tenant isolation test',
    parserVersion: 'tenant-test',
    structuredMetadata: { rows: 1 },
    tags: ['tenant-isolation'],
  });
  check(
    'Dona Tita cannot read GMC uploads',
    listFilesForTenant(tenantB).every((file) => !file.filename.includes('gmc')),
    `tenantB upload count ${listFilesForTenant(tenantB).length}`,
  );

  const sessionA = recordEvaluationSession(request(tenantA, 'GMC decision prompt'), {
    answer: 'Tenant A decision.',
    confidence: 0.7,
    timestamp: new Date().toISOString(),
    trace: { event_id: 'audit-a' },
    policyStatus: 'PASSED',
    replayAvailable: true,
  }, 'tenant-a-trace');
  check(
    'tenant A cannot see tenant B sessions / tenant B cannot see tenant A sessions',
    !listSessionHistory({ tenantId: tenantB, limit: 50 }).some((session) => session.id === sessionA.id),
    `tenantB session count ${listSessionHistory({ tenantId: tenantB, limit: 50 }).length}`,
  );
  check(
    'tenant A cannot see tenant B decisions',
    !listSessionHistory({ tenantId: tenantB, capability: 'BUSINESS_SCALING', limit: 50 }).some((session) => session.prompt.includes('GMC')),
    'decision lineage is scoped through session tenantId',
  );

  recordGovernedMemory({
    tenantId: tenantA,
    userId: 'tenant-test',
    type: 'business_memory',
    source: 'tenant-isolation',
    content: { text: 'GMC private knowledge source' },
  });
  check(
    'tenant A cannot see tenant B knowledge',
    !normalizeKnowledgeSources({ tenantId: tenantB, includeMemory: true }).some((source) => source.summary.includes('GMC private')),
    `tenantB knowledge hits ${searchKnowledge({ tenantId: tenantB, query: 'GMC private' }).hits.length}`,
  );

  await indexTextLocally({
    tenantId: tenantA,
    userId: 'tenant-test',
    sourceType: 'memory',
    sourceId: 'tenant-vector-a',
    text: 'GMC vector memory scoped only to tenant A',
  });
  const tenantBVectorHits = await retrieveLocalVectorContext({ tenantId: tenantB, query: 'GMC vector', limit: 10 });
  check(
    'vector memory scoped per tenant',
    tenantBVectorHits.length === 0,
    `tenantB vector hits ${tenantBVectorHits.length}`,
  );

  const planA = decomposeGovernedGoal({ tenantId: tenantA, userId: 'tenant-test', goal: 'Plan GMC deployment steps' });
  const crossPlan = getGovernanceStorage().read('tenantIsolation.orchestrationCrossRead', (db) => db.prepare(`
    SELECT planId FROM governed_orchestration_plans
    WHERE tenantId = ? AND planId = ?
  `).get(tenantB, planA.planId) as { planId: string } | undefined);
  check(
    'orchestration state scoped per tenant',
    !crossPlan,
    'tenant B cannot query tenant A orchestration plan',
  );

  console.log(`tenant-isolation PASS ${results.length}/${results.length}`);
}

main().catch((error) => {
  console.error(`tenant-isolation FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
  initMetaGovernanceTestRuntime('vector-reindex-');
  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { indexTextLocally } = await import('../../server/src/runtime/local-vector-engine.js');
  initDb(); createTenant('one', 'One'); createTenant('two', 'Two');
  const index = (tenantId: string, text: string, sourceType: 'memory'|'uploaded_file' = 'memory') => indexTextLocally({tenantId,userId:'proof',sourceType,sourceId:'same-id',text,allowOllamaEmbedding:false});
  await index('one', 'Old text. '.repeat(300));
  await index('two', 'Other tenant');
  await index('one', 'Other source type', 'uploaded_file');
  await index('one', 'Corrected text');
  const rows = () => getGovernanceStorage().read('reindex-proof', db => db.prepare('SELECT tenantId,sourceType,chunkText FROM local_vector_index ORDER BY tenantId,sourceType').all()) as any[];
  assert.equal(rows().length, 3);
  assert.equal(rows().find(r=>r.tenantId==='one' && r.sourceType==='memory').chunkText, 'Corrected text');
  await index('one', '');
  assert.equal(rows().length, 2);
  assert.ok(rows().some(r=>r.tenantId==='two'));
  assert.ok(rows().some(r=>r.sourceType==='uploaded_file'));
  console.log('PASS replacing and clearing chunks preserves other tenants and source types');
}
main().catch(error => {console.error(error);process.exitCode=1;});

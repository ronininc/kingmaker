import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage, getEvidencePacketById } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage, getDigitalTwinObject, renderDigitalTwinSnapshot } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initRealityGraphStorage } from '../../server/src/reality_engine/reality-construction-engine.js';
import { perceiveSources } from '../../server/src/perception/adaptive-retrieval.js';
import { executeRuntimeRequest, initRuntimeOrchestratorStorage } from '../../server/src/runtime_orchestrator/runtime-orchestrator.js';

async function main(): Promise<void> {
const tenantId = 'primary';
initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initRealityGraphStorage(); initRuntimeOrchestratorStorage();

const html = '<html><head><title>Twin Cafe Article</title><link rel="canonical" href="https://example.com/twin-cafe"></head><body><h1>Growth note</h1><p>Twin Cafe has a revenue opportunity.</p><blockquote>Risk: owner capacity is blocked.</blockquote><table><tr><td>merchant</td><td>Twin Cafe</td></tr></table></body></html>';
const perceived = await perceiveSources({ tenantId, sources: [
  { source_id: 'web', source_type: 'web_article', source_reference: 'HTTPS://EXAMPLE.COM/twin-cafe#section', display_name: 'Article', content: html },
  { source_id: 'pdf', source_type: 'pdf', source_reference: 'file:twin.pdf', display_name: 'PDF', content: 'Page One Heading\nA PDF paragraph.\fPage Two\nMissing information needed: signature date.' },
  { source_id: 'code', source_type: 'github_code', source_reference: 'https://github.com/org/repo/blob/main/src/app.ts', display_name: 'app.ts', content: 'export function repairWorkflow() {\n  return true;\n}' },
  { source_id: 'md', source_type: 'markdown_docs', source_reference: 'docs:api.md', display_name: 'API docs', content: '# Runtime API\nPOST /api/runtime/execute\n```ts\nexecuteRuntimeRequest()\n```' },
  { source_id: 'sheet', source_type: 'spreadsheet_csv', source_reference: 'workbook:ops.csv', display_name: 'Ops Sheet', content: 'merchant,amount,formula\nTwin Cafe,900,=A1+B1' },
  { source_id: 'crm', source_type: 'crm_record', source_reference: 'crm:twin', display_name: 'CRM', content: 'Owner: Alex\nStatus: blocked\nRevenue: $900' },
  { source_id: 'email', source_type: 'email', source_reference: 'email:twin', display_name: 'Email', content: 'From: alex@example.com\nSubject: Follow up\nBody: Please repair the workflow.' },
  { source_id: 'image', source_type: 'image/png', source_reference: 'image:menu.png', display_name: 'Menu screenshot' },
  { source_id: 'down', source_type: 'web_article', source_reference: 'https://down.example/item', display_name: 'Down', retrieval_status: 'failed', failure_reason: 'timeout', fallback_sources: [{ source_id: 'down-cache', source_type: 'document', source_reference: 'cache:down', display_name: 'Cached Down', content: 'Fallback equivalent observation.' }] },
] });

assert.ok(perceived.sources.some((source) => source.source_reference === 'https://example.com/twin-cafe'));
assert.ok(perceived.sources.find((source) => source.source_id === 'web')?.anchors?.some((anchor) => anchor.region_type === 'heading'));
assert.ok(perceived.sources.find((source) => source.source_id === 'pdf')?.anchors?.some((anchor) => anchor.page_number === 2));
assert.ok(perceived.sources.find((source) => source.source_id === 'code')?.anchors?.some((anchor) => anchor.region_type === 'code_symbol'));
assert.ok(perceived.sources.find((source) => source.source_id === 'md')?.anchors?.some((anchor) => anchor.region_type === 'heading'));
assert.ok(perceived.sources.find((source) => source.source_id === 'sheet')?.anchors?.some((anchor) => anchor.region_type === 'table_cell' && anchor.column_name === 'formula'));
assert.ok(perceived.sources.find((source) => source.source_id === 'crm')?.anchors?.some((anchor) => anchor.region_type === 'crm_field' && anchor.column_name === 'Owner'));
assert.ok(perceived.sources.find((source) => source.source_id === 'email')?.anchors?.some((anchor) => anchor.region_type === 'crm_field' && anchor.column_name === 'Subject'));
assert.ok(perceived.sources.find((source) => source.source_id === 'image')?.render_status === 'partial');
assert.ok(perceived.diagnostics.every((diagnostic) => diagnostic.adapter_used && diagnostic.final_status));

const run = await executeRuntimeRequest({ tenantId, userId: 'operator', inputMode: 'chat', input: 'Perceive Twin Cafe sources and explain risks before action.', sources: perceived.sources });
assert.ok(run.trace.events.some((event) => event.data?.perception_diagnostics));
assert.ok(run.realityGraph.construction_events.some((event) => event.stage === 'anchors_created'));
assert.ok(run.evidencePacket.render_failures?.includes('image:menu.png'));
assert.ok(getEvidencePacketById(tenantId, run.evidencePacket.conclusion_id));
const firstTwinId = run.realityGraph.related_twin_ids[0]!;
const firstTwin = getDigitalTwinObject(tenantId, firstTwinId);
assert.ok(firstTwin?.metadata.perceptionDiagnostics);
const snapshot = renderDigitalTwinSnapshot(tenantId, firstTwinId, firstTwin?.evidence_anchors[0]?.anchor_id);
assert.ok(snapshot?.surrogate_html.includes('data-highlighted'));
console.log('adaptive perception runtime validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });

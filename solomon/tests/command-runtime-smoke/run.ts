import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage, persistEvidencePacket, persistOperationalObjects, persistVoiceRuntimeEvent, searchOperationalObjects, listVoiceSessions, createRepairItemFromPacket, listRepairItems } from '../../server/src/storage/evidence-runtime.js';
import { operationalObjectsFromUploadedFile } from '../../server/src/operational_objects/upload-operational-ingestion.js';
import { retrieveForConversation } from '../../server/src/retrieval/conversation-aware-retrieval.js';
import { createEvidencePacket, evidenceFromOperationalObject } from '../../server/src/evidence_engine/evidence-engine.js';
import { renderEvidenceDashboardState } from '../../server/src/evidence_dashboard/evidence-dashboard.js';
import { buildExecutiveOperationsBriefFromStorage } from '../../server/src/executive_brief/executive-brief.js';

function zipStore(entries: Record<string, string>): Buffer {
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(entries)) {
    const data = Buffer.from(value); const file = Buffer.from(name); const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0, 8); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(file.length, 26);
    chunks.push(header, file, data);
  }
  return Buffer.concat(chunks);
}
const tenantId = 'primary';
initDb(); initCommandRuntimeStorage();
const dir = join(process.cwd(), 'artifacts', 'command-runtime'); mkdirSync(dir, { recursive: true });
const xlsxPath = join(dir, 'command-smoke.xlsx');
writeFileSync(xlsxPath, zipStore({
  'xl/workbook.xml': '<workbook xmlns:r="x"><sheets><sheet name="Merchants" r:id="rId1"/><sheet name="Projects" r:id="rId2"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c><v>merchant</v></c><c><v>follow_up</v></c><c><v>revenue</v></c></row><row><c><v>Smoke Cafe</v></c><c><v>Call today</v></c><c><v>1800</v></c></row></sheetData></worksheet>',
  'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c><v>project</v></c><c><v>task</v></c></row><row><c><v>Smoke Install</v></c><c><v>Schedule tech</v></c></row></sheetData></worksheet>',
}));
const objects = operationalObjectsFromUploadedFile({ id: 'smoke_xlsx', tenantId, userId: 'smoke', filename: 'command-smoke.xlsx', storedPath: xlsxPath, extension: '.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sizeBytes: 10, sha256: 'smoke', uploadedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ingestionStatus: 'EXTRACTED', extractedText: null, extractedSummary: null, parseNotes: null, parserVersion: 'smoke', structuredMetadata: null, tags: [] });
assert.ok(objects.length >= 2); persistOperationalObjects(tenantId, objects);
const retrieved = retrieveForConversation('What should we do for Smoke Cafe follow-up?', searchOperationalObjects(tenantId, 'Smoke Cafe follow-up'));
assert.ok(retrieved.objects.length >= 1);
const packet = createEvidencePacket({ userQuestion: retrieved.query, finalConclusion: 'Smoke Cafe follow-up should be capacity-gated before outreach.', evidence: retrieved.objects.map((object) => evidenceFromOperationalObject(object)), capacity: { requestedWork: 'Smoke Cafe outreach', owner: 'ops', resourcesRequired: ['ops capacity'], resourcesAvailable: [], demandRisk: 'medium' }, problemDetected: 'Smoke workflow needs tracked repair validation', relatedEntities: retrieved.objects.map((object) => object.entity_id) });
persistEvidencePacket({ tenantId, packet, conversationId: 'command-smoke', sessionId: 'command-smoke' });
assert.equal(renderEvidenceDashboardState(packet).status, 'concluded');
persistVoiceRuntimeEvent({ session_id: 'command-smoke', tenant_id: tenantId, conversation_id: 'command-smoke', turn_index: 1, previous_state: 'thinking', next_state: 'speaking', event: 'evaluation_completed', reason: 'smoke', timestamp: new Date().toISOString(), evidence_packet_id: packet.conclusion_id, dashboard_id: `dashboard_${packet.conclusion_id}`, runtime_context: {} });
persistVoiceRuntimeEvent({ session_id: 'command-smoke', tenant_id: tenantId, conversation_id: 'command-smoke', turn_index: 1, previous_state: 'speaking', next_state: 'idle', event: 'narration_completed', reason: 'smoke', timestamp: new Date().toISOString(), evidence_packet_id: packet.conclusion_id, dashboard_id: `dashboard_${packet.conclusion_id}`, runtime_context: {} });
assert.ok(listVoiceSessions(tenantId).some((session) => session.session_id === 'command-smoke'));
const repair = createRepairItemFromPacket(tenantId, packet); assert.ok(repair);
assert.ok(listRepairItems(tenantId).some((item) => item.repair_item_id === repair?.repair_item_id));
const brief = buildExecutiveOperationsBriefFromStorage(tenantId); assert.ok(brief.evidence_packets.length >= 1); assert.ok(brief.capacity_constraints.length >= 0);
console.log('command-runtime production smoke passed');

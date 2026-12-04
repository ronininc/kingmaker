import assert from 'node:assert/strict';
import { __resetCrmAssistantAdapters, readCrmAssistantContext, requestCrmAssistantContribution, writeCrmAssistantMemory } from '../../server/src/runtime/crm-assistant-bridge.js';
import { registerMcpCrmBinding } from '../../server/src/runtime/crm-connector-mcp.js';

const binding = {
  crmId: 'any-crm', label: 'Any CRM', party: 'Client', intake: 'either' as const, ownedByOperator: false,
  billing: 'custom-one-off' as const, entitlement: { stacks: ['lead-finder'] as const, brain: 'byo' as const },
  resultSurface: { target: 'lead-record' as const, attachDevLinks: false, attachMarketPrice: false },
};
const state = { revision: '1', memory: [] as Array<{ id: string; text: string }> };
const calls: string[] = [];
const result = (data: unknown) => ({ ok: true, isError: false, result: { structuredContent: data }, error: null });
const mcp = { async callTool(tool: string, args: Record<string, unknown> = {}) {
  calls.push(tool);
  if (tool === 'crm.assistantContext') return result({ crmId: 'any-crm', subjectId: args.subjectId, revision: state.revision, summary: 'Pipeline context', facts: [{ key: 'stage', value: 'qualified', source: 'crm' }], memory: state.memory });
  if (tool === 'crm.assistantContribute') return result({ crmId: 'any-crm', contributor: 'crm-assistant', answer: 'CRM-side recommendation', contextRevision: state.revision, evidenceIds: ['stage'], model: 'crm-native' });
  if (tool === 'crm.assistantWriteMemory') { const write = args as any; state.memory.push({ id: write.idempotencyKey, text: write.text }); state.revision = '2'; return result({ context: { crmId: 'any-crm', subjectId: write.subjectId, revision: state.revision, summary: 'Pipeline context', facts: [], memory: state.memory }, receipt: 'crm-receipt-1' }); }
  return result({ ok: true });
} };

async function main() {
  __resetCrmAssistantAdapters();
  registerMcpCrmBinding({ tenantId: 'client-a', binding: binding as any, mcp, assistant: true });
  const read = await readCrmAssistantContext({ tenantId: 'client-a', subjectId: 'lead-1' });
  assert.equal(read.context.crmId, 'any-crm'); assert.equal(read.receipt.contributor, 'crm-assistant');
  const contribution = await requestCrmAssistantContribution({ tenantId: 'client-a', subjectId: 'lead-1', prompt: 'What next?', solomonContext: 'Public research says timing is good.' });
  assert.equal(contribution.contribution.model, 'crm-native'); assert.equal(contribution.receipt.contributor, 'crm-assistant');
  await assert.rejects(() => writeCrmAssistantMemory({ tenantId: 'client-a', operatorConfirmed: false, write: { subjectId: 'lead-1', text: 'Follow up Friday', source: 'solomon', idempotencyKey: 'mem-1' } }), /CONFIRMATION_REQUIRED/);
  const written = await writeCrmAssistantMemory({ tenantId: 'client-a', operatorConfirmed: true, write: { subjectId: 'lead-1', text: 'Follow up Friday', source: 'solomon', idempotencyKey: 'mem-1' } });
  assert.notEqual(written.receipt.beforeHash, written.receipt.afterHash); assert.equal(written.receipt.adapterReceipt, 'crm-receipt-1'); assert.equal(written.receipt.contributor, 'shared');
  assert.deepEqual(calls.filter((x) => x.startsWith('crm.assistant')), ['crm.assistantContext', 'crm.assistantContribute', 'crm.assistantContext', 'crm.assistantWriteMemory']);
  console.log('CRM_ASSISTANT_BRIDGE_PASS: vendor-neutral context read, attributable contribution, confirmation-gated shared memory, before/after hashes, adapter receipt.');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

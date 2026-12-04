import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves planCrm's CRM write is now ADAPTER-AGNOSTIC (crm-capture-adapter): the tenant's active
// adapter handles the capture. Default = the local crm-core adapter (unchanged behaviour); a remote
// CRM registers its own per tenant and the same write lands there instead. Failure propagates (no
// swallow) so the governed caller records a FAILED receipt, never a fake OK. Hermetic: registry logic
// only (no DB — the local adapter's capture() is not invoked, only its identity is checked).
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const m: any = await import(join(root, 'server/src/runtime/crm-capture-adapter.ts'));
  const { dispatchCrmCapture, registerCrmCaptureAdapter, resolveCrmCaptureAdapter, localCrmCoreCaptureAdapter, __resetCrmCaptureAdapters } = m;

  __resetCrmCaptureAdapters();

  // ── default: every tenant resolves to the local crm-core adapter ──
  assert.equal(resolveCrmCaptureAdapter('primary').id, 'local-crm-core', 'default adapter is local crm-core');
  assert.equal(resolveCrmCaptureAdapter('primary'), localCrmCoreCaptureAdapter, 'default is the exported local adapter');
  assert.equal(resolveCrmCaptureAdapter('any-other-tenant').id, 'local-crm-core', 'unregistered tenants also default local');

  // ── a remote CRM registers its own adapter for its tenant; others are untouched ──
  const seen: any[] = [];
  const remote = {
    id: 'client-mcp', label: 'Client CRM (MCP)',
    capture(input: any) { seen.push(input); return { contactId: 'remote-42', adapterId: 'client-mcp' }; },
  };
  registerCrmCaptureAdapter('client-tenant', remote);
  assert.equal(resolveCrmCaptureAdapter('client-tenant').id, 'client-mcp', 'the client tenant now resolves to its own CRM');
  assert.equal(resolveCrmCaptureAdapter('primary').id, 'local-crm-core', 'the operator tenant is unaffected');

  // ── dispatch routes to the registered adapter and returns its result ──
  const res = await dispatchCrmCapture({ tenantId: 'client-tenant', name: 'Ada Lovelace', phone: '5551234567' });
  assert.equal(res.contactId, 'remote-42');
  assert.equal(res.adapterId, 'client-mcp', 'the ledger will record the CRM that actually took the write');
  assert.equal(seen.length, 1, 'the remote adapter was called exactly once');
  assert.deepEqual(seen[0], { tenantId: 'client-tenant', name: 'Ada Lovelace', phone: '5551234567' }, 'the full capture input reached the adapter');

  // ── failure PROPAGATES (no swallow) so the governed caller can record a FAILED receipt ──
  registerCrmCaptureAdapter('boom-tenant', { id: 'boom', label: 'boom', capture() { throw new Error('unreachable phone'); } });
  await assert.rejects(
    () => dispatchCrmCapture({ tenantId: 'boom-tenant', name: 'X', phone: '1' }),
    /unreachable phone/,
    'a capture failure is not swallowed',
  );

  __resetCrmCaptureAdapters();
  assert.equal(resolveCrmCaptureAdapter('client-tenant').id, 'local-crm-core', 'reset drops overrides back to local');

  console.log('PASS crm-capture-adapter — planCrm write is agnostic: default local crm-core (behaviour unchanged), a remote CRM overrides per tenant, dispatch routes + returns the handling adapter id, failure propagates for a FAILED receipt');
  console.log('\nALL PASS — the same governed CRM capture lands in whatever CRM the operator has attached');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });

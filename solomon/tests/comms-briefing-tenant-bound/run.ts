#!/usr/bin/env tsx
// Proves POST /api/comms/briefing binds to the AUTHENTICATED tenant, not a client-supplied one. The briefing
// reads the operator's own Gmail inbox + CRM contacts, so a caller must not name another tenant. The route
// used requireTenantIdFromRequest, which returned whatever tenant the body/query/x-tenant-id header named —
// letting an authenticated operator from tenant A read tenant B's inbox sender/subject summary (and, via
// "next", message snippets). The fix binds with requireBoundTenantIdFromRequest, which refuses a requested
// tenant that differs from the session's, BEFORE any provider read.
//
// Both tenants are bootstrapped so the UN-fixed path actually proceeds (reads tenant B) rather than hitting a
// coincidental downstream error — so this test genuinely distinguishes the fix (403) from the leak (served).
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('comms-briefing-storage-');
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  createTenant('tenant-a', 'Comms tenant A');
  createTenant('tenant-b', 'Comms tenant B');

  const mod: any = await import('../../server/src/routes/comms.js');
  const layer = mod.commsRouter?.stack?.find((l: any) => l.route && l.route.path === '/briefing');
  assert.ok(layer, 'the POST /briefing route is mounted');
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;

  const invoke = async (bodyTenant: string) => {
    const req: any = { body: { tenantId: bodyTenant, transcript: 'good morning' }, query: {}, header: () => undefined };
    const res: any = {
      locals: { authSession: { account: { defaultTenantId: 'tenant-a' } } },
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(obj: any) { this.jsonBody = obj; return this; },
    };
    await handler(req, res);
    return res;
  };

  // Cross-tenant: authenticated as tenant-a, asks for tenant-b's briefing → must be refused at binding.
  const denied = await invoke('tenant-b');
  assert.equal(denied.statusCode, 403, "a cross-tenant briefing (session tenant-a, body tenant-b) must be refused — never served tenant B's inbox/CRM");
  assert.equal(denied.jsonBody?.error, 'TENANT_ACCESS_DENIED', 'the refusal is a tenant-access denial');

  // Same tenant: authenticated as tenant-a, asks for tenant-a → binding succeeds (not a tenant-access denial);
  // the briefing runs (Gmail with no OAuth fails closed to "inbox not connected"), proving the bind doesn't
  // over-block the legitimate operator.
  const allowed = await invoke('tenant-a');
  assert.notEqual(allowed.jsonBody?.error, 'TENANT_ACCESS_DENIED', 'the operator reading its OWN tenant is never tenant-denied');

  console.log('COMMS_BRIEFING_TENANT_BOUND PASS · the briefing binds to the authenticated tenant; a foreign tenant id is refused before any Gmail/CRM read; the operator\'s own tenant is unaffected');
}

main().catch((error) => { console.error(error); process.exit(1); });

#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-capability-skill-authority-');
  process.env.NODE_ENV = 'test';
  await bootstrapMetaGovernanceStorage();
  const [
    { capabilitySkillsRouter },
    { optionalAuthSessionMiddleware },
    { createBootstrapRootAccount, createManagedAccount, loginWithCredentials },
    { createTenant },
  ] = await Promise.all([
    import('../../server/src/routes/capability-skills.js'),
    import('../../server/src/runtime/account-auth.js'),
    import('../../server/src/storage/auth-accounts.js'),
    import('../../server/src/storage/tenants.js'),
  ]);

  createTenant('tenant-b', 'Capability Skill Tenant B', 'standard');
  const primary = createBootstrapRootAccount({ username: 'skill-root-a', email: 'skill-root-a@example.com', password: 'SkillRootA!2026' });
  createManagedAccount({
    actorAccountId: primary.account.id,
    username: 'skill-root-b',
    email: 'skill-root-b@example.com',
    password: 'SkillRootB!2026',
    role: 'ROOT',
    defaultTenantId: 'tenant-b',
  });
  const secondary = loginWithCredentials('skill-root-b', 'SkillRootB!2026');

  const app = express();
  app.use(express.json());
  app.use('/api/capability-skills', optionalAuthSessionMiddleware, capabilitySkillsRouter);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/capability-skills`;
  const headers = (token?: string, tenantId?: string) => ({
    'content-type': 'application/json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
  });

  try {
    const anonymous = await fetch(`${base}/templates`);
    assert.equal(anonymous.status, 403);
    assert.equal((await anonymous.json() as any).error, 'TENANT_ACCESS_DENIED');

    const headerSpoof = await fetch(`${base}/templates`, { headers: headers(primary.sessionToken, 'tenant-b') });
    assert.equal(headerSpoof.status, 403);
    assert.equal((await headerSpoof.json() as any).error, 'TENANT_ACCESS_DENIED');

    const bodySpoof = await fetch(`${base}/generate`, {
      method: 'POST',
      headers: headers(primary.sessionToken),
      body: JSON.stringify({ tenantId: 'tenant-b', template: 'clover' }),
    });
    assert.equal(bodySpoof.status, 403);
    assert.equal((await bodySpoof.json() as any).error, 'TENANT_ACCESS_DENIED');
    console.log('PASS CSRA-01 anonymous and cross-tenant capability-skill requests fail at the tenant authority boundary');

    const primaryTemplates = await fetch(`${base}/templates`, { headers: headers(primary.sessionToken) });
    assert.equal(primaryTemplates.status, 200);
    const primaryBody = await primaryTemplates.json() as any;
    assert.ok(primaryBody.data.every((item: any) => item.auth.credentialReference.includes('/primary/')));

    const secondaryTemplates = await fetch(`${base}/templates`, { headers: headers(secondary.sessionToken) });
    assert.equal(secondaryTemplates.status, 200);
    const secondaryBody = await secondaryTemplates.json() as any;
    assert.ok(secondaryBody.data.every((item: any) => item.auth.credentialReference.includes('/tenant-b/')));
    console.log('PASS CSRA-02 custom-skill templates and credential references derive only from the authenticated tenant');

    console.log('capability skill route authority PASS (2/2)');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : 'capability skill route authority failed');
  process.exit(1);
});

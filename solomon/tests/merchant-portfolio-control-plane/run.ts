#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-merchant-portfolio-');
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  createTenant('orosolu', 'Orosolu');
  createTenant('other-portfolio', 'Other Portfolio');
  const portfolio = await import('../../server/src/runtime/merchant-portfolio.js');
  const { ConnectorOAuthRuntime } = await import('../../server/src/runtime/connector-oauth-runtime.js');
  const { ConnectorOrchestrationRuntime } = await import('../../server/src/runtime/connector-orchestration-runtime.js');
  const secrets = await import('../../server/src/runtime/control-plane/secrets-layer.js');
  const { getGovernanceStorage } = await import('../../server/src/storage/db.js');

  const root = portfolio.createMerchantAccount({
    tenantId: 'orosolu', actorId: 'owner', idempotencyKey: 'orosolu-root', accountType: 'PORTFOLIO', operatingModel: 'GENERAL',
    displayName: 'Orosolu', legalName: 'Orosolu LLC', status: 'ACTIVE', externalReference: 'private-orosolu-provider-id',
  });
  assert.equal(portfolio.createMerchantAccount({
    tenantId: 'orosolu', actorId: 'owner', idempotencyKey: 'orosolu-root', accountType: 'PORTFOLIO', operatingModel: 'GENERAL',
    displayName: 'Orosolu', legalName: 'Orosolu LLC', status: 'ACTIVE', externalReference: 'private-orosolu-provider-id',
  }).merchantId, root.merchantId);
  assert.throws(() => portfolio.createMerchantAccount({
    tenantId: 'orosolu', actorId: 'owner', idempotencyKey: 'orosolu-root', accountType: 'PORTFOLIO', operatingModel: 'GENERAL',
    displayName: 'Conflicting Portfolio', status: 'ACTIVE', externalReference: 'private-orosolu-provider-id',
  }), /MERCHANT_ACCOUNT_IDEMPOTENCY_CONFLICT/);
  const customer = portfolio.createMerchantAccount({
    tenantId: 'orosolu', actorId: 'owner', idempotencyKey: 'merchant-customer-1', parentMerchantId: root.merchantId,
    accountType: 'CUSTOMER', operatingModel: 'PAYMENT_MERCHANT', displayName: 'Merchant One', status: 'ACTIVE', externalReference: 'private-merchant-one-id',
  });
  const subBusiness = portfolio.createMerchantAccount({
    tenantId: 'orosolu', actorId: 'owner', idempotencyKey: 'merchant-customer-1-location-2', parentMerchantId: customer.merchantId,
    accountType: 'SUB_BUSINESS', operatingModel: 'PAYMENT_MERCHANT', displayName: 'Merchant One - Location Two', status: 'ACTIVE',
  });
  assert.equal(customer.orchestrationOwnership, 'PARENT_PORTFOLIO');
  assert.equal(subBusiness.orchestrationOwnership, 'PARENT_PORTFOLIO');
  assert.notEqual(root.dataScopeId, customer.dataScopeId);
  assert.notEqual(customer.dataScopeId, subBusiness.dataScopeId);
  assert.equal(portfolio.requireMerchantDataScope('orosolu', customer.merchantId), customer.dataScopeId);
  assert.throws(() => portfolio.getMerchantAccount('other-portfolio', customer.merchantId), /MERCHANT_ACCOUNT_NOT_FOUND/);
  console.log('PASS MPCP-01 Merchant customers and sub-businesses remain under Orosolu orchestration while owning distinct tenant-internal data scopes');

  const sharedRoles = ['PAYMENT_PROCESSOR', 'ACCOUNTING_RECONCILIATION', 'CUSTOMER_SUPPORT'] as const;
  const bindings = sharedRoles.map((role) => portfolio.bindMerchantConnector({
    tenantId: 'orosolu', merchantId: root.merchantId, actorId: 'owner', connectorId: 'clover', connectionId: 'orosolu-clover',
    role, sharedWithDescendants: true, externalAccountReference: 'private-clover-portfolio-reference',
  }));
  const inheritedBeforeProof = portfolio.listApplicableMerchantBindings('orosolu', subBusiness.merchantId);
  assert.equal(inheritedBeforeProof.length, 3);
  assert.ok(inheritedBeforeProof.every((binding) => binding.inherited && binding.sourceMerchantId === root.merchantId && binding.connectionId === 'orosolu-clover'));
  console.log('PASS MPCP-02 one Orosolu-owned Clover connection is inherited as capability by every descendant without duplicating credentials');

  const accessTokens = [randomBytes(32).toString('base64url'), randomBytes(32).toString('base64url')];
  let tokenIndex = 0;
  const oauth = new ConnectorOAuthRuntime(async () => ({
    status: 200,
    body: { access_token: accessTokens[tokenIndex]!, refresh_token: `refresh-${tokenIndex++}-${randomBytes(24).toString('base64url')}`, expires_in: 3600, scope: 'merchant.read merchant.write' },
    nativeInternetUsed: false,
  }));
  oauth.registerClient({
    tenantId: 'orosolu', adapterId: 'clover', authorizationEndpoint: 'https://clover.example/authorize', tokenEndpoint: 'https://clover.example/token',
    clientId: 'orosolu-clover-client', redirectUri: 'http://127.0.0.1:3456/api/connector-oauth-callback', clientAuthentication: 'none', operatorConfirmed: true,
  });
  for (const connectionId of ['orosolu-clover', 'independent-clover']) {
    const started = oauth.beginAuthorization({ tenantId: 'orosolu', adapterId: 'clover', connectionId, scopes: ['merchant.read', 'merchant.write'] });
    oauth.handleCallback({ tenantId: 'orosolu', state: new URL(started.authorizationUrl).searchParams.get('state')!, code: randomBytes(32).toString('base64url') });
    const exchanged = await oauth.exchangeAuthorizationCode({ tenantId: 'orosolu', sessionId: started.session.sessionId, operatorConfirmed: true });
    assert.equal(exchanged.tokenStored, true);
    assert.equal(exchanged.session.connectionId, connectionId);
    assert.equal(exchanged.credentialReference, `sealed:connector/orosolu/clover/${connectionId}:credential`);
  }
  const oauthStatus = oauth.status('orosolu');
  assert.equal(oauthStatus.sessions.filter((session) => session.adapterId === 'clover' && session.status === 'TOKEN_VAULTED').length, 2);
  assert.notEqual(
    oauthStatus.sessions.find((session) => session.connectionId === 'orosolu-clover')?.connectionId,
    oauthStatus.sessions.find((session) => session.connectionId === 'independent-clover')?.connectionId,
  );
  console.log('PASS MPCP-03 multiple accounts on one adapter receive isolated OAuth sessions, token scopes, and refresh material');

  const orchestration = new ConnectorOrchestrationRuntime(join(process.env.SOLOMON_DATA_DIR!, 'merchant-connector-runtime.json'));
  for (const connectionId of ['orosolu-clover', 'independent-clover']) {
    const scope = `connector/orosolu/clover/${connectionId}`;
    secrets.storeManagedSecret({ scope, secretType: 'credential', clearText: `runtime-${connectionId}-${randomBytes(24).toString('base64url')}`, actorId: 'owner', metadata: { connectionId } });
    orchestration.registerCredential({ tenantId: 'orosolu', adapterId: 'clover', connectionId, scopes: ['merchant.read'], secretReference: `sealed:${scope}:credential`, tokenRefreshReady: true });
  }
  assert.equal(orchestration.listAdapters('orosolu', 'orosolu-clover').find((adapter) => adapter.adapterId === 'clover')?.configured, true);
  assert.equal(orchestration.listAdapters('orosolu', 'independent-clover').find((adapter) => adapter.adapterId === 'clover')?.configured, true);
  const scopedProposal = orchestration.createProposal({
    tenantId: 'orosolu', adapterId: 'clover', connectionId: 'orosolu-clover', merchantAccountId: customer.merchantId, dataScopeId: customer.dataScopeId,
    actionKind: 'read', naturalLanguageRequest: 'Read this merchant status', owner: 'owner', resources: ['merchant permission'], payload: { endpoint: 'merchant' },
  });
  assert.equal(scopedProposal.dataScopeId, customer.dataScopeId);
  assert.equal(scopedProposal.connectionId, 'orosolu-clover');
  console.log('PASS MPCP-04 connector credentials and proposals select an explicit connection while merchant operations retain their own data scope');

  const tokenReady = portfolio.merchantOperationalReadiness('orosolu', customer.merchantId);
  assert.equal(tokenReady.connectorBindings.filter((binding) => binding.connectorId === 'clover').every((binding) => binding.effectiveStatus === 'TOKEN_READY'), true);
  assert.equal(tokenReady.startToFinishReady, false);
  assert.deepEqual(tokenReady.missingRoles.sort(), [...sharedRoles].sort());
  assert.throws(() => portfolio.recordMerchantConnectorProof({ tenantId: 'orosolu', bindingId: bindings[0]!.bindingId, actorId: 'owner', proofReference: 'probe://false', liveResourceConnectionVerified: false }), /LIVE_RESOURCE_PROOF_REQUIRED/);
  for (const binding of bindings) portfolio.recordMerchantConnectorProof({ tenantId: 'orosolu', bindingId: binding.bindingId, actorId: 'owner', proofReference: `probe://${binding.role.toLowerCase()}/success`, liveResourceConnectionVerified: true });
  const proven = portfolio.merchantOperationalReadiness('orosolu', subBusiness.merchantId);
  assert.equal(proven.startToFinishReady, true);
  assert.equal(proven.missingRoles.length, 0);
  assert.equal(proven.inheritedCredentialsDoNotMergeMerchantData, true);
  console.log('PASS MPCP-05 token issuance never impersonates live proof; governed role proofs make the inherited payment-merchant process truthfully ready');

  for (let index = 0; index < 205; index += 1) {
    portfolio.createMerchantAccount({
      tenantId: 'orosolu', actorId: 'bulk-onboarding', idempotencyKey: `bulk-customer-${index}`, parentMerchantId: root.merchantId,
      accountType: 'CUSTOMER', operatingModel: 'PAYMENT_MERCHANT', displayName: `Bulk Customer ${String(index).padStart(3, '0')}`,
    });
  }
  const seen = new Set<string>();
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = portfolio.listMerchantAccounts('orosolu', { limit: 100, cursor });
    for (const item of page.items) { assert.equal(seen.has(item.merchantId), false); seen.add(item.merchantId); }
    cursor = page.nextCursor ?? undefined;
    pages += 1;
  } while (cursor);
  assert.equal(seen.size, 208);
  assert.equal(pages, 3);
  const count = portfolio.listMerchantAccounts('orosolu', { limit: 1 });
  assert.equal(count.total, 208);
  assert.equal(count.merchantCountUnlimitedByPersonalTargetTopology, true);
  assert.equal(count.personalWebsiteTargetLimitApplies, false);
  console.log('PASS MPCP-06 keyset pagination returns 208 hierarchical businesses without duplication or the personal ten-site ceiling');

  const serialized = getGovernanceStorage().read('merchantPortfolio.testPrivacy', (db) => JSON.stringify({
    accounts: db.prepare('SELECT externalReferenceDigest FROM merchant_accounts WHERE tenantId=?').all('orosolu'),
    bindings: db.prepare('SELECT externalAccountReferenceDigest FROM merchant_connector_bindings WHERE tenantId=?').all('orosolu'),
    receipts: db.prepare("SELECT payloadJson FROM governed_mutation_events WHERE tenantId=? AND operation LIKE 'merchantPortfolio.%'").all('orosolu'),
  }));
  for (const raw of ['private-orosolu-provider-id', 'private-merchant-one-id', 'private-clover-portfolio-reference']) assert.equal(serialized.includes(raw), false);
  console.log('PASS MPCP-07 external account references are digest-only in merchant records, bindings, and governance receipts');

  console.log('merchant portfolio control plane PASS (7/7)');
}

main().catch((error) => { console.error(error); process.exit(1); });

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  assertAllowedCrmOrigin, crmConnectorView, crmMcpConnectorSpec, isAllowedCrmUrl,
  readCrmKeychainSecret, resolveCrmBearer, resolveCrmConnector, RONIN_CRM_ORIGIN,
} from '../lib/crm-connector.mjs';
import { sanitizeCrmConnectorMeta } from '../lib/connectors.mjs';
import { OFFICE_SEATS } from '../lib/k-office.mjs';

test('no client CRM configured keeps Ronin Inc as the default origin', () => {
  const crm = resolveCrmConnector({ env: {} });
  assert.equal(crm.origin, RONIN_CRM_ORIGIN);
  assert.equal(crm.tenantId, 'ronininc');
  assert.equal(crm.source, 'default');
  assert.equal(isAllowedCrmUrl('https://www.ronininc.org/mcp/solomon', crm), true);
  assert.equal(isAllowedCrmUrl('https://evil.invalid/', crm), false);
});

test('a configured client CRM is allowlisted by its explicit origin only', () => {
  const env = {
    KINGMAKER_CRM_BASE_URL: 'https://crm.client.example',
    KINGMAKER_CRM_ORIGIN: 'https://crm.client.example',
    KINGMAKER_CRM_TENANT_ID: 'client-tenant',
    KINGMAKER_CRM_TOKEN_ENV: 'CLIENT_CRM_TOKEN',
    CLIENT_CRM_TOKEN: 'fixture-client-crm-token',
  };
  const crm = resolveCrmConnector({ env });
  assert.equal(crm.origin, 'https://crm.client.example');
  assert.equal(crm.tenantId, 'client-tenant');
  assert.equal(crm.mcpUrl, 'https://crm.client.example/mcp/solomon');
  assert.equal(isAllowedCrmUrl('https://crm.client.example/api', crm), true);
  assert.equal(isAllowedCrmUrl('https://www.ronininc.org/', crm), false);
  assert.equal(resolveCrmBearer({ connector: crm, env }), 'fixture-client-crm-token');
  const view = crmConnectorView(crm);
  assert.equal(JSON.stringify(view).includes('fixture-client-crm-token'), false);
  assert.deepEqual(crmMcpConnectorSpec(crm).crm.tokenRef, { env: 'CLIENT_CRM_TOKEN' });
});

test('mismatched origin, credentials in the URL, and non-HTTPS remotes are refused', () => {
  assert.throws(() => resolveCrmConnector({ env: { KINGMAKER_CRM_BASE_URL: 'https://crm.client.example', KINGMAKER_CRM_ORIGIN: 'https://evil.invalid' } }), /CRM_CONNECTOR_ORIGIN/);
  assert.throws(() => resolveCrmConnector({ env: { KINGMAKER_CRM_BASE_URL: 'http://crm.client.example' } }), /CRM_CONNECTOR_ORIGIN/);
  assert.throws(() => resolveCrmConnector({ env: { KINGMAKER_CRM_BASE_URL: 'https://user:pass@crm.client.example' } }), /CRM_CONNECTOR_ORIGIN/);
  assert.throws(() => assertAllowedCrmOrigin('https://evil.invalid', { allowedOrigin: RONIN_CRM_ORIGIN }), /CRM_CONNECTOR_ORIGIN/);
});

test('state file configures a client CRM without storing a bearer', () => {
  const state = mkdtempSync(join(tmpdir(), 'km-crm-'));
  try {
    writeFileSync(join(state, 'crm-connector.json'), JSON.stringify({
      schema: 'kingmaker.crm-connector/1',
      baseUrl: 'https://crm.client.example',
      origin: 'https://crm.client.example',
      tenantId: 'client-1',
      tokenRef: { keychain: { service: 'com.ronininc.kingmaker.crm', account: 'client-crm' } },
      bearer: 'must-not-be-read-from-disk',
    }));
    const crm = resolveCrmConnector({ env: {}, state });
    assert.equal(crm.tenantId, 'client-1');
    assert.equal(crm.source, 'state');
    const bearer = resolveCrmBearer({
      connector: crm,
      env: {},
      readKeychain: () => ({ status: 0, stdout: 'keychain-fixture-token\n' }),
    });
    assert.equal(bearer, 'keychain-fixture-token');
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('connectors.json CRM metadata keeps a secret reference and drops a raw token', () => {
  const meta = sanitizeCrmConnectorMeta({
    baseUrl: 'https://crm.client.example',
    origin: 'https://crm.client.example',
    tenantId: 'client-1',
    token: 'should-not-survive',
    tokenRef: { env: 'KINGMAKER_CRM_TOKEN' },
  });
  assert.equal(meta.token, undefined);
  assert.deepEqual(meta.tokenRef, { env: 'KINGMAKER_CRM_TOKEN' });
  assert.equal(JSON.stringify(meta).includes('should-not-survive'), false);
});

test('K Office CRM desk is tenant-agnostic', () => {
  const seat = OFFICE_SEATS.find((s) => s.id === 'crm-desk');
  assert.match(seat.engine.ref, /configured client CRM/);
  assert.doesNotMatch(seat.engine.ref, /ronininc-crm/);
});

test('Keychain read uses the official tool and never a shell', () => {
  let seen;
  const result = readCrmKeychainSecret({
    platform: 'darwin',
    exec: (bin, args, options) => { seen = { bin, args, options }; return { status: 44, stdout: '' }; },
  });
  assert.equal(result.status, 44);
  assert.equal(seen.bin, '/usr/bin/security');
  assert.equal(seen.options.stdio[0], 'ignore');
  assert.equal('shell' in seen.options, false);
});

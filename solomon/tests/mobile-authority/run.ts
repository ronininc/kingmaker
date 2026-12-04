import assert from 'node:assert/strict';
import { evaluateAuthority, type AuthorityGrant } from '../../server/src/mobile-backend/authority-engine.js';
import type { ConnectorActionSpec } from '../../server/src/mobile-backend/connector-registry.js';

const action: ConnectorActionSpec = {
  nodeId: 'node-build',
  connectorKind: 'crm',
  actionLabel: 'Build CRM record',
  status: 'READY',
  authorityRequired: 'BUILD',
  approvalRequired: false,
  externalAction: false,
  capability: {
    kind: 'crm', displayName: 'CRM', availability: 'AVAILABLE', canRead: true,
    canStage: true, canExecute: true, requiresApproval: false, envKeys: [], manualFallback: '',
  },
  payloadShape: {},
  truthfulState: 'CRM is available.',
};

function grant(overrides: Partial<AuthorityGrant> = {}): AuthorityGrant {
  return { tenantId: 'tenant-a', userId: 'user-a', level: 'BUILD', scope: 'crm', ...overrides };
}

const allowed = evaluateAuthority({ action, tenantId: 'tenant-a', userId: 'user-a', grants: [grant()] });
assert.equal(allowed.decision, 'ALLOW');

const wrongTenant = evaluateAuthority({ action, tenantId: 'tenant-a', userId: 'user-a', grants: [grant({ tenantId: 'tenant-b', level: 'DEPLOY' })] });
assert.equal(wrongTenant.decision, 'REQUIRE_APPROVAL');
assert.equal(wrongTenant.reasonCode, 'INSUFFICIENT_AUTHORITY');

const wrongUser = evaluateAuthority({ action, tenantId: 'tenant-a', userId: 'user-a', grants: [grant({ userId: 'user-b', level: 'DEPLOY' })] });
assert.equal(wrongUser.decision, 'REQUIRE_APPROVAL');

const invalidExpiry = evaluateAuthority({ action, tenantId: 'tenant-a', userId: 'user-a', grants: [grant({ expiresAt: 'not-a-date', level: 'DEPLOY' })] });
assert.equal(invalidExpiry.decision, 'REQUIRE_APPROVAL');

console.log('mobile authority isolation validation passed');

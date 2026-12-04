import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { listTenants } from '../storage/tenants.js';
import { verifyTenantChain } from '../storage/ledger.js';
import { verifyLicenseEventChain } from '../storage/license-state.js';
import { verifyUpdateEventChain } from '../storage/updates.js';
import { getGovernanceStorage } from '../storage/db.js';
import { verifyFlagshipAuditFlow } from '../flagship/audit-ledger.js';
import { verifyGovernanceKeyHierarchyIntegrity } from './key-hierarchy.js';
import { verifySealedSecretIntegrity } from '../storage/sealed-storage.js';
import { sha256 } from '../utils/hashing.js';
import { getUpdatesDir } from '../utils/runtime-paths.js';

export interface IntegrityVerificationSummary {
  ok: boolean;
  ledger: { valid: boolean; brokenAt: string[] };
  license: { valid: boolean; brokenAt: string[] };
  updates: { valid: boolean; brokenAt: string[] };
  flagship: { valid: boolean; brokenAt: string[] };
  keyHierarchy: { valid: boolean; brokenAt: string[] };
  sealedStorage: { valid: boolean; brokenAt: string[] };
  policy: { present: boolean; hash: string | null };
  checkedAt: string;
}

export function verifyGovernanceIntegrity(): IntegrityVerificationSummary {
  const tenants = listTenants();
  const ledgerBroken = tenants.flatMap((tenant) =>
    verifyTenantChain(tenant.id).brokenAt.map((id) => `${tenant.id}:${id}`),
  );
  const license = verifyLicenseEventChain();
  const updates = verifyUpdateEventChain();
  const keyHierarchy = verifyGovernanceKeyHierarchyIntegrity();
  const sealedStorage = verifySealedSecretIntegrity();

  const flowIds = getGovernanceStorage().read('integrityFlowIds', (db) => (
    db.prepare('SELECT DISTINCT flowId FROM flagship_audit_events ORDER BY flowId ASC').all() as Array<{ flowId: string }>
  )).map((row) => row.flowId);
  const flagshipBroken = flowIds.flatMap((flowId) =>
    verifyFlagshipAuditFlow(flowId).brokenAt.map((id) => `${flowId}:${id}`),
  );

  const policyFile = join(getUpdatesDir(), 'update-policy.json');
  const policy = existsSync(policyFile)
    ? {
        present: true,
        hash: sha256(JSON.parse(readFileSync(policyFile, 'utf8'))),
      }
    : {
        present: false,
        hash: null,
      };

  return {
    ok: ledgerBroken.length === 0
      && license.valid
      && updates.valid
      && flagshipBroken.length === 0
      && keyHierarchy.valid
      && sealedStorage.valid,
    ledger: { valid: ledgerBroken.length === 0, brokenAt: ledgerBroken },
    license,
    updates,
    flagship: { valid: flagshipBroken.length === 0, brokenAt: flagshipBroken },
    keyHierarchy,
    sealedStorage,
    policy,
    checkedAt: new Date().toISOString(),
  };
}


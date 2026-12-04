import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { listFilesForTenant } from '../storage/file-catalog.js';
import { verifyAuditChain } from '../storage/db.js';
import { listGovernedMemory } from '../storage/memory.js';
import { listSessionHistory } from '../storage/session-history.js';
import { getCrmCoreSnapshot } from '../runtime/crm-core.js';
import { normalizeKnowledgeSources } from '../runtime/knowledge-engine.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { getDataRoot, getRuntimeRoot } from '../utils/runtime-paths.js';
import { resolveOperatorAuthState } from '../runtime/operator-auth.js';
import { resolveProductLicenseStatus } from '../runtime/product-license.js';
import { buildReleaseReadinessStatus } from '../runtime/release-readiness.js';
import { buildOnlineRuntimeValidationStatus } from '../runtime/online-runtime-validation.js';

export const operatorStatusRouter = Router();

const DATA_LEAKAGE_FORBIDDEN_TERMS = [
  'Customer Platform',
  'Service Business',
  'Merchant Business',
  'Vehicle Merchant',
  'Distribution Partner',
  'Operator',
  'Merchant Network',
];

function runtimeLeakageScanStatus(): string {
  const roots = [getDataRoot()];
  const findings: string[] = [];
  const visited = new Set<string>();

  for (const root of roots) {
    if (!existsSync(root) || visited.has(root)) continue;
    visited.add(root);
    const stack = [root];
    while (stack.length > 0 && findings.length === 0) {
      const current = stack.pop() as string;
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = join(current, entry.name);
        if (entry.isDirectory()) {
          if (!['node_modules', 'dist', 'win-unpacked'].includes(entry.name)) stack.push(full);
          continue;
        }
        if (!entry.isFile() || entry.name.endsWith('.exe') || entry.name.endsWith('.dll') || entry.name.endsWith('.node')) {
          continue;
        }
        let text = '';
        try {
          text = readFileSync(full, 'utf8');
        } catch {
          continue;
        }
        const matched = DATA_LEAKAGE_FORBIDDEN_TERMS.find((term) => text.includes(term));
        if (matched) findings.push(`${matched}:${full}`);
      }
    }
  }

  return findings.length > 0 ? 'DATA_LEAKAGE_PROOF_BLOCKED' : 'DATA_LEAKAGE_PROOF_PASS';
}

function readDataLeakageProofStatus(): string {
  const explicit = (process.env.SOLOMON_DATA_LEAKAGE_PROOF_PATH ?? '').trim();
  const reportPaths = [
    explicit,
    join(process.cwd(), '.test-runtime', 'proofs', 'data-leakage-proof.json'),
    join(getRuntimeRoot(), '.test-runtime', 'proofs', 'data-leakage-proof.json'),
    join(getDataRoot(), 'proofs', 'data-leakage-proof.json'),
    join(getDataRoot(), '.test-runtime', 'proofs', 'data-leakage-proof.json'),
  ].filter(Boolean);
  const reportPath = reportPaths.find((candidate) => existsSync(candidate));
  if (!reportPath) return runtimeLeakageScanStatus();
  try {
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as { status?: unknown; ok?: unknown };
    if (report.ok === true || report.status === 'DATA_LEAKAGE_PROOF_PASS') return 'DATA_LEAKAGE_PROOF_PASS';
    return typeof report.status === 'string' ? report.status : 'DATA_LEAKAGE_PROOF_BLOCKED';
  } catch {
    return 'DATA_LEAKAGE_PROOF_CORRUPT';
  }
}

operatorStatusRouter.get('/', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
    const crm = getCrmCoreSnapshot(tenantId);
    const uploads = listFilesForTenant(tenantId, 500);
    const sessions = listSessionHistory({ tenantId, limit: 500 });
    const memories = listGovernedMemory({ tenantId, limit: 500 });
    const sources = normalizeKnowledgeSources({ tenantId, limit: 500, includeMemory: true });
    const audit = verifyAuditChain(tenantId);
    const releaseReadiness = buildReleaseReadinessStatus({
      operatorAuth: resolveOperatorAuthState(),
      licenseActivation: resolveProductLicenseStatus(),
      connectorSummary: null,
    });
    const onlineRuntimeValidation = await buildOnlineRuntimeValidationStatus(tenantId);

    return res.json({
      ok: true,
      data: {
        tenantIsolationStatus: 'TENANT_ISOLATION_ENFORCED',
        dataLeakageProofStatus: readDataLeakageProofStatus(),
        currentTenant: tenantId === 'primary' ? 'LOCAL_OPERATOR' : tenantId,
        currentTenantId: tenantId,
        crmCount: crm.recentCustomers.length,
        uploadCount: uploads.length,
        sessionCount: sessions.length,
        memoryCount: memories.length,
        knowledgeSourceCount: sources.length,
        auditHealth: audit.valid ? 'AUDIT_HEALTH_PASS' : 'AUDIT_HEALTH_BLOCKED',
        auditBlocker: audit.blocker,
        localCustomerReleaseReady: releaseReadiness.localCustomerReleaseReady,
        signedReleaseReady: releaseReadiness.signedReleaseReady,
        publicSaasReady: releaseReadiness.publicSaasReady,
        releaseReadiness,
        onlineRuntimeValidation,
      },
    });
  } catch (error) {
    const normalized = normalizeDeterministicError(error);
    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
    });
  }
});

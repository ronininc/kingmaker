import { Router } from 'express';
import { analyzeInHardenedSandbox, prepareHardenedSecurityAnalysis } from '../runtime/security-analysis-runtime.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';

export const securityAnalysisRouter = Router();
securityAnalysisRouter.post('/proposals', (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req,res,{ includeBody: true, guestTenantId: 'primary' });
    return res.json({ ok: true, data: prepareHardenedSecurityAnalysis({ tenantId, operatorId: String(req.body?.operatorId ?? ''), source: String(req.body?.source ?? ''), evidenceReceiptIds: Array.isArray(req.body?.evidenceReceiptIds) ? req.body.evidenceReceiptIds.map(String) : [], policyReceiptId: String(req.body?.policyReceiptId ?? ''), governanceApproved: req.body?.governanceApproved === true }) });
  } catch (error) { if (sendTenantAccessDenied(res,error)) return; return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'SECURITY_PROPOSAL_FAILED' }); }
});

securityAnalysisRouter.post('/proposals/:proposalId/execute', async (req, res) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req,res,{ includeBody: true, guestTenantId: 'primary' });
    const data = await analyzeInHardenedSandbox({ tenantId, proposalId: req.params.proposalId, source: String(req.body?.source ?? ''), authorization: { signatureBase64: String(req.body?.signatureBase64 ?? ''), publicKeyPem: String(req.body?.publicKeyPem ?? ''), authorizationReceiptId: String(req.body?.authorizationReceiptId ?? '') } });
    return res.status(data.trustPromotion === 'VERIFIED_SAFE' ? 200 : 422).json({ ok: data.trustPromotion === 'VERIFIED_SAFE', data });
  } catch (error) {
    if (sendTenantAccessDenied(res,error)) return;
    return res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'SECURITY_ANALYSIS_FAILED' });
  }
});

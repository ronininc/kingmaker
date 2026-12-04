import { Router } from 'express';
import { requireTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { ingestPaymentShadowEvent, paymentShadowStatus, type PaymentShadowEventInput } from '../runtime/payment-shadow-runtime.js';

export const paymentShadowRouter = Router();
const tenant = (req: any) => requireTenantIdFromRequest(req, { includeBody: true, includeQuery: true });
paymentShadowRouter.post('/events', (req, res) => {
  try {
    const data = ingestPaymentShadowEvent({ tenantId: tenant(req), input: req.body as PaymentShadowEventInput, signature: String(req.header('x-solomon-payment-signature') ?? ''), signatureTimestamp: String(req.header('x-solomon-payment-timestamp') ?? '') });
    res.status(data.duplicate ? 200 : 202).json({ ok: true, data });
  } catch (error) {
    if (String(error).includes('TENANT')) return sendTenantAccessDenied(res, error);
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'PAYMENT_SHADOW_INGEST_FAILED', externalActionPerformed: false });
  }
});
paymentShadowRouter.get('/status', (req, res) => { try { res.json({ ok: true, data: paymentShadowStatus(tenant(req)) }); } catch (error) { sendTenantAccessDenied(res, error); } });

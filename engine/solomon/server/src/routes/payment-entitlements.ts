import express, { Router } from 'express';
import {
  ingestPaymentEntitlementWebhook,
  registerPaymentEntitlementContract,
  resolveTenantPaymentEntitlement,
  suspendPaymentEntitlementContract,
} from '../runtime/payment-entitlement-runtime.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';

export const paymentEntitlementInboundRouter = Router();
export const paymentEntitlementOperatorRouter = Router();

paymentEntitlementInboundRouter.use(express.json({ limit: '64kb', strict: true, type: 'application/json' }));

function callerSelectedAuthority(req: express.Request): boolean {
  if (Object.keys(req.query ?? {}).length > 0) return true;
  if (['x-tenant-id', 'x-solomon-tenant-id', 'x-provider', 'x-solomon-provider'].some((header) => req.header(header) !== undefined)) return true;
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return true;
  return ['tenantId', 'tenant_id', 'tenant', 'provider', 'contractId', 'webhookEndpointId']
    .some((field) => Object.prototype.hasOwnProperty.call(body, field));
}

function rejectInbound(res: express.Response, status = 400): void {
  res.status(status).set('Cache-Control', 'no-store').json({
    ok: false,
    error: { code: status === 413 ? 'PAYMENT_ENTITLEMENT_PAYLOAD_TOO_LARGE' : 'PAYMENT_ENTITLEMENT_WEBHOOK_REJECTED', retryable: false },
    tenantEntitlementChanged: false,
    externalFinancialActionPerformed: false,
  });
}

paymentEntitlementInboundRouter.post('/:endpointId', (req, res) => {
  if (callerSelectedAuthority(req)) {
    rejectInbound(res);
    return;
  }
  try {
    const receipt = ingestPaymentEntitlementWebhook({
      endpointId: String(req.params.endpointId ?? ''),
      event: req.body,
      signature: String(req.header('x-solomon-entitlement-signature') ?? ''),
      signatureTimestamp: String(req.header('x-solomon-entitlement-timestamp') ?? ''),
    });
    res.status(200).set('Cache-Control', 'no-store').json({
      ok: true,
      data: receipt,
      inboundAuthority: 'OPAQUE_SERVER_RESOLVED_ENTITLEMENT_CONTRACT',
      tenantEntitlementChanged: receipt.entitlementChanged,
      publicReachabilityProven: false,
      runtimeExposure: 'LOOPBACK_RUNTIME_ONLY',
    });
  } catch {
    rejectInbound(res);
  }
});

paymentEntitlementInboundRouter.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const parseError = error as { type?: string; status?: number };
  rejectInbound(res, parseError.type === 'entity.too.large' || parseError.status === 413 ? 413 : 400);
});

function tenant(req: express.Request): string {
  return requireTenantIdFromRequest(req, { includeBody: true, includeQuery: true });
}

function operatorResponse(res: express.Response, action: () => unknown): void {
  try {
    res.json({ ok: true, data: action() });
  } catch (error) {
    res.status(400).json({
      ok: false,
      error: error instanceof Error ? error.message : 'PAYMENT_ENTITLEMENT_OPERATION_FAILED',
    });
  }
}

paymentEntitlementOperatorRouter.post('/contracts', (req, res) => operatorResponse(res, () => (
  registerPaymentEntitlementContract(tenant(req), req.body)
)));
paymentEntitlementOperatorRouter.get('/status', (req, res) => operatorResponse(res, () => (
  resolveTenantPaymentEntitlement(tenant(req))
)));
paymentEntitlementOperatorRouter.post('/contracts/:provider/suspend', (req, res) => operatorResponse(res, () => (
  suspendPaymentEntitlementContract(tenant(req), String(req.params.provider ?? ''), String(req.body?.reason ?? ''))
)));

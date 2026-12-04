import express, { Router } from 'express';
import { PaymentInboxOverloadError } from '../runtime/payment-inbox.js';
import { ingestProcessorSandboxWebhook } from '../runtime/processor-sandbox.js';

export const processorWebhookInboundRouter = Router();

processorWebhookInboundRouter.use(express.json({ limit: '64kb', strict: true, type: 'application/json' }));

function hasCallerSelectedIdentity(req: express.Request): boolean {
  if (Object.keys(req.query ?? {}).length > 0) return true;
  const forbiddenHeaders = ['x-solomon-tenant-id', 'x-tenant-id', 'x-solomon-provider', 'x-provider'];
  if (forbiddenHeaders.some((header) => req.header(header) !== undefined)) return true;
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return true;
  return ['tenantId', 'tenant_id', 'tenant', 'provider', 'contractId', 'webhookEndpointId']
    .some((field) => Object.prototype.hasOwnProperty.call(body, field));
}

function reject(res: express.Response, status: number, code: string, retryable = false): void {
  res.status(status).set('Cache-Control', 'no-store').json({
    ok: false,
    error: { code, retryable },
    productionWritesEnabled: false,
  });
}

processorWebhookInboundRouter.post('/:endpointId', (req, res) => {
  if (hasCallerSelectedIdentity(req)) {
    reject(res, 400, 'PROCESSOR_WEBHOOK_REJECTED');
    return;
  }
  try {
    const receipt = ingestProcessorSandboxWebhook({
      endpointId: String(req.params.endpointId ?? ''),
      event: req.body,
      signature: String(req.header('x-solomon-payment-signature') ?? ''),
      signatureTimestamp: String(req.header('x-solomon-payment-timestamp') ?? ''),
    });
    res.status(200).set('Cache-Control', 'no-store').json({
      ok: true,
      data: receipt,
      inboundAuthority: 'OPAQUE_SERVER_RESOLVED_CONTRACT',
      publicReachabilityProven: false,
      runtimeExposure: 'LOOPBACK_RUNTIME_ONLY',
      productionWritesEnabled: false,
    });
  } catch (error) {
    if (error instanceof PaymentInboxOverloadError) {
      res.set('Retry-After', '1');
      reject(res, 429, 'PAYMENT_INBOX_OVERLOADED', true);
      return;
    }
    reject(res, 400, 'PROCESSOR_WEBHOOK_REJECTED');
  }
});

processorWebhookInboundRouter.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const parseError = error as { type?: string; status?: number };
  if (parseError.type === 'entity.too.large' || parseError.status === 413) {
    reject(res, 413, 'PROCESSOR_WEBHOOK_PAYLOAD_TOO_LARGE');
    return;
  }
  reject(res, 400, 'PROCESSOR_WEBHOOK_REJECTED');
});

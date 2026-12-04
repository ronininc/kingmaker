import { Router } from 'express';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { PaymentInboxOverloadError } from '../runtime/payment-inbox.js';
import { ingestProcessorSandboxEvent, processProcessorSandboxInbox, processorSandboxStatus, redriveProcessorSandboxInboxEvent, registerProcessorSandboxContract, suspendProcessorSandboxContract } from '../runtime/processor-sandbox.js';

export const processorSandboxRouter = Router();
const tenant = (req: any) => requireTenantIdFromRequest(req, { includeBody: true, includeQuery: true });
const safe = (res: any, fn: () => unknown) => { try { res.json({ ok: true, data: fn() }); } catch (error) { res.status(error instanceof PaymentInboxOverloadError ? 429 : 400).json({ ok: false, error: error instanceof Error ? error.message : 'PROCESSOR_SANDBOX_FAILED', productionWritesEnabled: false }); } };
processorSandboxRouter.post('/contracts', (req, res) => safe(res, () => registerProcessorSandboxContract(tenant(req), req.body)));
processorSandboxRouter.post('/events/:provider', (req, res) => safe(res, () => ingestProcessorSandboxEvent({ tenantId: tenant(req), provider: req.params.provider, event: req.body, signature: String(req.header('x-solomon-payment-signature') ?? ''), signatureTimestamp: String(req.header('x-solomon-payment-timestamp') ?? '') })));
processorSandboxRouter.post('/inbox/drain', (req, res) => safe(res, () => processProcessorSandboxInbox({ tenantId: tenant(req), limit: Number(req.body?.limit ?? 100) })));
processorSandboxRouter.post('/inbox/:inboxId/redrive', (req, res) => safe(res, () => redriveProcessorSandboxInboxEvent({ tenantId: tenant(req), inboxId: String(req.params.inboxId) })));
processorSandboxRouter.get('/status', (req, res) => safe(res, () => processorSandboxStatus(tenant(req))));
processorSandboxRouter.post('/contracts/:provider/suspend', (req, res) => safe(res, () => suspendProcessorSandboxContract(tenant(req), req.params.provider, String(req.body?.reason ?? ''))));

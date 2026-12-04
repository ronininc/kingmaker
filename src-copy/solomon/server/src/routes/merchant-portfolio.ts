import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import {
  bindMerchantConnector,
  createMerchantAccount,
  getMerchantAccount,
  listApplicableMerchantBindings,
  listMerchantAccounts,
  merchantOperationalReadiness,
  updateMerchantAccount,
  type MerchantAccountStatus,
  type MerchantAccountType,
  type MerchantConnectorRole,
  type MerchantOperatingModel,
} from '../runtime/merchant-portfolio.js';

export const merchantPortfolioRouter = Router();

function tenant(req: Request, res: Response): string {
  return requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
}

function actor(res: Response): string {
  return typeof res.locals?.authSession?.account?.id === 'string' ? res.locals.authSession.account.id : 'merchant-portfolio-operator';
}

function fail(res: Response, error: unknown): Response {
  if (sendTenantAccessDenied(res, error)) return res;
  const message = error instanceof Error ? error.message : 'MERCHANT_PORTFOLIO_FAILED';
  const status = message.includes('NOT_FOUND') ? 404 : message.includes('CONFLICT') || message.includes('UNIQUE') ? 409 : 400;
  return res.status(status).json({ ok: false, error: message, externalActionPerformed: false });
}

merchantPortfolioRouter.get('/', (req, res) => {
  try {
    const data = listMerchantAccounts(tenant(req, res), {
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined,
      query: typeof req.query.query === 'string' ? req.query.query : undefined,
      status: typeof req.query.status === 'string' ? req.query.status as MerchantAccountStatus : undefined,
      parentMerchantId: typeof req.query.parentMerchantId === 'string' ? req.query.parentMerchantId : undefined,
    });
    return res.json({ ok: true, data });
  } catch (error) { return fail(res, error); }
});

merchantPortfolioRouter.post('/', (req, res) => {
  try {
    const data = createMerchantAccount({
      tenantId: tenant(req, res),
      actorId: actor(res),
      idempotencyKey: String(req.body?.idempotencyKey ?? ''),
      parentMerchantId: req.body?.parentMerchantId === undefined ? undefined : String(req.body.parentMerchantId),
      accountType: req.body?.accountType as MerchantAccountType | undefined,
      operatingModel: req.body?.operatingModel as MerchantOperatingModel | undefined,
      displayName: String(req.body?.displayName ?? ''),
      legalName: req.body?.legalName === undefined ? undefined : String(req.body.legalName),
      locale: req.body?.locale === undefined ? undefined : String(req.body.locale),
      currency: req.body?.currency === undefined ? undefined : String(req.body.currency),
      timezone: req.body?.timezone === undefined ? undefined : String(req.body.timezone),
      status: req.body?.status as MerchantAccountStatus | undefined,
      externalReference: req.body?.externalReference === undefined ? undefined : String(req.body.externalReference),
    });
    return res.status(201).json({ ok: true, data });
  } catch (error) { return fail(res, error); }
});

merchantPortfolioRouter.get('/:merchantId', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    return res.json({ ok: true, data: { account: getMerchantAccount(tenantId, req.params.merchantId), connectorBindings: listApplicableMerchantBindings(tenantId, req.params.merchantId) } });
  } catch (error) { return fail(res, error); }
});

merchantPortfolioRouter.patch('/:merchantId', (req, res) => {
  try {
    return res.json({ ok: true, data: updateMerchantAccount({
      tenantId: tenant(req, res), merchantId: req.params.merchantId, actorId: actor(res),
      displayName: req.body?.displayName, legalName: req.body?.legalName, locale: req.body?.locale,
      currency: req.body?.currency, timezone: req.body?.timezone,
      status: req.body?.status as MerchantAccountStatus | undefined,
      operatingModel: req.body?.operatingModel as MerchantOperatingModel | undefined,
      externalReference: req.body?.externalReference,
    }) });
  } catch (error) { return fail(res, error); }
});

merchantPortfolioRouter.post('/:merchantId/connectors', (req, res) => {
  try {
    const data = bindMerchantConnector({
      tenantId: tenant(req, res), merchantId: req.params.merchantId, actorId: actor(res),
      connectorId: String(req.body?.connectorId ?? ''),
      connectionId: req.body?.connectionId === undefined ? undefined : String(req.body.connectionId),
      role: req.body?.role as MerchantConnectorRole,
      sharedWithDescendants: req.body?.sharedWithDescendants === true,
      externalAccountReference: req.body?.externalAccountReference === undefined ? undefined : String(req.body.externalAccountReference),
    });
    return res.status(201).json({ ok: true, data });
  } catch (error) { return fail(res, error); }
});

merchantPortfolioRouter.get('/:merchantId/readiness', (req, res) => {
  try { return res.json({ ok: true, data: merchantOperationalReadiness(tenant(req, res), req.params.merchantId) }); }
  catch (error) { return fail(res, error); }
});

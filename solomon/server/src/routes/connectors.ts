import { Router, Request, Response } from 'express';
import { authenticateConnector, configureConnector, discoverConnectorResources, installReferenceConnectors, listConnectorAudits, listConnectorHealth, listConnectorManifests, listConnectorResources, storeConnectorCredential } from '../connectors/connector-runtime.js';
import { authSessionMiddleware, getAuthenticatedSession, requireRoles } from '../runtime/account-auth.js';
import { activepiecesComponentCatalog, suggestConnectorComponents } from '../runtime/activepieces-component-catalog.js';

export const connectorsRouter = Router();

// A caller that renders only the manifest list would otherwise show demo connectors
// beside the credentialed Clover/Gmail/Twilio adapters (server/src/runtime/
// connector-transports.ts) with nothing to tell them apart. The split is returned
// pre-computed so a client cannot forget to make it.
function partitionByLane(manifests: ReturnType<typeof listConnectorManifests>) {
  const demo = manifests.filter((manifest) => manifest.demo);
  return {
    manifests,
    demo_connector_ids: demo.map((manifest) => manifest.id),
    live_connector_ids: manifests.filter((manifest) => !manifest.demo).map((manifest) => manifest.id),
    notice: demo.length
      ? `${demo.length} of ${manifests.length} connector(s) listed here are DEMO reference implementations that perform no network or process I/O. They are not integrations. Real credentialed transports are registered separately by the connector orchestration runtime.`
      : null,
  };
}
function text(value: unknown, fallback = ''): string { return typeof value === 'string' && value.trim() ? value.trim() : fallback; }

function requestedTenant(req: Request): string | null {
  const header = req.headers['x-tenant-id'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  if (typeof req.body?.tenantId === 'string' && req.body.tenantId.trim()) return req.body.tenantId.trim();
  if (typeof req.query.tenantId === 'string' && req.query.tenantId.trim()) return req.query.tenantId.trim();
  return null;
}

function bindConnectorAuthority(req: Request, res: Response, next: () => void): Response | void {
  const session = getAuthenticatedSession(res);
  const tenantId = session.account.defaultTenantId;
  const requested = requestedTenant(req);
  if (requested && requested !== tenantId) {
    return res.status(403).json({
      ok: false,
      error: 'TENANT_ACCESS_DENIED',
      message: 'Connector access is bound to the authenticated account tenant.',
    });
  }
  res.locals.connectorTenantId = tenantId;
  res.locals.connectorUserId = session.account.id;
  return next();
}

const governedConnectorAccess = [authSessionMiddleware, requireRoles(['ROOT']), bindConnectorAuthority] as const;
const tenant = (res: Response): string => String(res.locals.connectorTenantId);

connectorsRouter.post('/install-reference', ...governedConnectorAccess, (_req: Request, res: Response) => res.status(201).json({ ok: true, data: partitionByLane(installReferenceConnectors()) }));
connectorsRouter.get('/manifests', (_req: Request, res: Response) => res.json({ ok: true, data: partitionByLane(listConnectorManifests()) }));
connectorsRouter.get('/component-catalog', (req: Request, res: Response) => {
  const task=typeof req.query.task==='string'?req.query.task:'';
  const components=task?suggestConnectorComponents(task):activepiecesComponentCatalog();
  res.json({ok:true,data:{components,count:components.length,executionAuthority:'SOLOMON_CONNECTOR_ORCHESTRATOR',source:'ACTIVEPIECES_COMPONENT_CATALOG',notice:'Components contribute adapter mechanics only; connector proposals, credentials, approval and audit remain Solomon-owned.'}});
});
connectorsRouter.post('/:connectorId/configure', ...governedConnectorAccess, (req: Request, res: Response) => res.status(201).json({ ok: true, data: { configuration: configureConnector({ tenantId: tenant(res), connectorId: req.params.connectorId, enabled: req.body?.enabled !== false, auth_type: req.body?.auth_type, credential_ref: req.body?.credential_ref, settings: typeof req.body?.settings === 'object' && req.body.settings ? req.body.settings : {} }) } }));
connectorsRouter.post('/:connectorId/credentials', ...governedConnectorAccess, (req: Request, res: Response) => { storeConnectorCredential({ tenantId: tenant(res), connectorId: req.params.connectorId, credentialRef: text(req.body?.credentialRef, 'default'), authType: req.body?.authType ?? 'APIKey' }); return res.status(204).end(); });
connectorsRouter.post('/:connectorId/authenticate', ...governedConnectorAccess, async (req: Request, res: Response) => res.json({ ok: true, data: { health: await authenticateConnector(tenant(res), req.params.connectorId) } }));
connectorsRouter.post('/:connectorId/discover', ...governedConnectorAccess, async (req: Request, res: Response) => res.json({ ok: true, data: { resources: await discoverConnectorResources(tenant(res), req.params.connectorId, text(req.body?.sessionId, 'connector-discovery')) } }));
connectorsRouter.get('/resources', ...governedConnectorAccess, (req: Request, res: Response) => res.json({ ok: true, data: { resources: listConnectorResources(tenant(res), typeof req.query.connectorId === 'string' ? req.query.connectorId : undefined) } }));
connectorsRouter.get('/health', ...governedConnectorAccess, (_req: Request, res: Response) => res.json({ ok: true, data: { health: listConnectorHealth(tenant(res)) } }));
connectorsRouter.get('/audits', ...governedConnectorAccess, (_req: Request, res: Response) => res.json({ ok: true, data: { audits: listConnectorAudits(tenant(res)) } }));
connectorsRouter.post('/:connectorId/execute', ...governedConnectorAccess, (_req: Request, res: Response) => res.status(409).json({
  ok: false,
  error: 'GOVERNED_APPROVAL_RECEIPT_REQUIRED',
  message: 'Direct connector execution is disabled. Create and approve a tenant-bound orchestration proposal, then execute through the governed orchestration runtime.',
  externalActionTaken: false,
}));

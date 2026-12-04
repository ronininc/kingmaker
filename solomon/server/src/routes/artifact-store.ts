// Operator surface for the operator-owned artifact store.
// Mount (ROOT only): app.use('/api/artifact-store', authSessionMiddleware, requireRoles(['ROOT']), artifactStoreRouter);
// Reads are side-effect free. The key-custody and catalog writes (KEK rotate / rewrap / drop, model
// registration) are ROOT-only by the mount, audited, and never return key material — only key ids.
import { Router, type Request, type Response } from 'express';
import {
  ArtifactStoreError,
  THIRD_PARTY_STORAGE_HOSTS,
  classifyStorageEndpoint,
  getDefaultArtifactStore,
  getDefaultModelCatalog,
} from '../runtime/artifact-store/index.js';
import { logger } from '../utils/logging.js';

export const artifactStoreRouter = Router();

function sendError(res: Response, error: unknown): Response {
  if (error instanceof ArtifactStoreError) {
    const status = error.code === 'OBJECT_NOT_FOUND' || error.code === 'KEK_UNKNOWN' ? 404 : error.code.startsWith('INVALID') ? 400 : 409;
    return res.status(status).json({ ok: false, error: error.code, message: error.message });
  }
  return res.status(500).json({ ok: false, error: 'ARTIFACT_STORE_FAILED', message: error instanceof Error ? error.message : String(error) });
}

artifactStoreRouter.get('/status', (_req: Request, res: Response) => {
  try {
    const store = getDefaultArtifactStore();
    return res.json({
      ok: true,
      backend: store.backend,
      keyCustody: store.keys.source,
      signerKeyId: store.keys.signingKey().keyId,
      transports: ['local-disk', 's3-garage (operator-configured)', 'sync-folder (Syncthing-style)'],
      thirdPartyHostsRecognised: THIRD_PARTY_STORAGE_HOSTS.length,
    });
  } catch (error) { return sendError(res, error); }
});

artifactStoreRouter.post('/classify-endpoint', (req: Request, res: Response) => {
  try {
    const data = classifyStorageEndpoint(String(req.body?.endpoint ?? ''), req.body?.operatorDeclaredOwned === true);
    return res.json({ ok: true, data });
  } catch (error) { return sendError(res, error); }
});

artifactStoreRouter.get('/tenants/:tenantId/objects', (req: Request, res: Response) => {
  try {
    const store = getDefaultArtifactStore();
    const tenantId = String(req.params.tenantId);
    return res.json({ ok: true, data: store.list(tenantId) });
  } catch (error) { return sendError(res, error); }
});

artifactStoreRouter.get('/tenants/:tenantId/objects/:hash/manifest', (req: Request, res: Response) => {
  try {
    const store = getDefaultArtifactStore();
    return res.json({ ok: true, data: store.getManifest(String(req.params.tenantId), String(req.params.hash)) });
  } catch (error) { return sendError(res, error); }
});

function actorOf(res: Response): string {
  const id = (res.locals?.authSession as { account?: { id?: string } } | undefined)?.account?.id;
  return typeof id === 'string' && id ? id : 'unknown-root';
}

// ── KEK rotation (ids only; key material never leaves sealed storage) ─────────────────────────────────
artifactStoreRouter.get('/kek', (_req: Request, res: Response) => {
  try { return res.json({ ok: true, data: getDefaultArtifactStore().keys.kekRing() }); }
  catch (error) { return sendError(res, error); }
});

/** Mint a new active KEK; the previous one is retained so existing objects keep decrypting. */
artifactStoreRouter.post('/kek/rotate', (_req: Request, res: Response) => {
  try {
    const store = getDefaultArtifactStore();
    const before = store.keys.kekRing().active;
    const ring = store.keys.rotateKek();
    logger.audit('artifact-store', 'KEK rotated', { actor: actorOf(res), previousKekId: before, activeKekId: ring.active, retained: ring.retained.length });
    return res.json({ ok: true, data: ring });
  } catch (error) { return sendError(res, error); }
});

/** The rewrap command: re-wrap every DEK still under a retained KEK with the active KEK (manifests re-signed). */
artifactStoreRouter.post('/kek/rewrap', (req: Request, res: Response) => {
  try {
    const tenantIds = Array.isArray(req.body?.tenantIds) ? (req.body.tenantIds as unknown[]).map(String) : undefined;
    const report = getDefaultArtifactStore().rewrapKeks({ tenantIds });
    logger.audit('artifact-store', 'KEK rewrap', { actor: actorOf(res), activeKekId: report.activeKekId, rewrapped: report.rewrapped.length, alreadyCurrent: report.alreadyCurrent, failed: report.failed.length });
    return res.json({ ok: report.failed.length === 0, data: report });
  } catch (error) { return sendError(res, error); }
});

/**
 * Forget a retained KEK. Refused (409 KEK_STILL_REFERENCED) while any manifest in the default store still
 * needs it, and (409 KEK_DROP_REPLICAS_UNACKNOWLEDGED) unless the body carries `acknowledgeReplicas: true`:
 * the reference check sees only this node's local manifests, never a replica pushed before the rewrap
 * (S3/Garage, sync folders), and such a replica is undecryptable once the KEK is gone. The drop is final.
 */
artifactStoreRouter.post('/kek/drop', (req: Request, res: Response) => {
  try {
    const kekId = String(req.body?.kekId ?? '');
    const acknowledgeReplicas = req.body?.acknowledgeReplicas === true;
    const ring = getDefaultArtifactStore().dropRetiredKekIfUnreferenced(kekId, { acknowledgeReplicas });
    logger.audit('artifact-store', 'Retained KEK dropped', { actor: actorOf(res), kekId, replicasAcknowledged: acknowledgeReplicas });
    return res.json({ ok: true, data: ring });
  } catch (error) { return sendError(res, error); }
});

// ── Signer export (public key only) ───────────────────────────────────────────────────────────────────
/**
 * The operator's artifact signing PUBLIC key — the trust anchor a sovereign worker needs before it accepts
 * this node's signed model catalog entries and manifests. Save it to a file and point the worker's
 * SOLOMON_WORKER_TRUSTED_SIGNERS_FILE at it (same as `npm run solomon:artifact-store-kek -- signer`). Only the
 * SPKI public PEM and its key id leave; the private key never does.
 */
artifactStoreRouter.get('/signer', (_req: Request, res: Response) => {
  try {
    const signer = getDefaultArtifactStore().keys.signingKey();
    return res.json({ ok: true, data: { keyId: signer.keyId, algorithm: 'ed25519', publicKeyPem: signer.publicKeyPem, workerTrustEnv: 'SOLOMON_WORKER_TRUSTED_SIGNERS_FILE' } });
  } catch (error) { return sendError(res, error); }
});

// ── Signed model catalog ─────────────────────────────────────────────────────────────────────────────
artifactStoreRouter.get('/models', (_req: Request, res: Response) => {
  try { return res.json({ ok: true, data: getDefaultModelCatalog().list() }); }
  catch (error) { return sendError(res, error); }
});

/** Register weights already in the operator store as a model: signs {model -> plaintext sha256}. */
artifactStoreRouter.post('/models/register', (req: Request, res: Response) => {
  try {
    const signed = getDefaultModelCatalog().registerFromStore(getDefaultArtifactStore(), {
      model: String(req.body?.model ?? ''),
      tenantId: String(req.body?.tenantId ?? ''),
      objectHash: String(req.body?.objectHash ?? ''),
    });
    logger.audit('artifact-store', 'Model catalog entry signed', { actor: actorOf(res), model: signed.entry.model, tenantId: signed.entry.tenantId, contentHash: signed.entry.contentHash, signerKeyId: signed.entry.signerKeyId });
    return res.json({ ok: true, data: signed });
  } catch (error) { return sendError(res, error); }
});

/**
 * Upload Route — POST /api/upload
 *
 * Accepts multipart/form-data with a "file" field and tenant binding. Raw
 * bytes land in a private ingress directory, are copied into quarantine, and
 * are analyzed before any catalog or engine can see them. Only a signed,
 * canonicalized derivative produced behind a proven no-network/filesystem
 * sandbox is eligible for catalog ingestion. The raw upload is never
 * cataloged. Caller-supplied user authority is ignored.
 * Customer runtime uploads may run without a login session; if a valid session
 * is present, its account state is still enforced before the upload continues.
 *
 * GET /api/upload?tenantId=X — list cataloged files for a tenant
 * DELETE /api/upload/:id?tenantId=X — remove from catalog and delete the stored disk file when present
 */
import { Router, Request, Response, type NextFunction } from 'express';
import multer from 'multer';
import { createHash, randomUUID } from 'node:crypto';
import { basename, extname, join, resolve, sep } from 'path';
import { mkdirSync, unlinkSync, existsSync, lstatSync, readFileSync, realpathSync } from 'fs';
import { ingestFile } from '../ingestion/ingest-file.js';
import {
  quarantineAndAnalyzeUpload,
  verifyAnalysisRecord,
  verifyPromotionReceipt,
  type QuarantineIngestionResult,
} from '../ingestion/quarantine-ingestion.js';
import { getQuarantineReceiptAuthority } from '../ingestion/quarantine-receipt-authority.js';
import { listFilesForTenant, deleteFileCatalogEntry, getFileCatalogEntry } from '../storage/file-catalog.js';
import { logger } from '../utils/logging.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { requireBoundTenantIdFromRequest } from '../runtime/tenant-context.js';
import { persistOperationalObjectsFromUpload } from '../operational_objects/upload-operational-ingestion.js';
import { createDigitalTwinObject, digitalTwinFromOperationalObject, persistDigitalTwinObject } from '../digital_twin/digital-twin-runtime.js';
import { removeMediaEvidence } from '../ingestion/media-evidence-extractor.js';
import { reportBreachDefended } from '../runtime/kingmaker-alert-broadcast.js';

const UPLOAD_INGRESS_DIR = join(getDataRoot(), 'ingestion-incoming');
mkdirSync(UPLOAD_INGRESS_DIR, { recursive: true, mode: 0o700 });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_INGRESS_DIR),
  filename:    (_req, file, cb) => {
    const safe = basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180) || 'unnamed-upload';
    cb(null, `${randomUUID()}_${safe}`);
  },
});

// 50 MB limit per file — generous for business docs. The form carries one file
// plus a couple of scalar fields (tenantId, userId), so every other multipart
// dimension is bounded too. multer 2 leaves the field-name array index and
// nesting depth unbounded unless opted in: `a[999999999]` would otherwise
// materialize a huge sparse array on req.body.
const upload = multer({
  storage,
  limits: {
    fileSize: 50 * 1024 * 1024,
    files: 1,
    fields: 32,
    parts: 64,
    fieldNameSize: 256,
    fieldNestingDepth: 4,
    fieldArrayIndexLimit: 1000,
  },
});
const receiveUploadFile = upload.single('file');

function deleteRejectedUpload(req: Request): void {
  const path = req.file?.path;
  if (!path || !existsSync(path)) return;

  try {
    unlinkSync(path);
  } catch (error) {
    logger.warn('uploads', 'Rejected upload cleanup failed', {
      path,
      error: (error as Error).message,
    });
  }
}

/** busboy's parse errors: the client sent a malformed, truncated or unsupported body. */
const MULTIPART_PARSE_ERRORS = new Set([
  'Unexpected end of form',
  'Unexpected end of file',
  'Malformed part header',
  'Malformed content type',
  'Malformed urlencoded form',
  'Missing Content-Type',
  'Multipart: Boundary not found',
]);
/** Storage errno codes that mean "the server is out of space", not a bad request. */
const STORAGE_FULL_ERRNOS = new Set(['ENOSPC', 'EDQUOT']);
/**
 * The client went away mid-upload: multer's own 'aborted'/'close' errors, or a
 * socket errno surfaced through the request's 'error' event. Not a storage fault.
 */
const CLIENT_DISCONNECT_MESSAGES = new Set(['Request aborted', 'Request closed']);
const CLIENT_SOCKET_ERRNOS = new Set(['ECONNRESET', 'ECONNABORTED', 'EPIPE']);

type MultipartFailure =
  | { kind: 'client'; status: 400 | 413; code: string; message: string }
  | { kind: 'server'; status: 500 | 507; code: 'UPLOAD_STORAGE_FAILED' | 'UPLOAD_RECEIVE_FAILED'; errno: string | null; message: string };

/**
 * Only multer limit errors and busboy parse errors are the client's fault. A
 * filesystem error from diskStorage (ENOSPC, EACCES, EIO, a vanished ingress
 * directory, ...) or anything unrecognised is a server fault: reporting it as a
 * "malformed upload" 400 would blame the client and hide it from operators.
 */
export function classifyMultipartFailure(error: unknown): MultipartFailure {
  if (error instanceof multer.MulterError) {
    return {
      kind: 'client',
      status: error.code === 'LIMIT_FILE_SIZE' ? 413 : 400,
      code: error.code,
      message: error.code === 'LIMIT_FILE_SIZE'
        ? 'The upload exceeds the 50 MB limit. Nothing was stored or cataloged.'
        : `The multipart upload exceeded a form limit (${error.code}). Nothing was stored or cataloged.`,
    };
  }
  const err = error as { code?: unknown; errno?: unknown; syscall?: unknown; message?: unknown } | null;
  const errno = typeof err?.code === 'string' && /^E[A-Z0-9]+$/.test(err.code) && (typeof err.errno === 'number' || typeof err.syscall === 'string')
    ? err.code
    : null;
  if ((errno && CLIENT_SOCKET_ERRNOS.has(errno)) || (error instanceof Error && CLIENT_DISCONNECT_MESSAGES.has(error.message))) {
    return {
      kind: 'client',
      status: 400,
      code: 'UPLOAD_CLIENT_ABORTED',
      message: 'The client disconnected before the upload finished. Nothing was stored or cataloged.',
    };
  }
  if (errno) {
    return {
      kind: 'server',
      status: STORAGE_FULL_ERRNOS.has(errno) ? 507 : 500,
      code: 'UPLOAD_STORAGE_FAILED',
      errno,
      message: `The server could not store the upload (${errno}). Nothing was stored or cataloged; this is a server-side fault, not a problem with the file.`,
    };
  }
  if (error instanceof Error && (MULTIPART_PARSE_ERRORS.has(error.message) || error.message.startsWith('Unsupported content type: '))) {
    return {
      kind: 'client',
      status: 400,
      code: 'MULTIPART_MALFORMED',
      message: 'The multipart upload was malformed or incomplete. Nothing was stored or cataloged.',
    };
  }
  return {
    kind: 'server',
    status: 500,
    code: 'UPLOAD_RECEIVE_FAILED',
    errno: null,
    message: 'The server failed while receiving the upload. Nothing was stored or cataloged.',
  };
}

/**
 * Multer 2 reports a malformed, truncated or over-limit multipart body through
 * `next(err)` (multer 1.x let busboy's "Unexpected end of form" escape as an
 * unhandled 'error' event and crash the whole process). Answer it here as a
 * structured, tenant-attributed rejection (or, for a storage fault, an audited
 * server error) instead of Express's default HTML 500: nothing reached
 * quarantine, the catalog or any engine, and multer has already removed any
 * partially written transport file.
 */
function receiveMultipartUpload(req: Request, res: Response, next: NextFunction): void {
  receiveUploadFile(req, res, (error?: unknown) => {
    if (!error) {
      next();
      return;
    }
    deleteRejectedUpload(req);
    const failure = classifyMultipartFailure(error);
    if (failure.kind === 'client') {
      logger.audit('uploads', 'Multipart upload rejected before quarantine', {
        tenantId: res.locals.uploadTenantId,
        code: failure.code,
      });
      res.status(failure.status).json({ ok: false, error: 'UPLOAD_MULTIPART_REJECTED', code: failure.code, message: failure.message });
      return;
    }
    logger.audit('uploads', 'Multipart upload failed in server storage before quarantine', {
      tenantId: res.locals.uploadTenantId,
      code: failure.code,
      errno: failure.errno,
    });
    logger.error('uploads', 'Multipart upload failed on the server side', {
      tenantId: res.locals.uploadTenantId,
      code: failure.code,
      errno: failure.errno,
      error: error instanceof Error ? error.message : String(error),
    });
    res.status(failure.status).json({ ok: false, error: failure.code, code: failure.code, errno: failure.errno, message: failure.message });
  });
}

export const uploadsRouter = Router();

const MAX_ACTIVE_UPLOADS = 8;
const MAX_ACTIVE_UPLOADS_PER_TENANT = 1;
let activeUploads = 0;
const activeUploadsByTenant = new Map<string, number>();

function bindUploadAuthority(req: Request, res: Response, next: NextFunction): void {
  // A presented but invalid/expired credential must never silently become a
  // guest credential on this write surface.
  if (req.headers.authorization && !res.locals?.authSession) {
    res.status(401).json({ ok: false, error: 'UPLOAD_AUTHORITY_INVALID', message: 'The supplied upload session is invalid or expired.' });
    return;
  }
  try {
    res.locals.uploadTenantId = requireBoundTenantIdFromRequest(req, res, { guestTenantId: 'primary' });
    next();
  } catch (error) {
    res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED', message: (error as Error).message });
  }
}

function reserveUploadCapacity(_req: Request, res: Response, next: NextFunction): void {
  const tenantId = String(res.locals.uploadTenantId ?? '');
  const tenantActive = activeUploadsByTenant.get(tenantId) ?? 0;
  if (!tenantId || activeUploads >= MAX_ACTIVE_UPLOADS || tenantActive >= MAX_ACTIVE_UPLOADS_PER_TENANT) {
    res.status(429).json({
      ok: false,
      error: 'UPLOAD_CAPACITY_BOUNDED',
      message: 'The bounded quarantine analyzer is already processing this tenant. Retry after the current upload finishes.',
      retryable: true,
    });
    return;
  }
  activeUploads += 1;
  activeUploadsByTenant.set(tenantId, tenantActive + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeUploads = Math.max(0, activeUploads - 1);
    const current = Math.max(0, (activeUploadsByTenant.get(tenantId) ?? 1) - 1);
    if (current === 0) activeUploadsByTenant.delete(tenantId);
    else activeUploadsByTenant.set(tenantId, current);
  };
  res.once('finish', release);
  res.once('close', release);
  next();
}

function authenticatedActorId(res: Response): string {
  const accountId = res.locals?.authSession?.account?.id;
  return typeof accountId === 'string' && accountId.trim() ? accountId.trim() : 'local-guest';
}

function resolveGovernedArtifactRef(ref: string, errorCode: string): string {
  const root = resolve(getDataRoot());
  const artifact = resolve(root, ref);
  if (artifact === root || !artifact.startsWith(`${root}${sep}`)) throw new Error(errorCode);
  return artifact;
}

function canonicalDerivativeFilename(originalFilename: string, derivativeRef: string): string {
  const original = basename(originalFilename).replace(/[\u0000-\u001f\u007f]/g, '_').slice(0, 220) || 'unnamed-upload';
  const originalExtension = extname(original);
  const stem = basename(original, originalExtension).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 160) || 'source';
  const derivativeExtension = extname(derivativeRef).toLowerCase();
  if (!derivativeExtension || derivativeExtension.length > 12) throw new Error('QUARANTINE_DERIVATIVE_EXTENSION_INVALID');
  return `${stem}.sanitized${derivativeExtension}`;
}

function assertSignedDisposition(result: QuarantineIngestionResult, tenantId: string, signingKey: string, expectedKeyId: string): void {
  if (!verifyAnalysisRecord(result.analysisRecord, signingKey)) throw new Error('QUARANTINE_ANALYSIS_SIGNATURE_INVALID');
  const payload = result.analysisRecord.payload;
  if (
    result.analysisRecord.keyId !== expectedKeyId
    || result.tenantId !== tenantId
    || payload.tenantId !== tenantId
    || payload.sourceSha256 !== result.sourceSha256
    || payload.disposition !== result.status
    || payload.derivativeRef !== result.derivativeRef
    || payload.derivativeSha256 !== result.derivativeSha256
  ) throw new Error('QUARANTINE_ANALYSIS_BINDING_INVALID');
}

function publicAnalysisProof(result: QuarantineIngestionResult) {
  return {
    analysisId: result.analysisRecord.payload.analysisId,
    keyId: result.analysisRecord.keyId,
    algorithm: result.analysisRecord.algorithm,
    signature: result.analysisRecord.signature,
  };
}

function infrastructureBlocked(result: QuarantineIngestionResult): boolean {
  const infrastructureCodes = new Set(['CANONICALIZER_UNAVAILABLE', 'KERNEL_ISOLATION_UNPROVEN', 'RECEIPT_AUTHORITY_UNAVAILABLE']);
  return result.status === 'QUARANTINED'
    && result.indicators.some((indicator) => infrastructureCodes.has(indicator.code))
    && result.defensiveSignal === null;
}

// ── POST /api/upload ─────────────────────────────────────────────────────────
uploadsRouter.post('/', bindUploadAuthority, reserveUploadCapacity, receiveMultipartUpload, async (req: Request, res: Response): Promise<void> => {
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, guestTenantId: 'primary' });
    if (tenantId !== res.locals.uploadTenantId) throw new Error('TENANT_ACCESS_DENIED: Upload tenant binding changed after multipart parsing.');
  } catch (error) {
    deleteRejectedUpload(req);
    res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED', message: (error as Error).message });
    return;
  }
  if (!req.file) {
    res.status(400).json({ ok: false, message: 'No file field in request' });
    return;
  }

  try {
    const authority = getQuarantineReceiptAuthority();
    let quarantine: QuarantineIngestionResult;
    try {
      quarantine = await quarantineAndAnalyzeUpload({
        tenantId,
        sourcePath: req.file.path,
        originalFilename: req.file.originalname,
        receiptSigningKey: authority.signingKey,
        receiptKeyId: authority.keyId,
      });
    } finally {
      // Multer's transport copy is temporary. The analyzer either made the
      // governed quarantine copy or threw fail-closed before a disposition.
      deleteRejectedUpload(req);
    }
    assertSignedDisposition(quarantine, tenantId, authority.signingKey, authority.keyId);

    const harmfulIndicators = quarantine.indicators.filter((indicator) => indicator.severity === 'BLOCKING');
    if (harmfulIndicators.length > 0) {
      reportBreachDefended({
        vector: harmfulIndicators.map((indicator) => indicator.code).slice(0, 8).join(','),
        stage: quarantine.status === 'PROMOTED_DERIVATIVE' ? 'upload-media-defense-loop' : 'upload-quarantine',
        immune: quarantine.status === 'PROMOTED_DERIVATIVE',
        iterations: Number(quarantine.receipt?.payload.transformations.find((item) => item.startsWith('DEFENSE_REPLAY_ITERATIONS_'))?.split('_').at(-1) ?? 0),
      });
    }

    if (quarantine.status === 'QUARANTINED') {
      logger.audit('uploads', 'Upload retained in quarantine and excluded from catalog', {
        tenantId,
        sourceSha256: quarantine.sourceSha256,
        analysisRecordRef: quarantine.analysisRecordRef,
        indicatorCodes: quarantine.indicators.map((indicator) => indicator.code),
        suspiciousSignalEmitted: quarantine.defensiveSignal !== null,
      });
      const unavailable = infrastructureBlocked(quarantine);
      res.status(unavailable ? 503 : 202).json({
        ok: !unavailable,
        ...(unavailable ? {
          error: 'UPLOAD_ANALYSIS_UNAVAILABLE',
          message: 'The upload remains quarantined because a proven no-network canonicalizer is unavailable. Nothing was cataloged.',
          retryable: true,
        } : {}),
        data: {
          id: null,
          filename: quarantine.originalFilename,
          quarantineStatus: 'QUARANTINED',
          cataloged: false,
          ingestionStarted: false,
          sourceSha256: quarantine.sourceSha256,
          detectedMagic: quarantine.detectedMagic,
          scanComplete: quarantine.scanComplete,
          indicators: quarantine.indicators.map(({ code, severity }) => ({ code, severity })),
          isolation: quarantine.isolation,
          analysisProof: publicAnalysisProof(quarantine),
          defensiveSignal: quarantine.defensiveSignal,
          externalNetworkAvailableToAnalyzer: false,
          durableIdentityBanActivated: false,
          enforcementBoundary: 'Quarantine is automatic. Identity enforcement requires separately corroborated, server-owned attribution.',
          truthContract: quarantine.truthContract,
        },
      });
      return;
    }

    if (!quarantine.receipt || !quarantine.derivativeRef || !quarantine.derivativeSha256) {
      throw new Error('QUARANTINE_PROMOTION_PROOF_INCOMPLETE');
    }
    if (!verifyPromotionReceipt(quarantine.receipt, authority.signingKey)) {
      throw new Error('QUARANTINE_PROMOTION_SIGNATURE_INVALID');
    }
    const receipt = quarantine.receipt.payload;
    if (
      quarantine.receipt.keyId !== authority.keyId
      || receipt.tenantId !== tenantId
      || receipt.sourceSha256 !== quarantine.sourceSha256
      || receipt.derivativeRef !== quarantine.derivativeRef
      || receipt.derivativeSha256 !== quarantine.derivativeSha256
      || !receipt.isolation.kernelNetworkIsolationProven
      || !receipt.isolation.filesystemBoundaryProven
      || !receipt.isolation.environmentScrubbed
    ) throw new Error('QUARANTINE_PROMOTION_BINDING_INVALID');

    const derivativePath = resolveGovernedArtifactRef(quarantine.derivativeRef, 'QUARANTINE_DERIVATIVE_OUTSIDE_DATA_ROOT');
    const derivativeStat = lstatSync(derivativePath);
    if (derivativeStat.isSymbolicLink() || !derivativeStat.isFile() || derivativeStat.size <= 0) throw new Error('QUARANTINE_DERIVATIVE_INVALID');
    const canonicalDataRoot = realpathSync(getDataRoot());
    const canonicalDerivativePath = realpathSync(derivativePath);
    if (canonicalDerivativePath === canonicalDataRoot || !canonicalDerivativePath.startsWith(`${canonicalDataRoot}${sep}`)) {
      throw new Error('QUARANTINE_DERIVATIVE_CANONICAL_PATH_INVALID');
    }
    const observedDerivativeSha256 = createHash('sha256').update(readFileSync(derivativePath)).digest('hex');
    if (observedDerivativeSha256 !== quarantine.derivativeSha256) throw new Error('QUARANTINE_DERIVATIVE_HASH_MISMATCH');
    const canonicalFilename = canonicalDerivativeFilename(quarantine.originalFilename, quarantine.derivativeRef);
    const result = await ingestFile({
      filePath: derivativePath,
      filename: canonicalFilename,
      sizeBytes: derivativeStat.size,
      tenantId,
      userId: authenticatedActorId(res),
      // This is a signed governed artifact, not a disposable Multer temp file.
      // Preserve it and its receipt as forensic evidence even when its bytes
      // duplicate a previously cataloged clean derivative.
      preserveDuplicateSource: true,
      promotionReceiptId: quarantine.receipt.payload.receiptId,
    });
    if (!result.success) throw new Error(`QUARANTINE_DERIVATIVE_INGESTION_FAILED:${result.notes}`);
    const operationalObjects = result.isDuplicate ? [] : persistOperationalObjectsFromUpload(tenantId, result.entry);
    const newDigitalTwinIds: string[] = [];
    if (!result.isDuplicate) {
      const uploadTwin = createDigitalTwinObject({
        tenantId,
        objectType: result.entry.extension === '.csv' || result.entry.extension === '.xlsx' ? 'spreadsheet' : 'document',
        displayName: result.entry.filename,
        sourceType: 'upload',
        sourceReference: `upload:${result.entry.id}:${result.entry.filename}`,
        content: result.entry.extractedText || result.entry.extractedSummary || result.entry.parseNotes || result.entry.filename,
        linkedOperationalObjects: operationalObjects.map((object) => object.entity_id),
        metadata: { fileCatalogId: result.entry.id },
      });
      persistDigitalTwinObject(uploadTwin);
      const operationalTwins = operationalObjects.map((object) => digitalTwinFromOperationalObject(tenantId, object));
      newDigitalTwinIds.push(uploadTwin.twin_id, ...operationalTwins.map((twin) => twin.twin_id));
    }
    logger.audit('uploads', 'File uploaded and cataloged', {
      id:          result.entry.id,
      filename:    result.entry.filename,
      status:      result.entry.ingestionStatus,
      isDuplicate: result.isDuplicate,
      tenantId,
    });

    res.json({
      ok:   true,
      data: {
        id:              result.entry.id,
        filename:        result.entry.filename,
        mimeType:        result.entry.mimeType,
        sizeBytes:       result.entry.sizeBytes,
        sha256:          result.entry.sha256,
        uploadedAt:      result.entry.uploadedAt,
        ingestionStatus: result.entry.ingestionStatus,
        parseNotes:      result.entry.parseNotes,
        hasSummary:      result.entry.extractedSummary !== null,
        isDuplicate:     result.isDuplicate,
        originalFilename: quarantine.originalFilename,
        quarantineStatus: 'PROMOTED_DERIVATIVE',
        cataloged: true,
        sourceSha256: quarantine.sourceSha256,
        derivativeSha256: quarantine.derivativeSha256,
        analysisProof: publicAnalysisProof(quarantine),
        promotionProof: {
          receiptId: quarantine.receipt.payload.receiptId,
          keyId: quarantine.receipt.keyId,
          algorithm: quarantine.receipt.algorithm,
          signature: quarantine.receipt.signature,
        },
        isolation: quarantine.isolation,
        transformations: quarantine.receipt.payload.transformations,
        externalNetworkAvailableToAnalyzer: false,
        sourceExecuted: false,
        operationalObjectsCreated: operationalObjects.length,
        operationalIngestionSummary: {
          workbookName: result.entry.filename,
          sheetsProcessed: [...new Set(operationalObjects.map((object) => /:sheet:([^:]+):row:/.exec(object.source_reference)?.[1]).filter(Boolean))],
          rowsProcessed: operationalObjects.length,
          objectsCreated: operationalObjects.length,
          objectsUpdated: 0,
          lowConfidenceRows: operationalObjects.filter((object) => object.confidence < 0.65).length,
          skippedRows: 0,
          detectedEntityTypes: [...new Set(operationalObjects.map((object) => object.entity_type))],
          digitalTwinIds: newDigitalTwinIds,
          warnings: operationalObjects.length === 0 ? ['No operational rows detected from upload extraction.'] : [],
        },
      },
    });
  } catch (err: unknown) {
    deleteRejectedUpload(req);
    logger.failClosed('uploads', 'Quarantine or derivative ingest failed closed', err);
    res.status(500).json({ ok: false, message: (err as Error).message });
  }
});

// ── GET /api/upload ──────────────────────────────────────────────────────────
uploadsRouter.get('/', (req: Request, res: Response): void => {
  let tenantId: string;
  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
  } catch (error) {
    res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED', message: (error as Error).message });
    return;
  }

  try {
    const files = listFilesForTenant(tenantId);
    res.json({
      ok:   true,
      data: files.map(f => ({
        id:              f.id,
        filename:        f.filename,
        mimeType:        f.mimeType,
        sizeBytes:       f.sizeBytes,
        uploadedAt:      f.uploadedAt,
        ingestionStatus: f.ingestionStatus,
        parseNotes:      f.parseNotes,
        hasSummary:      f.extractedSummary !== null,
      })),
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: (err as Error).message });
  }
});

// The raw quarantined source is retained until the operator explicitly says to
// discard it. This endpoint cannot address cataloged/promoted files and requires
// both the exact receipt reference and digest, preventing a broad delete command.
uploadsRouter.post('/quarantine/discard', (req: Request, res: Response): void => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, guestTenantId: 'primary' });
    if (req.body?.confirmed !== true) throw new Error('QUARANTINE_DISCARD_REQUIRES_EXPLICIT_CONFIRMATION');
    const ref = String(req.body?.quarantineRef ?? '');
    const expectedSha256 = String(req.body?.sourceSha256 ?? '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expectedSha256)) throw new Error('QUARANTINE_DISCARD_DIGEST_REQUIRED');
    const tenantKey = createHash('sha256').update(tenantId.trim().toLowerCase(), 'utf8').digest('hex').slice(0, 32);
    if (!ref.startsWith(`ingestion-quarantine/${tenantKey}/`)) throw new Error('QUARANTINE_DISCARD_TENANT_BOUNDARY');
    const target = resolveGovernedArtifactRef(ref, 'QUARANTINE_DISCARD_OUTSIDE_DATA_ROOT');
    const actual = createHash('sha256').update(readFileSync(target)).digest('hex');
    if (actual !== expectedSha256) throw new Error('QUARANTINE_DISCARD_DIGEST_MISMATCH');
    unlinkSync(target);
    logger.audit('uploads', 'Operator discarded quarantined source', { tenantId, sourceSha256: expectedSha256, quarantineRef: ref });
    res.json({ ok: true, data: { discarded: true, sourceSha256: expectedSha256 } });
  } catch (error) {
    res.status(400).json({ ok: false, error: (error as Error).message });
  }
});

// ── DELETE /api/upload/:id ───────────────────────────────────────────────────
uploadsRouter.delete('/:id', (req: Request, res: Response): void => {
  let tenantId: string;
  const { id }   = req.params;

  try {
    tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true, guestTenantId: 'primary' });
  } catch (error) {
    res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED', message: (error as Error).message });
    return;
  }

  // Fetch record first so we have the storedPath for physical file deletion
  const entry = getFileCatalogEntry(tenantId, id);
  if (!entry) {
    res.status(404).json({ ok: false, message: 'File not found or wrong tenant' });
    return;
  }

  // Delete physical file (non-fatal — catalog record is removed regardless)
  let physicalDeleted = false;
  if (entry.storedPath && existsSync(entry.storedPath)) {
    const governedRoot = resolve(getDataRoot());
    const governedPath = resolve(entry.storedPath);
    if (governedPath !== governedRoot && !governedPath.startsWith(`${governedRoot}${sep}`)) {
      res.status(409).json({ ok: false, error: 'UPLOAD_PATH_OUTSIDE_GOVERNED_DATA_ROOT' });
      return;
    }
    try {
      unlinkSync(governedPath);
      physicalDeleted = true;
    } catch (err) {
      logger.warn('uploads', 'Physical file delete failed; catalog retained for a safe retry', { id, path: governedPath, err: (err as Error).message });
      res.status(500).json({ ok: false, error: 'UPLOAD_PHYSICAL_DELETE_FAILED', message: 'The source remains cataloged because its stored file could not be removed safely.' });
      return;
    }
  }

  const mediaEvidenceDeleted = removeMediaEvidence(tenantId, id);

  // Remove catalog record
  deleteFileCatalogEntry(id, tenantId);

  res.json({ ok: true, data: { id, deleted: true, physicalDeleted, mediaEvidenceDeleted } });
});

// Operator-uploaded county distress list (CSV) for the residential Lead Engine motion, routed through the
// EXISTING upload quarantine (ingestion/quarantine-ingestion.ts) before a single byte reaches the pipeline.
//
//   bounded size → private ingress file → quarantineAndAnalyzeUpload (tenant-derived quarantine copy,
//   passive-CSV canonicalizer behind a proven no-network/filesystem sandbox, payment-card-data block,
//   signed analysis record) → ONLY a PROMOTED derivative whose signed receipt, isolation evidence and
//   sha256 all verify is read and handed to runPipeline. The raw upload is never parsed by the pipeline.
//
// Refusals are honest and happen BEFORE any credit is reserved or any network call is made:
//   413 DISTRESS_LIST_TOO_LARGE, 400 DISTRESS_LIST_EMPTY, 422 DISTRESS_LIST_QUARANTINED (content kept in
//   quarantine, indicator codes returned), 503 DISTRESS_LIST_ANALYSIS_UNAVAILABLE (this host cannot prove
//   the sandbox — retryable, nothing cataloged, nothing run).
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { getDataRoot } from '../../utils/runtime-paths.js';
import {
  quarantineAndAnalyzeUpload,
  verifyAnalysisRecord,
  verifyPromotionReceipt,
  type QuarantineIngestionResult,
} from '../../ingestion/quarantine-ingestion.js';
import { getQuarantineReceiptAuthority } from '../../ingestion/quarantine-receipt-authority.js';

export const DEFAULT_DISTRESS_LIST_MAX_BYTES = 1024 * 1024;

export function distressListMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.SOLOMON_LEADENGINE_DISTRESS_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_DISTRESS_LIST_MAX_BYTES;
}

export interface DistressListProof {
  quarantineStatus: 'PROMOTED_DERIVATIVE';
  sourceSha256: string;
  derivativeSha256: string;
  analysisId: string;
  receiptId: string;
  isolationAdapter: string;
  bytes: number;
}

export type DistressListOutcome =
  | { ok: true; csvText: string; proof: DistressListProof }
  | { ok: false; status: 400 | 413 | 422 | 503; error: string; message: string; indicators?: Array<{ code: string; severity: string }>; sourceSha256?: string };

const INFRASTRUCTURE_CODES = new Set(['CANONICALIZER_UNAVAILABLE', 'KERNEL_ISOLATION_UNPROVEN', 'RECEIPT_AUTHORITY_UNAVAILABLE']);

function underDataRoot(ref: string): string {
  const root = resolve(getDataRoot());
  const abs = resolve(root, ref);
  if (abs === root || !abs.startsWith(`${root}${sep}`)) throw new Error('DISTRESS_DERIVATIVE_OUTSIDE_DATA_ROOT');
  const real = realpathSync(abs);
  const realRoot = realpathSync(root);
  if (!real.startsWith(`${realRoot}${sep}`)) throw new Error('DISTRESS_DERIVATIVE_OUTSIDE_DATA_ROOT');
  return abs;
}

/** Verify every binding the uploads route verifies before trusting a quarantine disposition. */
function assertBound(result: QuarantineIngestionResult, tenantId: string, key: string, keyId: string): void {
  if (!verifyAnalysisRecord(result.analysisRecord, key)) throw new Error('DISTRESS_ANALYSIS_SIGNATURE_INVALID');
  const p = result.analysisRecord.payload;
  if (result.analysisRecord.keyId !== keyId || result.tenantId !== tenantId || p.tenantId !== tenantId || p.sourceSha256 !== result.sourceSha256
    || p.disposition !== result.status || p.derivativeRef !== result.derivativeRef || p.derivativeSha256 !== result.derivativeSha256) {
    throw new Error('DISTRESS_ANALYSIS_BINDING_INVALID');
  }
}

/**
 * Quarantine an uploaded distress CSV and return the promoted, canonicalized text — or an honest refusal.
 * `analyze` is injectable only so a proof can exercise the refusal shapes; production uses the real quarantine.
 */
export async function quarantineDistressList(input: { tenantId: string; csvText: string; filename?: string; analyze?: typeof quarantineAndAnalyzeUpload }): Promise<DistressListOutcome> {
  const bytes = Buffer.byteLength(input.csvText ?? '', 'utf8');
  const max = distressListMaxBytes();
  if (bytes > max) return { ok: false, status: 413, error: 'DISTRESS_LIST_TOO_LARGE', message: `The distress list is ${bytes} bytes; the limit is ${max} bytes.` };
  if (!String(input.csvText ?? '').trim()) return { ok: false, status: 400, error: 'DISTRESS_LIST_EMPTY', message: 'The distress list is empty.' };

  const ingress = join(getDataRoot(), 'ingestion-incoming');
  mkdirSync(ingress, { recursive: true, mode: 0o700 });
  const sourcePath = join(ingress, `${randomUUID()}_distress-list.csv`);
  const safeName = String(input.filename ?? 'distress-list.csv').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.csv$/i, '').slice(0, 120) || 'distress-list';
  writeFileSync(sourcePath, input.csvText, { mode: 0o600 });
  const authority = getQuarantineReceiptAuthority();
  let result: QuarantineIngestionResult;
  try {
    result = await (input.analyze ?? quarantineAndAnalyzeUpload)({
      tenantId: input.tenantId,
      sourcePath,
      originalFilename: `${safeName}.csv`,
      receiptSigningKey: authority.signingKey,
      receiptKeyId: authority.keyId,
    });
  } finally {
    // The ingress copy is transport only: the analyzer made its own governed quarantine copy (or failed closed).
    rmSync(sourcePath, { force: true });
  }
  assertBound(result, input.tenantId, authority.signingKey, authority.keyId);

  if (result.status === 'QUARANTINED') {
    const indicators = result.indicators.map(({ code, severity }) => ({ code, severity }));
    const infrastructure = result.defensiveSignal === null && result.indicators.some((i) => INFRASTRUCTURE_CODES.has(i.code));
    return infrastructure
      ? { ok: false, status: 503, error: 'DISTRESS_LIST_ANALYSIS_UNAVAILABLE', message: 'The distress list stays quarantined: this host cannot prove the no-network canonicalizer sandbox. Nothing was run or charged.', indicators, sourceSha256: result.sourceSha256 }
      : { ok: false, status: 422, error: 'DISTRESS_LIST_QUARANTINED', message: 'The distress list was kept in quarantine and was not used. Nothing was run or charged.', indicators, sourceSha256: result.sourceSha256 };
  }

  const receipt = result.receipt;
  if (!receipt || !result.derivativeRef || !result.derivativeSha256) throw new Error('DISTRESS_PROMOTION_PROOF_INCOMPLETE');
  if (!verifyPromotionReceipt(receipt, authority.signingKey)) throw new Error('DISTRESS_PROMOTION_SIGNATURE_INVALID');
  const r = receipt.payload;
  if (receipt.keyId !== authority.keyId || r.tenantId !== input.tenantId || r.sourceSha256 !== result.sourceSha256 || r.derivativeRef !== result.derivativeRef
    || r.derivativeSha256 !== result.derivativeSha256 || !r.isolation.kernelNetworkIsolationProven || !r.isolation.filesystemBoundaryProven || !r.isolation.environmentScrubbed) {
    throw new Error('DISTRESS_PROMOTION_BINDING_INVALID');
  }
  const derivativePath = underDataRoot(result.derivativeRef);
  const st = lstatSync(derivativePath);
  if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > max * 2) throw new Error('DISTRESS_DERIVATIVE_INVALID');
  const derivative = readFileSync(derivativePath);
  if (createHash('sha256').update(derivative).digest('hex') !== result.derivativeSha256) throw new Error('DISTRESS_DERIVATIVE_HASH_MISMATCH');
  return {
    ok: true,
    csvText: derivative.toString('utf8'),
    proof: {
      quarantineStatus: 'PROMOTED_DERIVATIVE',
      sourceSha256: result.sourceSha256,
      derivativeSha256: result.derivativeSha256,
      analysisId: result.analysisRecord.payload.analysisId,
      receiptId: r.receiptId,
      isolationAdapter: r.isolation.adapter,
      bytes: derivative.length,
    },
  };
}

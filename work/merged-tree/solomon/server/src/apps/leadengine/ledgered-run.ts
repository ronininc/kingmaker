// Lead Engine's paid-run accounting: the same per-run credit ledger App Forge uses (apps/appforge/run-ledger.ts,
// product 'leadengine' in its own SQLite file), wrapped around runPipeline.
//
//   reserve (atomic one-credit debit + durable pending caps; a rejection charges nothing)
//     → running → runPipeline →
//       • a produced lead set  → commit with a provenance record (industry, motion, lead count, the CSV's
//                                sha256, the distress list's hash when one was joined) → retention sweep;
//       • an FCRA block or a terminal acquisition failure (zero candidates) → the run is 'error' and the
//                                credit is refunded EXACTLY once (nothing was delivered);
//       • a thrown pipeline     → 'error' + exactly-once refund, then rethrown.
// A retry with the same Idempotency-Key returns the original run (no second debit, nothing re-run); the same key
// with a different request (any input below, or a different distress list) is refused IDEMPOTENCY_KEY_REUSED.
import { createHash } from 'node:crypto';
import type { RunLedger, RunProvenance, RunRow } from '../appforge/run-ledger.js';
import { runPipeline, type RunPipelineOptions, type RunResult } from './pipeline.js';
import { exportLeadsCsv } from './export.js';

export interface LeadArtifactStore {
  put(runId: string, csv: Uint8Array): string;
  delete(ref: string): void;
}

export interface LedgeredLeadRunOptions {
  ledger: RunLedger;
  subscriberId: string;
  idempotencyKey?: string | null;
  pipeline: Omit<RunPipelineOptions, 'runId'>;
  artifacts?: LeadArtifactStore;
  /** sha256 of the (quarantine-promoted) distress list joined into the run, recorded in provenance. */
  distressListSha256?: string | null;
  /** sha256 of the distress list AS UPLOADED (known before quarantine), which identifies the request for
   *  idempotency. Falls back to distressListSha256 when a caller has only the derivative. */
  distressSourceSha256?: string | null;
  onReserved?: (run: RunRow) => void;
  /** Injectable for proofs; defaults to the real pipeline. */
  runPipelineImpl?: (options: RunPipelineOptions) => Promise<RunResult>;
}

export interface LedgeredLeadRunOutcome {
  run: RunRow;
  reused: boolean;
  /** Null when reused. */
  result: RunResult | null;
  provenance: RunProvenance | null;
  /** The CSV deliverable (null when reused, blocked or failed). */
  csv: string | null;
  /** True when the run ended without a deliverable and its credit was refunded. */
  refunded: boolean;
}

const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');

/** The reservation's prompt: every input that shapes the deliverable (hashed by the ledger, never stored raw).
 *  The route computes the same fingerprint BEFORE quarantine to check an Idempotency-Key against it, so the
 *  distress list is identified by the hash of what was uploaded. */
export function leadRunFingerprint(p: Pick<LedgeredLeadRunOptions['pipeline'], 'yourBusiness' | 'target' | 'area' | 'industryOverride' | 'dealValueDriver' | 'enrichTopN' | 'finalLeadCount'>, distressSha256: string | null | undefined): string {
  return JSON.stringify({
    yourBusiness: p.yourBusiness, target: p.target, area: p.area, industryOverride: p.industryOverride ?? null,
    dealValueDriver: p.dealValueDriver ?? null, enrichTopN: p.enrichTopN ?? null, finalLeadCount: p.finalLeadCount ?? null,
    distressListSha256: distressSha256 ?? null,
  });
}

export async function runLedgeredLeadRun(options: LedgeredLeadRunOptions): Promise<LedgeredLeadRunOutcome> {
  const { ledger, subscriberId } = options;
  const reserved = ledger.reserve({ subscriberId, prompt: leadRunFingerprint(options.pipeline, options.distressSourceSha256 ?? options.distressListSha256), idempotencyKey: options.idempotencyKey });
  if (reserved.reused) {
    return { run: reserved.run, reused: true, result: null, provenance: ledger.provenance(reserved.run.id), csv: null, refunded: reserved.run.creditRefunded };
  }
  const runId = reserved.run.id;
  options.onReserved?.(reserved.run);
  let artifactRef: string | null = null;
  try {
    ledger.markRunning(runId);
    const result = await (options.runPipelineImpl ?? runPipeline)({
      ...options.pipeline,
      runId: `ledger-${runId}`,
      progress: (stage, pct, message) => { ledger.progress(runId, stage, message); options.pipeline.progress?.(stage, pct, message); },
    });
    if (result.blocked || result.acquisitionFailed) {
      const reason = result.blocked ? `blocked: ${result.blockReason}` : result.acquisitionFailureReason;
      const run = ledger.fail(runId, reason)!;
      return { run, reused: false, result, provenance: null, csv: null, refunded: run.creditRefunded };
    }
    const csv = exportLeadsCsv(result.leads);
    const bytes = Buffer.from(csv, 'utf8');
    artifactRef = options.artifacts ? options.artifacts.put(runId, bytes) : null;
    const residential = result.leads.some((lead) => Boolean(lead.osmTags?.['res:apn']));
    const run = ledger.commit(runId, {
      appName: `${result.leads.length} ${result.industry} leads`,
      artifactRef,
      provenance: {
        planSource: `leadengine-pack:${result.industry}`,
        planProviderLane: 'governed-public-fetch',
        codegenEngine: 'none',
        baas: 'none',
        fileCount: 1,
        artifactSha256: sha256(bytes),
        artifactBytes: bytes.length,
        publicUrl: null,
        steps: result.coverageNotes.slice(0, 50),
        detail: {
          industry: result.industry,
          motion: residential ? 'residential-assessor' : 'business-osm',
          leadCount: result.leads.length,
          distressListSha256: options.distressListSha256 ?? null,
        },
      },
    });
    return { run, reused: false, result, provenance: ledger.provenance(runId), csv, refunded: false };
  } catch (error) {
    if (artifactRef && options.artifacts) { try { options.artifacts.delete(artifactRef); } catch { /* best-effort */ } }
    ledger.fail(runId, error instanceof Error ? error.message : String(error));
    throw error;
  }
}

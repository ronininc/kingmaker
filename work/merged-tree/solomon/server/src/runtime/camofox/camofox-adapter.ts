// Camofox — governed browser capture adapter.
//
// Integrates camofox-browser (github.com/jo-inc/camofox-browser, MIT; engine
// daijro/camoufox, MPL-2.0) — a real Firefox-based browser for agents — as a
// GOVERNED capture lane that meshes with Solomon's Native-Internet + Evidence
// discipline. It gives Solomon a JS-capable browser to RENDER + SCREENSHOT
// operator-approved public pages the recon/evidence lanes need.
//
// The hard boundaries (never relaxed):
//   • FAIL CLOSED unless the target is operator-approved.
//   • Public data only — URL safety + egress firewall reject non-http, localhost,
//     RFC1918/private, and any customer/biometric egress.
//   • NEVER use camofox's anti-detection / fingerprint engine to defeat access
//     controls, log-in walls, paywalls, or CAPTCHAs. That is third-party security
//     bypass and is a prohibited capability.
//   • Truthful capture-state (CAPTURED/FAILED/UNSUPPORTED/NOT_CAPTURED) — CAPTURED
//     only after a real PNG on disk verifies; never a fabricated image.
//   • Every capture records an evidence item with a source extract + audit hash.
//
// Registered as `browser.camofox_capture` (GOVERNED_CONFIRMATION_REQUIRED). The
// capture executor + evidence recorder are injected so the governance is
// deterministic and offline-provable; live camofox execution is operator-gated.

import {
  classifyEvidenceScreenshotUrlSafety,
  resolveEvidenceScreenshotBrowserPath,
  capturedPngStats,
  readPngDimensions,
  attachEvidenceScreenshotMetadata,
  type EvidenceScreenshotStatus,
  type EvidenceScreenshotMetadata,
} from '../evidence-screenshot-capture.js';
import { assertResearchEgressClean } from '../egress-firewall.js';
import { recordInternetSourceRecord } from '../../storage/network-proof.js';
import { readFileSync } from 'node:fs';

export const CAMOFOX_ADAPTER_ID = 'browser.camofox_capture';
export const CAMOFOX_CONTRACT_SCHEMA_VERSION = 'camofox-capture-v1';

export const CAMOFOX_DISCLOSURE =
  'Camofox capture opens no inbound access, scans no targets, spoofs no traffic for attacks, '
  + 'steals no credentials, bypasses no third-party security, and uses no LLM APIs for browsing. '
  + 'It captures only operator-approved, public content.';

export const CAMOFOX_PROHIBITED_CAPABILITIES = [
  'attack tooling',
  'traffic spoofing for attacks',
  'credential theft',
  'third-party security bypass',
  'access-control evasion',
  'login-wall bypass',
  'captcha bypass',
  'paywall bypass',
] as const;

export const CAMOFOX_CAPTURE_CONTRACT = {
  contractId: 'camofox-governed-capture-v1',
  operatorApprovalRequired: true,
  failsClosedOnUnapproved: true,
  publicDataOnly: true,
  outboundOnly: true,
  neverBypassesAccessControls: true,
  fingerprintSpoofNotUsedToBypass: true,
  evidenceAuditHashRequired: true,
  truthfulCaptureState: true,
  auditRequired: true,
} as const;

const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;

export interface CamofoxCaptureRequest {
  url: string;
  tenantId: string;
  userId: string;
  purpose: string;
  /** Fails closed unless this is exactly true. */
  operatorApproved: boolean;
  maxFileSizeBytes?: number;
}

export interface CamofoxCaptureEvidence {
  recordId: string;
  auditHash: string;
  captureState: EvidenceScreenshotStatus;
  width: number | null;
  height: number | null;
  fileSizeBytes: number;
}

export interface CamofoxCaptureResult {
  status: 'CAPTURED_EVIDENCE' | 'BLOCKED';
  adapterId: string;
  produced: boolean;
  url: string;
  captureState: EvidenceScreenshotStatus;
  browserPath: string | null;
  evidence: CamofoxCaptureEvidence | null;
  disclosure: string;
  reason: string;
}

export type CamofoxCaptureExecutor = (
  request: CamofoxCaptureRequest,
  context: { browserPath: string; outDir: string },
) => Promise<{ filePath: string; extractSample: string; statusCode: number; contentType: string; contentLength: number }>;

export type CamofoxEvidenceRecorder = (params: {
  tenantId: string;
  userId: string;
  url: string;
  purpose: string;
  statusCode: number;
  contentType: string;
  contentLength: number;
  extractionStatus: 'SOURCE_EXTRACTED' | 'SOURCE_REJECTED' | 'INTERNET_FAILED';
  extractedTextSample: string;
  state: string[];
}) => { id: string; auditHash: string };

export interface CamofoxCaptureDeps {
  browserPathOverride?: string | null;
  executor?: CamofoxCaptureExecutor;
  recorder?: CamofoxEvidenceRecorder;
  outDir?: string;
  now?: () => string;
}

const defaultRecorder: CamofoxEvidenceRecorder = (params) => {
  const record = recordInternetSourceRecord(params);
  return { id: record.id, auditHash: record.auditHash };
};

function blocked(url: string, captureState: EvidenceScreenshotStatus, browserPath: string | null, reason: string): CamofoxCaptureResult {
  return {
    status: 'BLOCKED',
    adapterId: CAMOFOX_ADAPTER_ID,
    produced: false,
    url,
    captureState,
    browserPath,
    evidence: null,
    disclosure: CAMOFOX_DISCLOSURE,
    reason,
  };
}

/**
 * Governed camofox capture. Fails closed unless the target is operator-approved
 * and public; records a truthful, audit-hashed evidence item on success; never
 * fabricates a capture and never bypasses access controls.
 */
export async function captureWithCamofox(request: CamofoxCaptureRequest, deps: CamofoxCaptureDeps = {}): Promise<CamofoxCaptureResult> {
  const url = typeof request.url === 'string' ? request.url.trim() : '';
  if (!request.tenantId?.trim() || !request.userId?.trim()) {
    return blocked(url, 'NOT_CAPTURED', null, 'FAIL_CLOSED: tenantId and userId are required');
  }

  // 1. Operator approval — fail closed (mirrors the native-internet GHOST_BLOCKED gate).
  if (request.operatorApproved !== true) {
    return blocked(url, 'NOT_CAPTURED', null, 'OPERATOR_APPROVAL_REQUIRED: no capture without operator approval of this target');
  }

  // 2. Public-only URL safety (non-http, localhost, RFC1918/private are rejected).
  const safety = classifyEvidenceScreenshotUrlSafety(url);
  if (!safety.safe) {
    return blocked(url, 'UNSUPPORTED', null, `URL_UNSAFE: ${safety.reason ?? 'unsupported'} (public data only; access controls are never bypassed)`);
  }

  // 3. Egress firewall — nothing identifying may leave outbound.
  try {
    assertResearchEgressClean('search', { url, purpose: request.purpose }, { reason: request.purpose });
  } catch (error) {
    return blocked(url, 'UNSUPPORTED', null, `EGRESS_BLOCKED: ${error instanceof Error ? error.message : String(error)}`);
  }

  // 4. Resolve the camofox browser (Firefox-based) via the shared resolver.
  const browserPath = resolveEvidenceScreenshotBrowserPath(
    deps.browserPathOverride ?? process.env.SOLOMON_CAMOFOX_BIN ?? process.env.SOLOMON_EVIDENCE_SCREENSHOT_BROWSER ?? null,
  );
  if (!browserPath) {
    return blocked(url, 'UNSUPPORTED', null, 'BROWSER_UNAVAILABLE: no camofox browser resolved (no fabricated capture)');
  }

  // 5. No executor wired => deferred, never a fake image.
  if (!deps.executor) {
    return blocked(url, 'NOT_CAPTURED', browserPath, 'CAPTURE_EXECUTION_DEFERRED: operator-gated camofox capture executor is not wired in this build.');
  }

  let produced: { filePath: string; extractSample: string; statusCode: number; contentType: string; contentLength: number };
  try {
    produced = await deps.executor(request, { browserPath, outDir: deps.outDir ?? '.' });
  } catch (error) {
    return blocked(url, 'FAILED', browserPath, `CAPTURE_FAILED: ${error instanceof Error ? error.message : String(error)}`);
  }

  // 6. Independent PNG verification — CAPTURED only after a real file verifies.
  const maxBytes = request.maxFileSizeBytes ?? DEFAULT_MAX_FILE_BYTES;
  const stats = capturedPngStats(produced.filePath, maxBytes);
  if (!stats || !('size' in stats)) {
    return blocked(url, 'FAILED', browserPath, `CAPTURE_UNVERIFIED: ${stats && 'reason' in stats ? stats.reason : 'no readable PNG on disk'}`);
  }
  const dims = readPngDimensions(readFileSync(produced.filePath));
  const nowIso = (deps.now ?? (() => new Date().toISOString()))();

  const metadata: EvidenceScreenshotMetadata = {
    screenshotStatus: 'CAPTURED',
    screenshotPath: produced.filePath,
    screenshotCapturedAt: nowIso,
    screenshotCaptureEngine: 'camofox',
    screenshotWidth: dims ? dims.width : null,
    screenshotHeight: dims ? dims.height : null,
    screenshotFileSizeBytes: stats.size,
  };
  const extractedTextSample = attachEvidenceScreenshotMetadata(produced.extractSample, metadata);

  const recorder = deps.recorder ?? defaultRecorder;
  const record = recorder({
    tenantId: request.tenantId,
    userId: request.userId,
    url,
    purpose: request.purpose,
    statusCode: produced.statusCode,
    contentType: produced.contentType,
    contentLength: produced.contentLength,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample,
    state: ['CAMOFOX_CAPTURED'],
  });

  return {
    status: 'CAPTURED_EVIDENCE',
    adapterId: CAMOFOX_ADAPTER_ID,
    produced: true,
    url,
    captureState: 'CAPTURED',
    browserPath,
    evidence: {
      recordId: record.id,
      auditHash: record.auditHash,
      captureState: 'CAPTURED',
      width: metadata.screenshotWidth ?? null,
      height: metadata.screenshotHeight ?? null,
      fileSizeBytes: stats.size,
    },
    disclosure: CAMOFOX_DISCLOSURE,
    reason: 'Operator-approved public capture completed and independently verified; evidence recorded with audit hash.',
  };
}

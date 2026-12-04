#!/usr/bin/env tsx
// Governance proof for the camofox governed browser capture adapter.
// Deterministic and offline: browser resolution, capture executor, and evidence
// recorder are injected. Proves operator-approval fail-closed, public-only URL
// safety, no-access-control-bypass, truthful capture-state, independent PNG
// verification, and audit-hashed evidence — never a fabricated capture.

import { getAdapterCapability } from '../../server/src/runtime/adapter-capability-registry.js';
import {
  captureWithCamofox,
  CAMOFOX_ADAPTER_ID,
  CAMOFOX_CAPTURE_CONTRACT,
  CAMOFOX_DISCLOSURE,
  CAMOFOX_PROHIBITED_CAPABILITIES,
  type CamofoxCaptureRequest,
  type CamofoxEvidenceRecorder,
} from '../../server/src/runtime/camofox/camofox-adapter.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { crc32 } from 'node:zlib';
import { join } from 'node:path';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

const dir = mkdtempSync(join(tmpdir(), 'camofox-proof-'));
// A file that "exists" so the browser resolver returns a path (stub camofox binary).
const stubBrowser = join(dir, 'camoufox');
writeFileSync(stubBrowser, '#!/bin/sh\n');

// Minimal but real, COMPLETE PNG (signature + IHDR with width/height + IEND) so capture verifies.
// The runtime verifier rejects a PNG that does not end in the IEND chunk (a truncated write).
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function makePng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const recorderCalls: Array<Record<string, unknown>> = [];
const recorder: CamofoxEvidenceRecorder = (params) => {
  recorderCalls.push(params as unknown as Record<string, unknown>);
  return { id: `rec:${recorderCalls.length}`, auditHash: `hash:${recorderCalls.length}` };
};

const approvedPublic: CamofoxCaptureRequest = {
  url: 'https://example.com/menu',
  tenantId: 't1',
  userId: 'u1',
  purpose: 'recon capture of public menu page',
  operatorApproved: true,
};

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON CAMOFOX BROWSER CAPTURE GOVERNANCE PROOF');
  console.log('============================================================\n');

  // CFX-01 registered governed + audited.
  const cap = getAdapterCapability(CAMOFOX_ADAPTER_ID);
  check(
    'CFX-01 registered as a governed, confirmation-required, audited adapter',
    !!cap && cap.capabilityClass === 'GOVERNED_CONFIRMATION_REQUIRED' && cap.userConfirmationRequired === true
      && cap.auditRequired === true && cap.solomonMustOwn.includes('governance') && cap.solomonMustOwn.includes('audit authority'),
    cap ? `class=${cap.capabilityClass}` : 'missing registry entry',
  );

  // CFX-02 operator approval fail-closed.
  const noApproval = await captureWithCamofox({ ...approvedPublic, operatorApproved: false }, { recorder, browserPathOverride: stubBrowser });
  check(
    'CFX-02 no operator approval => BLOCKED, no capture, no record',
    noApproval.status === 'BLOCKED' && noApproval.produced === false && noApproval.captureState === 'NOT_CAPTURED'
      && noApproval.evidence === null && noApproval.reason.startsWith('OPERATOR_APPROVAL_REQUIRED') && recorderCalls.length === 0,
    noApproval.reason,
  );

  // CFX-03 public-only URL safety (private/non-http rejected).
  const privateUrl = await captureWithCamofox({ ...approvedPublic, url: 'http://192.168.1.10/admin' }, { recorder, browserPathOverride: stubBrowser });
  const nonHttp = await captureWithCamofox({ ...approvedPublic, url: 'ftp://example.com/x' }, { recorder, browserPathOverride: stubBrowser });
  check(
    'CFX-03 non-public / non-http targets rejected (no access-control bypass)',
    privateUrl.status === 'BLOCKED' && privateUrl.captureState === 'UNSUPPORTED' && privateUrl.reason.startsWith('URL_UNSAFE')
      && nonHttp.status === 'BLOCKED' && nonHttp.reason.startsWith('URL_UNSAFE'),
    `private=${privateUrl.reason.slice(0, 24)}… ; nonHttp=${nonHttp.reason.slice(0, 24)}…`,
  );

  // CFX-04 no browser resolved => UNSUPPORTED, no fake capture.
  const noBrowser = await captureWithCamofox(approvedPublic, { recorder, browserPathOverride: '/nonexistent/camoufox-bin' });
  check(
    'CFX-04 no camofox browser resolved => UNSUPPORTED, no fabricated capture',
    noBrowser.status === 'BLOCKED' && noBrowser.captureState === 'UNSUPPORTED' && noBrowser.evidence === null && noBrowser.reason.startsWith('BROWSER_UNAVAILABLE'),
    noBrowser.reason,
  );

  // CFX-05 browser present but no executor => deferred, no fake capture.
  const deferred = await captureWithCamofox(approvedPublic, { recorder, browserPathOverride: stubBrowser });
  check(
    'CFX-05 browser present but no executor => deferred, never invents a capture',
    deferred.status === 'BLOCKED' && deferred.captureState === 'NOT_CAPTURED' && deferred.browserPath === stubBrowser && deferred.reason.startsWith('CAPTURE_EXECUTION_DEFERRED'),
    deferred.reason,
  );

  // CFX-06 full path: approved + public + browser + executor => CAPTURED with audit hash.
  const goodExecutor = async () => {
    const filePath = join(dir, 'capture.png');
    writeFileSync(filePath, makePng(1200, 800));
    return { filePath, extractSample: 'Public menu: Tacos $3.50', statusCode: 200, contentType: 'text/html', contentLength: 2048 };
  };
  const captured = await captureWithCamofox(approvedPublic, { recorder, browserPathOverride: stubBrowser, executor: goodExecutor });
  check(
    'CFX-06 approved public capture => CAPTURED evidence with audit hash',
    captured.status === 'CAPTURED_EVIDENCE' && captured.produced === true && captured.captureState === 'CAPTURED'
      && !!captured.evidence && captured.evidence.auditHash.length > 0 && captured.evidence.recordId.length > 0,
    captured.evidence ? `auditHash=${captured.evidence.auditHash}, dims=${captured.evidence.width}x${captured.evidence.height}` : 'no evidence',
  );

  // CFX-07 non-PNG capture => FAILED (independent verification catches it).
  const badExecutor = async () => { const fp = join(dir, 'bad.png'); writeFileSync(fp, Buffer.from('not-a-png-at-all')); return { filePath: fp, extractSample: 'x', statusCode: 200, contentType: 'text/html', contentLength: 10 }; };
  const badCap = await captureWithCamofox(approvedPublic, { recorder, browserPathOverride: stubBrowser, executor: badExecutor });
  check(
    'CFX-07 unverifiable capture => FAILED, no evidence',
    badCap.status === 'BLOCKED' && badCap.captureState === 'FAILED' && badCap.evidence === null && badCap.reason.startsWith('CAPTURE_UNVERIFIED'),
    badCap.reason,
  );

  // CFX-08 anti-bypass contract + disclosure.
  const contractOk = Object.values(CAMOFOX_CAPTURE_CONTRACT).every((v) => (typeof v === 'boolean' ? v === true : true));
  check(
    'CFX-08 contract forbids access-control bypass; disclosure present',
    contractOk
      && CAMOFOX_CAPTURE_CONTRACT.neverBypassesAccessControls === true
      && CAMOFOX_CAPTURE_CONTRACT.fingerprintSpoofNotUsedToBypass === true
      && CAMOFOX_DISCLOSURE.includes('bypasses no third-party security')
      && (CAMOFOX_PROHIBITED_CAPABILITIES as readonly string[]).includes('third-party security bypass')
      && (CAMOFOX_PROHIBITED_CAPABILITIES as readonly string[]).includes('login-wall bypass'),
    'anti-bypass invariants present',
  );

  // CFX-09 the recorded evidence carries the source extract + capture metadata + audit state.
  const lastRecord = recorderCalls[recorderCalls.length - 1];
  const sample = String(lastRecord?.extractedTextSample ?? '');
  check(
    'CFX-09 evidence record has source extract + capture metadata + SOURCE_EXTRACTED',
    lastRecord?.extractionStatus === 'SOURCE_EXTRACTED'
      && Array.isArray(lastRecord?.state) && (lastRecord.state as string[]).includes('CAMOFOX_CAPTURED')
      && sample.includes('Public menu') && sample.includes('CAPTURED'),
    `extractionStatus=${lastRecord?.extractionStatus}`,
  );

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  CAMOFOX BROWSER CAPTURE: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

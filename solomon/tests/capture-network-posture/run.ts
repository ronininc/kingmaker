#!/usr/bin/env tsx
/**
 * CAPTURE NETWORK POSTURE — the page-capture egress obeys the network mode (debloat: source-capture retired)
 *
 * source-capture.ts carried the only proof that "under SAFE_LOCAL, nothing is fetched" — but it never ran in
 * production. The live capture path (captureEvidenceScreenshot, used by background-source-capture, the
 * conversation turn, internet-governance, titan media, mission-runtime) had an SSRF guard but NO network-mode
 * check: with the internet off, cached sources would still be opened in headless Chrome. The gate now sits at
 * the egress itself, so every caller is covered.
 *
 *   CNP-01  OFFLINE: nothing is opened — NOT_CAPTURED / 'network off', before any DNS
 *   CNP-02  SAFE_LOCAL: same
 *   CNP-03  STANDARD: the capture proceeds to the SSRF guard (an unresolvable host is 'blocked', not 'network')
 *   CNP-04  an elided snippet ("A … B") steers on its longest run — no ellipsis reaches the text fragment
 *   CNP-05  an ordinary passage steers exactly as before (first 8 words)
 *
 * GATE SENSITIVITY: delete the posture check in captureEvidenceScreenshot and CNP-01/02 flip to the guard's
 * 'blocked' (the host was resolved — i.e. the network was touched).
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/capture-network-posture/run.ts
 */
import assert from 'node:assert/strict';
import { captureEvidenceScreenshot } from '../../server/src/runtime/evidence-screenshot-capture.js';
import { textFragmentFor } from '../../server/src/runtime/background-source-capture.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void { assert.ok(cond, `FAIL ${label} ${detail}`); console.log(`PASS ${label}`); passed += 1; }

const POSTURE_KEYS = ['SOLOMON_OFFLINE', 'SOLOMON_MODE', 'SOLOMON_SAFE_LOCAL', 'SOLOMON_ALLOW_EXTERNAL_NETWORK', 'SOLOMON_EVIDENCE_SCREENSHOTS'] as const;
function withEnv(vars: Partial<Record<(typeof POSTURE_KEYS)[number], string>>): () => void {
  const saved = Object.fromEntries(POSTURE_KEYS.map((k) => [k, process.env[k]]));
  for (const k of POSTURE_KEYS) delete process.env[k];
  Object.assign(process.env, vars);
  return () => { for (const k of POSTURE_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } };
}

// A host that can never resolve: if the gate is missing, the SSRF guard tries DNS and reports 'blocked'.
const URL_UNDER_TEST = 'https://capture-posture-probe.invalid/article';

async function main(): Promise<void> {
  let restore = withEnv({ SOLOMON_OFFLINE: '1' });
  const offline = await captureEvidenceScreenshot(URL_UNDER_TEST, { tenantId: 't' });
  restore();
  check('CNP-01 OFFLINE opens nothing (network off)',
    offline.screenshotStatus === 'NOT_CAPTURED' && offline.screenshotFailureReason === 'network off', JSON.stringify(offline));

  restore = withEnv({ SOLOMON_SAFE_LOCAL: '1' });
  const safe = await captureEvidenceScreenshot(URL_UNDER_TEST, { tenantId: 't' });
  restore();
  check('CNP-02 SAFE_LOCAL opens nothing (network off)',
    safe.screenshotStatus === 'NOT_CAPTURED' && safe.screenshotFailureReason === 'network off', JSON.stringify(safe));

  restore = withEnv({ SOLOMON_MODE: 'standard', SOLOMON_ALLOW_EXTERNAL_NETWORK: '1' });
  const standard = await captureEvidenceScreenshot(URL_UNDER_TEST, { tenantId: 't', timeoutMs: 4000 });
  restore();
  check('CNP-03 STANDARD proceeds to the SSRF guard (not stopped by posture)',
    standard.screenshotStatus === 'FAILED' && standard.screenshotFailureReason === 'blocked', JSON.stringify(standard));

  const elided = textFragmentFor({ relevantPassage: 'Prices rose … Wholesale tomato cases averaged forty-one dollars this season across Arizona ... up' });
  const decoded = decodeURIComponent(String(elided));
  check('CNP-04 an elided snippet steers on its longest run, never an ellipsis',
    !!elided && decoded.startsWith('Wholesale tomato cases averaged') && !/…|\.\.\./.test(decoded), decoded);

  const plain = textFragmentFor({ relevantPassage: 'Wholesale tomato cases averaged forty-one dollars this season.' });
  check('CNP-05 an ordinary passage steers on its first 8 words',
    decodeURIComponent(String(plain)) === 'Wholesale tomato cases averaged forty%2Done dollars this season'.replace('%2D', '-'), String(plain));

  console.log(`\ncapture-network-posture: ${passed}/5 PASS`);
}

main().catch((err) => { console.error(err); process.exit(1); });

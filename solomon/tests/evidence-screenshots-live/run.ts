#!/usr/bin/env tsx
// EVIDENCE SCREENSHOTS — LIVE NETWORK variant (gated).
//
// tests/evidence-screenshots proves the whole capture path hermetically: the SSRF guard's two network edges
// (DNS + the pinned precheck) are deterministic stand-ins there, so its result never depends on whether a
// public site is reachable. THIS suite is the other half: the same capture with the REAL resolver and the
// REAL pinned precheck against a live public source. Its outcome depends on the host's network, so it is
// gated (opt in with SOLOMON_RUN_GATED_SUITES=1) and SKIPS honestly — never passes — when the source is
// unreachable. The browser is still a stand-in (it writes a known 800x600 PNG), so no real page is rendered.
//   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/evidence-screenshots-live/run.ts
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  captureEvidenceScreenshot,
  createEvidenceScreenshotCaptureBudget,
  guardEvidenceScreenshotUrl,
  isPrivateResolvedAddress,
} from '../../server/src/runtime/evidence-screenshot-capture.js';
import { getNetworkPolicyMode } from '../../server/src/runtime/network-policy.js';

const SOURCE = 'https://example.com/evidence';

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

function makePng(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(height * (1 + width * 3)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function skip(reason: string): never {
  console.log(`\nSKIP evidence-screenshots-live (not counted as a PASS): ${reason}`);
  process.exit(2);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  EVIDENCE SCREENSHOTS — LIVE NETWORK (gated)');
  console.log('============================================================\n');
  process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK = '1';
  const posture = getNetworkPolicyMode();
  if (posture !== 'STANDARD') skip(`this runtime's network posture is ${posture}, not STANDARD`);

  const guard = await guardEvidenceScreenshotUrl(SOURCE, Date.now() + 8_000);
  if (!guard.ok) skip(`${SOURCE} was not reachable through the real SSRF guard here (${guard.reason})`);

  let failed = 0;
  const check = (name: string, ok: boolean, detail: string): void => {
    if (!ok) failed += 1;
    console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
  };
  check('LIVE-01 the real guard resolved the source to a public address and pinned it',
    !isPrivateResolvedAddress(guard.pinnedAddress, guard.pinnedFamily), `pinned ${guard.pinnedAddress} (IPv${guard.pinnedFamily}), final ${guard.finalUrl}`);

  const dir = mkdtempSync(join(tmpdir(), 'solomon-evidence-live-'));
  mkdirSync(dir, { recursive: true });
  const png = join(dir, 'frame.png');
  writeFileSync(png, makePng(800, 600));
  const browser = join(dir, 'stub-browser.cjs');
  writeFileSync(browser, `#!/usr/bin/env node
const flag = process.argv.find((arg) => arg.startsWith('--screenshot='));
if (flag) require('node:fs').copyFileSync(${JSON.stringify(png)}, flag.slice('--screenshot='.length));
console.log('<html><head><title>Example</title></head><body><article>Live source.</article></body></html>');
`, 'utf8');
  chmodSync(browser, 0o755);
  const captured = await captureEvidenceScreenshot(SOURCE, {
    tenantId: 'screenshot-live-proof',
    proofId: 'proof-live-network',
    width: 1366,
    height: 1800,
    browserPath: browser,
    budget: createEvidenceScreenshotCaptureBudget({ globalTimeoutMs: 30_000 }),
  });
  if (captured.screenshotStatus === 'FAILED' && captured.screenshotFailureReason === 'blocked') {
    // The source was reachable a moment ago; a refusal now is the network changing under us, not a pass.
    skip(`the source stopped being reachable between the guard check and the capture (${captured.screenshotFailureReason})`);
  }
  check('LIVE-02 a capture through the live guard is CAPTURED with dimensions read from the file',
    captured.screenshotStatus === 'CAPTURED' && captured.screenshotWidth === 800 && captured.screenshotHeight === 600,
    `status=${captured.screenshotStatus} reason=${captured.screenshotFailureReason ?? '-'} reported=${captured.screenshotWidth}x${captured.screenshotHeight}`);

  console.log(`\n  EVIDENCE SCREENSHOTS LIVE: ${2 - failed}/2 PASSED | ${failed} FAILED`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });

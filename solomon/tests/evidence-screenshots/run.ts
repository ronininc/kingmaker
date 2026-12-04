#!/usr/bin/env tsx
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import {
  attachEvidenceScreenshotMetadata,
  captureEvidenceScreenshot,
  classifyEvidenceScreenshotProcessFailure,
  classifyEvidenceScreenshotUrlSafety,
  capturedPageFailure,
  createEvidenceScreenshotCaptureBudget,
  __setEvidenceScreenshotNetworkForTests,
} from '../../server/src/runtime/evidence-screenshot-capture.js';
import { getNetworkPolicyMode } from '../../server/src/runtime/network-policy.js';

// Repo files are resolved from THIS file, not the spawn cwd: run-all spawns suites from server/.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

// A genuinely valid PNG of an exact size, so the assertions below measure a real
// IHDR rather than a hand-written byte pattern that only resembles one.
function makePng(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const scanlines = Buffer.alloc(height * (1 + width * 3)); // filter byte 0 + black pixels
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A stand-in browser that writes a chosen file to whatever --screenshot= path it
 * is handed and ignores --window-size entirely.
 *
 * Real browsers clamp, scale, or ignore a requested window size, which is
 * exactly why reported dimensions may not equal requested ones. Stubbing the
 * browser makes that divergence deterministic and keeps the proof offline.
 */
function writeStubBrowser(dir: string, pngPath: string, html = '<html><head><title>Fixture article</title></head><body><article>A source article.</article></body></html>'): string {
  const stubPath = join(dir, 'stub-browser.cjs');
  writeFileSync(stubPath, `#!/usr/bin/env node
const { copyFileSync } = require('node:fs');
const flag = process.argv.find((arg) => arg.startsWith('--screenshot='));
if (flag) copyFileSync(${JSON.stringify(pngPath)}, flag.slice('--screenshot='.length));
console.log(${JSON.stringify(html)});
`, 'utf8');
  chmodSync(stubPath, 0o755);
  return stubPath;
}

/** A stand-in browser that only records that it was launched — for the paths that must never launch one. */
function writeMarkerBrowser(dir: string, markerPath: string): string {
  const stubPath = join(dir, 'marker-browser.cjs');
  writeFileSync(stubPath, `#!/usr/bin/env node
require('node:fs').appendFileSync(${JSON.stringify(markerPath)}, process.argv.slice(2).join(' ') + '\\n');
`, 'utf8');
  chmodSync(stubPath, 0o755);
  return stubPath;
}

// Deterministic stand-ins for the SSRF guard's two network edges. example.com resolves to a public
// address; rebind.example.com resolves into RFC1918 (a DNS-rebinding attempt); anything else does not
// resolve. The precheck answers 200 except for one path that 302s to loopback.
const EXAMPLE_PUBLIC_ADDRESS = '93.184.215.14';
const precheckCalls: string[] = [];
const hermeticNetwork = {
  lookup: async (hostname: string) => {
    if (hostname === 'example.com') return [{ address: EXAMPLE_PUBLIC_ADDRESS, family: 4 }];
    if (hostname === 'rebind.example.com') return [{ address: '10.0.0.5', family: 4 }];
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
  },
  precheck: async (url: string, pinnedAddress: string) => {
    precheckCalls.push(`${url}@${pinnedAddress}`);
    if (url.includes('/redirect-to-loopback')) return { status: 302, location: 'http://127.0.0.1:3001/private' };
    return { status: 200, location: null };
  },
};

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  let skipReason: string | null = null;
  check('challenge page rejected', capturedPageFailure('<html><head><title>Just a moment...</title></head><body>Performing security verification. This website uses a security service to protect against malicious bots.</body></html>') === 'blocked', 'a screenshot of a challenge is not article evidence');
  check('missing page inspection rejected', capturedPageFailure('') === 'page unverified', 'pixels alone cannot establish a loaded source');
  check('ordinary security reporting retained', capturedPageFailure('<html><head><title>Research report</title></head><body><article>Researchers study security verification and malicious bots.</article></body></html>') === null, 'mentioning bot security in an article is not a challenge');
  console.log('\n============================================================');
  console.log('  SOLOMON EVIDENCE SCREENSHOT PROOF');
  console.log('============================================================\n');

  const publicSafety = classifyEvidenceScreenshotUrlSafety('https://example.com/evidence');
  check(
    'ESC-01 public HTTP(S) source URL is eligible for capture',
    publicSafety.safe === true,
    `safe=${publicSafety.safe}`,
  );

  const unsafeCases = [
    ['file private', 'file:///C:/Users/operator/secret.txt', 'non-http'],
    ['localhost private', 'http://localhost:3001/private', 'blocked'],
    ['loopback private', 'http://127.0.0.1/source', 'blocked'],
    ['rfc1918 private', 'http://192.168.0.10/source', 'blocked'],
    ['local hostname', 'https://printer.local/status', 'blocked'],
  ] as const;
  for (const [label, url, reason] of unsafeCases) {
    const safety = classifyEvidenceScreenshotUrlSafety(url);
    check(
      `ESC-02 safe URL filter rejects ${label}`,
      safety.safe === false && safety.reason === reason,
      `reason=${safety.reason}`,
    );
  }

  const previousScreenshots = process.env.SOLOMON_EVIDENCE_SCREENSHOTS;
  process.env.SOLOMON_EVIDENCE_SCREENSHOTS = '0';
  const disabled = await captureEvidenceScreenshot('https://example.com/evidence', {
    tenantId: 'screenshot-proof',
    proofId: 'proof-disabled',
    budget: createEvidenceScreenshotCaptureBudget(),
  });
  process.env.SOLOMON_EVIDENCE_SCREENSHOTS = previousScreenshots;
  check(
    'ESC-03 capture disabled reports NOT_CAPTURED with reason',
    disabled.screenshotStatus === 'NOT_CAPTURED' && disabled.screenshotFailureReason === 'capture disabled',
    `status=${disabled.screenshotStatus} reason=${disabled.screenshotFailureReason}`,
  );

  // A screenshot is real egress, so the capture obeys the network posture before any I/O: only
  // STANDARD may open a page. Offline, it refuses with 'network off' and produces no image.
  const previousOffline = process.env.SOLOMON_OFFLINE;
  process.env.SOLOMON_OFFLINE = '1';
  const offline = await captureEvidenceScreenshot('https://example.com/evidence', {
    tenantId: 'screenshot-proof',
    proofId: 'proof-offline',
    budget: createEvidenceScreenshotCaptureBudget(),
  });
  if (previousOffline === undefined) delete process.env.SOLOMON_OFFLINE; else process.env.SOLOMON_OFFLINE = previousOffline;
  check(
    'ESC-03B an offline posture refuses the capture before any I/O',
    offline.screenshotStatus === 'NOT_CAPTURED' && offline.screenshotFailureReason === 'network off' && !offline.previewUrl && !offline.screenshotPath,
    `status=${offline.screenshotStatus} reason=${offline.screenshotFailureReason}`,
  );

  // Every capture below needs STANDARD posture (an explicit external-network intent). The runtime's SSRF
  // guard resolves and prechecks the URL before any browser runs; its two NETWORK EDGES (DNS + the pinned
  // precheck) are the deterministic stand-ins above, so these checks run identically on every host, online
  // or not — the posture gate, budget, private-address classifier, redirect walk, egress proxy and browser
  // handling all stay real. The same capture against the LIVE network is EVIDENCE-SCREENSHOTS-LIVE (gated).
  process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK = '1';
  const posture = getNetworkPolicyMode();
  if (posture !== 'STANDARD') {
    skipReason = `this runtime's network posture is ${posture}, not STANDARD, so the capture path refuses before any I/O — ESC-04, ESC-08, the challenge check, ESC-09 and ESC-10 did not run`;
  }
  __setEvidenceScreenshotNetworkForTests(hermeticNetwork);

  if (!skipReason) {
  const unsupported = await captureEvidenceScreenshot('https://example.com/evidence', {
    tenantId: 'screenshot-proof',
    proofId: 'proof-unsupported',
    browserPath: null,
    budget: createEvidenceScreenshotCaptureBudget(),
  });
  check(
    'ESC-04 missing browser reports UNSUPPORTED without fake image',
    unsupported.screenshotStatus === 'UNSUPPORTED'
      && unsupported.screenshotFailureReason === 'unsupported'
      && !unsupported.previewUrl
      && !unsupported.screenshotPath,
    `status=${unsupported.screenshotStatus} reason=${unsupported.screenshotFailureReason}`,
  );
  }

  check(
    'ESC-05 timeout handling maps to screenshot failure reason',
    classifyEvidenceScreenshotProcessFailure(true, null, '') === 'timeout'
      && classifyEvidenceScreenshotProcessFailure(false, 1, 'ERR_NAME_NOT_RESOLVED') === 'navigation failed',
    'timeout and navigation failure classified deterministically',
  );

  const sample = attachEvidenceScreenshotMetadata('Real source extract text', {
    screenshotStatus: 'CAPTURED',
    screenshotPath: 'C:/safe/data/evidence-screenshots/source-proof.png',
    screenshotUrl: '/evidence-screenshots/source-proof.png',
    previewUrl: '/evidence-screenshots/source-proof.png',
    screenshotCapturedAt: '2026-07-01T00:00:00.000Z',
    screenshotCaptureEngine: 'msedge.exe',
    screenshotWidth: 1366,
    screenshotHeight: 1800,
    screenshotFileSizeBytes: 1024,
  });
  const parsed = JSON.parse(sample) as Record<string, unknown>;
  check(
    'ESC-06 captured metadata attaches file path and app-readable preview URL',
    parsed.contentSummary === 'Real source extract text'
      && parsed.screenshotStatus === 'CAPTURED'
      && parsed.screenshotPath === 'C:/safe/data/evidence-screenshots/source-proof.png'
      && parsed.previewUrl === '/evidence-screenshots/source-proof.png',
    `status=${parsed.screenshotStatus} preview=${parsed.previewUrl}`,
  );

  const chatConsole = readFileSync(join(REPO_ROOT, 'app', 'src', 'components', 'ChatConsole.tsx'), 'utf8');
  check(
    'ESC-07 UI renders image only for CAPTURED evidence and honest placeholders otherwise',
    chatConsole.includes("entry.screenshotStatus === 'CAPTURED'")
      && chatConsole.includes('data-real-screenshot-preview="true"')
      && chatConsole.includes('Screenshot failed:')
      && chatConsole.includes('Screenshot unsupported for this source.')
      && chatConsole.includes('No screenshot captured — text evidence only.')
      && !/fake source screenshot|fabricated preview|decorative browser/i.test(chatConsole),
    'captured image branch and non-captured honesty text present',
  );

  if (!skipReason) {
  const stubDir = join(process.cwd(), '.test-runtime', 'evidence-screenshot-stub');
  mkdirSync(stubDir, { recursive: true });

  // The stub writes an 800x600 frame while the capture asks for 1366x1800. Any
  // metadata echoing the request instead of measuring the file fails here.
  const realPngPath = join(stubDir, 'stub-capture.png');
  writeFileSync(realPngPath, makePng(800, 600));
  const measured = await captureEvidenceScreenshot('https://example.com/evidence', {
    tenantId: 'screenshot-proof',
    proofId: 'proof-dimensions-from-file',
    width: 1366,
    height: 1800,
    browserPath: writeStubBrowser(stubDir, realPngPath),
    budget: createEvidenceScreenshotCaptureBudget(),
  });
  check(
    'ESC-08 reported dimensions are read from the captured PNG, not the requested size',
    measured.screenshotStatus === 'CAPTURED'
      && measured.screenshotWidth === 800
      && measured.screenshotHeight === 600,
    `status=${measured.screenshotStatus} reported=${measured.screenshotWidth}x${measured.screenshotHeight} requested=1366x1800`,
  );

  const challenged = await captureEvidenceScreenshot('https://example.com/evidence', {
    tenantId: 'screenshot-proof', proofId: 'proof-challenge-rejected',
    browserPath: writeStubBrowser(stubDir, realPngPath, '<html><head><title>Just a moment...</title></head><body>Performing security verification. Protect against malicious bots.</body></html>'),
    budget: createEvidenceScreenshotCaptureBudget(),
  });
  check('valid screenshot of challenge is not published', challenged.screenshotStatus === 'FAILED' && challenged.screenshotFailureReason === 'blocked' && !challenged.previewUrl && !challenged.screenshotPath, `status=${challenged.screenshotStatus} reason=${challenged.screenshotFailureReason}`);

  // A truncated PNG is rejected by the existing complete-file guard, without invented dimensions.
  const truncatedPngPath = join(stubDir, 'stub-truncated.png');
  writeFileSync(truncatedPngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]));
  const unmeasurable = await captureEvidenceScreenshot('https://example.com/evidence', {
    tenantId: 'screenshot-proof',
    proofId: 'proof-dimensions-unreadable',
    width: 1366,
    height: 1800,
    browserPath: writeStubBrowser(stubDir, truncatedPngPath),
    budget: createEvidenceScreenshotCaptureBudget(),
  });
  check(
    'ESC-09 truncated PNG is rejected without a preview or invented dimensions',
    unmeasurable.screenshotStatus === 'FAILED'
      && !unmeasurable.previewUrl
      && unmeasurable.screenshotWidth == null
      && unmeasurable.screenshotHeight == null,
    `status=${unmeasurable.screenshotStatus} reported=${unmeasurable.screenshotWidth}x${unmeasurable.screenshotHeight} requested=1366x1800`,
  );
  }

  if (!skipReason) {
  // ESC-10: the stand-ins replace only the network EDGES. The guard still pins the precheck to the address
  // it validated, still refuses a host that resolves into private space, and still refuses a redirect into
  // loopback — and in both refusals no browser is ever launched.
  check(
    'ESC-10a the precheck connects to the address the guard validated (resolve-then-pin)',
    precheckCalls.includes(`https://example.com/evidence@${EXAMPLE_PUBLIC_ADDRESS}`),
    `precheck calls: ${precheckCalls.slice(0, 3).join(', ')}`,
  );
  const markerDir = join(process.cwd(), '.test-runtime', 'evidence-screenshot-stub');
  mkdirSync(markerDir, { recursive: true });
  const marker = join(markerDir, 'marker-browser-launched.log');
  rmSync(marker, { force: true });
  const markerBrowser = writeMarkerBrowser(markerDir, marker);
  const rebound = await captureEvidenceScreenshot('https://rebind.example.com/evidence', {
    tenantId: 'screenshot-proof', proofId: 'proof-rebind-refused', browserPath: markerBrowser, budget: createEvidenceScreenshotCaptureBudget(),
  });
  const redirected = await captureEvidenceScreenshot('https://example.com/redirect-to-loopback', {
    tenantId: 'screenshot-proof', proofId: 'proof-redirect-refused', browserPath: markerBrowser, budget: createEvidenceScreenshotCaptureBudget(),
  });
  check(
    'ESC-10b a host resolving into RFC1918 and a redirect into loopback are both refused, and no browser launches',
    rebound.screenshotStatus === 'FAILED' && rebound.screenshotFailureReason === 'blocked' && !rebound.previewUrl
      && redirected.screenshotStatus === 'FAILED' && redirected.screenshotFailureReason === 'blocked' && !redirected.previewUrl
      && !existsSync(marker),
    `rebind=${rebound.screenshotStatus}/${rebound.screenshotFailureReason} redirect=${redirected.screenshotStatus}/${redirected.screenshotFailureReason} browserLaunched=${existsSync(marker)}`,
  );
  }
  __setEvidenceScreenshotNetworkForTests(null);

  const artifactDir = join(process.cwd(), '.test-runtime', 'proofs');
  mkdirSync(artifactDir, { recursive: true });
  const reportPath = join(artifactDir, 'evidence-screenshot-proof.json');
  const failed = results.filter((result) => !result.pass).length;
  writeFileSync(reportPath, JSON.stringify({
    status: failed > 0 ? 'EVIDENCE_SCREENSHOT_PROOF_FAIL' : skipReason ? 'EVIDENCE_SCREENSHOT_PROOF_SKIPPED' : 'EVIDENCE_SCREENSHOT_PROOF_PASS',
    ...(skipReason ? { skipReason } : {}),
    checks: results,
    fakeScreenshotClaimsForbidden: true,
    completedAt: new Date().toISOString(),
  }, null, 2));

  console.log('\n============================================================');
  console.log(`  EVIDENCE SCREENSHOTS: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log(`  report: ${reportPath}`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
  if (skipReason) {
    console.log(`  SKIP (not counted as a PASS): ${skipReason}`);
    process.exit(2);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

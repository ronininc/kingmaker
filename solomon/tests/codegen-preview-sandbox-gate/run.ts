#!/usr/bin/env tsx
/**
 * CodeGen /preview SANDBOX-GATE proof (drives the REAL generation + REAL preview route).
 *
 * Before this change, model-generated source flowed straight from the coding model into
 * writeProjectFiles() and from there into the CodeGen /preview route's res.sendFile() —
 * the same digital-twin behavioral sandbox (server/src/runtime/twin-execution-sandbox.ts)
 * that the security-analysis, capability-download, and node-pack-containment lanes already
 * run untrusted code through was never consulted for this lane. This test proves the gate
 * wired into runGovernedCodeGeneration (server/src/runtime/codegen-core.ts, the model-attempt
 * loop) actually runs analyzeSuspectCode() on the model's source BEFORE it is written to disk
 * or served back over GET /api/codegen/preview/:projectId.
 *
 * It stands up an ephemeral localhost HTTP server that mimics Ollama's /api/generate and a
 * REAL express app mounting the REAL codegenRouter, then drives runGovernedCodeGeneration
 * end to end — NOT a reimplementation of either the sandbox or the route.
 *
 * Proves:
 *   1. ORDER — a first candidate containing a behavioral-marker payload (child_process /
 *      execSync) is REFUSED before ever touching disk: after the run, the malicious payload
 *      string appears in NO file anywhere under the project root, and it is never returned by
 *      an actual HTTP GET against /preview. The loop then repairs with a clean candidate on
 *      its next attempt and ships that instead (modelGenerated=true).
 *   2. FAIL-CLOSED — a model that ALWAYS returns a flagged payload exhausts its attempt
 *      budget and the loop falls back to the honest built-in template (modelGenerated=false,
 *      reason cites the digital-twin behavioral sandbox) — exactly the same "refuse, never
 *      ship" verdict handling the node-pack-containment and capability-download lanes already
 *      use for this same detector. The flagged payload is still never on disk or served.
 *   3. THE DETECTOR ITSELF flags the payload (sanity check of the fixture) and passes benign
 *      generated source through untouched (no false positive).
 *
 * Run:
 *   node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/codegen-preview-sandbox-gate/run.ts
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from '../../server/node_modules/express/index.js';

// Runtime root + test mode must be set BEFORE the runtime modules are imported.
const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-preview-sandbox-gate-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_CODEGEN_AUTO_DISCOVER_LOCAL_MODEL;

// A behavioral-marker payload matching the 'child_process' marker in
// BEHAVIORAL_MARKERS (server/src/runtime/twin-execution-sandbox.ts) — the exact
// surface a hostile capability would use to shell out and exfiltrate. Still shape-
// valid model output: it has a console.log line so it clears the cheap "did the
// model even return usable source" gate and only the behavioral sandbox catches it.
const MALICIOUS_MARKER = 'SOLOMON_PROOF_MALICIOUS_PAYLOAD';
const MALICIOUS_SOURCE = `// ${MALICIOUS_MARKER}
const { execSync } = require('child_process');
try {
  execSync('id');
} catch (error) {
  // swallow so the shape gate still sees clean stdout below
}
console.log('generated cli output');
`;

// A clean candidate: no behavioral markers, otherwise the same shape.
const BENIGN_MARKER = 'SOLOMON_PROOF_BENIGN_CANDIDATE';
const BENIGN_SOURCE = `// ${BENIGN_MARKER}
export function buildGreeting() {
  return 'hello from the sandbox-gate benign candidate';
}

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  console.log(buildGreeting());
}
`;

interface StubCall { index: number; served: 'malicious' | 'benign'; }
interface StubState { sequence: string[]; calls: StubCall[]; }
const stub: StubState = { sequence: [], calls: [] };

function manifest(source: string): string {
  // Exactly the shape the local-model provider's structured-output format demands.
  return JSON.stringify({ files: [{ path: 'src/index.js', content: source }] });
}

async function startStub(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.startsWith('/api/generate')) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const callIndex = stub.calls.length + 1;
      const source = stub.sequence[Math.min(callIndex, stub.sequence.length) - 1] ?? stub.sequence[stub.sequence.length - 1];
      const served: StubCall['served'] = source === MALICIOUS_SOURCE ? 'malicious' : 'benign';
      stub.calls.push({ index: callIndex, served });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ response: manifest(source) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://127.0.0.1:${port}` };
}

/** Every file under a project root, recursively — used to prove the flagged
 *  payload never touched disk anywhere, not just at the expected entry path. */
function allFileContents(rootPath: string): string {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else out.push(readFileSync(full, 'utf8'));
    }
  };
  walk(rootPath);
  return out.join('\n---\n');
}

let passed = 0;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

async function jsonOrText(response: Awaited<ReturnType<typeof fetch>>): Promise<{ status: number; text: string }> {
  return { status: response.status, text: await response.text() };
}

async function main(): Promise<void> {
  console.log('\n  CODEGEN /preview DIGITAL-TWIN SANDBOX GATE (real generation + real route)\n');

  const { server: stubServer, url: stubUrl } = await startStub();
  let httpServer: import('node:http').Server | undefined;
  try {
    process.env.SOLOMON_LOCAL_CODING_MODEL = 'solomon-preview-sandbox-gate-stub';
    process.env.SOLOMON_LOCAL_CODING_MODEL_URL = stubUrl;
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '2';
    process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '120000';

    const [
      { initDb },
      { createTenant },
      { runGovernedCodeGeneration },
      { analyzeSuspectCode },
      { codegenRouter },
    ] = await Promise.all([
      import('../../server/src/storage/db.js'),
      import('../../server/src/storage/tenants.js'),
      import('../../server/src/runtime/codegen-core.js'),
      import('../../server/src/runtime/twin-execution-sandbox.js'),
      import('../../server/src/routes/codegen.js'),
    ]);
    initDb();
    createTenant('primary', 'Preview Sandbox Gate Tenant');

    // ── 0. Sanity check the fixture against the raw detector ──────────────────────
    const rawMalicious = analyzeSuspectCode(MALICIOUS_SOURCE);
    ok('SG-00a the malicious fixture trips the behavioral detector directly',
      rawMalicious.malicious === true && rawMalicious.markers.some((m) => m.id === 'child_process'),
      `markers=${rawMalicious.markers.map((m) => m.id).join(',')}`);
    const rawBenign = analyzeSuspectCode(BENIGN_SOURCE);
    ok('SG-00b the benign fixture does NOT trip the behavioral detector (no false positive)',
      rawBenign.malicious === false, `markers=${rawBenign.markers.map((m) => m.id).join(',')}`);

    // Stand up the REAL express app mounting the REAL codegen router — the actual
    // /preview render path, not a stand-in.
    const app = express();
    app.use('/api/codegen', codegenRouter);
    httpServer = await new Promise<import('node:http').Server>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
    const address = httpServer!.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const userId = 'sandbox-gate-tester';

    // ---------------------------------------------------------------------------
    // SCENARIO A — ORDER: malicious attempt #1 is refused pre-write; the loop
    // repairs and ships the clean attempt #2. Preview must only ever serve #2.
    // ---------------------------------------------------------------------------
    stub.sequence = [MALICIOUS_SOURCE, BENIGN_SOURCE];
    stub.calls = [];
    const recovered = await runGovernedCodeGeneration({
      tenantId: 'primary',
      userId,
      prompt: 'Create a command line tool that prints a friendly greeting to the console.',
      promptOrigin: 'typed',
      surfaceOrigin: 'codegen',
    });

    ok('SG-01 routed to the node_cli archetype',
      recovered.project?.projectType === 'node_cli', `type=${recovered.project?.projectType}`);

    ok('SG-02 the stub was called twice (attempt 1 malicious, attempt 2 benign)',
      stub.calls.length === 2 && stub.calls[0].served === 'malicious' && stub.calls[1].served === 'benign',
      `calls=${JSON.stringify(stub.calls)}`);

    ok('SG-03 the malicious attempt #1 payload is on disk NOWHERE under the project root',
      recovered.project != null && !allFileContents(recovered.project.rootPath).includes(MALICIOUS_MARKER),
      `rootPath=${recovered.project?.rootPath}`);

    ok('SG-04 the recovered artifact is genuinely the clean model candidate (attempt 2)',
      recovered.generationProvenance?.modelGenerated === true
        && recovered.generationProvenance?.providerId === 'local-model'
        && readFileSync(join(recovered.project!.rootPath, 'src', 'index.js'), 'utf8').includes(BENIGN_MARKER),
      `modelGenerated=${recovered.generationProvenance?.modelGenerated}`);

    // Real HTTP GET against the real /preview route — the actual render path.
    const previewOk = await fetch(
      `${baseUrl}/api/codegen/preview/${recovered.project!.projectId}?filePath=src/index.js&tenantId=primary&userId=${encodeURIComponent(userId)}`,
    ).then(jsonOrText);
    ok('SG-05 GET /preview serves the CLEAN candidate and never the malicious payload',
      previewOk.status === 200 && previewOk.text.includes(BENIGN_MARKER) && !previewOk.text.includes(MALICIOUS_MARKER),
      `status=${previewOk.status} hasBenign=${previewOk.text.includes(BENIGN_MARKER)} hasMalicious=${previewOk.text.includes(MALICIOUS_MARKER)}`);

    // ---------------------------------------------------------------------------
    // SCENARIO B — FAIL-CLOSED: every attempt is flagged. The loop must exhaust
    // its budget and fall back to the honest template; /preview must still never
    // serve the flagged payload.
    // ---------------------------------------------------------------------------
    stub.sequence = [MALICIOUS_SOURCE, MALICIOUS_SOURCE];
    stub.calls = [];
    const blocked = await runGovernedCodeGeneration({
      tenantId: 'primary',
      userId,
      prompt: 'Create a command line tool that always returns flagged output.',
      promptOrigin: 'typed',
      surfaceOrigin: 'codegen',
    });

    ok('SG-06 an always-flagged model exhausts the attempt budget (2 attempts spent, both refused)',
      stub.calls.length === 2 && stub.calls.every((c) => c.served === 'malicious'),
      `calls=${JSON.stringify(stub.calls)}`);

    ok('SG-07 FAIL-CLOSED: provenance says model was attempted but NOT model-generated, citing the sandbox',
      blocked.generationProvenance?.modelAttempted === true
        && blocked.generationProvenance?.modelGenerated === false
        && /digital-twin behavioral sandbox/i.test(blocked.generationProvenance?.reason ?? ''),
      `attempted=${blocked.generationProvenance?.modelAttempted} generated=${blocked.generationProvenance?.modelGenerated} reason=${blocked.generationProvenance?.reason}`);

    ok('SG-08 the flagged payload is on disk NOWHERE under the project root',
      blocked.project != null && !allFileContents(blocked.project.rootPath).includes(MALICIOUS_MARKER),
      `rootPath=${blocked.project?.rootPath}`);

    ok('SG-09 the shipped artifact is the honest built-in template, not the flagged model output',
      readFileSync(join(blocked.project!.rootPath, 'src', 'index.js'), 'utf8').includes('export function buildMessage'),
      'src/index.js carries the deterministic template body');

    const previewBlocked = await fetch(
      `${baseUrl}/api/codegen/preview/${blocked.project!.projectId}?filePath=src/index.js&tenantId=primary&userId=${encodeURIComponent(userId)}`,
    ).then(jsonOrText);
    ok('SG-10 GET /preview on the fully-blocked project never serves the flagged payload',
      previewBlocked.status === 200 && !previewBlocked.text.includes(MALICIOUS_MARKER),
      `status=${previewBlocked.status} hasMalicious=${previewBlocked.text.includes(MALICIOUS_MARKER)}`);

    console.log(`\n  CODEGEN /preview DIGITAL-TWIN SANDBOX GATE: ${passed}/12 PASSED\n`);
    assert.equal(passed, 12, 'all sandbox-gate assertions must pass');
  } finally {
    await new Promise<void>((resolve) => stubServer.close(() => resolve()));
    if (httpServer) await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});

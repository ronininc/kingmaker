#!/usr/bin/env tsx
import express from '../../server/node_modules/express/index.js';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-fabrication-edition-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.SOLOMON_RUNTIME_EDITION = 'FABRICATION_ONLY';
process.env.SOLOMON_RUNTIME_SURFACE = 'operator';
process.env.SOLOMON_MODE = 'local';
process.env.NODE_ENV = 'test';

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

/** Honestly reports a check that could not run because a host capability (not the code under
 * test) is missing. Never counted as pass or fail — matches the run-all SKIP convention: a
 * skipped check is disclosed, not silently passed. */
function skip(test: string, reason: string): void {
  console.log(`  SKIP ${test}: ${reason}`);
}

/** True when /api/upload quarantined the file because it could not prove kernel-level sandbox
 * isolation for the canonicalizer (bubblewrap absent on Linux / no sandbox-exec on macOS) — a
 * host capability gap that uploads.ts itself already classifies as `infrastructureBlocked`,
 * not a defect in the fabrication flow this suite exercises. */
function isUploadInfrastructureUnavailable(upload: { status: number; body: any }): boolean {
  return upload.status === 503 && upload.body?.error === 'UPLOAD_ANALYSIS_UNAVAILABLE';
}

async function jsonRequest(baseUrl: string, path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`, init);
  const body = await response.json();
  return { status: response.status, body };
}

async function uploadFile(baseUrl: string, token: string, params: {
  tenantId: string;
  userId: string;
  filename: string;
  mimeType: string;
  content: string;
}): Promise<{ status: number; body: any }> {
  const form = new FormData();
  form.set('tenantId', params.tenantId);
  form.set('userId', params.userId);
  form.set('file', new Blob([params.content], { type: params.mimeType }), params.filename);
  const response = await fetch(`${baseUrl}/api/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const body = await response.json();
  return { status: response.status, body };
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON FABRICATION EDITION VALIDATION');
  console.log('============================================================\n');

  const [
    { initDb },
    { createTenant },
    { authRouter },
    { healthRouter },
    { configRouter },
    { evaluateRouter },
    { uploadsRouter },
    { merchantRouter },
    { nodesRouter },
    { fabricationRouter },
    { optionalAuthSessionMiddleware, authSessionMiddleware, requireRoles },
  ] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/routes/auth.js'),
    import('../../server/src/routes/health.js'),
    import('../../server/src/routes/config.js'),
    import('../../server/src/routes/evaluate.js'),
    import('../../server/src/routes/uploads.js'),
    import('../../server/src/routes/merchant.js'),
    import('../../server/src/routes/nodes.js'),
    import('../../server/src/routes/fabrication.js'),
    import('../../server/src/runtime/account-auth.js'),
  ]);

  initDb();
  createTenant('primary', 'Primary Fabrication Edition Tenant');

  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/health', healthRouter);
  app.use('/api/evaluate', optionalAuthSessionMiddleware, evaluateRouter);
  app.use('/api/upload', optionalAuthSessionMiddleware, uploadsRouter);
  app.use('/api/merchant', optionalAuthSessionMiddleware, merchantRouter);
  app.use('/api/config', authSessionMiddleware, requireRoles(['ROOT']), configRouter);
  app.use('/api/nodes', authSessionMiddleware, requireRoles(['ROOT']), nodesRouter);
  app.use('/api/fabrication', authSessionMiddleware, requireRoles(['ROOT']), fabricationRouter);

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const instance = app.listen(0, () => resolve(instance));
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const bootstrap = await jsonRequest(baseUrl, '/api/auth/bootstrap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'fabroot',
        email: 'fabroot@example.com',
        password: 'FabRoot!2026',
      }),
    });
    const rootToken = bootstrap.body?.data?.sessionToken as string;

    const health = await jsonRequest(baseUrl, '/api/health');
    check(
      'FED-01 health reports a standalone fabrication edition runtime',
      health.status === 200
        && health.body?.data?.runtimeEdition === 'FABRICATION_ONLY'
        && health.body?.data?.runtimeSurface === 'operator',
      `edition=${health.body?.data?.runtimeEdition ?? 'missing'} surface=${health.body?.data?.runtimeSurface ?? 'missing'}`,
    );

    const config = await jsonRequest(baseUrl, '/api/config', {
      headers: { Authorization: `Bearer ${rootToken}` },
    });
    const coreSubsystems = config.body?.data?.coreSubsystems ?? [];
    check(
      'FED-02 config exposes the fabrication-edition governed core subsystems truthfully',
      config.status === 200
        && config.body?.data?.runtimeEdition === 'FABRICATION_ONLY'
        && Array.isArray(coreSubsystems)
        && coreSubsystems.length === 2
        && coreSubsystems.some((subsystem: any) => subsystem?.subsystemId === 'fabrication')
        && coreSubsystems.some((subsystem: any) => subsystem?.subsystemId === 'code_generation'),
      `subsystems=${JSON.stringify(coreSubsystems)}`,
    );

    const merchantBlocked = await jsonRequest(baseUrl, '/api/merchant/bootstrap', {
      headers: { Authorization: `Bearer ${rootToken}` },
    });
    check(
      'FED-03 merchant CRM routes fail closed in fabrication edition',
      merchantBlocked.status === 404 && merchantBlocked.body?.error === 'FABRICATION_EDITION_CRM_UNAVAILABLE',
      `status=${merchantBlocked.status} error=${merchantBlocked.body?.error ?? 'none'}`,
    );

    const nodesBlocked = await jsonRequest(baseUrl, '/api/nodes', {
      headers: { Authorization: `Bearer ${rootToken}` },
    });
    check(
      'FED-04 business node-pack routes fail closed in fabrication edition',
      nodesBlocked.status === 404 && nodesBlocked.body?.error === 'FABRICATION_EDITION_NODE_PACKS_UNAVAILABLE',
      `status=${nodesBlocked.status} error=${nodesBlocked.body?.error ?? 'none'}`,
    );

    const start = await jsonRequest(baseUrl, '/api/fabrication/start', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rootToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tenantId: 'primary',
        userId: 'fab-edition-test',
        concept: 'Machine a governed aluminum bracket with tolerance-controlled mounting holes.',
      }),
    });
    const sessionId = start.body?.data?.session?.id as string;
    check(
      'FED-05 fabrication edition starts a governed fabrication session without CRM dependencies',
      start.status === 200 && start.body?.data?.session?.sessionState === 'FILES_AWAITED' && typeof start.body?.data?.auditHash === 'string',
      `status=${start.status} state=${start.body?.data?.session?.sessionState ?? 'missing'}`,
    );

    const geometryUpload = await uploadFile(baseUrl, rootToken, {
      tenantId: 'primary',
      userId: 'fab-edition-test',
      filename: 'edition-smoke.step',
      mimeType: 'model/step',
      content: [
        'ISO-10303-21;',
        'HEADER;',
        "FILE_DESCRIPTION(('Fabrication edition geometry'),'2;1');",
        "FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));",
        'ENDSEC;',
        'DATA;',
        'ENDSEC;',
        'END-ISO-10303-21;',
      ].join('\n'),
    });
    const materialUpload = await uploadFile(baseUrl, rootToken, {
      tenantId: 'primary',
      userId: 'fab-edition-test',
      filename: 'edition-material-spec.txt',
      mimeType: 'text/plain',
      content: 'Material: 6061 aluminum\nFinish: anodized\nTolerance: +/-0.1mm\nQuantity: 4\n',
    });

    const linked = await jsonRequest(baseUrl, `/api/fabrication/session/${sessionId}/link-files`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rootToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tenantId: 'primary',
        fileIds: [
          geometryUpload.body?.data?.id,
          materialUpload.body?.data?.id,
        ],
      }),
    });
    const searchDecision = await jsonRequest(baseUrl, `/api/fabrication/session/${sessionId}/search-decision`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rootToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tenantId: 'primary',
        approved: false,
      }),
    });
    const executed = await jsonRequest(baseUrl, `/api/fabrication/session/${sessionId}/execute`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rootToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        tenantId: 'primary',
        confirmed: true,
      }),
    });
    const uploadsUnavailable = isUploadInfrastructureUnavailable(geometryUpload) || isUploadInfrastructureUnavailable(materialUpload);
    if (uploadsUnavailable) {
      skip(
        'FED-06 fabrication edition completes the governed fabrication flow and emits auditable outputs',
        'depends on /api/upload, which fails closed (by design) with no proven kernel-isolated canonicalizer on this host '
          + '(install bubblewrap on Linux / run on macOS with sandbox-exec) — the fabrication flow itself was never reached',
      );
    } else {
      check(
        'FED-06 fabrication edition completes the governed fabrication flow and emits auditable outputs',
        linked.status === 200
          && linked.body?.data?.session?.sessionState === 'MARKET_SEARCH_PENDING'
          && searchDecision.status === 200
          && searchDecision.body?.data?.session?.sessionState === 'EXECUTION_PENDING'
          && executed.status === 200
          && ['DONE', 'PLANNING'].includes(executed.body?.data?.session?.sessionState)
          && typeof linked.body?.data?.auditHash === 'string'
          && typeof searchDecision.body?.data?.auditHash === 'string'
          && typeof executed.body?.data?.auditHash === 'string'
          && typeof executed.body?.data?.outputs?.fabrication_program_stub === 'string',
        `linked=${linked.body?.data?.session?.sessionState ?? 'missing'} search=${searchDecision.body?.data?.session?.sessionState ?? 'missing'} execute=${executed.body?.data?.session?.sessionState ?? 'missing'}`,
      );
    }

    const evaluate = await jsonRequest(baseUrl, '/api/evaluate', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rootToken}`,
        'Content-Type': 'application/json',
        'x-tenant-id': 'primary',
      },
      body: JSON.stringify({
        tenantId: 'primary',
        userId: 'fab-edition-test',
        query: 'Use the uploaded fabrication files and tell me the safest next governed fabrication step.',
      }),
    });
    if (uploadsUnavailable) {
      skip(
        'FED-07 fabrication edition still uses the governed inquiry pipeline with upload-bound reasoning',
        'depends on a promoted /api/upload result, which was quarantined for lack of a proven kernel-isolated '
          + 'canonicalizer on this host (install bubblewrap on Linux / run on macOS with sandbox-exec)',
      );
    } else {
      check(
        'FED-07 fabrication edition still uses the governed inquiry pipeline with upload-bound reasoning',
        evaluate.status === 200
          && ['LOCAL_PLUS_UPLOAD', 'LOCAL_ONLY'].includes(evaluate.body?.data?.inquirySourcePath)
          && evaluate.body?.data?.requestPath === 'UPLOADED_CONTEXT_ANALYSIS',
        `sourcePath=${evaluate.body?.data?.inquirySourcePath ?? 'missing'}`,
      );
    }
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  FABRICATION EDITION: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});

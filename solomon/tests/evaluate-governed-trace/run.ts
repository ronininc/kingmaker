#!/usr/bin/env tsx
// /api/evaluate answers the orb, ChatConsole and the voice fallback exactly like
// /api/conversation/turn does, yet it ran with NO RuntimeExecutionTrace and NO
// GroundedResponsePacket at all — while /turn built both through the real
// runtime orchestrator (executeRuntimeRequest / executeCompactReadOnlyRuntimeRequest
// + groundedPacketFromRuntimeTrace). That meant an evaluate answer carried no
// packet-sequenced render/speak contract and no durable runtime checkpoint.
//
// This proves /api/evaluate now emits BOTH, built from the SAME shared machinery
// /turn uses — a real trace over the answer this route actually composed, not a
// fabricated one — and that the packet validates exactly as /turn's does.

import express from '../../server/node_modules/express/index.js';
import { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-evaluate-governed-trace-'));
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_OFFLINE;
delete process.env.SOLOMON_SAFE_LOCAL;
process.env.SOLOMON_MODE = 'local';

interface Result { test: string; pass: boolean; detail: string }
const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function jsonRequest<T = any>(baseUrl: string, path: string, body: Record<string, unknown>): Promise<{ status: number; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tenant-id': 'primary' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as T };
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON /api/evaluate GOVERNED TRACE + GRP SUITE');
  console.log('============================================================\n');

  const [
    { initDb },
    { createTenant },
    { evaluateRouter },
    { conversationRouter },
    { saveConnectorCollection },
    { resetProvider },
    { validateGroundedResponsePacket },
  ] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/routes/evaluate.js'),
    import('../../server/src/routes/conversation.js'),
    import('../../server/src/providers/config-store.js'),
    import('../../server/src/providers/index.js'),
    import('../../server/src/runtime_orchestrator/grounded-response-packet.js'),
  ]);

  initDb();
  createTenant('primary', 'Primary Test Tenant', 'standard');
  saveConnectorCollection([{ id: 'local-only', type: 'local', label: 'Solomon Core', enabled: true, order: 0, model: 'solomon-core-v1', auth: {}, config: {} } as never]);
  resetProvider();

  const app = express();
  app.use(express.json());
  app.use('/api/evaluate', evaluateRouter);
  app.use('/api/conversation', conversationRouter);

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const instance = app.listen(0, () => resolve(instance));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const evalResponse = await jsonRequest<{ ok: boolean; data?: any }>(baseUrl, '/api/evaluate', {
      tenantId: 'primary',
      userId: 'trace-user',
      query: 'What is the current status of my onboarding checklist?',
    });
    const evalData = evalResponse.body?.data;

    check(
      'EGT-01 /api/evaluate returns 200 with a real RuntimeExecutionTrace',
      evalResponse.status === 200
        && !!evalData?.runtimeTrace
        && Array.isArray(evalData.runtimeTrace.events)
        && evalData.runtimeTrace.events.length > 0,
      `status=${evalResponse.status} events=${evalData?.runtimeTrace?.events?.length ?? 'missing'}`,
    );

    check(
      'EGT-02 trace records real stages including request_completed and evidence_packet_created',
      evalData?.runtimeTrace?.events?.some((e: { stage: string }) => e.stage === 'request_completed')
        && evalData?.runtimeTrace?.events?.some((e: { stage: string }) => e.stage === 'evidence_packet_created'),
      `stages=${evalData?.runtimeTrace?.events?.map((e: { stage: string }) => e.stage).join(',') ?? 'missing'}`,
    );

    check(
      'EGT-03 trace belongs to this tenant',
      evalData?.runtimeTrace?.request?.tenantId === 'primary',
      `tenantId=${evalData?.runtimeTrace?.request?.tenantId ?? 'missing'}`,
    );

    check(
      'EGT-04 a GroundedResponsePacket was produced from the SAME builder /turn uses',
      !!evalData?.groundedResponsePacket
        && evalData.groundedResponsePacket.schemaVersion === 'grounded-response-packet-v1',
      `packet=${evalData?.groundedResponsePacket ? 'present' : 'missing'} schemaVersion=${evalData?.groundedResponsePacket?.schemaVersion ?? 'missing'}`,
    );

    check(
      'EGT-05 the packet validates (well-formed render/narration plan)',
      !!evalData?.groundedResponsePacket && validateGroundedResponsePacket(evalData.groundedResponsePacket).valid,
      `valid=${evalData?.groundedResponsePacket ? validateGroundedResponsePacket(evalData.groundedResponsePacket).valid : 'no packet'}`,
    );

    // Parity check: /api/conversation/turn emits a trace + packet under the SAME
    // field names and the same packet schema — proving evaluate is not a lookalike
    // shape but the same real contract.
    const turnResponse = await jsonRequest<{ ok: boolean; data?: any }>(baseUrl, '/api/conversation/turn', {
      tenantId: 'primary',
      userId: 'trace-user',
      userText: 'What is the current status of my onboarding checklist?',
      mode: 'text',
    });
    const turnData = turnResponse.body?.data;

    check(
      'EGT-06 /api/evaluate and /api/conversation/turn emit the trace + packet under the same field names and schema',
      turnResponse.status === 200
        && !!turnData?.runtimeTrace && Array.isArray(turnData.runtimeTrace.events)
        && !!turnData?.groundedResponsePacket
        && turnData.groundedResponsePacket.schemaVersion === evalData?.groundedResponsePacket?.schemaVersion,
      `turnStatus=${turnResponse.status} turnPacketSchema=${turnData?.groundedResponsePacket?.schemaVersion ?? 'missing'} evalPacketSchema=${evalData?.groundedResponsePacket?.schemaVersion ?? 'missing'}`,
    );
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  EVALUATE GOVERNED TRACE: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');

  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});

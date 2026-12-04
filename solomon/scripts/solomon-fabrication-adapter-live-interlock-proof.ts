#!/usr/bin/env tsx
/**
 * F3 proof — the fabrication adapter governance interlock is LIVE, not proof-only.
 *
 * Mounts the real fabricationRouter and drives POST /api/fabrication/adapter/dispatch over
 * HTTP so removing the wiring makes this proof FAIL:
 *   - A disallowed REAL_MACHINE action (simulation-only adapter, no signed safety proof) is
 *     BLOCKED by the interlock (403), never actuated, and audited.
 *   - An allowed SIMULATION action returns a dry-run plan with sentToMachine:false.
 */
import express from '../server/node_modules/express/index.js';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-fabrication-live-interlock-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.NODE_ENV = 'test';

const report = {
  status: 'FABRICATION_ADAPTER_LIVE_INTERLOCK_PROOF_FAILED',
  startedAt: new Date().toISOString(),
  completedAt: null as string | null,
  checks: [] as Array<Record<string, unknown>>,
  blockers: [] as string[],
};

function check(name: string, passed: boolean, detail: string): void {
  report.checks.push({ name, status: passed ? 'PASS' : 'FAIL', detail });
  if (!passed) report.blockers.push(`${name}: ${detail}`);
}

function assertInsideWorkspace(targetPath: string): void {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(targetPath);
  if (!resolvedTarget.startsWith(`${resolvedRoot}/`) && resolvedTarget !== resolvedRoot) {
    throw new Error(`Refusing to write outside workspace: ${resolvedTarget}`);
  }
}

async function post(baseUrl: string, body: Record<string, unknown>) {
  const response = await fetch(`${baseUrl}/api/fabrication/adapter/dispatch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tenant-id': 'primary' },
    body: JSON.stringify(body),
  });
  return { response, body: (await response.json()) as any };
}

async function main(): Promise<void> {
  const [{ initDb }, { createTenant }, { fabricationRouter }] = await Promise.all([
    import('../server/src/storage/db.js'),
    import('../server/src/storage/tenants.js'),
    import('../server/src/routes/fabrication.js'),
  ]);
  initDb();
  createTenant('primary', 'Primary fabrication live interlock tenant');

  const app = express();
  app.use(express.json());
  app.use('/api/fabrication', fabricationRouter);
  const server = await new Promise<import('node:http').Server>((resolveServer) => {
    const instance = app.listen(0, () => resolveServer(instance));
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // Disallowed: REAL_MACHINE on a simulation-only, unverified adapter with no safety proof.
    // hardwareState=READY so the request PASSES the permission gate and reaches the governance
    // interlock — proving it is the interlock (not the permission gate) that blocks.
    const disallowed = await post(baseUrl, {
      mode: 'REAL_MACHINE',
      hardwareState: 'READY',
      operatorConfirmed: true,
      adapter: {
        adapterId: 'shop-cnc-1',
        kind: 'CNC',
        capabilities: ['gcode'],
        simulationOnly: true,
        machineEndpoint: null,
        safetyProofId: null,
        trustLevel: 'LAB_SIMULATION',
      },
    });
    const dBlockers: string[] = disallowed.body?.data?.dispatch?.governance?.blockers ?? [];
    check(
      'REAL_MACHINE_DISALLOWED_ACTION_IS_BLOCKED_BY_INTERLOCK',
      disallowed.response.status === 403
        && disallowed.body?.ok === false
        && disallowed.body?.data?.dispatch?.status === 'EXECUTION_BLOCKED'
        && disallowed.body?.data?.dispatch?.actuated === false
        && disallowed.body?.data?.dispatch?.sentToMachine === false
        && dBlockers.includes('SIMULATION_ONLY_ADAPTER')
        && dBlockers.includes('SAFETY_PROOF_MISSING')
        && typeof disallowed.body?.data?.auditHash === 'string',
      `status=${disallowed.response.status} dispatch=${disallowed.body?.data?.dispatch?.status} blockers=${dBlockers.join(',')}`,
    );

    // Allowed: SIMULATION dry-run — never contacts a machine.
    const allowed = await post(baseUrl, {
      mode: 'SIMULATION',
      adapter: {
        adapterId: 'shop-cnc-1',
        kind: 'CNC',
        capabilities: ['gcode', 'dry_run'],
        simulationOnly: true,
        trustLevel: 'LAB_SIMULATION',
      },
    });
    const plan: string[] = allowed.body?.data?.dispatch?.simulation?.commandPlan ?? [];
    check(
      'SIMULATION_ACTION_PRODUCES_DRY_RUN_WITHOUT_MACHINE_CONTACT',
      allowed.response.status === 200
        && allowed.body?.ok === true
        && allowed.body?.data?.dispatch?.status === 'SIMULATION_READY'
        && allowed.body?.data?.dispatch?.sentToMachine === false
        && allowed.body?.data?.dispatch?.simulation?.sentToMachine === false
        && plan.length > 0
        && typeof allowed.body?.data?.auditHash === 'string',
      `status=${allowed.response.status} dispatch=${allowed.body?.data?.dispatch?.status} planSteps=${plan.length}`,
    );

    // A real-machine request without hardware readiness is stopped even earlier (permission gate).
    const noHardware = await post(baseUrl, {
      mode: 'REAL_MACHINE',
      operatorConfirmed: true,
      adapter: { adapterId: 'shop-cnc-1', kind: 'CNC', capabilities: ['gcode'], simulationOnly: false, machineEndpoint: 'tcp://127.0.0.1:9999', safetyProofId: 'sig-1', trustLevel: 'SAFETY_VERIFIED' },
    });
    check(
      'REAL_MACHINE_WITHOUT_HARDWARE_READINESS_IS_BLOCKED',
      noHardware.response.status === 403 && noHardware.body?.ok === false,
      `status=${noHardware.response.status} error=${noHardware.body?.error ?? ''}`,
    );
  } finally {
    await new Promise<void>((resolveClose, reject) => server.close((error) => (error ? reject(error) : resolveClose())));
  }
}

main()
  .catch((error) => {
    report.blockers.push(error instanceof Error ? error.message : String(error));
  })
  .finally(() => {
    report.completedAt = new Date().toISOString();
    report.status = report.blockers.length === 0
      ? 'FABRICATION_ADAPTER_LIVE_INTERLOCK_PROOF_PASS'
      : 'FABRICATION_ADAPTER_LIVE_INTERLOCK_PROOF_FAILED';
    const proofPath = join(root, '.test-runtime', 'proofs', 'fabrication-adapter-live-interlock-proof.json');
    assertInsideWorkspace(proofPath);
    mkdirSync(join(root, '.test-runtime', 'proofs'), { recursive: true });
    writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    if (report.status !== 'FABRICATION_ADAPTER_LIVE_INTERLOCK_PROOF_PASS') {
      console.error(`${report.status}: ${report.blockers.join('; ')}`);
      process.exitCode = 1;
    } else {
      console.log(`FABRICATION_ADAPTER_LIVE_INTERLOCK_PROOF_PASS: report=${proofPath}`);
    }
    process.exit(process.exitCode ?? 0);
  });

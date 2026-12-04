#!/usr/bin/env tsx
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { saveConnectorCollection, assertValidConnectorCollection } from '../../server/src/providers/config-store.js';
import { getProviderCatalog, testConnectorDefinition } from '../../server/src/providers/provider-registry.js';
import { recognizeServiceInput } from '../../server/src/providers/service-intelligence.js';
import { buildActivationGuide } from '../../server/src/providers/activation-guide.js';
import { resetProvider } from '../../server/src/providers/index.js';
import { setPostgresPoolFactory, resetPostgresPoolFactory } from '../../server/src/providers/postgres-client.js';
import { evaluateDecision } from '../../server/src/runtime/decision-engine.js';
import type { ProviderConnectorConfig } from '../../server/src/providers/contracts.js';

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

function localConnector(id: string, order: number): ProviderConnectorConfig {
  return {
    id,
    type: 'local',
    label: 'Solomon Core',
    enabled: true,
    order,
    model: 'solomon-core-v1',
    auth: {},
    config: {},
  };
}

async function main(): Promise<void> {
  const tenantId = `guided-tenant-${Date.now()}`;
  const userId = `guided-user-${Date.now()}`;
  const envPath = join(process.cwd(), '.env');
  const originalEnv = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  const originalAllowExternalNetwork = process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK;
  const originalApprovedOutboundChannels = process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS;

  console.log('\n============================================================');
  console.log('  SOLOMON GUIDED ACTIVATION VALIDATION SUITE');
  console.log('============================================================\n');

  initDb();
  createTenant(tenantId, 'Guided Activation Tenant', 'standard');

  try {
    // This suite uses an in-process PostgreSQL double, but it must still opt into
    // the same network-policy lane a real external connector would require.
    process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK = 'true';
    process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = 'external-llm';
    const catalog = await getProviderCatalog();
    const postgresDescriptor = catalog.find((entry) => entry.type === 'postgres');
    if (!postgresDescriptor) {
      throw new Error('FAIL_CLOSED: PostgreSQL adapter descriptor was not registered');
    }

    const recognition = recognizeServiceInput({
      serviceName: 'PostgreSQL',
      endpoint: 'postgresql://analyst@db.internal:5432/solomon',
      label: 'Warehouse',
      storageDescription: 'Relational analytics store for historical metrics',
      authHints: ['username', 'password'],
    }, catalog, [localConnector('local-core', 0)]);

    check(
      'GAD-01 PostgreSQL recognition produces a guided incomplete draft',
      recognition.recognizedServiceId === 'postgresql'
      && recognition.supportLevel === 'supported'
      && recognition.connectorState === 'incomplete'
      && recognition.draft?.connectorInput?.type === 'postgres'
      && recognition.missingFields.includes('auth.password')
      && !recognition.missingFields.includes('auth.username'),
      `service=${recognition.recognizedServiceId} support=${recognition.supportLevel} state=${recognition.connectorState} missing=${recognition.missingFields.join(',')}`,
    );

    const draftConnector = assertValidConnectorCollection([
      {
        id: 'postgres-warehouse',
        type: 'postgres',
        label: 'Warehouse',
        enabled: false,
        order: 1,
        authType: 'basic_auth',
        capabilities: ['analytics_query', 'record_lookup'],
        auth: {
          username: 'analyst',
          password: 'secret',
        },
        config: {
          host: 'db.internal',
          port: 5432,
          database: 'solomon',
          contextEnabled: true,
          maxRows: 5,
        },
        metadata: {
          contextNamespace: 'warehouse',
        },
        endpointTemplates: {
          analyticsQuery: 'select revenue, cac, payback_days from finance_metrics where tenant_id = :tenantId and user_id = :userId order by recorded_at desc limit :limit',
          lookupQuery: 'select revenue, cac, payback_days from finance_metrics where tenant_id = :tenantId and user_id = :userId order by recorded_at desc limit :limit',
          healthQuery: 'select 1 as ok',
        },
        timeoutMs: 2_000,
        retryPolicy: { maxAttempts: 1, backoffMs: 0 },
      },
    ], catalog)[0];

    const readyGuide = buildActivationGuide({
      connector: draftConnector,
      descriptor: postgresDescriptor,
    });

    check(
      'GAD-02 Complete drafts stay ready_for_validation until health is tested',
      readyGuide.connectorState === 'ready_for_validation'
      && readyGuide.validationStatus === 'ready_for_validation'
      && readyGuide.activationAllowed === false
      && readyGuide.missingFields.length === 0,
      `state=${readyGuide.connectorState} validation=${readyGuide.validationStatus} activation=${readyGuide.activationAllowed}`,
    );

    const seededRows = [
      { tenant_id: tenantId, user_id: userId, revenue: 128000, cac: 360, payback_days: 84 },
      { tenant_id: tenantId, user_id: userId, revenue: 120000, cac: 380, payback_days: 90 },
    ];

    setPostgresPoolFactory(() => ({
      async connect() {
        // Read templates and health probes run on a checked-out client inside BEGIN READ ONLY.
        return {
          query: async (queryOrConfig: string | { text: string; values?: unknown[] }) => {
            const text = typeof queryOrConfig === 'string' ? queryOrConfig : queryOrConfig.text;
            if (text === 'BEGIN READ ONLY' || text === 'ROLLBACK') {
              return { rows: [], rowCount: null } as unknown as { rows: Array<Record<string, unknown>>; rowCount: number };
            }
            return this.query(text, typeof queryOrConfig === 'string' ? [] : queryOrConfig.values ?? []);
          },
          release() {
            return undefined;
          },
        };
      },
      async query(text: string, values: unknown[] = []) {
        if (text.includes('missing_health_probe_table')) {
          throw new Error('relation "missing_health_probe_table" does not exist');
        }
        if (/select 1 as ok/i.test(text)) {
          return { rows: [{ ok: 1 }], rowCount: 1 } as { rows: Array<Record<string, unknown>>; rowCount: number };
        }
        if (text.includes('from finance_metrics')) {
          const [tenantParam, userParam, limitParam] = values;
          const rows = seededRows
            .filter((row) => row.tenant_id === tenantParam && row.user_id === userParam)
            .slice(0, typeof limitParam === 'number' ? limitParam : seededRows.length)
            .map((row) => ({
              revenue: row.revenue,
              cac: row.cac,
              payback_days: row.payback_days,
            }));
          return { rows, rowCount: rows.length } as { rows: Array<Record<string, unknown>>; rowCount: number };
        }
        throw new Error(`Unexpected PostgreSQL query: ${text}`);
      },
      async end() {
        return undefined;
      },
    }));

    const health = await testConnectorDefinition({ ...draftConnector, enabled: true });
    const validatedGuide = buildActivationGuide({
      connector: draftConnector,
      descriptor: postgresDescriptor,
      health,
    });

    check(
      'GAD-03 PostgreSQL validation succeeds and unlocks guided activation',
      health.state === 'ACTIVE'
      && validatedGuide.connectorState === 'disabled'
      && validatedGuide.validationStatus === 'validated'
      && validatedGuide.activationAllowed,
      `health=${health.state} state=${validatedGuide.connectorState} validation=${validatedGuide.validationStatus} activation=${validatedGuide.activationAllowed}`,
    );

    saveConnectorCollection([
      localConnector('local-core', 0),
      {
        ...draftConnector,
        enabled: true,
      },
    ]);
    resetProvider();

    const evaluation = await evaluateDecision({
      tenantId,
      userId,
      query: 'Should we increase spending if warehouse revenue is improving and CAC is stable?',
      framework: 'finance',
      declaredValue: 12_000,
    }) as { contextUsed?: Array<{ label: string }>; providerUsed?: string };

    const usedLabels = (evaluation.contextUsed ?? []).map((item) => item.label);
    check(
      'GAD-04 Activated PostgreSQL storage feeds governed evaluation context',
      usedLabels.includes('storage_warehouse_latest_revenue')
      && usedLabels.includes('storage_warehouse_average_cac')
      && evaluation.providerUsed === 'solomon-core-v1',
      `provider=${evaluation.providerUsed ?? 'unknown'} labels=${usedLabels.join(', ')}`,
    );

    const failingHealth = await testConnectorDefinition({
      ...draftConnector,
      enabled: true,
      endpointTemplates: {
        ...draftConnector.endpointTemplates,
        healthQuery: 'select * from missing_health_probe_table',
      },
    });

    check(
      'GAD-05 Failed health probes fail closed for storage activation',
      failingHealth.state === 'FAILED',
      `health=${failingHealth.state} message=${failingHealth.message}`,
    );
  } finally {
    writeFileSync(envPath, originalEnv, 'utf8');
    if (originalAllowExternalNetwork === undefined) delete process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK;
    else process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK = originalAllowExternalNetwork;
    if (originalApprovedOutboundChannels === undefined) delete process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS;
    else process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = originalApprovedOutboundChannels;
    resetProvider();
    resetPostgresPoolFactory();
  }

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  GUIDED ACTIVATION: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});

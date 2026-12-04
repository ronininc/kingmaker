#!/usr/bin/env tsx
import { resolve } from 'node:path';
import {
  beginManagedProductionStage,
  configuredProductionEngineSpecs,
  finishManagedProductionStage,
  managedProductionEngineSnapshot,
  managedProductionStageCount,
} from '../../server/src/runtime/production-engine-supervisor.js';

let passed = 0;
function check(id: string, condition: boolean, detail: string): void {
  if (!condition) throw new Error(`${id} FAILED: ${detail}`);
  passed += 1;
  console.log(`PASS ${id} ${detail}`);
}

async function main(): Promise<void> {
  const stub = resolve('tests/production-engine-supervisor/idle-engine.mjs');
  const env = { ...process.env, SOLOMON_MANAGED_ENGINE_PROCESSES_JSON: JSON.stringify({
    TITAN: { command: process.execPath, args: [stub], memoryBudgetMb: 96 },
    INVALID: { command: '', args: 'not-an-array' },
  }) };

const specs = configuredProductionEngineSpecs(env);
check('PES-01', Object.keys(specs).join(',') === 'TITAN', 'only valid operator-configured process specs are accepted');

const first = await beginManagedProductionStage('titan', 'stage-a', env);
check('PES-02', first?.state === 'running' && first.alive && Boolean(first.pid), 'a real production stage starts a real managed child');
check('PES-03', first?.memoryBudgetMb === 96, 'the configured memory reservation reaches lifecycle accounting');

const second = await beginManagedProductionStage('TITAN', 'stage-b', env);
check('PES-04', second?.pid === first?.pid && managedProductionStageCount('titan') === 2, 'concurrent stages share one engine process and hold two references');

const held = await finishManagedProductionStage('titan', 'stage-a');
check('PES-05', held === null && managedProductionEngineSnapshot('titan')?.alive === true, 'finishing one concurrent stage does not park an engine still in use');

const parked = await finishManagedProductionStage('titan', 'stage-b');
check('PES-06', parked?.parked === true && parked.releasedBudgetMb === 96, 'the last stage parks and reaps the real process');
check('PES-07', managedProductionEngineSnapshot('titan')?.alive === false && managedProductionStageCount('titan') === 0, 'terminal state releases process liveness and all stage references');

const absent = await beginManagedProductionStage('FABRICATION', 'stage-c', env);
check('PES-08', absent === null && managedProductionStageCount('FABRICATION') === 0, 'an undeclared engine remains an intentional no-op');

  console.log(`\nPRODUCTION ENGINE SUPERVISOR: ${passed}/${passed} passed`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

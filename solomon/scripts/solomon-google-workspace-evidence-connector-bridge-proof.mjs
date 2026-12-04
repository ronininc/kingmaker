#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const tsx = './server/node_modules/tsx/dist/cli.mjs';
const test = 'tests/google-workspace-evidence-connector-bridge-runtime/run.ts';
if (!existsSync(tsx)) {
  console.error('Missing server tsx dependency. Run npm run build:server or npm --prefix server install first.');
  process.exit(1);
}
const result = spawnSync(process.execPath, ['--experimental-sqlite', tsx, test], { stdio: 'inherit' });
process.exit(result.status ?? 1);

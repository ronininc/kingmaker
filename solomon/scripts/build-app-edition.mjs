import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const rootDir = join(__dirname, '..');
const appDir = join(rootDir, 'app');
const editionArg = (process.argv[2] ?? 'PAID_CORE').trim().toUpperCase();
const edition = editionArg === 'FABRICATION_ONLY' ? 'FABRICATION_ONLY' : 'PAID_CORE';

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: appDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      VITE_SOLOMON_RUNTIME_EDITION: edition,
    },
  });

  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    process.exit(result.status ?? 1);
  }
}

run('npm', ['exec', 'tsc']);
run('npm', ['exec', 'vite', 'build']);

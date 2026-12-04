import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH = join(__dirname, '..', '.env');

const SAFE_LOCAL_CONNECTORS = JSON.stringify([
  {
    id: 'local-core',
    type: 'local',
    label: 'Solomon Core',
    enabled: true,
    order: 0,
    model: 'solomon-core-v1',
    auth: {},
    config: {},
  },
]);

const SAFE_UPDATES = {
  SOLOMON_PROVIDER: 'local',
  SOLOMON_PROVIDERS: 'local',
  SOLOMON_MODE: 'local',
  SOLOMON_EXECUTION_MODE: 'standard',
  SOLOMON_WEB_SEARCH_ENABLED: 'false',
  SEARCH_API_PROVIDER: 'tavily',
  SEARCH_API_KEY: '',
  OPERATOR_API_KEY: '',
  ANTHROPIC_API_KEY: '',
  OPENAI_API_KEY: '',
  ANTHROPIC_MODEL: '',
  OPENAI_MODEL: '',
  ANTHROPIC_BASE_URL: '',
  OPENAI_BASE_URL: '',
  SOLOMON_LICENSE_MODE: '',
  SOLOMON_CONNECTORS: SAFE_LOCAL_CONNECTORS,
};

function readEnv() {
  if (!existsSync(ENV_PATH)) return '';
  return readFileSync(ENV_PATH, 'utf8');
}

function upsert(raw, key, value) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^(${escaped}=).*$`, 'm');
  if (pattern.test(raw)) {
    return raw.replace(pattern, `$1${value}`);
  }
  return `${raw}${raw.endsWith('\n') || raw.length === 0 ? '' : '\n'}${key}=${value}\n`;
}

function main() {
  let raw = readEnv();
  for (const [key, value] of Object.entries(SAFE_UPDATES)) {
    raw = upsert(raw, key, value);
    process.env[key] = value;
  }

  writeFileSync(ENV_PATH, raw, 'utf8');

  const resetLicense = spawnSync('node', ['--experimental-sqlite', './node_modules/tsx/dist/cli.mjs', 'scripts/reset-license.ts'], {
    cwd: join(__dirname, '..'),
    stdio: 'inherit',
  });
  if (resetLicense.status !== 0) {
    throw new Error('[handoff-prep] License reset failed.');
  }

  console.log('[handoff-prep] Runtime reset to the clean local-safe baseline.');
  console.log('[handoff-prep] executionMode=standard');
  console.log('[handoff-prep] systemMode will resolve to SAFE_MODE until a validated external connector is enabled.');
  console.log('[handoff-prep] operatorAuth cleared; OPERATOR_API_KEY must be set by the external operator for protected production-like use.');
  console.log('[handoff-prep] active connectors reset to local-core only.');
  console.log('[handoff-prep] local device activation cleared.');
}

main();

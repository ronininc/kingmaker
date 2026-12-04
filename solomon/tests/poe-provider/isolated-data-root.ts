// MUST be imported FIRST: storage/db.ts and providers/config-store.ts resolve their paths at module
// load, so the isolated data root + runtime .env have to be in place before they are evaluated.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'solomon-poe-provider-'));
process.env.SOLOMON_DATA_DIR = join(root, 'data');
process.env.SOLOMON_ENV_PATH = join(root, 'runtime.env');
writeFileSync(process.env.SOLOMON_ENV_PATH, '', 'utf8');
process.env.NODE_ENV = 'test';
for (const key of [
  'SOLOMON_OFFLINE', 'SOLOMON_SAFE_LOCAL', 'SOLOMON_MODE', 'SOLOMON_ALLOW_EXTERNAL_NETWORK',
  'SOLOMON_APPROVED_OUTBOUND_CHANNELS', 'SOLOMON_FRONTIER_CONSENT_REQUIRED', 'SOLOMON_CONNECTORS',
  'POE_API_KEY', 'POE_MODEL', 'OLLAMA_API_KEY', 'SOLOMON_OLLAMA_API_KEY', 'SOLOMON_KIMI_API_KEY',
  'NVIDIA_API_KEY', 'NIM_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'SOLOMON_INTERNET_ACCESS',
  'SOLOMON_PERMISSION_GRANTS_STORE', 'SOLOMON_HELPER_TRANSPORT',
]) delete process.env[key];

export const POE_TEST_ROOT = root;

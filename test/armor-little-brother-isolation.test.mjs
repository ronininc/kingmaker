// Regression: Little Brother client/bridge runtime stays local-file / IPC only.
// Fails if fetch, network modules, host search-path passthrough, Kingmaker Node fallback,
// remote URLs, or download/supply recipes enter the runtime sources or the payload file list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { payloadFiles } from '../lib/payload.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME = ['lib/armor-little-brother.mjs', 'lib/armor-toolkit.mjs'];

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function runtimeSources() {
  return RUNTIME.map((rel) => ({ rel, src: readFileSync(join(ROOT, rel), 'utf8'), code: stripComments(readFileSync(join(ROOT, rel), 'utf8')) }));
}

test('Little Brother client/bridge runtime has no fetch, network modules, or remote URLs', () => {
  for (const { rel, code } of runtimeSources()) {
    assert.doesNotMatch(code, /\bfetch\s*\(/, `${rel} must not call fetch`);
    assert.doesNotMatch(code, /(?:from|import)\s*\(?\s*['"](?:node:)?(?:http|https|net|dns)(?:\/[^'"]*)?['"]/, `${rel} must not import network modules`);
    assert.doesNotMatch(code, /\b(?:http|https|net|dns)\.(?:request|get|connect|createConnection|lookup|resolve)\s*\(/, `${rel} must not make network calls`);
    assert.doesNotMatch(code, /https?:\/\//, `${rel} must not contain remote URLs`);
  }
});

test('Little Brother spawn path does not pass the host search path or fall back to Kingmaker Node', () => {
  const client = runtimeSources().find((f) => f.rel.endsWith('armor-little-brother.mjs'));
  assert.doesNotMatch(client.code, /['"]PATH['"]/, 'lb-host spawn env must not copy the host search path');
  assert.doesNotMatch(client.code, /process\.execPath/, 'lb-host must not fall back to Kingmaker Node');
  assert.match(client.code, /ARMOR_NODE_MISSING/);
  assert.match(client.code, /runtime['"],\s*['"]node['"],\s*['"]bin['"]/);
});

test('Little Brother runtime and payload carry no download or supply recipes', () => {
  const recipe = /\b(?:curl|wget|npm\s+install|npx\s+|downloadToolkit|supplyToolkit|fetchToolkit)\b|sourceUrl|downloadUrl/;
  for (const { rel, code } of runtimeSources()) {
    assert.doesNotMatch(code, recipe, `${rel} must not contain a download or supply recipe`);
  }
  const files = payloadFiles(ROOT);
  for (const rel of RUNTIME) assert.ok(files.includes(rel), `${rel} ships in the runtime payload`);
  const leaked = files.filter((f) => /little.?brother/i.test(f) && /download|supply|fetch|install|recipe/i.test(f));
  assert.deepEqual(leaked, [], 'payload must not include Little Brother download/supply recipes');
  for (const rel of RUNTIME) {
    const code = stripComments(readFileSync(join(ROOT, rel), 'utf8'));
    assert.doesNotMatch(code, recipe, `payload runtime ${rel} must not contain a download or supply recipe`);
  }
});

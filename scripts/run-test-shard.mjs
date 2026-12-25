#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const shard = Number(process.env.KINGMAKER_TEST_SHARD ?? 0);
const shards = Number(process.env.KINGMAKER_TEST_SHARDS ?? 1);
const timeoutMs = Number(process.env.KINGMAKER_TEST_FILE_TIMEOUT_MS ?? 180_000);
const outputDir = process.env.KINGMAKER_TEST_OUTPUT_DIR || 'test-results';

if (!Number.isInteger(shard) || !Number.isInteger(shards) || shard < 0 || shards < 1 || shard >= shards) throw new Error('invalid shard configuration');
if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000) throw new Error('test file timeout must be at least 1000 ms');

const inFolder = async (folder, ending) => (await readdir(folder)).filter((name) => name.endsWith(ending)).map((name) => join(folder, name));

/** This shard's files out of all of them: test/, each add-on's own, tests/ and test-os/ (TypeScript). */
async function testFiles() {
  const files = [...await inFolder('test', '.test.mjs'), ...await inFolder('tests', '.test.mjs'), ...await inFolder('test-os', '.test.ts')];
  for (const addon of await readdir('addons', { withFileTypes: true })) {
    if (!addon.isDirectory()) continue;
    try {
      files.push(...await inFolder(join('addons', addon.name, 'test'), '.test.mjs'));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return files.sort().filter((_, index) => index % shards === shard);
}

function runFile(file) {
  return new Promise((resolve) => {
    const started = Date.now();
    const loader = file.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : [];
    const child = spawn(process.execPath, [...loader, '--test', file], { env: process.env, detached: process.platform !== 'win32' });
    const chunks = [];
    const collect = (chunk) => { chunks.push(chunk); process.stdout.write(chunk); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      const signal = (name) => {
        try {
          if (process.platform === 'win32') child.kill(name);
          else process.kill(-child.pid, name);
        } catch { /* process already ended */ }
      };
      signal('SIGTERM');
      setTimeout(() => signal('SIGKILL'), 5_000).unref();
    }, timeoutMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ file, status: timedOut ? 'timeout' : code === 0 ? 'pass' : 'fail', code, signal, elapsedMs: Date.now() - started, output: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

await mkdir(outputDir, { recursive: true });
const files = await testFiles();
const results = [];
for (const file of files) {
  console.log(`\n=== ${file} (timeout ${timeoutMs} ms) ===`);
  const result = await runFile(file);
  results.push(result);
  await writeFile(join(outputDir, `${file.replaceAll('/', '__')}.log`), result.output);
  console.log(`=== ${result.status.toUpperCase()} ${file} in ${result.elapsedMs} ms ===`);
}
const summary = {
  shard,
  shards,
  timeoutMs,
  files: results.length,
  pass: results.filter((r) => r.status === 'pass').length,
  fail: results.filter((r) => r.status === 'fail').length,
  timeout: results.filter((r) => r.status === 'timeout').length,
  results: results.map(({ output, ...result }) => result),
};
await writeFile(join(outputDir, `shard-${shard}.json`), `${JSON.stringify(summary, null, 2)}\n`);
console.log(`\nTEST_SHARD_SUMMARY ${JSON.stringify({ ...summary, results: undefined })}`);
// The names of what failed stand last, where a log is opened; GitHub also puts them on the page of the change.
for (const { file, status, output } of results.filter((r) => r.status !== 'pass')) {
  const names = [...new Set(output.split('\n').map((line) => line.trim().replace(/ \([\d.]+ms\)$/, '')).filter((line) => /^✖ (?!failing tests:)/.test(line)))];
  console.log(`${status.toUpperCase()} ${file}\n${names.map((name) => `  ${name}`).join('\n')}`);
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error file=${file}::${(names.join('\n') || status).replaceAll('%', '%25').replaceAll('\n', '%0A')}`);
}
process.exitCode = summary.fail || summary.timeout ? 1 : 0;

import { createHash } from 'node:crypto';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

const backend = '/opt/homebrew/bin/llama-completion';
const qualifier = (ok, message) => { if (!ok) throw new Error(message); };

function fingerprint(path) {
  const file = statSync(path, { bigint: true });
  qualifier(file.isFile(), 'Checkpoint must be a file');
  return [file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].join(':');
}

async function fileDigest(path, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

export function openJevMappedReadiness() {
  try {
    const executable = realpathSync(backend);
    qualifier(executable.startsWith('/opt/homebrew/Cellar/llama.cpp/'), 'Unexpected runtime origin');
    return { present: true, executable, placement: 'SSD-backed GGUF mmap', lazyRows: true,
      completeCheckpointRequired: true, remoteTensorExecution: false };
  } catch (error) {
    return { present: false, reason: error.message, remoteTensorExecution: false };
  }
}

/** JEV applies an explicit CPU placement and KV policy to a verified disk-backed GGUF. */
export async function runOpenJevMappedInference({ checkpoint, checkpointSha256, prompt, maxTokens, budgetMs }) {
  const readiness = openJevMappedReadiness();
  qualifier(readiness.present, readiness.reason);
  qualifier(/^[a-f0-9]{64}$/.test(checkpointSha256) && typeof prompt === 'string' && prompt.length > 0 &&
    prompt.length <= 64 * 1024 && Number.isInteger(maxTokens) && maxTokens > 0 && maxTokens <= 512 &&
    Number.isInteger(budgetMs) && budgetMs > 0 && budgetMs <= 300000, 'Invalid inference terms');
  const clock = performance.now();
  const initial = fingerprint(checkpoint);
  qualifier(await fileDigest(checkpoint, AbortSignal.timeout(budgetMs)) === checkpointSha256,
    'Checkpoint hash mismatch');
  qualifier(fingerprint(checkpoint) === initial, 'Checkpoint changed during verification');
  const remaining = Math.floor(budgetMs - (performance.now() - clock));
  qualifier(remaining > 0, 'Budget expired verifying checkpoint');
  const policy = { context: 512, key: 'q8_0', value: 'q8_0', flashAttention: true,
    placement: 'cpu-mmap', lazyRows: 'on', embeddedTemplate: 'disabled' };
  const args = ['-m', checkpoint, '-f', '/dev/stdin', '--ctx-size', String(policy.context),
    '--cache-type-k', policy.key, '--cache-type-v', policy.value, '--flash-attn', 'on',
    '--fit', 'off', '--load-mode', 'mmap', '--lazy-mode', 'on', '--device', 'none', '--gpu-layers', '0', '--no-repack',
    '--offline', '--log-verbosity', '4', '--no-conversation', '--no-jinja', '--no-display-prompt', '--no-warmup',
    '--threads', '2', '--threads-batch', '2', '--temp', '0', '--predict', String(maxTokens)];
  const executionStarted = performance.now();
  const result = await new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/time', ['-l', readiness.executable, ...args], {
      detached: true,
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, LC_ALL: 'C', GGML_METAL_DISABLE: '1' },
    });
    let stdout = '';
    let stderr = '';
    let expired = false;
    function stopGroup(signal) {
      if (!child.pid) return;
      try { process.kill(-child.pid, signal); }
      catch (error) { if (error.code !== 'ESRCH') reject(error); }
    }
    let forceTimer;
    const timer = setTimeout(() => {
      expired = true;
      stopGroup('SIGTERM');
      forceTimer = setTimeout(() => stopGroup('SIGKILL'), 2000);
    }, remaining);
    child.stdout.setEncoding('utf8').on('data', data => { stdout = (stdout + data).slice(-65536); });
    child.stderr.setEncoding('utf8').on('data', data => { stderr = (stderr + data).slice(-65536); });
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') reject(error); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(forceTimer);
      resolve({ code, signal, expired, stdout, stderr });
    });
    child.stdin.end(prompt);
  });
  qualifier(fingerprint(checkpoint) === initial, 'Checkpoint changed during inference');
  const actualCache = result.stderr.split('\n').filter(line => /K \(q8_0\)|V \(q8_0\)|(?:cache|cells).*q8_0/i.test(line));
  return {
    ...result, policy, actualCache, checkpointSha256, runtime: readiness.executable,
    totalMs: Math.round(performance.now() - clock), executionMs: Math.round(performance.now() - executionStarted),
  };
}

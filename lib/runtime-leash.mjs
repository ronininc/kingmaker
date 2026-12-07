import { constants, createReadStream } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, lstat, mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const denyDefaults = '(version 1)\n(deny default)';
const sandbox = '/usr/bin/sandbox-exec';
const pin = /^[0-9a-f]{64}$/;
const pathRule = (verb, path) => `(allow ${verb} (literal ${JSON.stringify(path)}))`;

// Single input / single output. The harness, never the worker, owns the
// journal, validation and any shelf write. An absent sandbox fails closed.
export async function runRuntimeLeash({ declaration, worker, input, args = [], record, validate, deadlineMs = 30_000 }) {
  if (process.platform !== 'darwin') throw Error('RUNTIME_LEASH_UNAVAILABLE');
  if (declaration?.lane !== 'video-analysis' || ![undefined, 'apple-video', 'software-video'].includes(declaration.backend) || !pin.test(declaration.workerSha256 ?? '') ||
      (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 30_000) ||
      typeof record !== 'function' || typeof validate !== 'function' || !Array.isArray(args) ||
      (declaration.backend === 'software-video' && (args.length !== 0 || !pin.test(declaration.inputSha256 ?? ''))) || args.length > 12 || !args.every(value => typeof value === 'string' && value.length <= 512)) {
    throw Error('RUNTIME_LEASH_DECLARATION_INVALID');
  }
  const id = randomUUID();
  const scratch = await mkdtemp(join(await realpath(tmpdir()), 'km-runtime-leash-'));
  const executable = join(scratch, 'worker');
  const ext = extname(input).toLowerCase();
  const intake = join(scratch, 'intake' + (/^\.(mp4|mov|m4v|webm|mkv)$/.test(ext) ? ext : ''));
  const output = join(scratch, 'result');
  let stage = 'prepare';
  const journal = (event, detail = {}) => record({ id, lane: declaration.lane, event, ...detail });
  try {
    const inputInfo = await lstat(input);
    if (!inputInfo.isFile() || inputInfo.size > 512 * 1024 * 1024) throw Error('LEASH_INPUT_INVALID');
    await copyFile(worker, executable);
    const bytes = await readFile(executable);
    if (createHash('sha256').update(bytes).digest('hex') !== declaration.workerSha256) throw Error('LEASH_WORKER_PIN_MISMATCH');
    await chmod(executable, 0o500);
    await copyFile(input, intake);
    await chmod(intake, 0o400);
    if (declaration.backend === 'software-video') {
      const digest = createHash('sha256');
      for await (const chunk of createReadStream(intake)) digest.update(chunk);
      if (digest.digest('hex') !== declaration.inputSha256) throw Error('LEASH_INPUT_PIN_MISMATCH');
    }
    const policy = [
      denyDefaults,
      '(import "dyld-support.sb")',
      '(allow file-read* (subpath "/System/Library") (subpath "/usr/lib"))',
      '(allow sysctl-read)',
      ...(declaration.backend === 'apple-video' ? [
        '(allow mach-lookup (global-name "com.apple.coremedia.videodecoder"))',
        '(allow iokit-open (iokit-user-client-class "IOSurfaceRootUserClient"))',
      ] : []),
      pathRule('file-read*', executable), pathRule('file-map-executable', executable), pathRule('process-exec', executable),
      pathRule('file-read*', intake), pathRule('file-read*', output), pathRule('file-write*', output),
    ].join('\n');
    await journal('declared', { workerSha256: declaration.workerSha256,
      backend: declaration.backend ?? 'fixture',
      ...(declaration.inputSha256 ? { inputSha256: declaration.inputSha256 } : {}),
      permissions: ['read-intake', 'write-staged-result', ...(declaration.backend === 'apple-video' ? ['apple-video'] : [])],
      credentialVariables: 0 });
    stage = 'execute';
    const execution = exec(sandbox, ['-p', policy, executable, intake, output, ...args], {
      cwd: scratch, env: { LANG: 'C' }, killSignal: 'SIGKILL', maxBuffer: 16384,
    });
    let deadlineKill = false;
    const watchdog = setTimeout(() => {
      deadlineKill = execution.child.kill('SIGKILL');
    }, deadlineMs);
    try {
      await execution;
    } catch (error) {
      if (deadlineKill && error.signal === 'SIGKILL') {
        await journal('terminated', { reason: 'execution-deadline', deadlineMs, signal: 'SIGKILL' });
      }
      throw error;
    } finally {
      clearTimeout(watchdog);
    }
    stage = 'verify';
    const handle = await open(output, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let result;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size > 1024 * 1024) throw Error('LEASH_OUTPUT_INVALID');
      result = await validate(await handle.readFile());
    } finally { await handle.close(); }
    if (result == null) throw Error('LEASH_CHECKER_REJECTED');
    await journal('verified');
    return { id, result };
  } catch (error) {
    await journal('stopped', { stage, code: error.code ?? error.name,
      // The worker's output is untrusted. Only a bounded exit classification is recorded.
      signal: error.signal ?? null });
    throw error;
  } finally {
    await rm(scratch, { recursive: true, force: true });
    await journal('staging-cleared');
  }
}

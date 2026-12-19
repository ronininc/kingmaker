import { randomBytes, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { openSync, closeSync, fstatSync, readFileSync, constants } from 'node:fs';
import { isAbsolute, dirname, join } from 'node:path';
import { signedCheckpoint } from './signed-checkpoint.mjs';

const choices = ['website.desktop-preview', 'website.responsive-preview'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function pinnedFile(path, sha, max) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.uid !== process.getuid() || s.mode & 0o022 || !s.size || s.size > max ||
        digest(readFileSync(fd)) !== sha) throw new Error('Unverified owned Kev input');
  } finally { closeSync(fd); }
}

// Used by the trusted Studio host only. Never accept launch paths, signing keys,
// task metadata, or model choices from an inbox payload. No automatic dispatch.
export function createWebsiteKevCheckpoint({ binding, signer, leaseFor, serial, openJev, runtime, localWebsiteFacts, onAdvisory, signal, now = Date.now }) {
  if (!runtime || !isAbsolute(runtime.launcher ?? '') || !isAbsolute(runtime.python ?? '') ||
      !signer || signer.type !== 'public' || signer.asymmetricKeyType !== 'ed25519' ||
      ![runtime.launcherSha, runtime.workerSha, runtime.pythonSha, binding?.textSha256].every(s => /^[a-f0-9]{64}$/.test(s ?? '')) ||
      typeof localWebsiteFacts !== 'string' || !localWebsiteFacts.trim() || Buffer.byteLength(localWebsiteFacts) > 1536 ||
      typeof leaseFor !== 'function' || typeof serial?.runExclusive !== 'function' || typeof openJev !== 'function' ||
      typeof onAdvisory !== 'function') throw new Error('Kev website owner binding not installed');
  const fixed = Object.freeze({...runtime});
  const kev = async scope => {
    if (scope.expires <= now()) throw new Error('Kev lease expired before worker startup');
    pinnedFile(fixed.launcher, fixed.launcherSha, 256 * 1024);
    pinnedFile(join(dirname(fixed.launcher), 'offline_worker.py'), fixed.workerSha, 256 * 1024);
    pinnedFile(fixed.python, fixed.pythonSha, 64 * 1024 * 1024);
    const nonce = randomBytes(16).toString('hex');
    if (signal?.aborted || scope.expires <= now()) throw Error('Kev lease expired before dispatch');
    const receipt = await new Promise((resolve, reject) => {
      const p = spawn(fixed.python, ['-IB', fixed.launcher, '--website-advisory'], {
        cwd: dirname(fixed.launcher), detached:true,
        env: {PATH:'/usr/bin:/bin', HOME:process.env.HOME}, stdio:['pipe','pipe','ignore'],
      });
      let failure, size = 0;
      const chunks = [];
      const stop = () => {
        failure ??= Error('Owned Kev worker held');
        if (p.pid) {
          try { process.kill(-p.pid, 'SIGKILL'); }
          catch (err) { if (err.code !== 'ESRCH') failure = Error('STUDIO_KEV_EXIT_UNVERIFIED'); }
        }
      };
      const timer = setTimeout(stop, Math.max(1, scope.expires - now()));
      signal?.addEventListener('abort', stop, {once:true});
      if (signal?.aborted) stop();
      p.on('error', err => { failure ??= err; });
      p.stdout.on('data', chunk => {
        size += chunk.length;
        if (size > 16384) stop();
        else chunks.push(chunk);
      });
      p.on('close', code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        // Reaping the launcher alone is insufficient: sandbox descendants may
        // still hold resources. Leave the managed lease held on uncertainty.
        if (p.pid) {
          try {
            process.kill(-p.pid, 0);
            stop();
            return reject(Error('STUDIO_KEV_EXIT_UNVERIFIED'));
          } catch (err) {
            if (err.code !== 'ESRCH') return reject(Error('STUDIO_KEV_EXIT_UNVERIFIED'));
          }
        }
        if (failure || code !== 0) return reject(failure ?? Error('Owned Kev worker held'));
        try { resolve(JSON.parse(Buffer.concat(chunks))); } catch { reject(Error('Invalid Kev worker receipt')); }
      });
      p.stdin.on('error', stop);
      p.stdin.end(JSON.stringify({nonce, state: localWebsiteFacts, choices}));
    });
    if (scope.expires <= now() || receipt?.model !== 'kev-0.8b' || receipt?.backend !== 'mlx' ||
        receipt?.rankable !== false || !choices.includes(receipt?.advisory) ||
        receipt?.nonce !== nonce) throw new Error('Unqualified Kev advisory receipt');
    await onAdvisory(Object.freeze({...scope, advisory:receipt.advisory, rankable:false}));
    return {ok:true};
  };
  return signedCheckpoint({ binding, signer, leaseFor, serial, openJev, kev, kevOn:true, now });
}

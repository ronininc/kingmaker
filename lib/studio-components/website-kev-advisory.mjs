import { randomBytes, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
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
export function createWebsiteKevCheckpoint({ binding, signer, leaseFor, serial, openJev, runtime, localWebsiteFacts, onAdvisory, now = Date.now }) {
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
    const receipt = await new Promise((resolve, reject) => {
      const p = execFile(fixed.python, ['-IB', fixed.launcher, '--website-advisory'], {
        cwd: dirname(fixed.launcher), timeout: 65000, maxBuffer: 16 * 1024,
        env: {PATH:'/usr/bin:/bin', HOME:process.env.HOME},
      }, (err, stdout) => {
        if (err) return reject(new Error('Owned Kev worker held'));
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Invalid Kev worker receipt')); }
      });
      p.stdin.on('error', () => {});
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

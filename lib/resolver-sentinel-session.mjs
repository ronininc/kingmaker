import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function startResolverSentinel(root) {
  const state = await mkdtemp('/private/tmp/km-resolver-sentinel-');
  const child = spawn(process.execPath, [join(root, 'native/mesh-sentinel/daemon.mjs'), state, 'resolver-response'], {
    env: { PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  let ended = false;
  const exit = new Promise(resolve => {
    child.once('close', resolve);
    child.once('error', resolve);
  }).then(() => { ended = true; });
  let cleanup;
  const stop = () => cleanup ??= (async () => {
    child.kill();
    const kill = setTimeout(() => child.kill('SIGKILL'), 2_000);
    try { await exit; } finally { clearTimeout(kill); }
    const quarantine = await readdir(join(state, 'quarantine')).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    if (!quarantine.length) await rm(state, { recursive: true, force: true });
  })();
  try {
    let observed = '';
    let timeout;
    await new Promise((resolve, reject) => {
      const fail = () => reject(Error('MEDIA_RESOLVER_SENTINEL_UNAVAILABLE'));
      timeout = setTimeout(fail, 5_000);
      void exit.then(fail);
      child.stdout.on('data', chunk => {
        observed += chunk;
        if (observed.length > 4096) return fail();
        if (observed.includes('"event":"daemon-ready"')) resolve();
      });
    }).finally(() => clearTimeout(timeout));
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    stop,
    async scan(bytes, kind, type, { signal } = {}) {
      signal?.throwIfAborted();
      if (ended || bytes.length > 4 * 1024 * 1024) throw Error('MEDIA_RESOLVER_SENTINEL_INPUT_REFUSED');
      if (kind === 'media' && !/^video\/mp4(?:;|$)/i.test(type ?? '')) throw Error('MEDIA_RESOLVER_SENTINEL_MEDIA_TYPE_REFUSED');
      const extension = kind === 'media' ? '.mp4' : kind === 'html' ? '.html' : '.js';
      const name = randomUUID() + extension;
      const staging = join(state, name);
      await writeFile(staging, bytes, { mode: 0o600, flag: 'wx' });
      await rename(staging, join(state, 'inbox', name));
      const deadline = Date.now() + 10_000;
      while (!ended && Date.now() < deadline) {
        try { return JSON.parse(await readFile(join(state, 'receipts', name + '.json'), 'utf8')); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        await delay(50, undefined, { signal });
      }
      throw Error('MEDIA_RESOLVER_SENTINEL_VERDICT_MISSING');
    },
  };
}

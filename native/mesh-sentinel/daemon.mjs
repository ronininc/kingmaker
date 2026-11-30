// Private spool consumer for source artifacts received from the mesh.
import { lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { connectArmor } from '../../lib/armor-connection.mjs';
import { inspectMeshSource } from '../../lib/mesh-sentinel.mjs';

const root = process.argv[2];
const inbox = join(root, 'inbox');
const receipts = join(root, 'receipts');
const processing = join(root, 'processing');
const quarantine = join(root, 'quarantine');
const connection = connectArmor();
const scanner = connection.modules['scan.mjs'].scanSourceText;
let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
await Promise.all([inbox, receipts, processing].map(dir => mkdir(dir, { mode: 0o700 })));
process.stdout.write(JSON.stringify({ event: 'daemon-ready', pid: process.pid, armor: connection.info.version }) + '\n');

while (!stopping) {
  for (const name of await readdir(inbox)) {
    if (!/^[a-f0-9-]{36}\.js$/.test(name)) continue;
    const pending = join(inbox, name);
    const staged = join(processing, name);
    await rename(pending, staged);
    const events = [];
    try {
      const info = await lstat(staged);
      if (!info.isFile() || info.nlink !== 1 || info.size > 256 * 1024) throw Error('MESH_SPOOL_INPUT_REFUSED');
      const payload = await readFile(staged);
      const allowed = await inspectMeshSource({ payload, scanner, quarantine, record: event => events.push(event) });
      if (allowed) await rename(staged, join(receipts, name));
    } catch (error) {
      events.push({ event: 'flow-held', reason: error.code ?? 'MESH_SCAN_FAILED' });
    }
    const receipt = { detector: 'mesh-sentinel-daemon', pid: process.pid, events };
    const output = join(receipts, name + '.json');
    await writeFile(output + '.tmp', JSON.stringify(receipt), { mode: 0o600, flag: 'wx' });
    await rename(output + '.tmp', output);
  }
  if (!stopping) await delay(50);
}

// Private spool consumer for source artifacts received from the mesh.
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { connectArmor } from '../../lib/armor-connection.mjs';
import { inspectMeshSource } from '../../lib/mesh-sentinel.mjs';

const root = process.argv[2];
const maxBytes = process.argv[3] === 'resolver-response' ? 4 * 1024 * 1024 : 256 * 1024;
const mediaMode = process.argv[3] === 'resolver-response';
let inspectMp4Av1;
if (mediaMode) {
  const module = new URL('../../lib/sentinel-media-policy.mjs', import.meta.url);
  const metadata = JSON.parse(await readFile(new URL('../../lib/sentinel-media-policy-admission.json', import.meta.url), 'utf8'));
  const source = await readFile(module);
  const scan = await readFile(new URL('../../lib/sentinel-media-policy-armor.json', import.meta.url));
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const raw = JSON.parse(scan);
  if (metadata.sha256 !== hash(source) || metadata.scanSha256 !== hash(scan) ||
      raw.target_sha256 !== metadata.sha256 || raw.verdict !== 'pass') {
    throw Error('MESH_MEDIA_POLICY_NOT_ADMITTED');
  }
  ({ inspectMp4Av1 } = await import(module));
}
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
    if (!/^[a-f0-9-]{36}\.(?:js|html|mp4)$/.test(name)) continue;
    const media = name.endsWith('.mp4');
    if (media && !inspectMp4Av1) continue;
    const pending = join(inbox, name);
    const staged = join(processing, name);
    await rename(pending, staged);
    const events = [];
    try {
      const info = await lstat(staged);
      if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) throw Error('MESH_SPOOL_INPUT_REFUSED');
      const payload = await readFile(staged);
      if (media) {
        let inspected;
        try { inspected = inspectMp4Av1(payload, 'video/mp4'); }
        catch (error) {
          const sha256 = createHash('sha256').update(payload).digest('hex');
          await mkdir(quarantine, { recursive: true, mode: 0o700 });
          await rename(staged, join(quarantine, name));
          events.push({ event: 'media-policy-refused', sha256, bytes: payload.length, reason: error.message });
        }
        if (inspected) {
          events.push({ event: 'scanner-verdict', verdict: 'pass', policy: 'mp4-av1-structure/1', ...inspected });
          await rename(staged, join(receipts, name));
          events.push({ event: 'flow-allowed', sha256: inspected.sha256 });
        }
      } else {
        const allowed = await inspectMeshSource({ payload, scanner, quarantine, maxBytes,
          contentKind: name.endsWith('.html') ? 'html' : 'source', record: event => events.push(event) });
        if (allowed) await rename(staged, join(receipts, name));
      }
    } catch (error) {
      events.push({ event: 'flow-held', reason: error.code ?? error.message ?? 'MESH_SCAN_FAILED' });
    }
    const receipt = { detector: 'mesh-sentinel-daemon', pid: process.pid, events };
    const output = join(receipts, name + '.json');
    await writeFile(output + '.tmp', JSON.stringify(receipt), { mode: 0o600, flag: 'wx' });
    await rename(output + '.tmp', output);
  }
  if (!stopping) await delay(50);
}

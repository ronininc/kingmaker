import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';

export async function resolveChatAttachments(state, handles) {
  if (!Array.isArray(handles)) return [];
  const out = [];
  const root = await realpath(state);
  const store = join(root, 'chat-artifacts');
  for (const id of [...new Set(handles)].slice(0, 8)) {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) continue;
    try {
      const dir = join(store, id);
      if (await realpath(dir) !== dir) continue;
      const manifest = join(dir, 'item.json');
      const metadata = await lstat(manifest);
      if (!metadata.isFile() || metadata.size > 2048) continue;
      const { ext } = JSON.parse(await readFile(manifest, 'utf8'));
      if (typeof ext !== 'string' || !/^[a-z0-9]{1,12}$/.test(ext)) continue;
      const file = join(dir, 'payload.' + ext);
      const info = await lstat(file);
      if (info.isFile() && info.uid === process.getuid() && info.size > 0 && info.size <= 256 * 1024 * 1024) out.push(file);
    } catch { /* Unavailable handles are excluded from intake. */ }
  }
  return out;
}

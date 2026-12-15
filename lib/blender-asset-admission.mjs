// An exact method can consume assets the local owner has admitted by digest.
// Method text can choose an admitted ID, never the source path or manifest.
import { constants } from 'node:fs';
import { open, lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { validateAssetManifest } from './film-assets.mjs';

const privateOwner = st => st.uid === process.getuid() && (st.mode & 0o077) === 0;
export function localBlenderAssetAdmission(state) {
  return async methodSha256 => {
    if (!/^[a-f0-9]{64}$/.test(methodSha256 ?? '')) throw Error('BLENDER_ASSET_METHOD_PIN_REQUIRED');
    if (typeof state !== 'string' || !state) return null;
    const dir = join(await realpath(state), 'blender-assets');
    const root = join(dir, methodSha256);
    let st;
    try { st = await lstat(root); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
    if (typeof process.getuid !== 'function' || !st.isDirectory() || !privateOwner(st) || await realpath(root) !== root ||
        !privateOwner(await lstat(dir))) throw Error('BLENDER_ASSETS_NOT_PRIVATE');
    const file = await open(join(root, 'manifest.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || !privateOwner(info) || info.size > 64 * 1024) throw Error('BLENDER_ASSET_MANIFEST_INVALID');
      const bytes = Buffer.alloc(64 * 1024 + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const {bytesRead} = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== info.size) throw Error('BLENDER_ASSET_MANIFEST_CHANGED');
      const data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes.subarray(0, offset)));
      if (data.schema !== 'kingmaker.blender-asset-admission/1' || data.methodSha256 !== methodSha256)
        throw Error('BLENDER_ASSET_METHOD_PIN_MISMATCH');
      return {manifest:validateAssetManifest(data.manifest), assetRoot:root};
    } finally { await file.close(); }
  };
}

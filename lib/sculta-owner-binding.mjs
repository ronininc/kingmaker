// Optional Studio owner admission. Missing enrollment leaves the separately
// approved CLI available; no credentials, package installation or auto-registration.
import { constants } from 'node:fs';
import { open, realpath, lstat } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { createScultaIsolatedRunner } from './sculta-isolated-stdio.mjs';

export async function localScultaMcpBinding(state, approve) {
  if (process.platform !== 'darwin' || !state || typeof approve !== 'function') return null;
  const root = join(await realpath(state), 'sculta');
  const config = join(root, 'owner-binding.json');
  let handle;
  try { handle = await open(config, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let approval;
  const isOwner = st => st.uid === process.getuid() && (st.mode & 0o077) === 0;
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.nlink !== 1 || !isOwner(st) || st.size > 4096 ||
        await realpath(root) !== root || !isOwner(await lstat(root))) throw Error('SCULTA_OWNER_BINDING_NOT_PRIVATE');
    const bytes = Buffer.alloc(4097);
    let n = 0;
    while(n < bytes.length) {
      const { bytesRead } = await handle.read(bytes, n, bytes.length-n, n);
      if(!bytesRead) break;
      n += bytesRead;
    }
    if(n !== st.size) throw Error('SCULTA_OWNER_BINDING_CHANGED');
    approval = JSON.parse(bytes.subarray(0,n));
  } finally { await handle.close(); }
  if (approval?.schema !== 'kingmaker.sculta-owner-binding/1' ||
      approval.release !== '0.4.7' || approval.scope !== 'private-job-geometry-only' ||
      !isAbsolute(approval.nodePath ?? '') || !/^[0-9a-f]{64}$/.test(approval.nodeSha256 ?? ''))
    throw Error('SCULTA_OWNER_BINDING_INVALID');
  const runner = createScultaIsolatedRunner({
    packageRoot:join(root,'0.4.7','package'), nodePath:approval.nodePath, nodeSha256:approval.nodeSha256,
  });
  return async ({cwd,source}) => {
    const accepted = await approve({tool:'sculta-mcp',path:approval.nodePath,args:['generate one local primitive and write part.glb in this job workspace']});
    if(accepted !== true) throw Error('SCULTA_MCP_SCOPE_NOT_APPROVED');
    return runner({cwd,source});
  };
}

// Owned connector for an independently installed, operator-admitted Sculta CLI.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_GLB = 16 * 1024 * 1024;
const receipts = new WeakMap();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw Error('sculta: ' + message); };

function dimension(n) {
  if (!Number.isFinite(n) || n < 0.01 || n > 20) fail('dimensions must be numbers from 0.01 to 20 meters');
  return n.toFixed(5);
}

// Only generated primitives; never pass through pipe source, load/import,
// shell, expressions, paths, or network options supplied by a request.
export function scultaPlan({ shape, size } = {}) {
  if (shape === 'box' && Array.isArray(size) && size.length === 3)
    return 'part = box(' + size.map(dimension).join(', ') + ')\n';
  if (shape === 'cylinder' && Array.isArray(size) && size.length === 2)
    return 'part = cyl(' + size.map(dimension).join(', ') + ')\n';
  return fail('choose box [width, depth, height] or cylinder [radius, height]');
}

async function readGeometry(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size < 20 || info.size > MAX_GLB) fail('invalid geometry file bounds');
    const bytes = Buffer.alloc(info.size);
    let done = 0;
    while (done < bytes.length) {
      const { bytesRead } = await file.read(bytes, done, bytes.length - done, done);
      if (!bytesRead) fail('incomplete geometry file');
      done += bytesRead;
    }
    if ((await file.read(Buffer.alloc(1), 0, 1, done)).bytesRead) fail('geometry file grew during read');
    if (bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== done)
      fail('expected a GLB 2.0 artifact');
    return bytes;
  } finally { await file.close(); }
}

export async function generateScultaGeometry({ workDir, shape, size, toolRunner, scultaMcpRunner } = {}) {
  if (typeof scultaMcpRunner !== 'function' && typeof toolRunner !== 'function') fail('install and admit Sculta through the selected tool registry first');
  const source = scultaPlan({ shape, size });
  const directory = await mkdtemp(join(await realpath(workDir), 'sculta-'));
  await writeFile(join(directory, 'part.sculta'), source, { flag: 'wx', mode: 0o400 });
  const ranMcp = typeof scultaMcpRunner === 'function' && await scultaMcpRunner({cwd:directory,source}) !== false;
  if (!ranMcp) {
    if (typeof toolRunner !== 'function') fail('the approved Sculta tool is not configured');
    const outcome = await toolRunner({
      tool: 'sculta', args: ['eval', '--strict', '--unit', 'm', '--out', 'part.glb', 'part.sculta'],
      cwd: directory, readOnly: false, timeoutMs: 30_000, noArgPrefix: true,
    });
    if (outcome?.refused) fail(outcome.refused);
    if (outcome?.exitCode !== 0 || outcome.cancelled) fail('strict geometry generation did not complete');
  }
  const path = join(directory, 'part.glb');
  const bytes = await readGeometry(path);
  const result = Object.freeze({ schema: 'kingmaker.sculta-geometry/1', transport: ranMcp ? 'mcp' : 'cli', path, sourceSha256: sha(source), sha256: sha(bytes), bytes: bytes.length });
  receipts.set(result, directory);
  return result;
}

export async function scultaGeometryBytes(receipt, workDir) {
  const directory = receipts.get(receipt);
  if (!directory || await realpath(workDir) !== directory) fail('geometry must come from this same admitted job');
  const bytes = await readGeometry(receipt.path);
  if (bytes.length !== receipt.bytes || sha(bytes) !== receipt.sha256) fail('geometry changed before Blender import');
  return bytes;
}

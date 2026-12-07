import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { connectArmor } from './armor-connection.mjs';
import { checkIntegrity } from './integrity.mjs';
import { inspectMeshSource } from './mesh-sentinel.mjs';
import { openSharing } from './sharing.mjs';

const run = promisify(execFile);
const pinnedBase = '08e2151fa02de28a5d6a312b3d575692bf147ad7';
const stagedRoot = fileURLToPath(new URL('./openmontage-scan-inputs/', import.meta.url));
const executable = /\.(?:py|mjs|cjs|js|jsx|ts|tsx|sh|bash|zsh|html|htm|ps1|cmd|bat|go|rs|rb|lua|php|wasm)$/i;

export async function scanOpenMontageEgress({ repository, state, runtimeHome }) {
  const integrity = await checkIntegrity();
  if (integrity.state !== 'official') throw Error('OPENMONTAGE_OFFICIAL_BUNDLE_REQUIRED');
  if (!openSharing({ state }).mayShare()) throw Error('OPENMONTAGE_SHARING_OPT_IN_REQUIRED');
  if (!repository || !isAbsolute(repository)) throw Error('OPENMONTAGE_ABSOLUTE_REPOSITORY_REQUIRED');
  const root = await realpath(repository);
  const git = async (...args) => (await run('/usr/bin/git', ['-C', root, ...args],
    { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })).stdout;
  if ((await git('rev-parse', 'HEAD')).trim() !== pinnedBase) throw Error('OPENMONTAGE_BASE_REVISION_CHANGED');
  const paths = (await git('ls-tree', '-rz', '--name-only', pinnedBase)).split('\0')
    .filter(path => executable.test(path));
  if (!paths.length) throw Error('OPENMONTAGE_EMPTY_SCAN');
  const staged = JSON.parse(await readFile(join(stagedRoot, 'index.json'), 'utf8'));
  if (staged.schema !== 'kingmaker.openmontage-staged-source/1' || staged.baseRevision !== pinnedBase ||
      !Array.isArray(staged.files) || !staged.files.length ||
      new Set(staged.files.map(entry => entry.path)).size !== staged.files.length ||
      staged.files.some(entry => !paths.includes(entry.path) || !/^[a-f0-9]{64}$/.test(entry.sha256))) {
    throw Error('OPENMONTAGE_STAGED_SOURCE_INDEX_INVALID');
  }
  const stagedByPath = new Map(staged.files.map(entry => [entry.path, entry.sha256]));

  const armor = connectArmor();
  const dir = join(runtimeHome, 'data', 'artifacts', 'openmontage-egress-' + randomUUID());
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const files = [];
  for (const path of paths) {
    const target = join(root, path);
    const events = [];
    try {
      const resolved = await realpath(target);
      const info = await lstat(target);
      if (target !== resolved || !resolved.startsWith(root + sep) || !info.isFile()) {
        throw Error('OPENMONTAGE_SOURCE_PATH_REFUSED');
      }
      if (info.size > 4 * 1024 * 1024) throw Error('MESH_SOURCE_SIZE_REFUSED');
      let bytes = await readFile(resolved);
      if (bytes.length !== info.size) throw Error('OPENMONTAGE_SOURCE_CHANGED_DURING_SCAN');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const stagedHash = stagedByPath.get(path);
      if (stagedHash !== undefined) {
        const packaged = await readFile(join(stagedRoot, 'files', path));
        if (stagedHash !== sha256 || createHash('sha256').update(packaged).digest('hex') !== stagedHash) {
          throw Error('OPENMONTAGE_STAGED_SOURCE_DRIFT');
        }
        bytes = packaged;
      }
      const source = stagedHash ? 'packaged' : 'checkout';

      try {
        const admitted = await inspectMeshSource({
          payload: bytes, openMontagePath: path,
          scanner: armor.modules['scan.mjs'].scanSourceText,
          quarantine: join(dir, 'quarantine'),
          record: event => events.push(event),
          contentKind: /\.html?$/i.test(path) ? 'html' : 'source',
        });
        const exempt = events.some(event => event.event === 'flow-allowed-by-exemption');
        files.push({ path, sha256, bytes: bytes.length, source, verdict: admitted ? (exempt ? 'exempt' : 'pass') : 'held', events });
      } catch (error) {
        files.push({ path, sha256, bytes: bytes.length, source, verdict: 'refused', reason: error.message, events });
      }
    } catch (error) {
      files.push({ path, verdict: 'refused', reason: error.message, events });
    }
  }
  const counts = Object.fromEntries(['pass', 'exempt', 'held', 'refused']
    .map(verdict => [verdict, files.filter(file => file.verdict === verdict).length]));
  const receipt = { schema: 'kingmaker.openmontage-egress/1', at: new Date().toISOString(),
    integrity, repository: root, baseRevision: pinnedBase, scannerVersion: armor.info.version,
    counts, verdict: counts.held || counts.refused ? 'held' : 'pass', files };
  const output = join(dir, 'egress-receipt.json');
  await writeFile(output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return { ...receipt, output };
}

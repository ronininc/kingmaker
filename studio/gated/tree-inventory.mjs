// Exact file inventories: a Blender runtime, a candidate payload, or release
// inputs. Records path, size, mode and digest; compares; never fixes or runs.
import { lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { join, posix } from 'node:path';
import { canonical, sha256 } from './owner-gate.mjs';

export function inventoryTree(root, { maxFiles = 50_000 } = {}) {
  const files = [];
  const walk = rel => {
    for (const name of readdirSync(join(root, rel)).sort()) {
      const path = rel ? `${rel}/${name}` : name, full = join(root, path), st = lstatSync(full);
      if (st.isDirectory()) walk(path);
      else if (st.isSymbolicLink()) {
        const target = readlinkSync(full), landed = posix.normalize(posix.join(posix.dirname(path), target));
        if (target.startsWith('/') || landed === '..' || landed.startsWith('../')) throw Error(`INVENTORY_LINK_ESCAPES ${path}`);
        files.push({ path, link: target });
      } else if (st.isFile()) files.push({ path, size: st.size, executable: Boolean(st.mode & 0o111), sha256: sha256(readFileSync(full)) });
      else throw Error(`INVENTORY_UNSUPPORTED_ENTRY ${path}`);
      if (files.length > maxFiles) throw Error('INVENTORY_TOO_LARGE');
    }
  };
  walk(''); files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { schema: 'kingmaker.tree-inventory/1', count: files.length, files, treeSha256: sha256(canonical(files)) };
}
export function compareInventory(expected, actual) {
  const map = inv => new Map(inv.files.map(f => [f.path, canonical(f)])), want = map(expected), have = map(actual);
  const missing = [...want.keys()].filter(p => !have.has(p)), added = [...have.keys()].filter(p => !want.has(p));
  const changed = [...want.keys()].filter(p => have.has(p) && have.get(p) !== want.get(p));
  return { ok: !missing.length && !added.length && !changed.length, missing, added, changed };
}
/** Blender packaging check: the named programs are present and executable, and data files did not gain an executable bit. */
export function checkBlenderRuntime(inventory, { version, executable = 'blender' }) {
  if (!/^\d+\.\d+$/.test(version ?? '')) throw Error('BLENDER_VERSION_REQUIRED');
  const problems = [], at = path => inventory.files.find(f => f.path === path), under = `${version}/`;
  if (!at(executable)?.executable) problems.push(`missing executable: ${executable}`);
  for (const folder of ['scripts', 'datafiles', 'python']) if (!inventory.files.some(f => f.path.startsWith(`${under}${folder}/`))) problems.push(`missing runtime folder: ${under}${folder}`);
  for (const f of inventory.files) if (f.executable && /\.(blend|json|png|exr|txt|md)$/.test(f.path)) problems.push(`data file is executable: ${f.path}`);
  return { ok: !problems.length, problems, treeSha256: inventory.treeSha256 };
}

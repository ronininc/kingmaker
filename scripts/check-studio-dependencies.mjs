import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, lstatSync } from 'node:fs';
import { resolve, sep, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ids = ['open-jev', 'kev', 'hermes', 'openbot', 'solomon-iteration'];
const hash = data => createHash('sha256').update(data).digest('hex');
export function checkStudioDependencies(root = ROOT) {
  const base = realpathSync(root);
  const m = JSON.parse(readFileSync(resolve(base, 'catalog/studio-dependencies.json'), 'utf8'));
  const complete = Array.isArray(m.dependencies) && m.dependencies.length === ids.length &&
    ids.every(id => m.dependencies.filter(d => d.id === id).length === 1);
  if (m.schema !== 'kingmaker.studio-dependencies/1' || !complete) throw Error('invalid Studio dependency inventory');
  const results = m.dependencies.map(d => {
    // admitted: pinned owned code that runs only with a local binding receipt. excluded: pinned owned code that the
    // payload does not carry at all (a missing external binding, e.g. no trusted native broker).
    const admitted = d.state === 'admitted' && Boolean(d.provenance);
    const excluded = d.state === 'excluded' && Boolean(d.reason);
    if (!Array.isArray(d.files) || !d.files.length)
      return {id:d.id, ok:false, reason:d.reason || 'Dependency not admitted'};
    for (const item of d.files) {
      const path = item?.file;
      if (!/^(lib|vendor|core|catalog)\/[A-Za-z0-9._/-]+$/.test(path ?? '') ||
          path.split('/').some(s => !s || s === '.' || s === '..') ||
          /(^|\/)(governance|ui|\.git)(\/|$)/i.test(path) || !/^[a-f0-9]{64}$/.test(item.sha256 ?? ''))
        return {id:d.id, ok:false, reason:'Invalid public payload path or digest'};
      try {
        const full = resolve(base, path);
        if (!full.startsWith(base + sep) || full !== realpathSync(full) || !lstatSync(full).isFile() ||
            hash(readFileSync(full)) !== item.sha256)
          return {id:d.id, ok:false, reason:'Missing or changed pinned artifact'};
      } catch { return {id:d.id, ok:false, reason:'Missing or changed pinned artifact'}; }
    }
    if (excluded) return {id:d.id, ok:true, excluded:true, files:d.files.length};
    if (!admitted) return {id:d.id, ok:false, sourceFiles:d.files.length, reason:d.reason || 'Dependency not admitted'};
    return {id:d.id, ok:true, files:d.files.length};
  });
  return {ok:results.every(r=>r.ok), results};
}
/** Files of excluded dependencies: the studio payload build leaves these out of the tar. */
export function excludedStudioFiles(root = ROOT) {
  const base = realpathSync(root);
  const m = JSON.parse(readFileSync(resolve(base, 'catalog/studio-dependencies.json'), 'utf8'));
  return (m.dependencies ?? []).filter(d => d.state === 'excluded').flatMap(d => (d.files ?? []).map(f => f.file));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = checkStudioDependencies();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

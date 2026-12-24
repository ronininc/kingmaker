// Read-only project watch and the readiness catalog. A stage is proven only when
// its evidence file exists now and still has the recorded digest.
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { sha256 } from './owner-gate.mjs';

const label = value => typeof value === 'string' && /^[a-z][a-z0-9-]{1,60}$/.test(value);
function digestOf(root, path) {
  const base = realpathSync(root), full = resolve(base, path);
  if (!full.startsWith(base + sep) || realpathSync(join(full, '..')) !== resolve(full, '..')) throw Error('EVIDENCE_PATH_REFUSED');
  const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try { const st = fstatSync(fd); if (!st.isFile() || st.size > 64 * 1024 * 1024) throw Error('EVIDENCE_PATH_REFUSED'); return { sha256: sha256(readFileSync(fd)), modifiedAt: st.mtimeMs }; }
  finally { closeSync(fd); }
}
export function observeStages({ root, stages, now = Date.now, staleAfterMs = 24 * 3600_000 }) {
  if (!Array.isArray(stages) || !stages.length || stages.length > 64 || new Set(stages.map(s => s?.id)).size !== stages.length) throw Error('STAGES_INVALID');
  const rows = stages.map(stage => {
    if (!label(stage.id) || !/^[a-f0-9]{64}$/.test(stage.sha256 ?? '') || typeof stage.evidence !== 'string') return { id: String(stage?.id), state: 'no-verifiable-evidence' };
    let seen;
    try { seen = digestOf(root, stage.evidence); } catch (error) { return { id: stage.id, state: error.code === 'ENOENT' ? 'evidence-missing' : 'evidence-refused' }; }
    if (seen.sha256 !== stage.sha256) return { id: stage.id, state: 'evidence-changed' };
    return { id: stage.id, state: now() - seen.modifiedAt > staleAfterMs ? 'proven-but-stale' : 'proven' };
  });
  const next = rows.find(r => r.state !== 'proven');
  return { schema: 'kingmaker.stage-watch/1', stages: rows, ready: !next, firstOpenStage: next?.id ?? null };
}

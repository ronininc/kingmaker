// One tool request as a transaction: exact pin -> owner gate -> fetch -> digest
// -> inspection -> atomic staging. Staged means "bytes are here and match". It
// never means installed, executable, registered or enabled.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exactKeys, sha256 } from './owner-gate.mjs';

export const MAX_TOOL_BYTES = 64 * 1024 * 1024;
export function checkedToolRequest(value) {
  if (!exactKeys(value, ['tool', 'version', 'source', 'sha256', 'bytes', 'purpose']) ||
      !/^[a-z0-9][a-z0-9-]{1,47}$/.test(value.tool) || !/^\d+\.\d+\.\d+(?:-[a-z0-9.]{1,32})?$/.test(value.version) ||
      !/^[a-f0-9]{64}$/.test(value.sha256) || !Number.isSafeInteger(value.bytes) || value.bytes < 1 || value.bytes > MAX_TOOL_BYTES ||
      typeof value.purpose !== 'string' || !value.purpose.trim() || value.purpose.length > 300) throw Error('TOOL_REQUEST_INVALID');
  const url = new URL(value.source);
  if (!['https:', 'file:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('TOOL_SOURCE_INVALID');
  return Object.freeze({ ...value });
}
/** The handler for 'tool-acquire'. fetchBytes and inspect belong to the owner runtime. */
export function createToolAcquisition({ stageRoot, fetchBytes, inspect }) {
  if (typeof fetchBytes !== 'function' || typeof inspect !== 'function') throw Error('TOOL_ACQUISITION_UNBOUND');
  return async (subject, gateReceipt) => {
    const want = checkedToolRequest(subject);
    if (gateReceipt?.action !== 'tool-acquire') throw Error('OWNER_APPROVAL_REQUIRED');
    const final = join(stageRoot, `${want.tool}-${want.version}`), work = join(stageRoot, `.pending-${randomBytes(8).toString('hex')}`);
    if (existsSync(final)) throw Error('TOOL_VERSION_ALREADY_STAGED');
    mkdirSync(work, { recursive: true, mode: 0o700 });
    try {
      const bytes = await fetchBytes(want.source, { maxBytes: want.bytes });
      if (!Buffer.isBuffer(bytes) || bytes.length !== want.bytes || sha256(bytes) !== want.sha256) throw Error('TOOL_BYTES_DO_NOT_MATCH_APPROVAL');
      const artifact = join(work, 'artifact');
      writeFileSync(artifact, bytes, { mode: 0o400 });
      const verdict = await inspect(artifact);
      if (verdict?.verdict !== 'clean') throw Error(`TOOL_INSPECTION_REFUSED_${String(verdict?.verdict ?? 'missing').toUpperCase().slice(0, 24)}`);
      writeFileSync(join(work, 'record.json'), JSON.stringify({ schema: 'kingmaker.staged-tool/1', ...want, inspection: 'clean',
        approvalNonce: gateReceipt.nonce, state: 'staged-not-registered' }, null, 1), { mode: 0o400 });
      renameSync(work, final);
    } catch (error) { rmSync(work, { recursive: true, force: true }); throw error; }
    return { tool: want.tool, version: want.version, sha256: want.sha256, state: 'staged-not-registered' };
  };
}

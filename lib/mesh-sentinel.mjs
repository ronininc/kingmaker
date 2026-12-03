// Internal flow gate. A caller receives bytes only after a verified scanner pass.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function inspectMeshSource({ payload, scanner, quarantine, record, maxBytes = 256 * 1024, contentKind = 'source' }) {
  if (!Buffer.isBuffer(payload) || payload.length === 0 || payload.length > Math.min(maxBytes, 4 * 1024 * 1024)) {
    throw Error('MESH_SOURCE_SIZE_REFUSED');
  }
  if (contentKind !== 'source' && contentKind !== 'html') throw Error('MESH_CONTENT_KIND_REFUSED');
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(payload);
  const scan = await scanner(text, contentKind === 'html' ? 'mesh-transit.html' : 'mesh-transit.js', sha256);
  if (scan?.format !== 'scripture-armor-scan/1' || scan.target_sha256 !== sha256 ||
      scan.target_class !== 'source' || !['pass', 'warn', 'critical'].includes(scan.verdict)) {
    throw Error('MESH_SCANNER_RECEIPT_INVALID');
  }
  await record({ event: 'scanner-verdict', sha256, contentKind, bytes: payload.length,
    policy: scan.format, verdict: scan.verdict,
    findings: scan.findings?.map(({ rule, severity, detail }) => ({ rule, severity, detail })) });
  if (scan.verdict === 'pass' && scan.counts?.critical === 0 && scan.counts?.high === 0) {
    await record({ event: 'flow-allowed', sha256 });
    return payload;
  }
  await mkdir(quarantine, { recursive: true, mode: 0o700 });
  try {
    await writeFile(join(quarantine, sha256), payload, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  await record({ event: 'flow-contained', sha256, verdict: scan.verdict });
  return null;
}

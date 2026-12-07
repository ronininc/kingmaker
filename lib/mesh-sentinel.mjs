// Internal flow gate. A caller receives bytes only after a verified scanner pass.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function inspectMeshSource({ payload, scanner, quarantine, record, maxBytes = 256 * 1024, contentKind = 'source', openMontagePath = null }) {
  if (!Buffer.isBuffer(payload)) throw Error('MESH_SOURCE_SIZE_REFUSED');
  if (contentKind !== 'source' && contentKind !== 'html') throw Error('MESH_CONTENT_KIND_REFUSED');
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const sizeRefused = payload.length === 0 || payload.length > Math.min(maxBytes, 4 * 1024 * 1024);
  const review = openMontagePath === null ? null
    : JSON.parse(await readFile(new URL('./openmontage-egress-exemptions.json', import.meta.url), 'utf8'));
  const exemption = review?.schema === 'kingmaker.openmontage-egress-exemptions/1'
    ? review.entries.find(row => row.path === openMontagePath && row.sha256 === sha256) : null;
  const acceptExemption = async rules => {
    if (!exemption || !rules.length || !rules.every(rule => exemption.rules.includes(rule))) return false;
    await record({ event: 'flow-allowed-by-exemption', sha256, path: openMontagePath, rules, reason: exemption.reason });
    return true;
  };
  if (sizeRefused) {
    if (await acceptExemption(['MESH_SOURCE_SIZE_REFUSED'])) return payload;
    throw Error('MESH_SOURCE_SIZE_REFUSED');
  }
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
  const rules = scan.findings?.filter(finding => finding.severity !== 'info').map(finding => finding.rule) ?? [];
  if (await acceptExemption([...new Set(rules)])) return payload;
  await mkdir(quarantine, { recursive: true, mode: 0o700 });
  try {
    await writeFile(join(quarantine, sha256), payload, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  await record({ event: 'flow-contained', sha256, verdict: scan.verdict });
  return null;
}

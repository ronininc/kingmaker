import { createHash } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isResolverExecutableAdmitted } from '../lib/resolver-admission.mjs';

const [recordPath, bin] = process.argv.slice(2);
if (!recordPath || !bin) throw Error('Usage: node scripts/project-resolver-admission.mjs RECORD BIN');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const recordBytes = await readFile(recordPath);
const record = JSON.parse(recordBytes);
const scan = record.armorScan;
if (!scan || typeof scan.receipt !== 'string' || basename(scan.receipt) !== scan.receipt) {
  throw Error('Missing or invalid worker scan receipt reference');
}
const scanBytes = await readFile(join(dirname(recordPath), scan.receipt));
const receipt = JSON.parse(scanBytes);
const hash = sha256(await readFile(join(bin, 'obscura-worker')));
if (sha256(scanBytes) !== scan.receiptSha256 || receipt.target_sha256 !== hash ||
    scan.verdict !== receipt.verdict || scan.counts?.high !== receipt.counts?.high ||
    scan.counts?.critical !== receipt.counts?.critical || !Array.isArray(receipt.findings)) {
  throw Error('Worker scan receipt does not match the admission record and staged worker');
}
const highFindingIndexes = receipt.findings.flatMap((finding, index) => finding.severity === 'high' ? [index] : []);
const entry = {
  admission: record.admission,
  target_sha256: record.candidateSha256,
  counts: receipt.counts,
  verdict: receipt.verdict,
  admissionRecordSha256: sha256(recordBytes),
  scanReceiptSha256: scan.receiptSha256,
  highFindingDispositions: record.highFindingDispositions ?? [],
};
if (!isResolverExecutableAdmitted(entry, hash) ||
    highFindingIndexes.length !== entry.counts.high ||
    !entry.highFindingDispositions.every(item => highFindingIndexes.includes(item.findingIndex))) {
  throw Error('Worker admission is incomplete: exact scan has '+highFindingIndexes.length+
    ' high findings and the record must disposition each by zero-based scan finding index');
}

const manifestPath = join(bin, 'obscura-admission.json');
const scratch = join(bin, '.obscura-admission.' + process.pid + '.json');
await writeFile(scratch, JSON.stringify({ 'obscura-worker': entry }, null, 2) + '\n', { flag: 'wx' });
try {
  await rename(scratch, manifestPath);
} finally {
  await rm(scratch, { force: true });
}

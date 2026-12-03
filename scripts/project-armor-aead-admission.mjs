import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [binary, receipt, records, projection] = process.argv.slice(2);
if (!projection) throw Error('Usage: project-armor-aead-admission BINARY ARMOR_RECEIPT RECORDS PROJECTION');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = await readFile(binary);
const raw = await readFile(receipt);
const scan = JSON.parse(raw);
const sha256 = hash(bytes);
assert.equal(scan.target_sha256, sha256);
assert.equal(scan.verdict, 'pass');
for (const severity of ['critical', 'high', 'medium', 'low']) assert.equal(scan.counts[severity], 0);
assert.equal(bytes.readUInt32LE(0), 0xfeedfacf);
assert.equal(bytes.readUInt32LE(4), 0x0100000c);
const record = {
  component: 'kingmaker-armor-aead', platform: 'darwin', arch: 'arm64', sha256,
  size: bytes.length, decision: 'admitted', verdict: scan.verdict,
  armorVersion: '1.2.10', scanSha256: hash(raw), counts: scan.counts,
};
const recordPath = join(records, sha256 + '.admission.json');
const scanPath = join(records, sha256 + '.armor.json');
const serialize = value => JSON.stringify(value, null, 2) + '\n';
await writeFile(scanPath, raw, { flag: 'wx' });
await writeFile(recordPath, serialize(record), { flag: 'wx' });
const filed = JSON.parse(await readFile(recordPath, 'utf8'));
const filedScan = await readFile(scanPath);
assert.equal(filed.scanSha256, hash(filedScan));
const {component, platform, arch, size} = filed;
await writeFile(join(projection, 'pin.json'), serialize({component, platform, arch, sha256: filed.sha256, size}), {flag:'wx'});
await writeFile(join(projection, 'admission.json'), serialize(filed), {flag:'wx'});
await writeFile(join(projection, 'armor-receipt.json'), filedScan, {flag:'wx'});
console.log(recordPath);

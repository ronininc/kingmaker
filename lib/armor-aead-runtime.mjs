import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../vendor/armor-crypto/', import.meta.url);
const runtime = fileURLToPath(new URL('kingmaker-armor-aead', root));
let verified = false;

function verifyRuntime() {
  const pin = JSON.parse(readFileSync(new URL('pin.json', root), 'utf8'));
  const admission = JSON.parse(readFileSync(new URL('admission.json', root), 'utf8'));
  if (pin.platform !== process.platform || pin.arch !== process.arch ||
      pin.sha256 !== admission.sha256 || admission.decision !== 'admitted' ||
      !/^[a-f0-9]{64}$/.test(pin.sha256 ?? '')) throw Error('ARMOR_AEAD_RUNTIME_NOT_ADMITTED');
  const receipt = readFileSync(new URL('armor-receipt.json', root));
  if (createHash('sha256').update(receipt).digest('hex') !== admission.scanSha256 ||
      JSON.parse(receipt).target_sha256 !== pin.sha256) throw Error('ARMOR_AEAD_RUNTIME_SCAN_MISMATCH');
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(256 * 1024);
  const fd = openSync(runtime, 'r');
  try {
    for (let size; (size = readSync(fd, buffer)) > 0;) hash.update(buffer.subarray(0, size));
  } finally { closeSync(fd); }
  if (hash.digest('hex') !== pin.sha256) throw Error('ARMOR_AEAD_RUNTIME_PIN_MISMATCH');
  verified = true;
}

export function packagedAead(operation, key, nonce, bytes) {
  if (key.length !== 32 || nonce.length !== 12 || bytes.length > 64 * 1024 * 1024) throw Error('ARMOR_AEAD_FRAME_LIMIT');
  if (!verified) {
    try { verifyRuntime(); }
    catch (error) {
      if (error.code === 'ENOENT') throw Error('ARMOR_AEAD_RUNTIME_NOT_ADMITTED');
      throw error;
    }
  }
  const frame = Buffer.concat([Buffer.from([operation]), key, nonce, bytes]);
  try {
    const result = spawnSync(runtime, [], {
      input: frame, stdio: ['pipe', 'pipe', 'ignore'], env: {}, timeout: 15_000,
      maxBuffer: bytes.length + 16,
    });
    const expectedSize = bytes.length + (operation === 1 ? 16 : -16);
    if (result.status !== 0 || result.stdout?.length !== expectedSize) throw Error('ARMOR_AEAD_RUNTIME_FAILED');
    return result.stdout;
  } finally { frame.fill(0); }
}

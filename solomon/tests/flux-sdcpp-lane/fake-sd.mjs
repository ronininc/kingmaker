#!/usr/bin/env node
// FAKE stable-diffusion.cpp binary for tests/flux-sdcpp-lane. It is NOT a model: it checks that it was invoked
// with a well-formed FLUX.1-schnell argv (all four component files present, schnell sampling contract, sizes
// that are multiples of 64), records the argv, and writes a deterministic gradient PNG of the requested size.
// Any contract violation exits non-zero WITHOUT writing an image, so a malformed invocation cannot pass.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const argv = process.argv.slice(2);
const log = process.env.FAKE_SD_LOG;
if (log) appendFileSync(log, `${JSON.stringify(argv)}\n`);
const value = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const fail = (msg) => { process.stderr.write(`fake-sd: ${msg}\n`); process.exit(2); };

for (const flag of ['--diffusion-model', '--clip_l', '--t5xxl', '--vae']) {
  const p = value(flag);
  if (!p) fail(`missing ${flag}`);
  if (!existsSync(p)) fail(`${flag} file not found: ${p}`);
}
if (value('--cfg-scale') !== '1.0') fail('FLUX schnell needs --cfg-scale 1.0');
if (value('--sampling-method') !== 'euler') fail('FLUX schnell needs --sampling-method euler');
const steps = Number(value('--steps'));
if (!Number.isInteger(steps) || steps < 1 || steps > 8) fail(`bad --steps ${value('--steps')}`);
const width = Number(value('-W')); const height = Number(value('-H'));
if (!(width > 0 && height > 0 && width % 64 === 0 && height % 64 === 0)) fail(`size must be multiples of 64, got ${width}x${height}`);
const prompt = value('-p');
if (!prompt) fail('missing -p prompt');
const seed = Number(value('--seed'));
if (!Number.isInteger(seed) || seed < 0) fail('bad --seed');
const out = value('-o');
if (!out) fail('missing -o');
if (argv.includes('-M') || argv.includes('-m')) fail('FLUX must not be loaded as a single -m checkpoint');

// FAKE_SD_CRASH_AFTER_PARTIAL=1: the real failure shape — sd.cpp starts writing the image, then dies (OOM kill,
// timeout, crash) and exits non-zero, leaving a truncated PNG at -o. The lane must not leave it behind.
if (process.env.FAKE_SD_CRASH_AFTER_PARTIAL === '1') {
  writeFileSync(out, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]));
  process.stderr.write('fake-sd: simulated crash after a partial write\n');
  process.exit(9);
}

const sleepMs = Number(process.env.FAKE_SD_SLEEP_MS || 0);
if (sleepMs > 0) await new Promise((r) => setTimeout(r, sleepMs));

// Deterministic RGB gradient seeded by --seed, encoded as a real PNG (IHDR/IDAT/IEND with CRCs).
const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'ascii'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const raw = Buffer.alloc((width * 3 + 1) * height);
for (let y = 0; y < height; y += 1) {
  raw[y * (width * 3 + 1)] = 0;
  for (let x = 0; x < width; x += 1) {
    const o = y * (width * 3 + 1) + 1 + x * 3;
    raw[o] = (x * 255 / width + seed) & 0xff; raw[o + 1] = (y * 255 / height) & 0xff; raw[o + 2] = (seed >>> 8) & 0xff;
  }
}
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
writeFileSync(out, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));

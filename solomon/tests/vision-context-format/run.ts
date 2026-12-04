#!/usr/bin/env tsx
// Proves the vision lane normalises any bounded frame to JPEG before the local
// VLM sees it. Measured 2026-08-03: moondream (Apache-2.0) via Ollama returns
// garbage on PNG base64 input but reads JPEG correctly, so an un-normalised PNG
// upload silently produced a useless description. Fixtures are fixed base64 so the
// test imports only the helper (no image lib, no route graph).
import { normalizeToJpegBase64 } from '../../server/src/runtime/image-normalize.js';

// 4x4 solid frames produced by sharp (png() / jpeg()).
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWO4JCICRwzEcQCiYw+hV+FPhgAAAABJRU5ErkJggg==';
const JPG_B64 = '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAEAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAL/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAB//EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AIAHQpf/2Q==';

const results: { test: string; pass: boolean; detail: string }[] = [];
function check(test: string, cond: boolean, detail: string): void {
  results.push({ test, pass: cond, detail });
  console.log(`  ${cond ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}
function isJpeg(b64: string): boolean {
  const b = Buffer.from(b64, 'base64');
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  VISION-CONTEXT IMAGE NORMALISATION');
  console.log('============================================================\n');

  check('VCF-01 source frame really is a PNG (magic 89504e47)',
    Buffer.from(PNG_B64, 'base64').subarray(0, 4).toString('hex') === '89504e47', 'source=PNG');

  const outPng = await normalizeToJpegBase64(PNG_B64);
  check('VCF-02 a PNG frame is transcoded to JPEG before the VLM (the moondream garbage-on-PNG fix)',
    !!outPng && isJpeg(outPng), outPng ? `out magic ${Buffer.from(outPng, 'base64').subarray(0, 3).toString('hex')}` : 'null');

  const outJpg = await normalizeToJpegBase64(JPG_B64);
  check('VCF-03 a JPEG frame passes through as a valid JPEG', !!outJpg && isJpeg(outJpg), outJpg ? 'ok' : 'null');

  const notImage = Buffer.from('this is plainly not an image').toString('base64');
  check('VCF-04 non-image bytes fail closed to null (route -> INVALID_BOUNDED_IMAGE)',
    (await normalizeToJpegBase64(notImage)) === null, 'non-image -> null');
  check('VCF-05 empty input fails closed to null', (await normalizeToJpegBase64('')) === null, 'empty -> null');

  const passed = results.filter((r) => r.pass).length;
  console.log(`\n  VISION-CONTEXT FORMAT: ${passed}/${results.length} PASSED | ${results.length - passed} FAILED\n`);
  if (passed !== results.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });

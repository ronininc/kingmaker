#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { parseModelFileManifest, DEFAULT_MANIFEST_LIMITS } from '../../server/src/runtime/codegen-file-manifest.js';

const NL = String.fromCharCode(10);
const FENCE = String.fromCharCode(96, 96, 96); // ```
const NUL = String.fromCharCode(0);

function main(): void {
  let passed = 0;

  // CFM-01: a plain [{path,content}] array parses into safe files.
  const valid = JSON.stringify([
    { path: 'src/index.js', content: 'console.log(1);' },
    { path: 'package.json', content: '{"name":"x"}' },
  ]);
  const r1 = parseModelFileManifest(valid);
  assert.equal(r1.ok, true);
  if (r1.ok) {
    assert.equal(r1.files.length, 2);
    assert.deepEqual(r1.files.map((f) => f.path), ['src/index.js', 'package.json']);
    assert.equal(r1.files[0].content, 'console.log(1);');
  }
  console.log('PASS CFM-01 plain [{path,content}] array parses into safe files');
  passed += 1;

  // CFM-02: the {files:[...]} object form is accepted too.
  const objForm = JSON.stringify({ files: [{ path: 'a.txt', content: 'hi' }] });
  const r2 = parseModelFileManifest(objForm);
  assert.equal(r2.ok, true);
  console.log('PASS CFM-02 {files:[...]} object form is accepted');
  passed += 1;

  // CFM-03: a ```json fenced response is unwrapped and parsed.
  const fenced = FENCE + 'json' + NL + valid + NL + FENCE;
  const r3 = parseModelFileManifest(fenced);
  assert.equal(r3.ok, true);
  if (r3.ok) assert.equal(r3.files.length, 2);
  console.log('PASS CFM-03 ```json-fenced manifest is unwrapped and parsed');
  passed += 1;

  // CFM-04..07: path-safety — absolute, traversal, windows-drive, control-char all rejected.
  for (const [label, bad] of [
    ['absolute', '/etc/passwd'],
    ['traversal', '../../secrets.env'],
    ['windows-drive', 'C:/Windows/System32/x.dll'],
    ['control-char', 'src/' + NUL + 'evil.js'],
  ] as const) {
    const res = parseModelFileManifest(JSON.stringify([{ path: bad, content: 'x' }]));
    assert.equal(res.ok, false, `${label} path must be rejected`);
    if (!res.ok) assert.ok(res.error.startsWith('MANIFEST_UNSAFE_PATH'), `${label} -> ${res.error}`);
  }
  console.log('PASS CFM-04..07 absolute / traversal / windows-drive / control-char paths are rejected');
  passed += 1;

  // CFM-08: duplicate paths (case-insensitive) are rejected.
  const dup = parseModelFileManifest(JSON.stringify([
    { path: 'a.js', content: '1' },
    { path: 'A.js', content: '2' },
  ]));
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.ok(dup.error.startsWith('MANIFEST_DUPLICATE_PATH'));
  console.log('PASS CFM-08 duplicate paths (case-insensitive) are rejected');
  passed += 1;

  // CFM-09: non-string content is rejected.
  const badContent = parseModelFileManifest(JSON.stringify([{ path: 'a.js', content: 42 }]));
  assert.equal(badContent.ok, false);
  if (!badContent.ok) assert.ok(badContent.error.startsWith('MANIFEST_CONTENT_NOT_STRING'));
  console.log('PASS CFM-09 non-string content is rejected');
  passed += 1;

  // CFM-10: per-file byte cap is enforced.
  const bigFile = parseModelFileManifest(
    JSON.stringify([{ path: 'a.js', content: 'x'.repeat(50) }]),
    { ...DEFAULT_MANIFEST_LIMITS, maxBytesPerFile: 10 },
  );
  assert.equal(bigFile.ok, false);
  if (!bigFile.ok) assert.ok(bigFile.error.startsWith('MANIFEST_FILE_TOO_LARGE'));
  console.log('PASS CFM-10 per-file byte cap is enforced');
  passed += 1;

  // CFM-11: file-count cap is enforced.
  const many = parseModelFileManifest(
    JSON.stringify([{ path: 'a.js', content: '1' }, { path: 'b.js', content: '2' }, { path: 'c.js', content: '3' }]),
    { ...DEFAULT_MANIFEST_LIMITS, maxFiles: 2 },
  );
  assert.equal(many.ok, false);
  if (!many.ok) assert.ok(many.error.startsWith('MANIFEST_TOO_MANY_FILES'));
  console.log('PASS CFM-11 file-count cap is enforced');
  passed += 1;

  // CFM-12..14: malformed JSON, empty array, and no-manifest text are refused honestly.
  assert.equal((parseModelFileManifest('[{not json'))?.ok, false);
  assert.equal((parseModelFileManifest('[]'))?.ok, false);
  const noManifest = parseModelFileManifest('sorry, I could not produce that');
  assert.equal(noManifest.ok, false);
  if (!noManifest.ok) assert.equal(noManifest.error, 'NO_JSON_MANIFEST_FOUND');
  console.log('PASS CFM-12..14 malformed / empty / no-manifest inputs are refused with a clear error');
  passed += 1;

  console.log(`codegen file manifest PASS (${passed}/9)`);
}

main();

import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyDeveloperId, classifyKingmakerIdentity, parseRuntimeReceipt } from '../scripts/release-doctor.mjs';

test('runtime receipts require both an exact version and SHA-256', () => {
  assert.deepEqual(parseRuntimeReceipt('uv', 'uv 0.13.1, sha256 ' + 'a'.repeat(64)), { name: 'uv', version: '0.13.1', sha256: 'a'.repeat(64), pinned: true });
  assert.equal(parseRuntimeReceipt('ffmpeg', 'ffmpeg 7.1.1, LGPL').pinned, false);
  assert.equal(parseRuntimeReceipt('ffmpeg', `ffmpeg 7.1.1, LGPL\nffmpeg sha256 ${'b'.repeat(64)}\nffprobe sha256 ${'c'.repeat(64)}`).pinned, true);
});

test('CSSMERR_TP_NOT_TRUSTED is present but untrusted, never missing', () => {
  const sha1 = 'A'.repeat(40);
  const got = classifyKingmakerIdentity({ pin: { name: 'Kingmaker Release', sha1 }, certificatesText: `SHA-1 hash: ${sha1}`, identitiesText: `1) ${sha1} \"Kingmaker Release\" (CSSMERR_TP_NOT_TRUSTED)` });
  assert.deepEqual(got, { present: true, trusted: false, usable: false, trustError: 'CSSMERR_TP_NOT_TRUSTED', sha1, name: 'Kingmaker Release' });
});

test('Developer ID readiness is separate from the pinned Kingmaker identity', () => {
  assert.deepEqual(classifyDeveloperId('1) ABC "Developer ID Application: Ronin Inc (TEAM123)"'), { ready: true, identities: ['Developer ID Application: Ronin Inc (TEAM123)'] });
  assert.equal(classifyDeveloperId('1) ABC "Kingmaker Release"').ready, false);
});

#!/usr/bin/env tsx
// M0 0.S2 + 0.S4b — THE KEYLESS-VOICEPRINT DRIVE UPLOAD HOLE, AND THE WORD-ONLY FALSE POSITIVE.
//
// 0.S2 (HIGH): the Google Drive write lane guarded the OUTBOUND MULTIPART BODY. A
// multipart/related body is framed with "--boundary" lines, so JSON.parse throws on it and the
// keyless-embedding SHAPE backstop (containsRawEmbeddingVector) silently returns false. A bare,
// keyless ~512-float voiceprint uploaded AS A FILE therefore evaded the shield entirely. The fix
// scans the RAW file content (which round-trips as JSON) in uploadFile BEFORE multipart
// serialization, AND makes the shape backstop fall back to scanning numeric runs when JSON.parse
// fails — so even the assembled multipart envelope is caught.
//
// 0.S4b (medium): the EMBEDDING_ARRAY_KEY / BIOMETRIC_KEY markers fired on the bare English words
// "embedding" / "biometric" (e.g. `{"embedding":["cls"]}`, `{"biometric":true}`) in ordinary
// generated code/config, falsely blocking legitimate Drive uploads. The fix drops the word-only
// markers; a real embedding under a generic key is still caught, but only by its actual numeric
// SHAPE, never by the word alone.
//
// GATE-SENSITIVE (delete a fix -> a case flips):
//   * revert the uploadFile content guard  -> case A (stub transport) uploads the keyless
//     voiceprint: performedWork becomes true. FAIL.
//   * revert the containsRawEmbeddingVector fallback -> case A2 (the real multipart body) no
//     longer trips: assertNoBiometricEgress does not throw / RAW_EMBEDDING_VECTOR absent. FAIL.
//   * restore EMBEDDING_ARRAY_KEY / BIOMETRIC_KEY -> case B's word-only code file is flagged and
//     uploadFile refuses it: allowed becomes refused. FAIL.
// Nothing here persists a biometric; the vectors are synthetic and never leave the process.

import assert from 'node:assert/strict';
import { loadEnvironment } from '../../server/src/config/load-env.js';
loadEnvironment();
import {
  scanForBiometricData,
  assertNoBiometricEgress,
} from '../../server/src/runtime/egress-firewall.js';
import {
  uploadFile,
  buildMultipartBody,
  safeBoundary,
  type DriveTransport,
  type DriveResponse,
} from '../../server/src/runtime/google-drive-write.js';

// A 512-float speaker embedding — the irrevocable biometric sherpa speaker-ID emits. Every entry
// is a small, mostly-fractional value, exactly the shape the backstop is tuned for.
const voiceprint = Array.from({ length: 512 }, (_, i) => Number((Math.sin(i * 1.3) * 0.5).toFixed(6)));
const keylessContent = JSON.stringify(voiceprint);          // bare array, NO naming key at all
const keyedContent = JSON.stringify({ note: 'returning customer', speaker_embedding: voiceprint });

// A stub transport that "succeeds" if it is ever reached — so a payload that is NOT blocked
// reports performedWork:true. This is the whole point: it proves whether the guard fired, without
// touching Google. If uploadFile refuses BEFORE the transport, this is never called.
let stubCalls = 0;
const stubTransport: DriveTransport = async (req): Promise<DriveResponse> => {
  stubCalls += 1;
  void req;
  return { status: 200, body: { id: 'stub-file-id', name: 'stub', webViewLink: 'https://drive.example/x' } };
};
const env = { GOOGLE_DRIVE_ACCESS_TOKEN: 'test-token' } as unknown as NodeJS.ProcessEnv;

async function main(): Promise<void> {
  let passed = 0;

  // A) 0.S2 PRIMARY — a keyless bare 512-float voiceprint uploaded AS A FILE is REFUSED, before
  //    the transport is ever reached (stubCalls stays 0). Under the old code the content guard
  //    did not exist and the stub transport (no scanning of its own) would have uploaded it.
  const callsBefore = stubCalls;
  const keyless = await uploadFile({ fileName: 'clip.json', content: keylessContent, transport: stubTransport, env });
  assert.equal(keyless.performedWork, false, 'a keyless voiceprint file must NOT be uploaded');
  assert.match(String(keyless.noWorkReason), /biometric/i, `refusal must name the biometric reason, got: ${keyless.noWorkReason}`);
  assert.equal(stubCalls, callsBefore, 'the keyless voiceprint must be refused BEFORE it reaches the transport');
  console.log('PASS A  keyless 512-float voiceprint file refused before egress');
  passed += 1;

  // A2) 0.S2 DEFENSE-IN-DEPTH — the exact multipart/related body uploadFile builds for that same
  //     keyless array is caught by the shape backstop's non-JSON fallback (the old code's
  //     JSON.parse threw on the "--boundary" framing and returned false).
  const boundary = safeBoundary(keylessContent);
  const multipartBody = buildMultipartBody({ name: 'clip.json', mimeType: 'application/json' }, keylessContent, 'application/json', boundary);
  assert.throws(() => JSON.parse(multipartBody), 'sanity: a multipart body is not valid JSON (this is why the old guard missed it)');
  assert.ok(scanForBiometricData(multipartBody).includes('RAW_EMBEDDING_VECTOR'), 'the multipart envelope must still trip the shape backstop');
  assert.throws(() => assertNoBiometricEgress('rest', multipartBody), /FAIL_CLOSED: biometric/, 'the multipart voiceprint body must be blocked on the wire');
  console.log('PASS A2 keyless voiceprint inside the multipart envelope still blocked');
  passed += 1;

  // B) 0.S4b — a legitimate code/config file that merely MENTIONS the words "embedding" and
  //    "biometric" (and even `"embedding": [...]` / `"biometric": true`, which the old word-only
  //    markers matched) but carries NO real numeric vector is ALLOWED: scan is clean and the
  //    upload reaches the (stub) transport and succeeds.
  const wordyCodeFile = [
    '// biometric login is enabled for the embedding demo',
    'const config = { "embedding": ["cls", "sep"], "biometric": true };',
    'export function loadEmbedding() { return config.embedding; }',
  ].join('\n');
  assert.equal(scanForBiometricData(wordyCodeFile).length, 0, 'the words embedding/biometric alone must NOT be flagged');
  const callsBeforeB = stubCalls;
  const wordy = await uploadFile({ fileName: 'config.js', content: wordyCodeFile, transport: stubTransport, env });
  assert.equal(wordy.performedWork, true, 'a legit code/config file must be allowed to upload');
  assert.equal(stubCalls, callsBeforeB + 1, 'the legit upload must actually reach the transport');
  console.log('PASS B  word-only embedding/biometric code file allowed to upload');
  passed += 1;

  // C) REGRESSION — a KEYED speaker embedding is still REFUSED (the fix must not open a new hole).
  assert.ok(scanForBiometricData({ speaker_embedding: voiceprint }).length > 0, 'a keyed speaker embedding must still be detected');
  const keyed = await uploadFile({ fileName: 'clip.json', content: keyedContent, transport: stubTransport, env });
  assert.equal(keyed.performedWork, false, 'a keyed voiceprint file must still be refused');
  assert.match(String(keyed.noWorkReason), /biometric/i, 'keyed refusal must name the biometric reason');
  console.log('PASS C  keyed speaker_embedding file still refused');
  passed += 1;

  console.log(`biometric-drive-keyless proof passed: ${passed}/4 — keyless voiceprint file blocked at content and in the multipart envelope; word-only code/config allowed; keyed embedding still refused.`);
}

main().catch((error) => { console.error(error); process.exit(1); });

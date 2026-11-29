import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { createBootstrapChallenge } from '../lib/bootstrap-challenge.mjs';

test('challenge proves possession locally and confers no admission', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ml-dsa-65');
  const originNodeId = Buffer.from('origin');
  const presentedPublicKey = publicKey.export({ format: 'der', type: 'spki' });
  const issue = () => createBootstrapChallenge({ originNodeId, presentedPublicKey, counter: 1n });
  const initial = issue();
  const signature = sign(null, initial.challenge, privateKey);
  assert.deepEqual(initial.verifyResponse(signature), { possessionVerified: true, admitted: false });
  assert.throws(() => initial.verifyResponse(signature), /ATTEMPT_CLOSED/);
  const fresh = issue();
  assert.notDeepEqual(initial.challenge, fresh.challenge);
  assert.throws(() => fresh.verifyResponse(signature), /SIGNATURE_INVALID/);
  const tampered = issue();
  const valid = sign(null, tampered.challenge, privateKey);
  const modified = Buffer.from(valid);
  modified[0] ^= 1;
  assert.throws(() => tampered.verifyResponse(modified), /SIGNATURE_INVALID/);
  assert.throws(() => tampered.verifyResponse(valid), /ATTEMPT_CLOSED/);
  const mutatedChallenge = issue();
  mutatedChallenge.challenge[0] ^= 1;
  assert.throws(() => mutatedChallenge.verifyResponse(sign(null, mutatedChallenge.challenge, privateKey)), /SIGNATURE_INVALID/);
});

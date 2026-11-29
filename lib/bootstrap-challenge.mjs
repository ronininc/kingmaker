import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';

const DOMAIN = Buffer.from('kingmaker.mesh.bootstrap-possession/1', 'utf8');
const SIGNATURE_BYTES = 3309;

function frame(value) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(value.length);
  return Buffer.concat([length, value]);
}

/**
 * Creates one verifier-local attempt. The only wire response is a raw ML-DSA-65
 * signature. A verification verdict conveys possession and grants no admission.
 */
export function createBootstrapChallenge({ originNodeId, presentedPublicKey, counter }) {
  if (!Buffer.isBuffer(originNodeId) || originNodeId.length === 0 || originNodeId.length > 128) {
    throw new Error('BOOTSTRAP_ORIGIN_ID_INVALID');
  }
  if (typeof counter !== 'bigint' || counter < 0n || counter > 0xffffffffffffffffn) {
    throw new Error('BOOTSTRAP_COUNTER_INVALID');
  }
  if (!Buffer.isBuffer(presentedPublicKey) || presentedPublicKey.length > 4096) {
    throw new Error('BOOTSTRAP_PUBLIC_KEY_INVALID');
  }
  const key = createPublicKey({ key: presentedPublicKey, format: 'der', type: 'spki' });
  const canonicalKey = key.export({ format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ml-dsa-65' || !canonicalKey.equals(presentedPublicKey)) {
    throw new Error('BOOTSTRAP_PUBLIC_KEY_INVALID');
  }
  const sequence = Buffer.alloc(8);
  sequence.writeBigUInt64BE(counter);
  const fields = [
    DOMAIN,
    Buffer.from(originNodeId),
    createHash('sha256').update(canonicalKey).digest(),
    randomBytes(32),
    sequence,
  ];
  const serialize = () => Buffer.concat(fields.map(frame));
  let closed = false;
  return Object.freeze({
    challenge: serialize(),
    verifyResponse(signature) {
      if (closed) throw new Error('BOOTSTRAP_ATTEMPT_CLOSED');
      closed = true;
      if (!Buffer.isBuffer(signature) || signature.length !== SIGNATURE_BYTES
          || !verify(null, serialize(), key, signature)) {
        throw new Error('BOOTSTRAP_SIGNATURE_INVALID');
      }
      return Object.freeze({ possessionVerified: true, admitted: false });
    },
    cancel() { closed = true; },
  });
}

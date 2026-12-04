// Mesh chunk 4: the secure link.
//
// Doctrine: don't trust the transport — own the crypto layer. Every peer-to-peer
// message is end-to-end encrypted so a compromised link (even Bluetooth) only
// ever sees ciphertext, the sender is authenticated, and captured messages
// cannot be replayed. Real primitives only: X25519 ECDH for the shared key,
// AES-256-GCM for authenticated encryption. A node's identity IS its X25519
// public key, so a peer is trusted iff its id is in the trusted set.

import {
  createCipheriv, createDecipheriv, createHash, createPublicKey,
  diffieHellman, generateKeyPairSync, randomBytes, type KeyObject,
} from 'node:crypto';

export interface NodeIdentity {
  /** The node's X25519 public key (spki DER hex) — its mesh id. */
  idHex: string;
  publicKey: KeyObject;
  privateKey: KeyObject;
}

export interface SealedMessage {
  fromHex: string;
  nonceHex: string;
  cipherHex: string;
  tagHex: string;
}

/** A fresh device identity. */
export function generateNodeIdentity(): NodeIdentity {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return { idHex: publicKey.export({ type: 'spki', format: 'der' }).toString('hex'), publicKey, privateKey };
}

function publicKeyFromId(idHex: string): KeyObject {
  return createPublicKey({ key: Buffer.from(idHex, 'hex'), format: 'der', type: 'spki' });
}

/** AES-256-GCM key from the ECDH secret, bound to the (unordered) pair of ids so
 *  it is unique to this channel and identical on both ends. */
function channelKey(myPriv: KeyObject, peerIdHex: string, myIdHex: string): Buffer {
  const shared = diffieHellman({ privateKey: myPriv, publicKey: publicKeyFromId(peerIdHex) });
  const bind = [myIdHex, peerIdHex].sort().join(':');
  return createHash('sha256').update(shared).update(bind).digest();
}

/** One node's view of the mesh: its identity, who it trusts, and replay memory. */
export class SecureChannel {
  private readonly seen = new Set<string>();
  constructor(public readonly identity: NodeIdentity, public readonly trusted: Set<string>) {}

  /** Encrypt an object for a peer. Only the returned SealedMessage crosses the link. */
  seal(peerIdHex: string, obj: unknown): SealedMessage {
    const key = channelKey(this.identity.privateKey, peerIdHex, this.identity.idHex);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const ct = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
    return { fromHex: this.identity.idHex, nonceHex: nonce.toString('hex'), cipherHex: ct.toString('hex'), tagHex: cipher.getAuthTag().toString('hex') };
  }

  /** Decrypt a sealed message. Rejects untrusted senders, tampering (GCM tag), and replays. */
  open<T = unknown>(msg: SealedMessage): T {
    if (!this.trusted.has(msg.fromHex)) throw new Error('mesh secure link: sender is not a trusted peer');
    if (this.seen.has(msg.nonceHex)) throw new Error('mesh secure link: replayed message rejected');
    const key = channelKey(this.identity.privateKey, msg.fromHex, this.identity.idHex);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(msg.nonceHex, 'hex'));
    decipher.setAuthTag(Buffer.from(msg.tagHex, 'hex'));
    const pt = Buffer.concat([decipher.update(Buffer.from(msg.cipherHex, 'hex')), decipher.final()]).toString('utf8');
    this.seen.add(msg.nonceHex);
    return JSON.parse(pt) as T;
  }
}

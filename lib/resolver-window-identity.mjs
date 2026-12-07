import { randomUUID } from 'node:crypto';
import { mkdirSync, lstatSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBundleIdentity, loadBundleIdentity } from './armor-bundle.mjs';

const name = /^[a-z0-9][a-z0-9-]{0,63}$/;
const generationName = /^[a-f0-9-]{36}$/;
const privateDirectory = path => {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const metadata = lstatSync(path);
  if (!metadata.isDirectory() || (metadata.mode & 0o077) !== 0 ||
      (process.getuid && process.getuid() !== metadata.uid)) throw Error('RESOLVER_IDENTITY_STATE_NOT_PRIVATE');
};

// Only a trusted Launcher adapter may call this store. It is never exposed as
// a browser command. These pins identify Armor envelopes for a window.
export function resolverWindowIdentityStore({ state, record }) {
  privateDirectory(state);
  const location = window => {
    if (typeof window !== 'string' || !name.test(window)) throw Error('RESOLVER_WINDOW_INVALID');
    return join(state, window);
  };
  function readCurrent(root) {
    let current;
    try { current = JSON.parse(readFileSync(join(root, 'binding.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (!current || typeof current !== 'object' || Array.isArray(current) ||
        Object.keys(current).length !== 2 || !Object.hasOwn(current, 'generation') ||
        !Object.hasOwn(current, 'status') || typeof current.generation !== 'string' ||
        !generationName.test(current.generation) || !['active', 'revoked'].includes(current.status)) {
      throw Error('RESOLVER_IDENTITY_STATE_INVALID');
    }
    return current;
  }
  function key(root, binding) {
    const identity = loadBundleIdentity(join(root, binding.generation));
    if (!identity) throw Error('RESOLVER_IDENTITY_MISSING');
    return identity;
  }
  function update(window, operation) {
    const root = location(window);
    privateDirectory(root);
    const lock = join(root, 'update.lock');
    mkdirSync(lock, { mode: 0o700 });
    try {
      const previous = readCurrent(root);
      if (operation === 'issue' && previous) {
        if (previous.status !== 'active') throw Error('RESOLVER_IDENTITY_REVOKED');
        return key(root, previous);
      }
      if ((operation === 'revoke' || operation === 'rotate') && previous?.status !== 'active') {
        throw Error('RESOLVER_IDENTITY_NOT_ACTIVE');
      }
      const binding = operation === 'revoke' ? { ...previous, status: 'revoked' } :
        { generation: randomUUID(), status: 'active' };
      const identity = operation === 'revoke' ? null : createBundleIdentity(join(root, binding.generation), window);
      const pending = join(root, 'binding.' + randomUUID());
      writeFileSync(pending, JSON.stringify(binding), { flag: 'wx', mode: 0o600 });
      renameSync(pending, join(root, 'binding.json'));
      record({ event: 'resolver-identity-' + operation, window, generation: binding.generation,
        previousGeneration: previous?.generation ?? null });
      return identity;
    } finally {
      rmdirSync(lock);
    }
  }
  return {
    issue: window => update(window, 'issue'),
    revoke: window => update(window, 'revoke'),
    rotate: window => update(window, 'rotate'),
    activePeer(window) {
      const root = location(window);
      const binding = readCurrent(root);
      if (binding?.status !== 'active') return null;
      const identity = key(root, binding);
      return { signPublic: identity.doc.sign_pub, pqPublic: identity.doc.mldsa_pub,
        signing: identity.signFp, postQuantum: identity.mldsaFp, encryption: identity.publicPeer };
    },
    accepts(window, { signing, postQuantum } = {}) {
      const root = location(window);
      const binding = readCurrent(root);
      if (binding?.status !== 'active') return false;
      const identity = key(root, binding);
      return identity.signFp === signing && identity.mldsaFp === postQuantum;
    },
  };
}

// Dedicated inventory-enrollment identity, never the release, Armor, owner-voice
// or legacy administrator keys. macOS seals it using a distinct Keychain service;
// Linux's process owner alone can read its POSIX-private key file. No Windows or
// insecure fallback and no replacement of an existing key.
import fs from 'node:fs';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createKeychainSafeStorage } from './keychain-seal.mjs';
import { validNodeId, canonicalBase64Url, NodeInventoryError } from './node-inventory.mjs';

const DIRECTORY = '.kingmaker-node-inventory';
const SCHEMA = 'ronin.node-inventory-key/1';
const SERVICE = 'Ronin Kingmaker Node Inventory';
const MAX_KEY_FILE = 16 * 1024;
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const PRIVATE_DER_LENGTH = 48;
const fail = () => { throw new NodeInventoryError('NODE_INVENTORY_KEY_UNAVAILABLE'); };
const notFound = (e) => e?.code === 'ENOENT';

function publicRaw(key) {
  if (key.asymmetricKeyType !== 'ed25519') fail();
  const der = createPublicKey(key).export({ format: 'der', type: 'spki' });
  if (der.length !== SPKI_PREFIX.length + 32 || !der.subarray(0, SPKI_PREFIX.length).equals(SPKI_PREFIX)) fail();
  return der.subarray(SPKI_PREFIX.length).toString('base64url');
}
function canonicalBuffer(s, maxLength = MAX_KEY_FILE) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]+$/.test(s) || s.length > maxLength * 2) fail();
  const bytes = Buffer.from(s, 'base64url');
  if (!bytes.length || bytes.length > maxLength || bytes.toString('base64url') !== s) fail();
  return bytes;
}

export function createInventoryKeyStore({
  home = homedir(), platform = process.platform, uid = process.getuid?.(),
  sealerFactory = createKeychainSafeStorage,
} = {}) {
  if (!['darwin', 'linux'].includes(platform) || !Number.isSafeInteger(uid) ||
      !isAbsolute(home) || !fs.constants.O_NOFOLLOW || !fs.constants.O_NONBLOCK || !fs.constants.O_DIRECTORY) fail();
  let ownerHome;
  // Resolve only the actual user's OS home, not the engine runtime profile.
  // The newly created dedicated directory may not be a symlink.
  try {
    ownerHome = fs.realpathSync(home);
    const homeInfo = fs.lstatSync(ownerHome);
    if (!homeInfo.isDirectory() || homeInfo.uid !== uid || (homeInfo.mode & 0o022)) fail();
  } catch { fail(); }
  const root = join(ownerHome, DIRECTORY);

  function rootExists() {
    let info;
    try { info = fs.lstatSync(root); }
    catch (e) { if (notFound(e)) return false; fail(); }
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o7777) !== 0o700 || fs.realpathSync(root) !== root) fail();
    return true;
  }

  function syncDirectory(dir) {
    let fd;
    try {
      fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_DIRECTORY);
      const info = fs.fstatSync(fd);
      if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o022)) fail();
      fs.fsyncSync(fd);
    } catch { fail(); }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }

  function ensureRoot() {
    if (!rootExists()) {
      try { fs.mkdirSync(root, { mode: 0o700 }); }
      catch (e) { if (e?.code !== 'EEXIST') fail(); }
    }
    if (!rootExists()) fail();
  }

  function checkFile(fd) {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.size > MAX_KEY_FILE) fail();
  }

  function read(keyFile) {
    if (!rootExists()) return null;
    let fd;
    try {
      fd = fs.openSync(keyFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    } catch (e) { if (notFound(e)) return null; fail(); }
    try { checkFile(fd); return fs.readFileSync(fd, 'utf8'); }
    finally { fs.closeSync(fd); }
  }

  // Exclusive create. A partially written file after a crash will fail closed
  // instead of silently changing the proof key on a registered installation.
  function writeNew(keyFile, text) {
    ensureRoot();
    let fd;
    try {
      fd = fs.openSync(keyFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      checkFile(fd);
      fs.writeFileSync(fd, text, { encoding: 'utf8' });
      fs.fsyncSync(fd);
      checkFile(fd);
    } catch { fail(); }
    finally { if (fd !== undefined) fs.closeSync(fd); }
    // Flush directory entries before permitting any signature; a failed durability
    // barrier leaves the file retained, but this invocation cannot sign.
    syncDirectory(root);
    syncDirectory(ownerHome);
    if (read(keyFile) !== text) fail();
  }

  return {
    prepare({ accountId, tenantId }) {
      if (!validNodeId(accountId) || !validNodeId(tenantId)) fail();
      // Different verified account+tenant bindings never silently share a key.
      const scope = createHash('sha256').update(JSON.stringify([SCHEMA, accountId, tenantId])).digest('hex');
      const keyFile = join(root, scope + '.json');
      const storage = platform === 'darwin' ? 'macos-keychain-sealed' : 'linux-owner-private';
      let seal;
      let privateKey;
      let installationId;
      let publicKey;
      let recorded;
      let persisted = false;
      const sealer = () => (seal ??= sealerFactory({ service: SERVICE, account: scope }));
      const dispose = () => { privateKey = null; recorded = null; if (seal) seal.dispose(); seal = null; };

      try {
        recorded = read(keyFile);
        if (recorded !== null) {
          const saved = JSON.parse(recorded);
          if (!saved || typeof saved !== 'object' || Array.isArray(saved) ||
              Object.keys(saved).sort().join(',') !== 'installationId,privateKey,publicKey,schema,storage' ||
              saved.schema !== SCHEMA || saved.storage !== storage ||
              !validNodeId(saved.installationId) || !canonicalBase64Url(saved.publicKey, 32)) fail();
          let clear;
          if (platform === 'darwin') {
            const sealed = canonicalBuffer(saved.privateKey);
            try { clear = canonicalBuffer(sealer().decryptString(sealed), PRIVATE_DER_LENGTH); }
            finally { sealed.fill(0); }
          } else clear = canonicalBuffer(saved.privateKey, PRIVATE_DER_LENGTH);
          try {
            if (clear.length !== PRIVATE_DER_LENGTH) fail();
            privateKey = createPrivateKey({ key: clear, format: 'der', type: 'pkcs8' });
          } finally { clear.fill(0); }
          publicKey = publicRaw(privateKey);
          if (publicKey !== saved.publicKey) fail();
          installationId = saved.installationId;
        } else {
          ({ privateKey } = generateKeyPairSync('ed25519'));
          publicKey = publicRaw(privateKey);
          installationId = randomBytes(16).toString('hex');
        }
      } catch { dispose(); fail(); }

      return {
        installationId,
        publicKey,
        persist() {
          if (!privateKey) fail();
          // Existing proof must remain identical. No regeneration on an absent,
          // changed, unreadable, insecure or unsealable key.
          if (recorded !== null) {
            if (read(keyFile) !== recorded) fail();
            syncDirectory(root);
            syncDirectory(ownerHome);
            persisted = true;
            return;
          }
          ensureRoot();
          if (read(keyFile) !== null) fail();
          const der = privateKey.export({ format: 'der', type: 'pkcs8' });
          let serialized;
          try {
            if (der.length !== PRIVATE_DER_LENGTH) fail();
            const clear = der.toString('base64url');
            let encoded;
            if (platform === 'darwin') {
              const vault = sealer();
              if (!vault.isEncryptionAvailable()) fail();
              const encrypted = vault.encryptString(clear);
              try { encoded = encrypted.toString('base64url'); }
              finally { encrypted.fill(0); }
            } else encoded = clear;
            serialized = JSON.stringify({ schema: SCHEMA, installationId, publicKey, storage, privateKey: encoded });
          } catch { fail(); }
          finally { der.fill(0); }
          writeNew(keyFile, serialized);
          recorded = serialized;
          persisted = true;
        },
        sign(message) {
          if (!persisted || !privateKey || !Buffer.isBuffer(message) || read(keyFile) !== recorded) fail();
          return sign(null, message, privateKey).toString('base64url');
        },
        dispose,
      };
    },
  };
}

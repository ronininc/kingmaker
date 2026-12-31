import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPublicKey, verify } from 'node:crypto';
import { createInventoryKeyStore } from '../lib/node-inventory-key.mjs';
import { createKeychainSafeStorage } from '../lib/keychain-seal.mjs';

const A = { accountId: 'fixture-account', tenantId: 'fixture-tenant' };
const SIGN = Buffer.from('synthetic proof only');
const setup = (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'node-inventory-key-fixture-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
};
const root = home => join(home, '.kingmaker-node-inventory');
const matches = (key, sig) => {
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(key.publicKey, 'base64url')]), format: 'der', type: 'spki' });
  return verify(null, SIGN, publicKey, Buffer.from(sig, 'base64url'));
};

test('Linux owner-private fixture: no file or signature before persist, immutable key recovery and tenant/account isolation', t => {
  const home = setup(t);
  const kv = createInventoryKeyStore({ home, platform: 'linux' });
  const first = kv.prepare(A);
  assert.equal(fs.existsSync(root(home)), false);
  assert.throws(() => first.sign(SIGN), /NODE_INVENTORY_KEY_UNAVAILABLE/);
  first.persist();
  assert.ok(matches(first, first.sign(SIGN)));
  const file = join(root(home), fs.readdirSync(root(home))[0]);
  assert.equal(fs.statSync(root(home)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(file).uid, process.getuid());
  const before = fs.readFileSync(file);
  const restored = kv.prepare(A);
  assert.equal(restored.installationId, first.installationId);
  assert.equal(restored.publicKey, first.publicKey);
  assert.throws(() => restored.sign(SIGN));
  restored.persist();
  assert.ok(matches(restored, restored.sign(SIGN)));
  assert.deepEqual(fs.readFileSync(file), before);
  for (const scope of [{ ...A, tenantId: 'other-tenant' }, { ...A, accountId: 'other-account' }]) {
    const other = kv.prepare(scope);
    assert.notEqual(other.installationId, first.installationId);
    assert.notEqual(other.publicKey, first.publicKey);
    other.dispose();
  }
  first.dispose(); restored.dispose();
  assert.throws(() => restored.sign(SIGN));
});
test('insecure root, symlink key, non-owner-private key and changed/malformed existing key fail closed without replacement', t => {
  const home = setup(t);
  const kv = createInventoryKeyStore({ home, platform: 'linux' });
  const original = kv.prepare(A);
  original.persist();
  const p = join(root(home), fs.readdirSync(root(home))[0]);
  const originalBytes = fs.readFileSync(p);
  fs.chmodSync(p, 0o644);
  assert.throws(() => kv.prepare(A), /NODE_INVENTORY_KEY_UNAVAILABLE/);
  fs.chmodSync(p, 0o600);
  fs.chmodSync(root(home), 0o755);
  assert.throws(() => kv.prepare(A), /NODE_INVENTORY_KEY_UNAVAILABLE/);
  fs.chmodSync(root(home), 0o700);
  fs.unlinkSync(p);
  const target = join(home, 'symlink-target');
  fs.writeFileSync(target, originalBytes, { mode: 0o600 });
  fs.symlinkSync(target, p);
  assert.throws(() => kv.prepare(A), /NODE_INVENTORY_KEY_UNAVAILABLE/);
  assert.deepEqual(fs.readFileSync(target), originalBytes);
  fs.unlinkSync(p);
  fs.writeFileSync(p, 'not a key', { mode: 0o600 });
  assert.throws(() => kv.prepare(A), /NODE_INVENTORY_KEY_UNAVAILABLE/);
  assert.equal(fs.readFileSync(p, 'utf8'), 'not a key');
  assert.throws(() => original.sign(SIGN), /NODE_INVENTORY_KEY_UNAVAILABLE/);
  original.dispose();
});
test('exclusive key creation refuses concurrent candidate overwrite', t => {
  const home = setup(t);
  const kv = createInventoryKeyStore({ home, platform: 'linux' });
  const a = kv.prepare(A), b = kv.prepare(A);
  a.persist();
  assert.throws(() => b.persist(), /NODE_INVENTORY_KEY_UNAVAILABLE/);
  assert.throws(() => b.sign(SIGN));
  assert.equal(kv.prepare(A).publicKey, a.publicKey);
  a.dispose(); b.dispose();
});
test('macOS fixture uses existing Keychain sealing with a distinct service; no plaintext fallback on locked vault', t => {
  const home = setup(t);
  const memory = new Map();
  let locked = false;
  const sealerFactory = ({ service, account }) => {
    assert.equal(service, 'Ronin Kingmaker Node Inventory');
    assert.match(account, /^[a-f0-9]{64}$/);
    const run = (args, input) => {
      if (locked) return { status: 1, stdout: '' };
      if (args[0] === 'show-keychain-info') return { status: 0, stdout: '' };
      if (args[0] === 'find-generic-password') return memory.has(account) ? { status: 0, stdout: memory.get(account) } : { status: 44, stdout: '' };
      if (args[0] === '-i') {
        assert.equal(args.length, 1, 'secret on synthetic stdin only, not args');
        const hex = /-w ([a-f0-9]{64})/.exec(input)?.[1];
        assert.ok(hex); memory.set(account, hex);
        return { status: 0, stdout: '' };
      }
      assert.fail('unexpected mocked Keychain operation');
    };
    return createKeychainSafeStorage({ service, account, run });
  };
  const kv = createInventoryKeyStore({ home, platform: 'darwin', sealerFactory });
  const first = kv.prepare(A);
  assert.equal(memory.size, 0);
  first.persist();
  assert.ok(matches(first, first.sign(SIGN)));
  const p = join(root(home), fs.readdirSync(root(home))[0]);
  const before = fs.readFileSync(p, 'utf8');
  const record = JSON.parse(before);
  assert.equal(record.storage, 'macos-keychain-sealed');
  assert.equal(Buffer.from(record.privateKey, 'base64url').subarray(0, 4).toString(), 'sgv1');
  assert.equal(memory.size, 1);
  const restored = kv.prepare(A);
  assert.equal(restored.publicKey, first.publicKey); restored.persist();
  assert.ok(matches(restored, restored.sign(SIGN)));
  locked = true;
  assert.throws(() => kv.prepare(A), /NODE_INVENTORY_KEY_UNAVAILABLE/);
  assert.equal(fs.readFileSync(p, 'utf8'), before);
  const blocked = kv.prepare({ ...A, tenantId: 'other' });
  assert.throws(() => blocked.persist(), /NODE_INVENTORY_KEY_UNAVAILABLE/);
  assert.throws(() => blocked.sign(SIGN));
  assert.equal(fs.readdirSync(root(home)).length, 1);
  first.dispose(); restored.dispose(); blocked.dispose();
});
test('unsupported persistent-key platform fails closed', t => {
  assert.throws(() => createInventoryKeyStore({ home: setup(t), platform: 'win32' }), /NODE_INVENTORY_KEY_UNAVAILABLE/);
});

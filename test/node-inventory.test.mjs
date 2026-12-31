import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { listNodeInventory, enrollNodeInventory } from '../lib/node-inventory.mjs';

const ACCOUNT = 'verified-account-1', TENANT = 'owner-tenant-1', NOW = 1_760_000_000;
const PREFIX = 'https://ronininc.org/api/dock/account';
const DEV = { installationId: 'fixture-install-abc', deviceName: 'Fixture laptop', platform: 'macos' };
function rig({ mutateInventory, mutateChallenge, mutateRegister, mutateLogin, mutatePersonal, statusChallenge = 200, logoutStatus = 200, role = 'owner', choose, approve, now = () => NOW, cancelled } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const rawKey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
  const order = [], requests = [];
  const counters = { prepared: 0, persisted: 0, signed: 0, disposed: 0, unconfirmed: 0 };
  const creds = { email: 'person@example.invalid', password: 'synthetic-test-password' };
  const loginView = { ok: true, token: 'synthetic-memory-session', account: { id: ACCOUNT, email: creds.email, name: 'Fixture' } };
  const inventory = { ok: true, accountId: ACCOUNT, tenants: [{ tenantId: TENANT, role, homeNodeId: null, nodes: [] }], controlAvailable: false };
  const challenge = { ok: true, accountId: ACCOUNT, tenantId: TENANT, challengeId: 'test-challenge', nonce: 'c'.repeat(64), expiresAt: NOW + 300, ...DEV, publicKey: rawKey, controlAvailable: false };
  const registration = { ok: true, accountId: ACCOUNT, tenantId: TENANT, nodeId: 'test-node', homeNodeId: null, controlAvailable: false };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const options = {
    deviceName: DEV.deviceName, platform: DEV.platform, now, cancelled,
    credentials: async () => creds,
    onSessionUnconfirmed: () => { counters.unconfirmed++; },
    fetchImpl: async (url, init) => {
      assert.equal(typeof url, 'string');
      assert.ok(url.startsWith(PREFIX + '/'), 'exact fixed authority');
      const route = url.slice(PREFIX.length);
      assert.equal(init.redirect, 'error');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.cache, 'no-store');
      assert.equal(init.referrerPolicy, 'no-referrer');
      order.push(route);
      requests.push(route);
      const b = init.body ? JSON.parse(init.body) : undefined;
      if (route === '/login') {
        assert.equal(init.method, 'POST');
        assert.equal(init.headers.authorization, undefined);
        assert.deepEqual(b, { email: creds.email, password: 'synthetic-test-password' });
        return reply(mutateLogin ? mutateLogin({ ...loginView }) : loginView);
      }
      assert.equal(init.headers.authorization, 'Bearer synthetic-memory-session');
      switch (route) {
        case '/nodes':
          assert.equal(init.method, 'GET'); assert.equal(b, undefined);
          return reply(mutateInventory ? mutateInventory(structuredClone(inventory)) : inventory);
        case '/tenants/personal': {
          assert.equal(init.method, 'POST');
          assert.deepEqual(b, { confirm: true });
          const personal = { ok: true, accountId: ACCOUNT, tenantId: TENANT, homeNodeId: null, controlAvailable: false };
          return reply(mutatePersonal ? mutatePersonal(personal) : personal);
        }
        case '/nodes/challenge':
          assert.equal(init.method, 'POST');
          assert.deepEqual(b, { tenantId: TENANT, ...DEV, publicKey: rawKey });
          return reply(mutateChallenge ? mutateChallenge({ ...challenge }) : challenge, statusChallenge);
        case '/nodes/register': {
          assert.equal(init.method, 'POST');
          assert.equal(counters.persisted, 1);
          assert.equal(counters.signed, 1);
          assert.deepEqual(Object.keys(b).sort(), ['challengeId', 'confirm', 'signature']);
          assert.equal(b.challengeId, challenge.challengeId); assert.equal(b.confirm, true);
          const message = JSON.stringify(['ronin.node-inventory-enrollment/1', ACCOUNT, TENANT, challenge.challengeId,
            challenge.nonce, DEV.installationId, DEV.deviceName, DEV.platform, rawKey, challenge.expiresAt]);
          assert.ok(verify(null, Buffer.from(message), publicKey, Buffer.from(b.signature, 'base64url')));
          return reply(mutateRegister ? mutateRegister({ ...registration }) : registration);
        }
        case '/logout': assert.equal(init.method, 'POST'); assert.equal(b, undefined); return reply({ ok: logoutStatus === 200 }, logoutStatus);
        default: assert.fail('unexpected route');
      }
    },
    selectTenant: async (view) => {
      order.push('select');
      assert.equal(view.accountId, ACCOUNT);
      assert.equal(view.controlAvailable, false);
      return choose ? choose(view) : { kind: 'existing', tenantId: TENANT };
    },
    confirm: async (details) => {
      order.push('approve:' + details.type);
      assert.equal(details.accountId, ACCOUNT);
      assert.equal(counters.signed, 0);
      if (details.type === 'register-node') {
        assert.equal(details.tenantId, TENANT);
        assert.equal(details.installationId, DEV.installationId);
        assert.equal(details.deviceName, DEV.deviceName);
        assert.equal(details.platform, DEV.platform);
      }
      return approve ? approve(details) : true;
    },
    prepareKey: async (scope) => {
      assert.deepEqual(scope, { accountId: ACCOUNT, tenantId: TENANT });
      counters.prepared++;
      return {
        installationId: DEV.installationId, publicKey: rawKey,
        persist: () => { order.push('persist'); assert.ok(order.includes('approve:register-node')); counters.persisted++; },
        sign: (message) => { order.push('sign'); assert.equal(counters.persisted, 1); counters.signed++; return sign(null, message, privateKey).toString('base64url'); },
        dispose: () => { counters.disposed++; },
      };
    },
  };
  return { options, order, requests, counters, creds, rawKey };
}

test('listed inventory is scoped by verified account, does not prepare a key, and revokes session', async () => {
  const r = rig();
  const result = await listNodeInventory(r.options);
  assert.deepEqual(r.order, ['/login', '/nodes', '/logout']);
  assert.equal(result.accountId, ACCOUNT); assert.equal(result.controlAvailable, false);
  assert.equal(result.logoutConfirmed, true);
  assert.equal(r.counters.prepared, 0);
  assert.equal(r.creds.password, '');
  assert.ok(!JSON.stringify(result).includes('synthetic-memory-session'));
});
test('standalone enrollment verifies the exact challenge, then consent, persistence, signature and inventory-only receipt', async () => {
  const r = rig();
  assert.deepEqual(await enrollNodeInventory(r.options), { state: 'inventory-registered', accountId: ACCOUNT, tenantId: TENANT, nodeId: 'test-node', homeNodeId: null, controlAvailable: false, logoutConfirmed: true });
  assert.deepEqual(r.order, ['/login', '/nodes', 'select', '/nodes/challenge', 'approve:register-node', 'persist', 'sign', '/nodes/register', '/logout']);
  assert.equal(r.counters.disposed, 1);
  assert.equal(r.creds.password, '');
});
test('explicit denial creates no persisted node key or signature; logout still occurs', async () => {
  const r = rig({ approve: () => false });
  const result = await enrollNodeInventory(r.options);
  assert.equal(result.state, 'cancelled'); assert.equal(result.controlAvailable, false);
  assert.equal(r.counters.persisted, 0); assert.equal(r.counters.signed, 0);
  assert.equal(r.counters.disposed, 1);
  assert.equal(r.requests.includes('/nodes/register'), false); assert.equal(r.requests.at(-1), '/logout');
});
test('wrong-account inventory, member and nonmember selections cannot prepare or sign a key', async () => {
  for (const opts of [
    { role: 'member' },
    { choose: () => ({ kind: 'existing', tenantId: 'unlisted-tenant' }) },
    { mutateInventory: v => ({ ...v, accountId: 'other-account' }) },
    { mutateInventory: v => ({ ...v, controlAvailable: true }) },
  ]) {
    const r = rig(opts);
    await assert.rejects(enrollNodeInventory(r.options), /NODE_INVENTORY_(OWNER_REQUIRED|RESPONSE_INVALID)/);
    assert.equal(r.counters.prepared, 0); assert.equal(r.counters.signed, 0);
    assert.equal(r.requests.includes('/nodes/challenge'), false);
    assert.equal(r.requests.at(-1), '/logout');
  }
});
test('misbound, malformed, expired or unexpected challenge never receives confirmation, persistence or signature', async () => {
  const wrong = {
    accountId: 'other-account', tenantId: 'other-tenant', installationId: 'other-install',
    deviceName: 'Wrong fixture', platform: 'linux', publicKey: 'a'.repeat(43),
    controlAvailable: true, challengeId: '../invalid', nonce: 'x'.repeat(64),
  };
  const cases = Object.entries(wrong).map(([k, v]) => ({ mutateChallenge: c => ({ ...c, [k]: v }) }));
  cases.push({ mutateChallenge: c => ({ ...c, expiresAt: NOW }) }, { mutateChallenge: c => ({ ...c, expiresAt: NOW + 301 }) }, { statusChallenge: 201 });
  for (const opts of cases) {
    const r = rig(opts);
    await assert.rejects(enrollNodeInventory(r.options), /NODE_INVENTORY_(CHALLENGE_REFUSED|SERVICE_REFUSED)/);
    assert.equal(r.order.includes('approve:register-node'), false);
    assert.equal(r.counters.persisted, 0); assert.equal(r.counters.signed, 0);
    assert.equal(r.requests.includes('/nodes/register'), false); assert.equal(r.requests.at(-1), '/logout');
  }
});
test('expiry or user interruption during confirmation never signs', async () => {
  let clock = NOW;
  const r = rig({ now: () => clock, approve: () => { clock = NOW + 300; return true; } });
  await assert.rejects(enrollNodeInventory(r.options), /NODE_INVENTORY_CHALLENGE_EXPIRED/);
  assert.equal(r.counters.persisted, 0); assert.equal(r.counters.signed, 0); assert.equal(r.requests.at(-1), '/logout');
  let stopped = false;
  const s = rig({ cancelled: () => stopped, approve: () => { stopped = true; return true; } });
  assert.equal((await enrollNodeInventory(s.options)).state, 'cancelled');
  assert.equal(s.counters.persisted, 0); assert.equal(s.counters.signed, 0);
  assert.equal(s.requests.at(-1), '/logout');
});
test('personal tenant is created only after separate consent, then registration requires its own approval', async () => {
  const rejected = rig({ choose: () => ({ kind: 'personal' }), approve: () => false });
  assert.equal((await enrollNodeInventory(rejected.options)).state, 'cancelled');
  assert.equal(rejected.requests.includes('/tenants/personal'), false);
  const r = rig({ choose: () => ({ kind: 'personal' }) });
  assert.equal((await enrollNodeInventory(r.options)).state, 'inventory-registered');
  assert.ok(r.order.indexOf('approve:create-personal') < r.order.indexOf('/tenants/personal'));
  assert.ok(r.order.indexOf('approve:register-node') < r.order.indexOf('sign'));
  const bad = rig({ choose: () => ({ kind: 'personal' }), mutatePersonal: v => ({ ...v, homeNodeId: 'bogus-home' }) });
  await assert.rejects(enrollNodeInventory(bad.options), /NODE_INVENTORY_TENANT_REFUSED/);
  assert.equal(bad.counters.prepared, 0);
  assert.equal(bad.counters.signed, 0);
});
test('an inconsistent registration receipt never becomes local authorization; session revocation is attempted', async () => {
  for (const fields of [{ homeNodeId: 'fake-home' }, { controlAvailable: true }, { accountId: 'other' }, { tenantId: 'other' }]) {
    const r = rig({ mutateRegister: b => ({ ...b, ...fields }) });
    await assert.rejects(enrollNodeInventory(r.options), /NODE_INVENTORY_REGISTRATION_UNCONFIRMED/);
    assert.equal(r.requests.at(-1), '/logout');
  }
});
test('malformed login token/account is refused; known session revoked; logout uncertainty explicit', async () => {
  const r = rig({ mutateLogin: b => ({ ...b, account: { id: '' } }) });
  await assert.rejects(listNodeInventory(r.options), /NODE_INVENTORY_AUTH_REQUIRED/);
  assert.deepEqual(r.requests, ['/login', '/logout']);
  const failed = rig({ logoutStatus: 503 });
  const res = await listNodeInventory(failed.options);
  assert.equal(res.logoutConfirmed, false);
  assert.equal(res.controlAvailable, false); assert.equal(failed.counters.unconfirmed, 1);
  assert.ok(!JSON.stringify(res).includes('synthetic-memory-session'));
});

// Standalone, inventory-only enrollment with Ronin's existing verified account
// authority. Local Kingmaker onboarding and owner/admin CRM pairing are separate.
// No node response from these routes is an authorization to control a device.
const ORIGIN = 'https://ronininc.org';
const BASE = '/api/dock/account';
const MAX_RESPONSE = 128 * 1024;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const NONCE = /^[a-f0-9]{64}$/;
const PLATFORM = new Set(['macos', 'linux', 'windows', 'android', 'ios']);
const TOKEN = /^[A-Za-z0-9._~-]{1,2048}$/;
export const validNodeId = (s) => typeof s === 'string' && ID.test(s);
export function validDeviceName(s) {
  return typeof s === 'string' && s.length >= 1 && s.length <= 120 && s === s.trim() && !/[\u0000-\u001f\u007f]/.test(s);
}
export function canonicalBase64Url(s, length) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]+$/.test(s)) return false;
  const decoded = Buffer.from(s, 'base64url');
  return decoded.length === length && decoded.toString('base64url') === s;
}

export class NodeInventoryError extends Error {
  constructor(code) { super(code); this.name = 'NodeInventoryError'; this.code = code; }
}
const refuse = (code) => { throw new NodeInventoryError(code); };
const safeError = (e) => e instanceof NodeInventoryError ? e : new NodeInventoryError('NODE_INVENTORY_UNAVAILABLE');
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const shape = (x, names) => object(x) && Object.keys(x).length === names.length && names.every((k) => Object.hasOwn(x, k));
const second = () => Math.floor(Date.now() / 1000);

async function readJson(response) {
  if (!response.body?.getReader) refuse('NODE_INVENTORY_RESPONSE_INVALID');
  const reader = response.body.getReader();
  const bytes = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE) refuse('NODE_INVENTORY_RESPONSE_INVALID');
      bytes.push(Buffer.from(value));
    }
    const result = JSON.parse(Buffer.concat(bytes).toString('utf8'));
    if (!object(result)) refuse('NODE_INVENTORY_RESPONSE_INVALID');
    return result;
  } catch { refuse('NODE_INVENTORY_RESPONSE_INVALID'); }
  finally { try { await reader.cancel(); } catch {} }
}

// Never follow redirects or accept a caller-selected transport destination.
async function call(fetchImpl, endpoint, method, token, payload, expectedStatus = 200) {
  const headers = { accept: 'application/json', ...(payload === undefined ? {} : { 'content-type': 'application/json' }) };
  if (token) headers.authorization = 'Bearer ' + token;
  let response;
  try {
    response = await fetchImpl(ORIGIN + BASE + endpoint, {
      method, headers, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(15_000),
    });
  } catch { refuse('NODE_INVENTORY_NETWORK_UNAVAILABLE'); }
  if (response.status !== expectedStatus) {
    try { await response.body?.cancel(); } catch {}
    if (response.status === 401) refuse('NODE_INVENTORY_AUTH_REQUIRED');
    if (response.status === 403) refuse('NODE_INVENTORY_ACCESS_REFUSED');
    refuse('NODE_INVENTORY_SERVICE_REFUSED');
  }
  return readJson(response);
}

function checkedInventory(body, accountId) {
  if (!shape(body, ['ok', 'accountId', 'tenants', 'controlAvailable']) || body.ok !== true ||
      body.accountId !== accountId || body.controlAvailable !== false || !Array.isArray(body.tenants)) {
    refuse('NODE_INVENTORY_RESPONSE_INVALID');
  }
  const tenantIds = new Set();
  const tenants = body.tenants.map((t) => {
    if (!shape(t, ['tenantId', 'role', 'homeNodeId', 'nodes']) || !validNodeId(t.tenantId) ||
        tenantIds.has(t.tenantId) || !['owner', 'member'].includes(t.role) ||
        !(t.homeNodeId === null || validNodeId(t.homeNodeId)) || !Array.isArray(t.nodes)) {
      refuse('NODE_INVENTORY_RESPONSE_INVALID');
    }
    tenantIds.add(t.tenantId);
    const ids = new Set();
    const nodes = t.nodes.map((n) => {
      if (!shape(n, ['nodeId', 'name', 'platform', 'verifiedAt']) || !validNodeId(n.nodeId) ||
          ids.has(n.nodeId) || !validDeviceName(n.name) || !PLATFORM.has(n.platform) ||
          !Number.isSafeInteger(n.verifiedAt) || n.verifiedAt < 0) refuse('NODE_INVENTORY_RESPONSE_INVALID');
      ids.add(n.nodeId);
      return { nodeId: n.nodeId, name: n.name, platform: n.platform, verifiedAt: n.verifiedAt };
    });
    return { tenantId: t.tenantId, role: t.role, homeNodeId: t.homeNodeId, nodes };
  });
  return { accountId, tenants, controlAvailable: false };
}

// The account token exists only inside the operation. Even a malformed account
// reply with a syntactically valid token gets logout attempted before refusal.
async function withAccount({ fetchImpl = globalThis.fetch, credentials, onSessionUnconfirmed = () => {}, cancelled = () => false }, operation) {
  let token = null;
  let outcome;
  let failure;
  let logoutConfirmed = false;
  try {
    if (cancelled()) refuse('NODE_INVENTORY_CANCELLED');
    const input = await credentials();
    let login;
    try {
      if (cancelled()) refuse('NODE_INVENTORY_CANCELLED');
      if (!object(input) || typeof input.email !== 'string' || typeof input.password !== 'string' ||
          !input.email.trim() || input.email.length > 254 || !input.password || input.password.length > 4096) {
        refuse('NODE_INVENTORY_CREDENTIALS_REQUIRED');
      }
      login = await call(fetchImpl, '/login', 'POST', null, { email: input.email.trim(), password: input.password });
    } finally {
      // Strings are not reliably zeroizable in JS; clear this reference promptly.
      if (object(input)) { try { input.password = ''; } catch {} }
    }
    if (typeof login.token === 'string' && TOKEN.test(login.token)) token = login.token;
    if (!shape(login, ['ok', 'token', 'account']) || login.ok !== true || !token ||
        !shape(login.account, ['id', 'email', 'name']) || !validNodeId(login.account.id) ||
        typeof login.account.email !== 'string' || typeof login.account.name !== 'string') {
      refuse('NODE_INVENTORY_AUTH_REQUIRED');
    }
    // Account identity is supplied by verified account service, never the entered email.
    const accountId = login.account.id;
    login.token = null;
    login = null;
    const request = (path, method, body, status) => { if (cancelled()) refuse('NODE_INVENTORY_CANCELLED'); return call(fetchImpl, path, method, token, body, status); };
    outcome = await operation({ accountId, request, cancelled });
  } catch (e) { failure = safeError(e); }
  finally {
    if (token) {
      try {
        const logout = await call(fetchImpl, '/logout', 'POST', token);
        logoutConfirmed = logout.ok === true;
      } catch {}
      token = null;
      if (!logoutConfirmed) { try { onSessionUnconfirmed(); } catch {} }
    }
  }
  if (failure) throw failure;
  return { ...outcome, logoutConfirmed };
}

export function listNodeInventory(options) {
  return withAccount(options, async ({ accountId, request }) => {
    const inventory = checkedInventory(await request('/nodes', 'GET'), accountId);
    return { state: 'listed', ...inventory };
  });
}

function checkedChallenge(body, { accountId, tenantId, installationId, deviceName, platform, publicKey }, now) {
  if (!shape(body, ['ok', 'accountId', 'tenantId', 'challengeId', 'nonce', 'expiresAt', 'installationId', 'deviceName', 'platform', 'publicKey', 'controlAvailable']) ||
      body.ok !== true || body.controlAvailable !== false ||
      body.accountId !== accountId || body.tenantId !== tenantId || body.installationId !== installationId ||
      body.deviceName !== deviceName || body.platform !== platform || body.publicKey !== publicKey ||
      !validNodeId(body.challengeId) || typeof body.nonce !== 'string' || !NONCE.test(body.nonce) ||
      !Number.isSafeInteger(body.expiresAt) || body.expiresAt <= now || body.expiresAt > now + 300) {
    refuse('NODE_INVENTORY_CHALLENGE_REFUSED');
  }
  return { challengeId: body.challengeId, nonce: body.nonce, expiresAt: body.expiresAt };
}

export function enrollNodeInventory({ deviceName, platform, selectTenant, confirm, prepareKey, now = second, ...options }) {
  if (!validDeviceName(deviceName) || !PLATFORM.has(platform)) refuse('NODE_INVENTORY_DEVICE_INVALID');
  return withAccount(options, async ({ accountId, request, cancelled }) => {
    const inventory = checkedInventory(await request('/nodes', 'GET'), accountId);
    const choice = await selectTenant(inventory);
    if (!choice || choice.kind === 'cancel') return { state: 'cancelled', accountId, controlAvailable: false };
    let tenantId;
    if (choice.kind === 'personal') {
      if (await confirm({ type: 'create-personal', accountId }) !== true || cancelled()) return { state: 'cancelled', accountId, controlAvailable: false };
      const created = await request('/tenants/personal', 'POST', { confirm: true });
      if (!shape(created, ['ok', 'accountId', 'tenantId', 'homeNodeId', 'controlAvailable']) ||
          created.ok !== true || created.accountId !== accountId || !validNodeId(created.tenantId) ||
          created.homeNodeId !== null || created.controlAvailable !== false) refuse('NODE_INVENTORY_TENANT_REFUSED');
      tenantId = created.tenantId;
    } else if (choice.kind === 'existing') {
      const tenant = inventory.tenants.find((t) => t.tenantId === choice.tenantId && t.role === 'owner');
      if (!tenant) refuse('NODE_INVENTORY_OWNER_REQUIRED');
      tenantId = tenant.tenantId;
    } else refuse('NODE_INVENTORY_TENANT_REFUSED');

    if (cancelled()) refuse('NODE_INVENTORY_CANCELLED');
    const key = await prepareKey({ accountId, tenantId });
    try {
      if (!key || !validNodeId(key.installationId) || !canonicalBase64Url(key.publicKey, 32) ||
          typeof key.persist !== 'function' || typeof key.sign !== 'function') refuse('NODE_INVENTORY_KEY_UNAVAILABLE');
      const fields = { tenantId, installationId: key.installationId, deviceName, platform, publicKey: key.publicKey };
      const echoed = await request('/nodes/challenge', 'POST', fields);
      const challenge = checkedChallenge(echoed, { accountId, ...fields }, now());
      if (await confirm({ type: 'register-node', accountId, tenantId, installationId: key.installationId, deviceName, platform }) !== true || cancelled()) {
        return { state: 'cancelled', accountId, tenantId, controlAvailable: false };
      }
      if (challenge.expiresAt <= now()) refuse('NODE_INVENTORY_CHALLENGE_EXPIRED');
      // Keep the exact node key before any signature; never lose/recreate a registered key.
      await key.persist();
      if (cancelled()) refuse('NODE_INVENTORY_CANCELLED');
      if (challenge.expiresAt <= now()) refuse('NODE_INVENTORY_CHALLENGE_EXPIRED');
      const message = JSON.stringify(['ronin.node-inventory-enrollment/1', accountId, tenantId, challenge.challengeId,
        challenge.nonce, key.installationId, deviceName, platform, key.publicKey, challenge.expiresAt]);
      const signature = await key.sign(Buffer.from(message, 'utf8'));
      if (!canonicalBase64Url(signature, 64)) refuse('NODE_INVENTORY_KEY_UNAVAILABLE');
      const registered = await request('/nodes/register', 'POST', { challengeId: challenge.challengeId, signature, confirm: true });
      if (!shape(registered, ['ok', 'accountId', 'tenantId', 'nodeId', 'homeNodeId', 'controlAvailable']) ||
          registered.ok !== true || registered.accountId !== accountId || registered.tenantId !== tenantId ||
          !validNodeId(registered.nodeId) || registered.homeNodeId !== null || registered.controlAvailable !== false) {
        refuse('NODE_INVENTORY_REGISTRATION_UNCONFIRMED');
      }
      return { state: 'inventory-registered', accountId, tenantId, nodeId: registered.nodeId, homeNodeId: null, controlAvailable: false };
    } finally { try { key?.dispose?.(); } catch {} }
  });
}

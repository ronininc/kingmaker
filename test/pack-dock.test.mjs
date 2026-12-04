// Pack dock (corrected model) — the Armor wrap, the real OAuth dance, the plugged-in effect,
// and the permission subset. The OAuth legs run the GENUINE protocol over real loopback HTTP
// against a local mock of Google's published endpoints (test/fixtures/mock-google.mjs): the
// mock enforces PKCE like Google does, so the client's machinery — not a stub of it — is what
// passes. Live-provider legs need the owner's own client registration and sign-in and are
// graded as a WALL in the build report, not claimed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInstallVault } from '../lib/armor-vault.mjs';
import { createBatteryRack, packOAuthSlot } from '../lib/battery-packs.mjs';
import { createBrainSocket } from '../lib/brain-socket.mjs';
import { LIBRARY_PERMISSIONS, PACK_PERMISSIONS, permissionDiff } from '../lib/pack-permissions.mjs';
import { createMockGoogle } from './fixtures/mock-google.mjs';

const tmpVault = () => mkdtempSync(join(tmpdir(), 'km-vault-'));
const noMeter = () => {};
const MSGS = [{ role: 'user', content: 'Say the word docked.' }];
const LIB = {
  schema: 'kingmaker.brain-library/1',
  classes: [{ class: 24, roles: { writer: 'lib-writer:8b' } }],
  models: [{ tag: 'lib-writer:8b', status: 'pick', kind: 'stock', license: 'mit', weights: null }],
  bigOptions: [],
};
const walkFiles = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkFiles(join(d, e.name)) : [join(d, e.name)]));

// ── The Armor wrap itself ────────────────────────────────────────────────────

test('armor vault: seal/unseal round-trips; a foreign install and a moved slot cannot open a blob', () => {
  const dir = tmpVault();
  const vault = createInstallVault({ dir });
  assert.equal(vault.unseal('pack:x:api-key'), null, 'unborn vault reads as empty');
  vault.seal('pack:x:api-key', 'secret-value');
  assert.equal(vault.unseal('pack:x:api-key'), 'secret-value');
  const slotsDir = join(dir, 'slots');
  const [slotFile] = readdirSync(slotsDir);
  // Carried to a FOREIGN installation's vault (a different install key): it does not open.
  const foreignDir = tmpVault();
  const foreign = createInstallVault({ dir: foreignDir });
  foreign.seal('pack:z:api-key', 'warm the vault'); // materialize the foreign key + slots dir
  copyFileSync(join(slotsDir, slotFile), join(foreignDir, 'slots', slotFile));
  assert.equal(foreign.unseal('pack:x:api-key'), null, 'a blob is bound to its installation');
  // Move this install's sealed blob under another slot name in the SAME vault: AAD refuses.
  copyFileSync(join(slotsDir, slotFile), join(slotsDir, 'pack_y_api-key.json'));
  assert.equal(vault.unseal('pack:y:api-key'), null, 'a blob is bound to its slot');
  vault.revoke('pack:x:api-key');
  assert.equal(vault.unseal('pack:x:api-key'), null);
  assert.equal(vault.has('pack:x:api-key'), false);
});

test('armor vault: integrity attestation records once, verifies after, and catches changed bytes', () => {
  const vault = createInstallVault({ dir: tmpVault() });
  const bytes = Buffer.from('adapter bytes v1');
  const first = vault.attest('subject', bytes);
  assert.equal(first.ok, true); assert.equal(first.first, true);
  const again = vault.attest('subject', bytes);
  assert.equal(again.ok, true);
  const changed = vault.attest('subject', Buffer.from('adapter bytes v2'));
  assert.equal(changed.ok, false);
  assert.match(changed.reason, /differ from the attested record/);
});

// ── The OAuth dance, end to end over real loopback HTTP ─────────────────────

async function dockedGemini() {
  const mock = await createMockGoogle({ clientId: 'mock-desktop-client' });
  const vaultDir = tmpVault();
  const rack = createBatteryRack({
    vaultDir, meter: noMeter,
    oauthClients: { 'gemini-api': { clientId: 'mock-desktop-client' } },
    providers: { 'gemini-api': mock.endpoints },
  });
  return { mock, vaultDir, rack };
}

test('oauth dock: full dance — loopback sign-in plugs Gemini in; the draw runs on the sealed token', async () => {
  const { mock, vaultDir, rack } = await dockedGemini();
  try {
    assert.equal(rack.status().find((s) => s.id === 'gemini-api').docked, false);
    const dance = await rack.startLoopbackLogin('gemini-api');
    assert.equal(dance.ok, true);
    assert.match(dance.url, /^http:\/\/127\.0\.0\.1:\d+\/o\/oauth2\/v2\/auth/, 'the flow points at the provider authorization endpoint');
    // The "owner's browser": follow the provider's redirect to our loopback listener.
    const page = await fetch(dance.url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /docked/);
    const settled = await dance.result;
    assert.equal(settled.ok, true, JSON.stringify(settled));
    assert.equal(rack.status().find((s) => s.id === 'gemini-api').docked, true, 'signed in = plugged in');

    // At rest, the tokens exist ONLY sealed: no vault file contains either token string.
    for (const f of walkFiles(vaultDir)) {
      const bytes = readFileSync(f, 'utf8');
      assert.ok(!bytes.includes('mock-access-token'), `no plaintext access token in ${f}`);
      assert.ok(!bytes.includes('mock-refresh-token'), `no plaintext refresh token in ${f}`);
    }

    // The draw: the socket's own governed path carries the sealed token as Bearer.
    const r = await rack.complete('gemini-api', { messages: MSGS });
    assert.equal(r.ok, true);
    assert.equal(r.text, 'mock gemini answer');
    assert.deepEqual(r.usage, { prompt: 14, generated: 3 });
    const gen = mock.requests.find((q) => q.path.includes(':generateContent'));
    assert.equal(gen.headers.authorization, 'Bearer mock-access-token-1');
    assert.ok(!JSON.stringify(r).includes('mock-access-token'), 'the result envelope never carries the token');
    assert.ok(!JSON.stringify(rack.status()).includes('mock-'), 'status never carries token material');
  } finally { await mock.close(); }
});

test('oauth protocol honesty: the mock refuses a wrong PKCE verifier, and a forged callback state dies at the client', async () => {
  const { mock, rack } = await dockedGemini();
  try {
    // Drive begin() by hand against the mock's /authorize to obtain a real code.
    const begun = rack.beginLogin('gemini-api', { redirectUri: 'http://127.0.0.1:9999/callback' });
    assert.equal(begun.ok, true);
    const authRes = await fetch(begun.url, { redirect: 'manual' });
    assert.equal(authRes.status, 302);
    const loc = new URL(authRes.headers.get('location'));
    const code = loc.searchParams.get('code');
    assert.ok(code);
    // Forged state: the client refuses before any token request is made.
    const tokenCallsBefore = mock.requests.filter((q) => q.path === '/token').length;
    const forged = await rack.completeLogin('gemini-api', { code, state: 'forged-state' });
    assert.equal(forged.ok, false);
    assert.match(forged.reason, /state mismatch/);
    assert.equal(mock.requests.filter((q) => q.path === '/token').length, tokenCallsBefore, 'no exchange was attempted');
    // Wrong verifier at the protocol level: the mock (like Google) refuses invalid_grant.
    const bad = await fetch(mock.endpoints.tokenEndpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: 'http://127.0.0.1:9999/callback', client_id: 'mock-desktop-client', code_verifier: 'the-wrong-verifier' }).toString(),
    });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, 'invalid_grant');
  } finally { await mock.close(); }
});

test('oauth refresh: an expired sealed login refreshes at draw time and the new token serves', async () => {
  const { mock, rack } = await dockedGemini();
  try {
    const dance = await rack.startLoopbackLogin('gemini-api');
    await fetch(dance.url);
    assert.equal((await dance.result).ok, true);
    // Age the sealed login past expiry, in the vault, the way time would.
    const slot = packOAuthSlot('gemini-api');
    const rec = JSON.parse(rack.vault.unseal(slot));
    rack.vault.seal(slot, JSON.stringify({ ...rec, expiresAt: Date.now() - 1000 }));
    const r = await rack.complete('gemini-api', { messages: MSGS });
    assert.equal(r.ok, true);
    const refresh = mock.requests.find((q) => q.path === '/token' && q.body.includes('grant_type=refresh_token'));
    assert.ok(refresh, 'the draw refreshed instead of failing');
    const gen = mock.requests.find((q) => q.path.includes(':generateContent'));
    assert.notEqual(gen.headers.authorization, 'Bearer mock-access-token-1');
    assert.ok(mock.accessTokens.has(gen.headers.authorization.replace('Bearer ', '')));
  } finally { await mock.close(); }
});

// ── The plugged-in effect, through the real socket on the one track ─────────

test('plugged-in effect: docked Gemini appears on the socket table and serves by id; undocked it is gone', async () => {
  const { mock, rack } = await dockedGemini();
  try {
    const socket = createBrainSocket({ library: LIB, rack });
    const before = socket.candidates().find((c) => c.id === 'pack:gemini-api');
    assert.equal(before.available, false);
    assert.equal(socket.governance(before).ok, false);

    const dance = await rack.startLoopbackLogin('gemini-api');
    await fetch(dance.url);
    assert.equal((await dance.result).ok, true);

    const after = socket.candidates().find((c) => c.id === 'pack:gemini-api');
    assert.equal(after.available, true, 'the same table, the same selection path — now with the battery in');
    assert.equal(socket.governance(after).ok, true);
    const drawn = await socket.dispatch({ id: 'pack:gemini-api', messages: MSGS });
    assert.equal(drawn.ok, true);
    assert.equal(drawn.kind, 'battery');
    assert.equal(drawn.text, 'mock gemini answer');

    await rack.undock('gemini-api');
    const gone = socket.candidates().find((c) => c.id === 'pack:gemini-api');
    assert.equal(gone.available, false, 'undocked = gone from the table');
    const refused = await socket.dispatch({ id: 'pack:gemini-api', messages: MSGS });
    assert.equal(refused.ok, false);
    assert.equal(refused.stage, 'governance');
    assert.match(refused.reason, /not docked/);
  } finally { await mock.close(); }
});

// ── Adapter integrity + no code exposure ────────────────────────────────────

test('armor protects the pack code: a vault attested against other adapter bytes refuses the dock', async () => {
  const vaultDir = tmpVault();
  const vault = createInstallVault({ dir: vaultDir });
  vault.attest('battery-packs-adapter', Buffer.from('some other adapter entirely'));
  const rack = createBatteryRack({ vault, meter: noMeter, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  const d = await rack.dockWithKey('grok-api', 'fixture-key-never-real');
  assert.equal(d.ok, false);
  assert.match(d.reason, /adapter integrity/);
  assert.equal(rack.status().find((s) => s.id === 'grok-api').docked, false);
});

test('no pack code is exposed: the rack status and the pack surface carry no source, paths, or shapes', async () => {
  const rack = createBatteryRack({ vaultDir: tmpVault(), meter: noMeter, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  const statusJson = JSON.stringify(rack.status());
  assert.ok(!statusJson.includes('battery-packs.mjs') && !statusJson.includes('/lib/'), 'status exposes no code surface');
  const pack = rack.packs[0];
  for (const forbidden of ['shape', 'descriptor', 'source', 'code', 'pull', 'weights', 'methods', 'readLibrary']) {
    assert.equal(pack[forbidden], undefined, `pack exposes no ${forbidden}`);
  }
});

// ── The permission subset, demonstrated ─────────────────────────────────────

test('permissions: every pack set is a STRICT subset of the Brain Library set — diff computed, not asserted', () => {
  const diff = permissionDiff();
  assert.equal(diff.strictSubset, true);
  assert.deepEqual([...diff.packOnly], [], 'a pack holds nothing the library does not');
  assert.deepEqual([...diff.libraryOnly].sort(), ['corpus-write', 'knowledge-read', 'methods-read', 'weights-execute', 'weights-stream'],
    'what the library streams and a pack never does');
  assert.deepEqual([...diff.shared].sort(), ['credential-custody', 'egress', 'inference', 'mount']);
  assert.equal(LIBRARY_PERMISSIONS.length, 9);
  assert.equal(PACK_PERMISSIONS.length, 4);

  const rack = createBatteryRack({ vaultDir: tmpVault(), meter: noMeter, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  for (const s of rack.status()) assert.deepEqual(s.permissions, [...PACK_PERMISSIONS], `${s.id} enumerates the pack set`);
  for (const p of rack.packs) {
    const set = p.permissionSet();
    assert.deepEqual([...set.permissions], [...PACK_PERMISSIONS]);
    assert.equal(set.bindings.egressHosts.length >= 1, true);
    assert.deepEqual([...set.bindings.credentialSlots], [`pack:${p.id}:api-key`, `pack:${p.id}:oauth`]);
    for (const perm of set.permissions) assert.ok(LIBRARY_PERMISSIONS.includes(perm), `${p.id}:${perm} ∈ library set`);
  }
  // The socket carries the same enumeration on the candidate itself.
  const socket = createBrainSocket({ library: LIB, rack });
  for (const c of socket.candidates().filter((x) => x.kind === 'battery')) {
    assert.deepEqual(c.permissions, [...PACK_PERMISSIONS], `${c.id} on the table carries the subset`);
  }
});

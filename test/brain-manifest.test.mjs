// test/brain-manifest.test.mjs — Slice 2, host brain-manifest adoption (lib/brain-manifest.mjs;
// docs/K-OFFICE-DESIGN.md §7 item 2). The invariants under test: the office adopts ONLY a manifest
// signed under the pinned install cert, by Kingmaker, bound to this installation, with every
// entry's declared schema hash matching its schema — tampering, an unpinned signer, an unknown
// signer, a different installation, expiry, schema drift, and any *:execute capability are all
// refusals, ledgered, leaving any prior adoption untouched. Once adopted, the registry is the
// runner's gate: a declared capability runs, an undeclared one refuses with the manifest cited,
// and a capability a newer manifest removes stops passing the moment the new manifest is adopted.
// The Lane D inventory reports every entry wired or not-wired — never silent.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  adoptBrainManifest, brainToolInventory, buildBrainManifest, loadAdoptedManifest,
  manifestDeclares, schemaHash, signBrainManifest, verifyBrainManifest,
} from '../lib/brain-manifest.mjs';
import { K_OFFICE_TOOL, openOfficeStore } from '../lib/k-office.mjs';
import { writeInstallIdentity } from '../lib/install-identity.mjs';
import { createRunner, enqueueJob } from '../lib/runner.mjs';

const NOW = Date.parse('2026-10-28T12:00:00Z');
const now = () => NOW;

const pinned = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pubPem = pinned.publicKey.export({ type: 'spki', format: 'pem' });
const stranger = generateKeyPairSync('ec', { namedCurve: 'P-256' });

const INSTALL = { installId: 'install-abc', deviceSha256: 'd'.repeat(64) };

const OFFICE_ENTRY = { name: 'kingmaker_office', capability: 'office:read', inputSchema: K_OFFICE_TOOL.inputSchema };
const RESEARCH_ENTRY = {
  name: 'research_lookup', capability: 'research:read',
  inputSchema: { type: 'object', properties: { q: { type: 'string' } }, additionalProperties: false },
};
const REPORT_ENTRY = {
  name: 'report_writer', capability: 'reports:write',
  inputSchema: { type: 'object', properties: { title: { type: 'string' } }, additionalProperties: false },
};

const envelope = (tools, { key = pinned.privateKey, ...over } = {}) => signBrainManifest(
  buildBrainManifest({ installId: INSTALL.installId, tools, manifestId: 'bm-1', version: 1, now, ...over }), key);

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const storeWithIdentity = () => {
  const store = openOfficeStore(join(tmp('k-office-brain-'), 'office'), { now });
  writeInstallIdentity(store.dir, INSTALL);
  return store;
};
const officeLedgerOf = (store) => readFileSync(join(store.dir, 'office-ledger.jsonl'), 'utf8')
  .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const adopt = (store, env) => adoptBrainManifest(store, env, { certKeyPem: pubPem, now });

test('a valid manifest is adopted whole: signature, signer, installation, and every schema hash', () => {
  const store = storeWithIdentity();
  const out = adopt(store, envelope([OFFICE_ENTRY, RESEARCH_ENTRY]));
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.manifest.manifestId, 'bm-1');
  assert.deepEqual(out.manifest.tools.map((t) => t.name), ['kingmaker_office', 'research_lookup']);
  assert.equal(out.manifest.tools[0].schemaSha256, schemaHash(K_OFFICE_TOOL.inputSchema),
    'the office tool entry is adopted with its exact schema, hash-checked');

  const onDisk = loadAdoptedManifest(store.dir);
  assert.deepEqual(onDisk, out.manifest, 'the registry file is the adopted record — one representation');
  assert.equal(manifestDeclares(store.dir, 'research:read'), true);
  assert.equal(manifestDeclares(store.dir, 'reports:write'), false, 'an undeclared capability is not declared');
  assert.ok(officeLedgerOf(store).some((e) => e.type === 'brain-manifest-adopted' && e.manifest === 'bm-1' && e.version === 1));
});

test('the runner gate runs on the adopted manifest: declared runs, undeclared refuses with the manifest cited', async () => {
  const store = storeWithIdentity();
  assert.equal(adopt(store, envelope([OFFICE_ENTRY, RESEARCH_ENTRY])).ok, true);
  const token = store.mint({ seatId: 'research-desk', capabilities: ['research:read', 'reports:write'], mintedBy: 'kingmaker' });
  const runner = createRunner({ store, token, now });
  const target = tmp('k-office-brain-target-');

  const job1 = enqueueJob(runner.dirs.root, {
    seat: 'research-desk', capability: 'research:read', kind: 'directory-inventory', params: { path: target },
  }, { now });
  const [first] = await runner.tick();
  assert.deepEqual([first.job, first.outcome], [job1.id, 'done'], 'a declared capability passes the gate and runs');

  const job2 = enqueueJob(runner.dirs.root, {
    seat: 'research-desk', capability: 'reports:write', kind: 'directory-inventory', params: { path: target },
  }, { now });
  const [second] = await runner.tick();
  assert.deepEqual([second.job, second.outcome], [job2.id, 'refused'],
    'the token holds reports:write — it is the MANIFEST that refuses this one');
  assert.match(second.reason, /not declared in the adopted brain manifest bm-1 \(v1\)/);
});

test('a tampered manifest is refused and nothing is adopted', () => {
  const store = storeWithIdentity();
  const good = envelope([OFFICE_ENTRY]);
  const claims = JSON.parse(good.payload);
  claims.version = 99; // edited after signing — the seal breaks
  const tampered = { ...good, payload: JSON.stringify(claims) };

  const out = adopt(store, tampered);
  assert.equal(out.ok, false);
  assert.match(out.reason, /signature did not verify/);
  assert.equal(loadAdoptedManifest(store.dir), null, 'a refused manifest adopts nothing');
  assert.ok(officeLedgerOf(store).some((e) => e.type === 'brain-manifest-refused' && /signature/.test(e.reason)));
});

test('a manifest from an unpinned signer is refused — the pin is the only key that speaks', () => {
  const store = storeWithIdentity();
  const out = adopt(store, envelope([OFFICE_ENTRY], { key: stranger.privateKey }));
  assert.equal(out.ok, false);
  assert.match(out.reason, /signature did not verify against the pinned install cert/);
  assert.equal(loadAdoptedManifest(store.dir), null);
});

test('an unknown signer is refused even under the pinned key — the manifest is Kingmaker\'s or it is nothing', () => {
  const store = storeWithIdentity();
  const out = adopt(store, envelope([OFFICE_ENTRY], { signer: 'mallory' }));
  assert.equal(out.ok, false);
  assert.match(out.reason, /unknown signer: mallory/);
  assert.equal(loadAdoptedManifest(store.dir), null);
});

test('schema drift refuses the whole manifest — no partial adoption of the honest entries', () => {
  const store = storeWithIdentity();
  const claims = buildBrainManifest({
    installId: INSTALL.installId, tools: [OFFICE_ENTRY, RESEARCH_ENTRY], manifestId: 'bm-drift', version: 1, now,
  });
  claims.tools[1].schemaSha256 = 'f'.repeat(64); // the declared hash no longer matches the schema
  const out = adopt(store, signBrainManifest(claims, pinned.privateKey));
  assert.equal(out.ok, false);
  assert.match(out.reason, /schema drift: tool research_lookup/);
  assert.equal(loadAdoptedManifest(store.dir), null, 'the honest entry is NOT adopted alongside the drifted one');
});

test('a manifest bound to a different installation, and an expired one, are refused', () => {
  const store = storeWithIdentity();
  const foreign = adopt(store, envelope([OFFICE_ENTRY], { installId: 'install-other' }));
  assert.equal(foreign.ok, false);
  assert.match(foreign.reason, /different installation/);

  const expired = adopt(store, envelope([OFFICE_ENTRY], { expiresAt: NOW - 1000 }));
  assert.equal(expired.ok, false);
  assert.match(expired.reason, /expired/);
  assert.equal(loadAdoptedManifest(store.dir), null);
});

test('no *:execute capability can be adopted, whatever the manifest says', () => {
  const store = storeWithIdentity();
  const out = adopt(store, envelope([{
    name: 'trade_executor', capability: 'trades:execute', inputSchema: { type: 'object', properties: {} },
  }]));
  assert.equal(out.ok, false);
  assert.match(out.reason, /no seat executes/);
  assert.equal(loadAdoptedManifest(store.dir), null);
});

test('a capability removed in a newer manifest stops passing the gate at re-adoption', async () => {
  const store = storeWithIdentity();
  assert.equal(adopt(store, envelope([OFFICE_ENTRY, RESEARCH_ENTRY])).ok, true);
  const token = store.mint({ seatId: 'research-desk', capabilities: ['research:read', 'reports:write'], mintedBy: 'kingmaker' });
  const runner = createRunner({ store, token, now });
  const target = tmp('k-office-brain-target-');
  const run = async (capability) => {
    const job = enqueueJob(runner.dirs.root, {
      seat: 'research-desk', capability, kind: 'directory-inventory', params: { path: target },
    }, { now });
    const [out] = await runner.tick();
    return out;
  };

  assert.equal((await run('research:read')).outcome, 'done', 'declared in bm-1: runs');

  const v2 = adopt(store, envelope([OFFICE_ENTRY, REPORT_ENTRY], { manifestId: 'bm-2', version: 2 }));
  assert.equal(v2.ok, true);
  assert.equal(loadAdoptedManifest(store.dir).manifestId, 'bm-2', 're-adoption replaces the registry wholesale');

  const removed = await run('research:read');
  assert.equal(removed.outcome, 'refused', 'removed from bm-2: the gate closes on it');
  assert.match(removed.reason, /adopted brain manifest bm-2 \(v2\)/);
  assert.equal((await run('reports:write')).outcome, 'done', 'newly declared in bm-2: runs');
});

test('a refused re-adoption leaves the standing adoption in force', () => {
  const store = storeWithIdentity();
  assert.equal(adopt(store, envelope([OFFICE_ENTRY, RESEARCH_ENTRY])).ok, true);
  const drift = buildBrainManifest({
    installId: INSTALL.installId, tools: [OFFICE_ENTRY], manifestId: 'bm-bad', version: 2, now,
  });
  drift.tools[0].schemaSha256 = '0'.repeat(64);
  assert.equal(adopt(store, signBrainManifest(drift, pinned.privateKey)).ok, false);
  const standing = loadAdoptedManifest(store.dir);
  assert.equal(standing.manifestId, 'bm-1', 'the refused manifest replaced nothing');
  assert.equal(manifestDeclares(store.dir, 'research:read'), true);
});

test('the Lane D inventory: every entry wired or not-wired, with the reason — none silent', () => {
  const store = storeWithIdentity();
  const before = brainToolInventory(store.dir);
  const officeRow = before.find((r) => r.name === 'kingmaker_office');
  assert.ok(officeRow, 'the office tool appears in the inventory before adoption too');
  assert.match(officeRow.brain, /^not wired — /, 'unadopted is stated, not hidden');
  assert.match(officeRow.office, /^wired — /);

  assert.equal(adopt(store, envelope([OFFICE_ENTRY, RESEARCH_ENTRY])).ok, true);
  const after = brainToolInventory(store.dir);
  assert.match(after.find((r) => r.name === 'kingmaker_office').brain, /^wired — .*bm-1/);
  const researchRow = after.find((r) => r.name === 'research_lookup');
  assert.equal(researchRow.capability, 'research:read');
  assert.match(researchRow.brain, /^wired — /);
  assert.ok(after.every((r) => /^(wired|not wired) — /.test(r.brain) && /^wired — /.test(r.office)),
    'every row carries a verdict on both sides of the line');
});

test('verifyBrainManifest stands alone: a well-formed manifest verifies, garbage does not', () => {
  const v = verifyBrainManifest(envelope([OFFICE_ENTRY]), { certKeyPem: pubPem, install: INSTALL, now });
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(verifyBrainManifest(null, { certKeyPem: pubPem, now }).ok, false);
  assert.equal(verifyBrainManifest({ payload: '{}', sig: 'AAAA', alg: 'ES256' }, { certKeyPem: pubPem, now }).ok, false);
});

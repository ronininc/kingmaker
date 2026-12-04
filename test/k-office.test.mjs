// test/k-office.test.mjs — K Office core (lib/k-office.mjs): the seat registry, the seat tokens, and the
// tool wiring. Carried from Kingmaker 4.4 Slice 1 (test/k-office.test.mjs there, 6/6) with ONE adaptation:
// the wiring test targets the companion's own tool registry (lib/tools.mjs) instead of the host's
// lib/mcp.mjs, which does not exist in this repo — lib/register.mjs hands the registry to the host at load.
// The invariants under test are the doctrine, not the mechanics: only Kingmaker mints, verification fails
// closed, no seat executes trades, and the tool is registered with the tool-calling layer.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { OFFICE_SEATS, K_OFFICE_TOOL, getSeat, officeManifest, officeToolResult, openOfficeStore } from '../lib/k-office.mjs';
import { COMPANION_TOOLS, dispatchTool, toolInventory } from '../lib/tools.mjs';

const store = () => openOfficeStore(mkdtempSync(join(tmpdir(), 'k-office-')));

test('registry: unique seat ids, every seat bound to a named engine, no seat executes trades', () => {
  const ids = OFFICE_SEATS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'seat ids are unique');
  for (const s of OFFICE_SEATS) {
    assert.ok(s.engine && s.engine.ref, `${s.id} names its engine binding`);
    assert.equal(s.money.executesTrades, false, `${s.id} must never execute trades`);
    for (const cap of s.scope) assert.ok(!cap.endsWith(':execute'), `${s.id} scope holds no execute capability: ${cap}`);
  }
  assert.equal(getSeat('kronos-desk').money.handlesMoney, true);
  assert.equal(getSeat('authority').kind, 'authority');
  assert.equal(getSeat('nope'), null);
});

test('mint: only Kingmaker mints; scope and duration are the seat\'s, clamped', () => {
  const s = store();
  assert.throws(() => s.mint({ seatId: 'kronos-desk', mintedBy: 'claude' }), /only Kingmaker mints/);
  assert.throws(() => s.mint({ seatId: 'authority', mintedBy: 'kingmaker' }), /never token-held/);
  assert.throws(() => s.mint({ seatId: 'kronos-desk', capabilities: ['trades:execute'], mintedBy: 'kingmaker' }), /no seat executes/);
  assert.throws(() => s.mint({ seatId: 'kronos-desk', capabilities: ['crm:read'], mintedBy: 'kingmaker' }), /outside the kronos-desk seat's scope/);
  const token = s.mint({ seatId: 'kronos-desk', minutes: 999999, mintedBy: 'kingmaker' });
  const { ok, claims } = s.verify(token);
  assert.equal(ok, true);
  assert.deepEqual(claims.caps, ['signals:read', 'proposals:write'], 'default capabilities are the seat scope');
  assert.equal(claims.exp - claims.iat, getSeat('kronos-desk').maxMinutes * 60_000, 'duration clamped to the seat max');
});

test('verify fails closed: forged, tampered, unknown, expired, mis-scoped', () => {
  let clock = 1_000_000;
  const s = openOfficeStore(mkdtempSync(join(tmpdir(), 'k-office-')), { now: () => clock });
  const token = s.mint({ seatId: 'research-desk', capabilities: ['research:read'], minutes: 10, mintedBy: 'kingmaker' });
  assert.equal(s.verify(token, { capability: 'research:read' }).ok, true);
  assert.equal(s.verify(token, { capability: 'reports:write' }).ok, false, 'capability not granted at mint is refused');
  assert.equal(s.verify('not-a-token').ok, false);
  assert.equal(s.verify(`${token}x`).ok, false, 'tampered signature refused');
  const [payload] = token.split('.');
  const forgedClaims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  forgedClaims.caps = ['research:read', 'reports:write'];
  const forged = `${Buffer.from(JSON.stringify(forgedClaims)).toString('base64url')}.${token.split('.')[1]}`;
  assert.equal(s.verify(forged).ok, false, 're-signed-by-nobody claims refused');
  const stranger = store();
  assert.equal(stranger.verify(token).ok, false, 'a token from another office is unknown here');
  clock += 11 * 60_000;
  assert.equal(s.verify(token).ok, false, 'expired is refused');
  assert.equal(s.verify(token).reason, 'token expired');
});

test('revoke: a revoked token verifies as nothing; the ledger records the office\'s life', () => {
  const dir = mkdtempSync(join(tmpdir(), 'k-office-'));
  const s = openOfficeStore(dir);
  const token = s.mint({ seatId: 'merchant-desk', mintedBy: 'kingmaker' });
  const { claims } = s.verify(token);
  assert.equal(s.listTokens()[0].state, 'active');
  assert.equal(s.revoke(claims.jti), true);
  assert.equal(s.revoke(claims.jti), false, 'second revoke is a no-op');
  assert.equal(s.verify(token).ok, false);
  assert.equal(s.listTokens()[0].state, 'revoked');
  const ledger = readFileSync(join(dir, 'office-ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).type);
  assert.deepEqual(ledger, ['mint', 'revoke', 'verify-refused']);
});

test('manifest + tool payload: seats carry live token counts; no secrets leak', () => {
  const s = store();
  s.mint({ seatId: 'kronos-desk', mintedBy: 'kingmaker' });
  const m = officeManifest(s);
  assert.equal(m.seats.find((x) => x.id === 'kronos-desk').activeTokens, 1);
  const payload = officeToolResult({ view: 'tokens' }, s);
  assert.equal(payload.tokens.length, 1);
  assert.ok(!JSON.stringify(payload).includes('office-secret'), 'no secret material in the tool payload');
  assert.ok(!('token' in payload.tokens[0]), 'token strings are never listed');
});

test('wiring: kingmaker_office is registered in the companion tool registry and answers', async () => {
  const def = COMPANION_TOOLS.find((t) => t.name === 'kingmaker_office');
  assert.deepEqual(def, K_OFFICE_TOOL, 'the registry holds the one definition from lib/k-office.mjs');
  assert.equal(def.annotations.readOnlyHint, true);
  const s = store();
  const r = await dispatchTool('kingmaker_office', {}, { office: s });
  const body = JSON.parse(r.content[0].text);
  assert.equal(body.seats.length, OFFICE_SEATS.length);
  assert.match(body.note, /No seat executes trades/);
  const t = await dispatchTool('kingmaker_office', { view: 'tokens' }, { office: s });
  assert.deepEqual(JSON.parse(t.content[0].text).tokens, []);
  assert.equal(toolInventory()[0].name, 'kingmaker_office', 'the wiring inventory names the tool');
  const unknown = await dispatchTool('kingmaker_nope', {}, { office: s });
  assert.match(JSON.parse(unknown.content[0].text).error, /unknown tool/);
});

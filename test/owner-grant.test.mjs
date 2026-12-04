// test/owner-grant.test.mjs — the owner path (lib/owner-grant.mjs through the gate in lib/access.mjs):
// the installation's owner runs the whole office free, with NO entitlement anywhere — and the grant that
// makes that possible is worthless on any other installation, even hand-carried with the office secret.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createOwnerGrant, verifyOwnerGrant, revokeOwnerGrant } from '../lib/owner-grant.mjs';
import { openGatedOffice } from '../lib/access.mjs';
import { writeInstallIdentity } from '../lib/install-identity.mjs';

const A = { installId: 'install-A', deviceSha256: 'a'.repeat(64) };
const B = { installId: 'install-B', deviceSha256: 'b'.repeat(64) };
const dir = () => mkdtempSync(join(tmpdir(), 'k-office-owner-'));

test('owner grant: created for a full identity, verifies for the same installation only', () => {
  const d = dir();
  assert.throws(() => createOwnerGrant({ dir: d, install: { installId: 'install-A' } }), /needs the installation identity/, 'no half-bound grants');
  const g = createOwnerGrant({ dir: d, install: A });
  assert.ok(g.grantId && g.sig, 'the grant is sealed at creation');
  assert.equal(verifyOwnerGrant({ dir: d, install: A }).ok, true);
  assert.equal(verifyOwnerGrant({ dir: d, install: B }).ok, false, 'the same folder under a different live identity is refused');
  assert.equal(verifyOwnerGrant({ dir: d, install: null }).ok, false, 'an unbound installation has no owner path');
  assert.equal(verifyOwnerGrant({ dir: dir(), install: A }).ok, false, 'no grant file → no owner path');
});

test('owner path through the gate: every seat live, zero entitlement present', async () => {
  const d = dir();
  writeInstallIdentity(d, A);
  createOwnerGrant({ dir: d, install: A });
  assert.equal(existsSync(join(d, 'entitlement.json')), false, 'there is no entitlement in this office — none');
  const office = openGatedOffice(d, { install: A });
  const access = await office.access();
  assert.equal(access.mode, 'owner');
  for (const seatId of ['kronos-desk', 'research-desk', 'documents-clerk', 'fabrication-desk']) {
    const token = await office.mint({ seatId, mintedBy: 'kingmaker' });
    assert.equal(office.verify(token).ok, true, `${seatId} staffed under the owner grant`);
  }
  const ledger = readFileSync(join(d, 'office-ledger.jsonl'), 'utf8');
  assert.match(ledger, /owner-grant-created/);
  assert.match(ledger, /access-granted/, 'the owner path is on the office record');
});

test('a grant carried to a DIFFERENT installation is refused — file alone, and file + secret together', async () => {
  const dA = dir();
  createOwnerGrant({ dir: dA, install: A });

  // Attack 1: the grant file alone walks to installation B (B's own secret, B's identity).
  const dB = dir();
  writeInstallIdentity(dB, B);
  copyFileSync(join(dA, 'owner-grant.json'), join(dB, 'owner-grant.json'));
  const v1 = verifyOwnerGrant({ dir: dB, install: B });
  assert.equal(v1.ok, false, 'grant file alone: refused on B');
  const officeB = openGatedOffice(dB, { install: B });
  assert.equal((await officeB.access()).mode, null, 'and the gate stays locked on B');
  await assert.rejects(() => officeB.mint({ seatId: 'kronos-desk', mintedBy: 'kingmaker' }), /seats refused/);

  // Attack 2: the grant AND this office's secret walk together. The seal now verifies — the IDENTITY
  // binding is what refuses it, because B is not the installation the grant was minted for.
  const dB2 = dir();
  writeInstallIdentity(dB2, B);
  copyFileSync(join(dA, 'owner-grant.json'), join(dB2, 'owner-grant.json'));
  copyFileSync(join(dA, 'office-secret.key'), join(dB2, 'office-secret.key'));
  const v2 = verifyOwnerGrant({ dir: dB2, install: B });
  assert.equal(v2.ok, false, 'grant + secret together: still refused on B');
  assert.match(v2.reason, /different installation/);
});

test('tampering and revocation: an edited grant fails its seal; a revoked grant is gone', () => {
  const d = dir();
  createOwnerGrant({ dir: d, install: A });
  const p = join(d, 'owner-grant.json');
  const g = JSON.parse(readFileSync(p, 'utf8'));
  writeFileSync(p, JSON.stringify({ ...g, installId: B.installId }));
  assert.equal(verifyOwnerGrant({ dir: d, install: A }).ok, false, 'edited claims break the seal');

  const d2 = dir();
  createOwnerGrant({ dir: d2, install: A });
  assert.equal(revokeOwnerGrant({ dir: d2 }), true);
  assert.equal(revokeOwnerGrant({ dir: d2 }), false, 'second revoke is a no-op');
  assert.equal(verifyOwnerGrant({ dir: d2, install: A }).ok, false, 'revoked is refused');
});

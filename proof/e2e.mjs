// proof/e2e.mjs — the end-to-end proof, on the REAL path:
//   test CRM membership record → this bridge's issuer → signed envelope → stored in an office folder
//   → K Office's OWN resolveOfficeAccess (~/workspace/k-office/lib/access.mjs, unmodified) → entitled.
// Revocation is answered by a local server speaking the update host's real /cert-status protocol.
// The signing key is a THROWAWAY P-256 pair generated in scratch for this proof: the production
// install-cert private key is owner-side by design (it is not on this machine — existence-checked),
// and the no-sight law bars bringing it here. The verifier side runs K Office's production code with
// the test public key passed through its own certKeyPem parameter; the production pin is untouched.
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { issueForMembership } from '../lib/issuer.mjs';

const K_OFFICE = new URL('file:///home/hatch/workspace/k-office/lib/');
const { resolveOfficeAccess } = await import(new URL('access.mjs', K_OFFICE));
const { writeInstallIdentity } = await import(new URL('install-identity.mjs', K_OFFICE));

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); };

const scratch = mkdtempSync(join(tmpdir(), 'kob-e2e-'));
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const keyPath = join(scratch, 'cert-private.pem');
writeFileSync(keyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
const pub = pair.publicKey.export({ type: 'spki', format: 'pem' });

const DAY = 86_400_000;
const now = Date.now();
const iso = (t) => new Date(t).toISOString();
const ACTIVE = { id: 'mem-e2e-001', status: 'active', currentPeriodEnd: iso(now + 30 * DAY) };
const LAPSED = { id: 'mem-e2e-002', status: 'cancelled', currentPeriodEnd: iso(now + 30 * DAY) };
const ENDED = { id: 'mem-e2e-003', status: 'active', currentPeriodEnd: iso(now - DAY) };
const INSTALL = { installId: 'install-e2e-001', deviceSha256: 'b'.repeat(64) };

// --- the update host's /cert-status protocol, served locally -----------------------------------
let revokedAnswer = false;
const host = createServer((req, res) => {
  if (req.url.startsWith('/cert-status')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ revoked: revokedAnswer })); }
  else { res.writeHead(404); res.end(); }
});
await new Promise((r) => host.listen(0, '127.0.0.1', r));
const revocation = { config: { url: `http://127.0.0.1:${host.address().port}`, key: 'e2e-host-key' } };

// --- the office folder, built with K Office's own identity writer --------------------------------
const office = join(scratch, 'office');
writeInstallIdentity(office, INSTALL);

// --- 1 · the issuer mints from the ACTIVE membership ---------------------------------------------
let envelope;
try {
  ({ envelope } = issueForMembership({ membership: ACTIVE, ...INSTALL, keyPath, publicKeyPem: pub }));
  check('issuer mints from an active membership', true, `order=crm-membership:${ACTIVE.id}`);
} catch (e) { check('issuer mints from an active membership', false, e.message); }
writeFileSync(join(office, 'entitlement.json'), `${JSON.stringify(envelope)}\n`, { mode: 0o600 });

// --- 2 · K Office's own entitled path accepts ------------------------------------------------------
const v1 = await resolveOfficeAccess({ dir: office, certKeyPem: pub, revocation });
check('K Office resolveOfficeAccess → entitled', v1.mode === 'entitled', v1.mode === 'entitled' ? `sku=${v1.claims.sku}, expires=${v1.claims.expiresAt}` : JSON.stringify(v1.refusals));

// --- 3 · negative control: a lapsed membership gets NO envelope ------------------------------------
let lapsedRefused = false;
try { issueForMembership({ membership: LAPSED, ...INSTALL, keyPath, publicKeyPem: pub }); } catch (e) { lapsedRefused = /not active/.test(e.message); }
check('lapsed membership → issuer refuses, no envelope', lapsedRefused);

// --- 4 · negative control: active status, period already ended --------------------------------------
let endedRefused = false;
try { issueForMembership({ membership: ENDED, ...INSTALL, keyPath, publicKeyPem: pub }); } catch (e) { endedRefused = /period has ended/.test(e.message); }
check('ended-period membership → issuer refuses', endedRefused);

// --- 5 · negative control: the envelope is bound to its installation ---------------------------------
const foreign = join(scratch, 'office-foreign');
writeInstallIdentity(foreign, { installId: 'install-other-999', deviceSha256: 'c'.repeat(64) });
writeFileSync(join(foreign, 'entitlement.json'), `${JSON.stringify(envelope)}\n`, { mode: 0o600 });
const v2 = await resolveOfficeAccess({ dir: foreign, certKeyPem: pub, revocation });
check('envelope in a foreign installation → refused', v2.mode === null, (v2.refusals || []).join('; '));

// --- 6 · negative control: a tampered envelope is refused ---------------------------------------------
const tampered = join(scratch, 'office-tampered');
writeInstallIdentity(tampered, INSTALL);
const bad = { ...envelope, sig: envelope.sig.slice(0, -2) + (envelope.sig.endsWith('AA') ? 'BB' : 'AA') };
writeFileSync(join(tampered, 'entitlement.json'), `${JSON.stringify(bad)}\n`, { mode: 0o600 });
const v3 = await resolveOfficeAccess({ dir: tampered, certKeyPem: pub, revocation });
check('tampered signature → refused', v3.mode === null, (v3.refusals || []).join('; '));

// --- 7 · negative control: the host answers revoked -----------------------------------------------------
revokedAnswer = true;
const v4 = await resolveOfficeAccess({ dir: office, certKeyPem: pub, revocation });
check('host /cert-status revoked → refused', v4.mode === null, (v4.refusals || []).join('; '));
revokedAnswer = false;

// --- 8 · the envelope expires WITH the membership (grant never outlives it) ------------------------------
const claims = JSON.parse(envelope.payload);
check('envelope expiresAt == membership period end', claims.expiresAt === ACTIVE.currentPeriodEnd, claims.expiresAt);

host.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed · scratch ${scratch}`);
process.exit(failed.length ? 1 : 0);

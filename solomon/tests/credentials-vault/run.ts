// Proof of the dedicated credential vault's security properties: physical isolation from
// the governance DB, encryption at rest (plaintext never on disk), metadata-only listing
// (secret never leaks, username masked), audited single plaintext exit, and fail-closed on
// tamper / wrong key / revoked. No real provider, no network.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-credvault-');

const SECRET = 'PLAINTEXT-NEVER-ON-DISK-a1b2c3d4e5';
const USERNAME = 'super-distinct-user-9z8y7x@example.com';

async function main(): Promise<void> {
  const vault = await import('../../server/src/storage/credentials-vault.js');
  const { getVaultDir, getDataRoot, getSqliteDir } = await import('../../server/src/utils/runtime-paths.js');
  const h = createResultsHarness('CREDENTIAL VAULT');
  h.start();

  // Provision a credential (the operator is the writer; here the test stands in).
  const meta = vault.storeCredential({ service: 'OpenAI', account: 'default', displayName: 'OpenAI', username: USERNAME, secret: SECRET, secretKind: 'api_key', loginUrl: 'https://platform.openai.com/login' });

  // CV-01 store returns METADATA only — masked username, no secret anywhere in the object
  const metaStr = JSON.stringify(meta);
  h.check('CV-01 store returns metadata with NO secret + masked username',
    !metaStr.includes(SECRET) && !metaStr.includes(USERNAME) && meta.usernameMasked.includes('*') && meta.service === 'openai', metaStr);

  // CV-02 physical isolation: vault DB lives under the secure root, NOT the data/sqlite DB
  const vaultFile = vault.vaultDatabaseFile();
  h.check('CV-02 vault DB is physically separated from the governance DB',
    vaultFile.startsWith(getVaultDir()) && !vaultFile.startsWith(getSqliteDir()) && !vaultFile.startsWith(join(getDataRoot(), 'sqlite')), vaultFile);

  // CV-03 encryption at rest: no vault file's raw bytes contain the plaintext secret or username
  vault.__closeVaultForTests(); // flush WAL to disk
  const vaultDir = getVaultDir();
  const blobs = readdirSync(vaultDir).map((f) => readFileSync(join(vaultDir, f)).toString('latin1'));
  const anyHasSecret = blobs.some((b) => b.includes(SECRET));
  const anyHasUser = blobs.some((b) => b.includes(USERNAME));
  h.check('CV-03 plaintext secret + username are NOT present on disk (encrypted at rest)',
    !anyHasSecret && !anyHasUser && blobs.some((b) => b.length > 0), `secretOnDisk=${anyHasSecret} userOnDisk=${anyHasUser}`);

  // CV-04 listing leaks nothing
  const list = vault.listCredentialMetadata();
  const listStr = JSON.stringify(list);
  h.check('CV-04 metadata listing never leaks the secret or full username',
    list.length === 1 && !listStr.includes(SECRET) && !listStr.includes(USERNAME) && list[0].usernameMasked.includes('*'), listStr);

  // CV-05 the single plaintext exit works for the injection lane AND is audited
  const before = vault.vaultInventory().accesses;
  const inj = vault.getCredentialForInjection({ service: 'openai', actorId: 'operator', purpose: 'login openai', approvalId: 'appr-1' });
  const after = vault.vaultInventory().accesses;
  h.check('CV-05 injection returns the real secret to the runtime lane, access audited',
    inj.secret === SECRET && inj.username === USERNAME && after === before + 1 && vault.listVaultAccessLog(1)[0].purpose === 'login openai', `access ${before}->${after}`);

  // CV-06 fail-closed on tamper (GCM auth tag mismatch) + integrity check catches it
  vault.storeCredential({ service: 'stripe', username: 'u@stripe.com', secret: 'stripe-secret-xyz' });
  vault.__closeVaultForTests();
  const raw = new DatabaseSync(vaultFile);
  raw.exec('PRAGMA busy_timeout = 5000');
  raw.prepare("UPDATE vault_credentials SET secretCipher = 'AAAA' WHERE service = 'stripe'").run();
  raw.close();
  let tamperThrew = false;
  try { vault.getCredentialForInjection({ service: 'stripe', actorId: 'operator', purpose: 'x' }); } catch (e) { tamperThrew = /FAIL_CLOSED/.test(String(e)); }
  const integ = vault.verifyVaultIntegrity();
  h.check('CV-06 tampered ciphertext fails closed + integrity check flags it',
    tamperThrew && integ.valid === false && integ.brokenAt.length >= 1, `threw=${tamperThrew} valid=${integ.valid}`);

  // CV-07 revoked credential can no longer be injected
  vault.revokeCredential(meta.id, 'test revoke');
  let revokedThrew = false;
  try { vault.getCredentialForInjection({ service: 'openai', actorId: 'operator', purpose: 'x' }); } catch (e) { revokedThrew = /FAIL_CLOSED/.test(String(e)); }
  h.check('CV-07 a revoked credential is no longer retrievable', revokedThrew, `threw=${revokedThrew}`);

  // CV-08 wrong key fails closed (never returns garbage)
  vault.storeCredential({ service: 'authnet', username: 'u@authnet.com', secret: 'authnet-secret-123' });
  process.env.SOLOMON_VAULT_KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
  vault.__closeVaultForTests();
  let wrongKeyThrew = false;
  try { vault.getCredentialForInjection({ service: 'authnet', actorId: 'operator', purpose: 'x' }); } catch (e) { wrongKeyThrew = /FAIL_CLOSED/.test(String(e)); }
  delete process.env.SOLOMON_VAULT_KEY; // restore the file key
  vault.__closeVaultForTests();
  h.check('CV-08 a wrong vault key fails closed (no plaintext returned)', wrongKeyThrew, `threw=${wrongKeyThrew}`);

  h.finish();
  process.exit(0);
}

void main();

#!/usr/bin/env node
// install/install.mjs — the companion installer: how a Kingmaker installation ADOPTS K Office.
//
//   node install/install.mjs stage
//       Verify this package against its manifest.json (every payload file's size + SHA-256, the archive
//       hash, the entry contract). This is the package-side check; the host re-checks everything again at
//       install and at load, with the Release-key manifest signature on top (host lib/addons.mjs) — the
//       installer is never the only gate.
//
//   node install/install.mjs adopt [--office <dir>] [--owner] [--install-id <id> --device-sha256 <hex>]
//                                  [--entitlement <file>]
//       Prepare an installation's office folder (default: Kingmaker's Files/Office):
//         — identity: with --install-id/--device-sha256, record the installation's identity (the
//           launcher's values). With --owner and no identity recorded yet, generate a local pair and say
//           so plainly — on the owner's own self-installed machine that pair IS the installation identity
//           until the launcher's handoff format is pinned (lib/install-identity.mjs).
//         — --owner: create the owner grant (lib/owner-grant.mjs). Run this ONLY on the owner's machine.
//         — --entitlement <file>: store a purchased entitlement envelope as the office's entitlement.json
//           (0600). The entitlement is the charge artifact; this command takes no payment and never will.
//       Prints the resulting access resolution and the tool wiring inventory.
//
//   node install/install.mjs verify [--office <dir>]
//       Resolve access for an office folder (owner → entitled → locked) and print it, read-only apart
//       from the office ledger's own access lines.
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultOfficeDir } from '../lib/k-office.mjs';
import { resolveOfficeAccess } from '../lib/access.mjs';
import { createOwnerGrant } from '../lib/owner-grant.mjs';
import { readInstallIdentity, writeInstallIdentity } from '../lib/install-identity.mjs';
import { toolInventory } from '../lib/tools.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const arg = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; };
const has = (name) => process.argv.includes(name);

function stage() {
  const m = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
  const problems = [];
  if (m.schema !== 'ronin.addon/1') problems.push('manifest is not ronin.addon/1');
  if (!m.entry || m.entry.export !== 'register') problems.push('entry must export register');
  const bufs = [];
  for (const f of m.files ?? []) {
    const p = join(root, f.path);
    if (!existsSync(p)) { problems.push(`missing file ${f.path}`); continue; }
    const buf = readFileSync(p);
    if (buf.length !== f.size) problems.push(`size mismatch ${f.path}`);
    if (sha256(buf) !== f.sha256) problems.push(`hash mismatch ${f.path}`);
    bufs.push(buf);
  }
  if (sha256(Buffer.concat(bufs)) !== m.archive?.sha256) problems.push('archive hash mismatch');
  if (!(m.files ?? []).some((f) => f.path === m.entry?.module)) problems.push('entry.module is not one of the files');
  console.log(problems.length ? `STAGE FAILED:\n- ${problems.join('\n- ')}` : `stage ok: ${m.id} ${m.version} (${m.files.length} files, archive ${m.archive.sha256.slice(0, 12)}…)`);
  return problems.length === 0;
}

async function adopt() {
  const dir = arg('--office') ?? defaultOfficeDir();
  let identity = readInstallIdentity(dir);
  const installId = arg('--install-id');
  const deviceSha256 = arg('--device-sha256');
  if (installId || deviceSha256) {
    identity = writeInstallIdentity(dir, { installId, deviceSha256 });
    console.log(`identity recorded (installer's values): ${identity.installId}`);
  } else if (has('--owner') && !identity) {
    identity = writeInstallIdentity(dir, {
      installId: `install-${randomBytes(6).toString('hex')}`,
      deviceSha256: sha256(randomBytes(32)),
    });
    console.log(`identity generated for this installation: ${identity.installId} (stands in for the launcher's values until its handoff format is pinned)`);
  }
  if (has('--owner')) {
    if (!identity) { console.log('REFUSED: --owner needs an installation identity (pass --install-id and --device-sha256)'); process.exitCode = 1; return; }
    const g = createOwnerGrant({ dir, install: identity });
    console.log(`owner grant created: ${g.grantId} — bound to this installation only; the owner path is live.`);
  }
  const entFile = arg('--entitlement');
  if (entFile) {
    copyFileSync(entFile, join(dir, 'entitlement.json'));
    console.log('entitlement stored (entitlement.json). It is verified at every mint; storing is not trusting.');
  }
  const access = await resolveOfficeAccess({ dir, install: identity ?? undefined });
  console.log(access.mode ? `access: ${access.mode}` : `access: LOCKED — ${access.refusals.join('; ')}`);
  for (const t of toolInventory()) console.log(`tool ${t.name}: registry ${t.registry.split(' — ')[0]}; dispatch wired`);
}

async function verify() {
  const dir = arg('--office') ?? defaultOfficeDir();
  const access = await resolveOfficeAccess({ dir });
  console.log(JSON.stringify({ office: dir, ...access }, null, 2));
}

const cmd = process.argv[2];
if (cmd === 'stage') { if (!stage()) process.exitCode = 1; }
else if (cmd === 'adopt') { await adopt(); }
else if (cmd === 'verify') { await verify(); }
else { console.log('usage: node install/install.mjs stage | adopt [--office <dir>] [--owner] [--install-id <id> --device-sha256 <hex>] [--entitlement <file>] | verify [--office <dir>]'); process.exitCode = cmd ? 1 : 0; }

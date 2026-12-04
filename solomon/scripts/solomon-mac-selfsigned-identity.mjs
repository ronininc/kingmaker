// SOLOMON — STABLE, FREE, SELF-SIGNED macOS CODE-SIGNING IDENTITY (no Apple Developer account).
//
// ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
// The operator has NO Apple Developer account and must NOT need one. macOS TCC
// (the microphone + camera permission store) keys a granted permission to the
// app's DESIGNATED REQUIREMENT, which is derived from the code signature. An
// ad-hoc signature (`codesign --sign -`) has NO stable identity, so every rebuild
// produces a different (effectively identity-less) requirement and TCC FORGETS
// the grant — the exact reason voice/vision permission "drops" between builds.
//
// A self-signed code-signing certificate with a FIXED common name ("Solomon Local")
// gives the app a STABLE designated requirement across rebuilds — for free, with no
// Apple Developer account and no $99 — so TCC REMEMBERS the mic + camera grant.
//
// ── WHAT IT DOES ─────────────────────────────────────────────────────────────
// Idempotently ensures a persistent self-signed code-signing identity named
// "Solomon Local" exists in the login keychain:
//   • If `security find-identity -v -p codesigning` already lists "Solomon Local",
//     it is REUSED verbatim (never regenerated — regenerating would mint a new key,
//     change the designated requirement, and make TCC forget again).
//   • Otherwise it generates a private key + self-signed X.509 cert (codeSigning
//     extendedKeyUsage) with `openssl`, imports it into the login keychain with
//     `security import`, and authorizes /usr/bin/codesign to use it without a UI
//     prompt (`security set-key-partition-list`, which needs the LOGIN KEYCHAIN
//     password — normally the macOS account password; it is asked for on the
//     terminal, or read from SOLOMON_KEYCHAIN_PASSWORD. If that step is skipped or
//     fails, codesign shows a one-time keychain dialog: choose "Always Allow").
//
// ── HONEST SCOPE (never hidden) ──────────────────────────────────────────────
// Self-signing is for the LOCAL OWNER's own Mac. It does NOT notarize and does NOT
// produce a Gatekeeper-clean bundle distributable to OTHER Macs — that still needs a
// paid Apple Developer ID + notarization. For a personal, single-owner program this
// is the CORRECT scope, not a limitation to hide. See
// docs/SOLOMON_MAC_SELFSIGNED_LOCAL_SOVEREIGNTY.md.
//
// ── PLATFORM ─────────────────────────────────────────────────────────────────
// codesign/security/TCC exist only on macOS. On any non-darwin host (e.g. the
// Linux cloud build env) this prints DEFERRED-TO-MAC and exits 0 — it authors the
// on-Mac flow, it never fakes it.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The FIXED identity name. `codesign --sign "$SOLOMON_SIGNING_IDENTITY"` matches the
// certificate by this common name; keeping it constant is what keeps the designated
// requirement — and therefore the TCC grant — stable across rebuilds.
export const SOLOMON_SELF_SIGNED_IDENTITY = 'Solomon Local';

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', ...opts });
}

/** Classify `openssl version` output. macOS ships LibreSSL as /usr/bin/openssl. */
export function opensslFlavor(versionText) {
  const text = String(versionText ?? '').trim();
  if (/^LibreSSL\b/i.test(text)) return 'libressl';
  const match = /^OpenSSL\s+(\d+)\./i.exec(text);
  if (match) return Number(match[1]) >= 3 ? 'openssl3' : 'openssl1';
  return 'unknown';
}

/**
 * `openssl pkcs12 -export` arguments that produce a PKCS#12 the macOS Security
 * framework can import, on BOTH implementations. OpenSSL 3 defaults to AES-256 +
 * a SHA-256 MAC, which `security import` rejects ("MAC verification failed");
 * `-legacy` fixes that on OpenSSL 3 but is an UNKNOWN OPTION to LibreSSL (stock
 * macOS /usr/bin/openssl). Naming the classic algorithms explicitly
 * (-keypbe/-certpbe PBE-SHA1-3DES, -macalg sha1) is accepted by LibreSSL, OpenSSL
 * 1.1 and OpenSSL 3 alike, and needs no legacy provider (3DES is in the default one).
 */
export function pkcs12ExportArgs({ keyPath, certPath, name, p12Path, p12Pass }) {
  return ['pkcs12', '-export', '-inkey', keyPath, '-in', certPath,
    '-name', name, '-out', p12Path, '-passout', `pass:${p12Pass}`, '-keyex',
    '-keypbe', 'PBE-SHA1-3DES', '-certpbe', 'PBE-SHA1-3DES', '-macalg', 'sha1'];
}

/**
 * `security set-key-partition-list` arguments. With a password it is passed via -k;
 * without one `security` prompts for the login-keychain password on the terminal.
 */
export function partitionListArgs(loginKeychain, password) {
  return ['set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s',
    ...(password ? ['-k', password] : []), loginKeychain];
}

/** Does a code-signing identity with the fixed CN already exist in the keychain? */
export function selfSignedIdentityPresent(name = SOLOMON_SELF_SIGNED_IDENTITY) {
  // Intentionally NOT `-v` (valid-only). A freshly self-signed cert has no CA chain,
  // so macOS marks it CSSMERR_TP_NOT_TRUSTED and `-v` reports 0 valid identities —
  // even though the cert + private key ARE present and fully usable by codesign for
  // LOCAL signing, which is all a stable-designated-requirement TCC identity needs.
  // Gating on `-v` made this throw on its OWN just-created identity (line "imported
  // but does not appear …") and, because the idempotency check above then also missed
  // it, every re-run minted ANOTHER duplicate "Solomon Local" — which in turn makes
  // `codesign --sign "Solomon Local"` ambiguous. Match on presence, trust-agnostic.
  const r = run('security', ['find-identity', '-p', 'codesigning']);
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  // A present identity appears as: `  1) <40-hex-sha1> "Solomon Local" (CSSMERR_TP_NOT_TRUSTED)`.
  return out.includes(`"${name}"`);
}

function main() {
  const name = String(process.env.SOLOMON_SIGNING_IDENTITY || SOLOMON_SELF_SIGNED_IDENTITY).trim() || SOLOMON_SELF_SIGNED_IDENTITY;

  if (process.platform !== 'darwin') {
    console.log('DEFERRED-TO-MAC: self-signed code-signing identity creation runs only on macOS (security/codesign/TCC are macOS-only).');
    console.log(`On the operator's Mac this ensures a STABLE identity named "${name}" in the login keychain.`);
    console.log('Static verification (identity name is fixed, flow is idempotent, notarization is never claimed) runs on any host via');
    console.log('  npm run solomon:mac-selfsigned-tcc-proof');
    process.exit(0);
  }

  // Idempotent: reuse an existing identity rather than mint a new key (a new key would
  // change the designated requirement and make TCC forget the grant).
  if (selfSignedIdentityPresent(name)) {
    console.log(`REUSED: stable self-signed code-signing identity "${name}" already present in the login keychain — not regenerated.`);
    console.log('TCC will continue to key the mic + camera grant to this stable identity across rebuilds.');
    process.exit(0);
  }

  const loginKeychain = (run('security', ['login-keychain']).stdout || '').trim().replace(/^"|"$/g, '') || `${process.env.HOME}/Library/Keychains/login.keychain-db`;
  const workDir = mkdtempSync(path.join(tmpdir(), 'solomon-selfsign-'));
  const keyPath = path.join(workDir, 'solomon-local.key');
  const certPath = path.join(workDir, 'solomon-local.cer');
  const p12Path = path.join(workDir, 'solomon-local.p12');
  const cnfPath = path.join(workDir, 'openssl.cnf');
  // A fresh, random passphrase for the transient .p12 — it never leaves this host and
  // the imported private key lives protected in the login keychain afterward.
  const p12Pass = run('bash', ['-c', 'openssl rand -hex 16']).stdout.trim() || 'solomon-local-transient';

  // codeSigning EKU is what makes `security find-identity -p codesigning` list it and
  // what codesign requires of a signing certificate.
  writeFileSync(cnfPath, [
    '[req]',
    'distinguished_name = dn',
    'x509_extensions = v3',
    'prompt = no',
    '[dn]',
    `CN = ${name}`,
    '[v3]',
    'basicConstraints = critical,CA:false',
    'keyUsage = critical,digitalSignature',
    'extendedKeyUsage = critical,codeSigning',
    'subjectKeyIdentifier = hash',
    '',
  ].join('\n'), 'utf8');

  try {
    // PEM throughout: OpenSSL 3.x's `pkcs12 -export` rejects `-inform DER` (and there is no reason to
    // hand it a DER cert — the p12 container is what `security import` consumes). Generating the cert +
    // key as PEM is the portable path that works on both Homebrew OpenSSL 3.x and macOS LibreSSL.
    const gen = run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath,
      '-out', certPath, '-days', '3650', '-nodes', '-config', cnfPath]);
    if ((gen.status ?? 1) !== 0) throw new Error(`openssl cert generation failed: ${(gen.stderr || '').trim()}`);

    // The macOS Security.framework importer only verifies the classic SHA1-MAC / 3DES PKCS#12 —
    // with OpenSSL 3's SHA-256 default `security import` fails with a misleading "MAC verification
    // failed ... (wrong password?)". The explicit algorithms below work on LibreSSL (stock macOS,
    // which has no `-legacy`) and on Homebrew OpenSSL 3.
    const flavor = opensslFlavor(run('openssl', ['version']).stdout);
    const pack = run('openssl', pkcs12ExportArgs({ keyPath, certPath, name, p12Path, p12Pass }));
    if ((pack.status ?? 1) !== 0) throw new Error(`openssl (${flavor}) pkcs12 export failed: ${(pack.stderr || '').trim()}`);

    // Import into the login keychain, authorizing codesign to use the key.
    const imp = run('security', ['import', p12Path, '-k', loginKeychain, '-P', p12Pass,
      '-T', '/usr/bin/codesign', '-T', '/usr/bin/security']);
    if ((imp.status ?? 1) !== 0) throw new Error(`security import failed: ${(imp.stderr || '').trim()}`);

    // Allow codesign to access the key non-interactively (macOS Sierra+ partition list). This needs
    // the LOGIN KEYCHAIN password (normally the account password) — an empty -k '' silently fails on
    // every real account. Use SOLOMON_KEYCHAIN_PASSWORD if given, else let `security` prompt on the
    // terminal; report the outcome either way.
    const keychainPassword = String(process.env.SOLOMON_KEYCHAIN_PASSWORD ?? '');
    let partitionOk = false;
    if (keychainPassword || process.stdin.isTTY) {
      if (!keychainPassword) console.log('Authorizing codesign to use the new key — enter your login keychain password (usually your macOS account password):');
      const partition = spawnSync('security', partitionListArgs(loginKeychain, keychainPassword), {
        stdio: keychainPassword ? ['ignore', 'ignore', 'pipe'] : 'inherit',
        encoding: 'utf8',
      });
      partitionOk = (partition.status ?? 1) === 0;
      if (!partitionOk) {
        console.warn(`WARN: security set-key-partition-list failed (exit ${partition.status ?? 'null'}${partition.stderr ? `: ${String(partition.stderr).trim()}` : ''}).`);
      }
    } else {
      console.warn('WARN: not a terminal and SOLOMON_KEYCHAIN_PASSWORD is unset — skipped `security set-key-partition-list`.');
    }
    if (!partitionOk) {
      console.warn('codesign will show a keychain dialog the first time it uses "' + name + '": enter your password and choose "Always Allow".');
      console.warn(`To authorize it now instead: security ${partitionListArgs(loginKeychain).join(' ')}`);
    }

    if (!selfSignedIdentityPresent(name)) {
      throw new Error(`identity "${name}" was imported but does not appear as a code-signing identity — check keychain trust.`);
    }
    console.log(`CREATED: stable self-signed code-signing identity "${name}" in ${loginKeychain}.`);
    console.log('Sign the private build with it via:');
    console.log(`  SOLOMON_SIGNING_IDENTITY="${name}" npm run package:mac`);
    console.log('This is LOCAL-OWNER scope: NOT notarized, NOT Gatekeeper-clean for other Macs (correct for a personal program).');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

// Entry guard: compare real filesystem paths. `import.meta.url === \`file://${argv[1]}\``
// never matched a path containing spaces (the URL is percent-encoded), so the script
// exited 0 silently from e.g. "~/My Projects/TSS".
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(path.resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main();
}

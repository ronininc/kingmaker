// sealed-command.mjs — the sealed install command, consumer half.
//
// The CRM serves each product's install command as an opaque Scripture
// Armor envelope (install.commandSealed, schema ronin.install-command/1 —
// sealed at catalog bake time by the operator's signer to a per-bake
// recipient, its key escrowed signer → per-bake escrow in the envelope's
// pin; see the Kingmaker tree's lib/install-command-seal.mjs). The
// plaintext inside is a command SPEC — { package, argv } — never a shell
// string, and the familiar `npx @ronininc/…` line is never materialized:
// not served, not printed, not logged, not written to disk.
//
// THE HAND-OFF: whoever holds the envelope (the Launcher core behind its
// Install button, or a terminal the owner controls) invokes THIS binary
// with the envelope and nothing else:
//   RONIN_INSTALL_COMMAND_ENVELOPE=<base64url(JSON envelope)>  — env form
//   --command-envelope-file <path-to-envelope.json>            — file form
// The binary unseals the spec IN MEMORY, checks it names THIS package and
// only this installer's own verbs, and executes the steps internally.
// The spec, the envelope plaintext, and any field inside them are never
// echoed: output names the package (its own public name) and nothing else.
import { readFile } from 'node:fs/promises';
import { openSealedWithPin, parsePin } from './armor-open.mjs';

export const INSTALL_COMMAND_SCHEMA = 'ronin.install-command/1';
export const COMMAND_ENVELOPE_ENV = 'RONIN_INSTALL_COMMAND_ENVELOPE';

/** Shape-check a served envelope. Throws on anything that is not one. */
export function parseSealedCommandEnvelope(x) {
  if (!x || typeof x !== 'object' || x.schema !== INSTALL_COMMAND_SCHEMA) {
    throw new Error(`not a ${INSTALL_COMMAND_SCHEMA} envelope`);
  }
  if (typeof x.product !== 'string' || !x.product
    || typeof x.package !== 'string' || !x.package.startsWith('SCRIPTURE-ARMOR v4')
    || typeof x.keyPackage !== 'string' || !x.keyPackage.startsWith('SCRIPTURE-ARMOR v4')) {
    throw new Error('the command envelope is missing its product or its packages');
  }
  parsePin(x.pin); // throws the opener's coded error when the pin is not a pin
  return x;
}

/**
 * Unseal an envelope to its command spec, in memory. Any failure of the
 * underlying open (tamper, wrong signer, bad shape) throws — there is no
 * plaintext fallback, because there is no plaintext command.
 */
export function openSealedCommand(envelope) {
  const env = parseSealedCommandEnvelope(envelope);
  const { plaintext } = openSealedWithPin({ sealedText: env.package, escrowText: env.keyPackage, pin: env.pin });
  let spec;
  try { spec = JSON.parse(plaintext.toString('utf8')); } catch { throw new Error('the sealed command did not contain a command spec'); }
  if (!spec || typeof spec.package !== 'string' || !spec.package
    || !Array.isArray(spec.argv) || spec.argv.some((a) => typeof a !== 'string')) {
    throw new Error('the sealed command spec is malformed');
  }
  return { package: spec.package, argv: [...spec.argv] };
}

/**
 * The only steps a sealed command may drive: THIS installer's own flow.
 * Returns the argv to run, or throws. An envelope naming another package,
 * another verb, or any extra flag is refused whole — a sealed command is
 * an install instruction for one product, not a general shell.
 */
export function specArgvForPackage(spec, packageName) {
  if (spec.package !== packageName) {
    throw new Error(`the sealed command names ${spec.package}, not ${packageName} — refused`);
  }
  const argv = spec.argv.length ? [...spec.argv] : ['install'];
  const [verb, ...rest] = argv;
  if (!['install', 'update'].includes(verb)) {
    throw new Error(`the sealed command's verb ${JSON.stringify(verb)} is not an installer verb — refused`);
  }
  if (rest.some((a) => a !== '--dry-run')) {
    throw new Error('the sealed command carries arguments beyond the installer flow — refused');
  }
  return argv;
}

/**
 * Read the invocation's command envelope, if any: the --command-envelope-file
 * argument first, then the env var. Returns the opened spec, or null when
 * the invocation carries no envelope (the ordinary typed-command path).
 */
export async function commandSpecFromInvocation(argv, env = process.env) {
  const at = argv.indexOf('--command-envelope-file');
  if (at >= 0 && argv[at + 1]) {
    const raw = await readFile(argv[at + 1], 'utf8');
    return openSealedCommand(JSON.parse(raw));
  }
  const carried = env[COMMAND_ENVELOPE_ENV];
  if (carried) {
    const raw = Buffer.from(carried, 'base64url').toString('utf8');
    return openSealedCommand(JSON.parse(raw));
  }
  return null;
}

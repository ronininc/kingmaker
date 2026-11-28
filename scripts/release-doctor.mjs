#!/usr/bin/env node
// Read-only, noninteractive release readiness inventory. This deliberately does
// not build, sign, notarize, alter trust, inspect private keys, or write a probe.

import { constants as fsConstants } from 'node:fs';
import { access, readFile, stat, statfs } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPin } from '../lib/release-identity.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const HEX40 = /^[0-9a-f]{40}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;
const DEFAULT_MIN_FREE = 15 * 1024 ** 3;

function arg(argv, name, fallback = undefined) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
}

function command(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20_000, ...options });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error?.message ?? null };
}

function check(id, ok, summary, nextAction, details = {}) {
  return { id, status: ok ? 'PASS' : 'BLOCKED', summary, nextAction: ok ? null : nextAction, ...details };
}

export function parseRuntimeReceipt(name, text) {
  const version = name === 'uv'
    ? /^uv\s+([^\s,]+)/m.exec(text)?.[1] ?? null
    : /^ffmpeg\s+(\S+?)(?:,|\s)/m.exec(text)?.[1] ?? null;
  const sha256 = /\bsha256\s+([0-9a-f]{64})\b/i.exec(text)?.[1]?.toLowerCase() ?? null;
  const binaryHashes = name === 'ffmpeg' ? {
    ffmpeg: /\bffmpeg\s+sha256\s+([0-9a-f]{64})\b/i.exec(text)?.[1]?.toLowerCase() ?? null,
    ffprobe: /\bffprobe\s+sha256\s+([0-9a-f]{64})\b/i.exec(text)?.[1]?.toLowerCase() ?? null,
  } : null;
  const pinned = name === 'ffmpeg'
    ? Boolean(version && HEX64.test(binaryHashes.ffmpeg ?? '') && HEX64.test(binaryHashes.ffprobe ?? ''))
    : Boolean(version && HEX64.test(sha256 ?? ''));
  return { name, version, sha256, ...(binaryHashes ? { binaryHashes } : {}), pinned };
}

export function classifyKingmakerIdentity({ pin, certificatesText, identitiesText, validIdentitiesText = identitiesText }) {
  const sha1 = String(pin?.sha1 ?? '').toUpperCase();
  const combined = `${certificatesText}\n${identitiesText}`;
  const present = Boolean(sha1 && combined.toUpperCase().includes(sha1));
  const untrusted = present && /CSSMERR_TP_NOT_TRUSTED/i.test(combined);
  const usable = present && !untrusted && validIdentitiesText.toUpperCase().includes(sha1);
  return { present, trusted: untrusted ? false : usable ? true : null, usable, trustError: untrusted ? 'CSSMERR_TP_NOT_TRUSTED' : null, sha1: sha1 || null, name: pin?.name ?? null };
}

export function classifyDeveloperId(identitiesText) {
  const matches = [...String(identitiesText).matchAll(/"(Developer ID Application:[^"]+)"/g)].map((m) => m[1]);
  return { ready: matches.length > 0, identities: [...new Set(matches)] };
}

async function plist(file, run) {
  const r = run('plutil', ['-convert', 'json', '-o', '-', file]);
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

async function inspectEngine({ env, run }) {
  const source = env.KINGMAKER_ENGINE_SRC ? resolve(env.KINGMAKER_ENGINE_SRC) : null;
  const app = resolve(env.KINGMAKER_ENGINE_APP || (source ? join(source, 'desktop', 'dist-ghost', 'Kingmaker.app') : join(ROOT, 'dist', 'Kingmaker.app')));
  const executable = join(app, 'Contents', 'MacOS', 'KingmakerEngine');
  let appPresent = false;
  try { appPresent = (await stat(executable)).isFile(); } catch { /* reported below */ }
  const info = appPresent ? await plist(join(app, 'Contents', 'Info.plist'), run) : null;
  const recordedRevision = info?.KingmakerEngineBuild ?? info?.SolomonRuntimeBuild ?? null;
  let sourceRevision = null;
  if (source) {
    const rev = run('git', ['-C', source, 'rev-parse', 'HEAD']);
    if (rev.status === 0 && HEX40.test(rev.stdout.trim())) sourceRevision = rev.stdout.trim().toLowerCase();
  }
  const exact = Boolean(appPresent && HEX40.test(String(recordedRevision ?? '')) && (!sourceRevision || recordedRevision.toLowerCase() === sourceRevision));
  return { source, app, appPresent, recordedRevision, sourceRevision, exact };
}

async function inspectScratch({ env, run, minFreeBytes }) {
  const path = resolve(env.KINGMAKER_RELEASE_SCRATCH || env.TMPDIR || '/tmp');
  let writable = false, freeBytes = null;
  try {
    await access(path, fsConstants.W_OK);
    writable = true;
    const fs = await statfs(path);
    freeBytes = Number(fs.bavail) * Number(fs.bsize);
  } catch { /* aggregate the failure */ }
  // diskutil wants a mount/device, not an arbitrary directory. Resolve the
  // containing device with df; both operations are metadata-only.
  const df = run('df', ['-P', path]);
  const device = df.status === 0 ? df.stdout.trim().split('\n').at(-1)?.trim().split(/\s+/)[0] : null;
  const disk = device ? run('diskutil', ['info', '-plist', device]) : { status: 1, stdout: '' };
  let apfs = false, filesystem = null;
  if (disk.status === 0) {
    const parsed = await plistFromBuffer(disk.stdout, run);
    filesystem = parsed?.FilesystemType ?? parsed?.TypeBundle ?? null;
    apfs = /apfs/i.test(String(filesystem ?? ''));
  }
  return { path, device, writable, filesystem, apfs, freeBytes, minFreeBytes, enoughSpace: freeBytes !== null && freeBytes >= minFreeBytes };
}

async function plistFromBuffer(xml, run) {
  // `plutil -convert json -o - -- -` reads stdin only; it does not create a file.
  const r = run('plutil', ['-convert', 'json', '-o', '-', '-'], { input: xml });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

export async function doctor({ argv = process.argv.slice(2), env = process.env, run = command } = {}) {
  const candidate = String(arg(argv, '--candidate', argv.find((v) => HEX40.test(v)) ?? '')).toLowerCase();
  const checks = [];
  const candidateProbe = HEX40.test(candidate) ? run('git', ['-C', ROOT, 'cat-file', '-e', `${candidate}^{commit}`]) : { status: 1 };
  checks.push(check('candidate', candidateProbe.status === 0, candidateProbe.status === 0 ? `candidate ${candidate}` : `candidate is missing or not a full commit SHA: ${candidate || '(none)'}`, `Fetch the candidate commit, then run: npm run release:doctor -- --candidate ${candidate || '<40-character-commit>'}`, { candidate: candidate || null }));

  const engine = await inspectEngine({ env, run });
  checks.push(check('engine', engine.exact,
    engine.exact ? `approved KingmakerEngine bundle is present at exact revision ${engine.recordedRevision}` : `approved KingmakerEngine bundle or exact revision is not proven`,
    `Set KINGMAKER_ENGINE_SRC to the approved engine checkout, package it so KingmakerEngineBuild records its full HEAD revision, and set KINGMAKER_ENGINE_APP if the bundle is not at desktop/dist-ghost/Kingmaker.app; then rerun the doctor.`, engine));

  const receipts = [];
  for (const name of ['ffmpeg', 'uv']) {
    const file = join(ROOT, 'app', 'Resources', 'bin', `README.${name}`);
    let text = '';
    try { text = await readFile(file, 'utf8'); } catch { /* reported */ }
    receipts.push(parseRuntimeReceipt(name, text));
  }
  const ffmpeg = receipts.find((r) => r.name === 'ffmpeg');
  const uv = receipts.find((r) => r.name === 'uv');
  checks.push(check('runtime-pins', receipts.every((r) => r.pinned),
    receipts.every((r) => r.pinned) ? 'ffmpeg and uv runtime receipts contain immutable SHA-256 pins' : `runtime pins incomplete: ${receipts.filter((r) => !r.pinned).map((r) => `${r.name} ${r.version ?? '(unknown version)'} has no SHA-256`).join('; ')}`,
    `Record separate verified \`ffmpeg sha256 …\` and \`ffprobe sha256 …\` lines in README.ffmpeg${uv?.pinned ? '' : ', and the exact uv archive SHA-256 in README.uv'}; commit those pins before building.`, { runtimes: receipts }));

  const minFreeBytes = Number(env.KINGMAKER_RELEASE_MIN_FREE_BYTES || DEFAULT_MIN_FREE);
  const scratch = await inspectScratch({ env, run, minFreeBytes });
  checks.push(check('scratch', scratch.writable && scratch.apfs && scratch.enoughSpace,
    `scratch ${scratch.path}: ${scratch.filesystem ?? 'unknown filesystem'}, ${scratch.writable ? 'writable' : 'not writable'}, ${scratch.freeBytes === null ? 'free space unknown' : `${(scratch.freeBytes / 1024 ** 3).toFixed(1)} GiB free`}`,
    `Set KINGMAKER_RELEASE_SCRATCH to a writable APFS directory with at least ${(minFreeBytes / 1024 ** 3).toFixed(0)} GiB free, then rerun the doctor.`, scratch));

  const pin = readPin();
  const certs = process.platform === 'darwin' && pin?.name ? run('security', ['find-certificate', '-a', '-Z', '-c', pin.name]) : { stdout: '', stderr: '' };
  const identities = process.platform === 'darwin' ? run('security', ['find-identity', '-p', 'codesigning']) : { stdout: '', stderr: 'macOS required' };
  const validIdentities = process.platform === 'darwin' ? run('security', ['find-identity', '-v', '-p', 'codesigning']) : { stdout: '', stderr: 'macOS required' };
  const identityText = `${identities.stdout}\n${identities.stderr}`;
  const validIdentityText = `${validIdentities.stdout}\n${validIdentities.stderr}`;
  const kingmaker = classifyKingmakerIdentity({ pin, certificatesText: `${certs.stdout}\n${certs.stderr}`, identitiesText: identityText, validIdentitiesText: validIdentityText });
  const kmSummary = kingmaker.present && !kingmaker.trusted
    ? `pinned Kingmaker identity present but untrusted (${kingmaker.trustError})`
    : kingmaker.usable ? 'pinned Kingmaker identity present and usable' : 'pinned Kingmaker identity is not usable';
  checks.push(check('kingmaker-signing', kingmaker.usable, kmSummary,
    kingmaker.trustError === 'CSSMERR_TP_NOT_TRUSTED'
      ? `Have the owner repair trust for the existing pinned Kingmaker certificate outside this doctor, then rerun it; do not replace the pin or certificate.`
      : `Restore the existing pinned Kingmaker signing identity on the release Mac using the owner procedure, then rerun the doctor; do not create or repin an identity.`, { identity: kingmaker }));

  const developerId = classifyDeveloperId(validIdentityText);
  checks.push(check('developer-id', developerId.ready,
    developerId.ready ? `Developer ID Application identity is available: ${developerId.identities.join(', ')}` : 'no usable Developer ID Application identity is listed',
    `Install the owner's Developer ID Application certificate and private key through Apple's supported release-Mac process, then rerun the doctor.`, developerId));

  const notarytool = process.platform === 'darwin' ? run('xcrun', ['notarytool', '--version']) : { status: 1 };
  const profile = String(env.KINGMAKER_NOTARY_PROFILE ?? '').trim();
  const notaryReady = notarytool.status === 0 && Boolean(profile);
  checks.push(check('notarization', notaryReady,
    notaryReady ? `notarytool is installed and profile name ${profile} is configured (credentials not opened or network-tested)` : `notarization configuration incomplete: ${notarytool.status === 0 ? 'notarytool present' : 'notarytool unavailable'}; ${profile ? `profile name ${profile} set` : 'KINGMAKER_NOTARY_PROFILE not set'}`,
    `Install current Xcode command-line tools if needed and set KINGMAKER_NOTARY_PROFILE to the owner's existing notarytool profile name; validate credentials only during the separately approved notarization step.`, { toolPresent: notarytool.status === 0, profileConfigured: Boolean(profile), credentialsChecked: false }));

  return { schema: 'kingmaker.release-doctor/1', readOnly: true, interactive: false, ok: checks.every((c) => c.status === 'PASS'), candidate: candidate || null, checks, blockers: checks.filter((c) => c.status === 'BLOCKED').map(({ id, summary, nextAction }) => ({ id, summary, nextAction })) };
}

async function main() {
  const report = await doctor();
  console.log(JSON.stringify(report, null, 2));
  return report.ok ? 0 : 1;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) main().then((code) => { process.exitCode = code; }, (error) => { console.error(error); process.exitCode = 2; });

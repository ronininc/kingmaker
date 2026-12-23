// Release and installer preflight. It checks that inputs are pinned, public and
// private inputs stay apart, and signing roles are separate. It holds no private
// key, signs nothing, publishes nothing.
import { createPublicKey } from 'node:crypto';
import { compareInventory } from './tree-inventory.mjs';
import { exactKeys, sha256, subjectDigest } from './owner-gate.mjs';

const privateInput = /(^|\/)(solomon|scripture-armor|addons|private|governance|state|\.env[^/]*|\.git)(\/|$)|\.(pem|p12|key|mobileprovision|sqlite)$/i;
export const PUBLIC_KEY_FILES = Object.freeze(['lib/kingmaker-release-public.pem']);
export function checkReleaseInputs({ channel, inventory }) {
  if (!['public', 'private'].includes(channel)) throw Error('RELEASE_CHANNEL_REQUIRED');
  const leaked = inventory.files.map(f => f.path).filter(p => privateInput.test(p) && !PUBLIC_KEY_FILES.includes(p));
  const secrets = leaked.filter(p => /\.(pem|p12|key|mobileprovision|sqlite)$|(^|\/)\.env/i.test(p));
  const problems = channel === 'public' ? leaked.map(p => `PRIVATE_INPUT_IN_PUBLIC_RELEASE ${p}`) : secrets.map(p => `SECRET_IN_RELEASE ${p}`);
  return { ok: !problems.length, channel, problems, treeSha256: inventory.treeSha256 };
}
/** Three jobs, three keys: whoever approves, signs the app and signs the release must not be one key. */
export function checkSigningRoles(roles) {
  if (!exactKeys(roles, ['ownerApproval', 'appSigning', 'releaseManifest'])) throw Error('SIGNING_ROLES_REQUIRED');
  const prints = Object.fromEntries(Object.entries(roles).map(([role, pem]) => {
    if (/PRIVATE KEY/.test(String(pem))) throw Error(`SIGNING_ROLE_GIVEN_PRIVATE_KEY ${role}`);
    return [role, sha256(createPublicKey(pem).export({ type: 'spki', format: 'der' }))];
  }));
  const separate = new Set(Object.values(prints)).size === 3;
  return { ok: separate, problems: separate ? [] : ['SIGNING_ROLES_SHARE_A_KEY'], fingerprints: prints };
}
export function preflightUpgrade({ from, to, channel, sourceCommit, expected, actual, roles, nodeVersion, requiredNode }) {
  const parts = v => /^\d+\.\d+\.\d+$/.test(v ?? '') ? v.split('.').map(Number) : null, a = parts(from), b = parts(to), problems = [];
  if (!a || !b) problems.push('VERSION_FORMAT');
  else { const i = a.findIndex((n, k) => n !== b[k]); if (i < 0 || b[i] < a[i]) problems.push('NOT_AN_UPGRADE'); }
  if (!/^[a-f0-9]{40}$/.test(sourceCommit ?? '')) problems.push('SOURCE_COMMIT');
  if (nodeVersion !== requiredNode) problems.push(`NODE_TOOLCHAIN ${nodeVersion} is not ${requiredNode}`);
  const tree = compareInventory(expected, actual);
  for (const kind of ['missing', 'added', 'changed']) for (const path of tree[kind]) problems.push(`${kind.toUpperCase()} ${path}`);
  problems.push(...checkReleaseInputs({ channel, inventory: actual }).problems, ...checkSigningRoles(roles).problems);
  const subject = { from, to, channel, sourceCommit, treeSha256: actual.treeSha256 };
  return { schema: 'kingmaker.upgrade-preflight/1', ok: !problems.length, problems, subject, subjectSha256: subjectDigest(subject), signed: false, published: false };
}
/** The handler for 'release-handoff'. It rechecks, then hands the exact subject to the owner's own release step. */
export function createReleaseHandoff({ recheck, handOff }) {
  return async (subject, gateReceipt) => {
    if (gateReceipt?.action !== 'release-handoff') throw Error('OWNER_APPROVAL_REQUIRED');
    const now = await recheck();
    if (!now.ok || now.subjectSha256 !== gateReceipt.subjectSha256 || now.subjectSha256 !== subjectDigest(subject)) throw Error('RELEASE_CHANGED_AFTER_APPROVAL');
    await handOff(subject); return { handedOff: true, treeSha256: subject.treeSha256 };
  };
}
/** Every build input is one exact version, and every place that names Node names the same one. */
export function checkBuildInputs({ node, inputs }) {
  const problems = [], exact = v => typeof v === 'string' && /^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/.test(v);
  const seen = Object.entries(node ?? {}), versions = new Set(seen.map(([, v]) => String(v).replace(/^v/, '')));
  if (!seen.length || ![...versions].every(exact)) problems.push('NODE_NOT_PINNED'); else if (versions.size !== 1) problems.push(`NODE_VERSIONS_DISAGREE ${seen.map(([k, v]) => `${k}=${v}`).join(' ')}`);
  for (const [name, pin] of Object.entries(inputs ?? {})) if (!exact(pin?.version) || !/^(?:sha512-[A-Za-z0-9+/]{86}==|[a-f0-9]{64})$/.test(pin?.integrity ?? '')) problems.push(`INPUT_NOT_PINNED ${name}`);
  return { ok: !problems.length, problems };
}

// lib/ability-pipeline.mjs — owner-approved fleet abilities (2026-11-16). Extends the existing fleet pieces instead of
// replacing them: the fleet consent record and disclosure digest (lib/sharing.mjs), the credential/private-data screen
// of the reusable-skill gate (lib/reusable-skill-policy.mjs), REA (lib/rea.mjs) and the Armor lexical admission scan
// (lib/learning-armor-scan.mjs), and the method conductor for an independent test. What is NEW is the authority layer
// the inspection found ABSENT: an owner approval signature, separate roles, signed versioned ability releases,
// receiver-side verification against PINNED owner keys, and signed revocation with quarantine.
//
//   propose  (any install; no key)       local method → executable block only (prose, author names, paths dropped) →
//                                        privacy + rights + dependency checks → proposal bundle, or KEPT LOCAL with
//                                        the reasons. Requires the install's fleet consent (sharing.json, current
//                                        disclosure digest). Nothing is transmitted by this module.
//   review   (owner's private Kingmaker) re-hash, re-screen, REA + Armor lexical scan, Little Brother status recorded
//                                        honestly (it only enriches endpoint findings; it is not a method validator
//                                        and is not wired in Kingmaker), independent isolated test conduction.
//                                        Evidence records every check, limitation and failure.
//   approve  (owner key, role ability-approve)  signs a kingmaker.ability-release/1 over the exact text hash and the
//                                        evidence digest — refused unless the evidence passed.
//   runtime  (owner key, role runtime-release-approve) signs a kingmaker.runtime-approval/1 over a release manifest
//                                        hash. The two roles are separate keys: neither can stand in for the other.
//   accept   (any install)               verifies the signature against the install's PINNED owner keys, the role, the
//                                        text hash, the parse, and the signed revocation list; stores it in the
//                                        separate fleet layer (<state>/fleet/abilities/methods), keeping prior versions.
//   revoke   (owner key, role ability-approve)  signed revocations; receivers quarantine the ability.
// Signatures: Ed25519 over a domain-separated canonical payload ("kingmaker.ability-release/1\n" + JSON).
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { METHODS_SCHEMA, normalizeMethodsIndex } from './brain-library.mjs';
import { createMethodConductor, parseMethodFile } from './method-conductor.mjs';
import { methodStoreIndexUrl } from './method-iteration.mjs';
import { FLEET_DISCLOSURE_DIGEST, BOX_WORDING_VERSION } from './sharing.mjs';
import { scanLearningMethod } from './learning-armor-scan.mjs';
import { corpusMatch, fleetPolicy } from './corpus-guard.mjs';
import { roleDestination } from './external-storage.mjs';

export const ROLES = Object.freeze({ ability: 'ability-approve', runtime: 'runtime-release-approve' });
const sha = (x) => createHash('sha256').update(x).digest('hex');
const canonical = (o) => JSON.stringify(o, Object.keys(o).sort());
const signed = (domain, payload, privPem) => ({ payload, sig: sign(null, Buffer.from(`${domain}\n${canonical(payload)}`), createPrivateKey(privPem)).toString('base64') });
const sigOk = (domain, env, pubPem) => { try { return verify(null, Buffer.from(`${domain}\n${canonical(env.payload)}`), createPublicKey(pubPem), Buffer.from(env.sig, 'base64')); } catch { return false; } };
const keyIdOf = (pubPem) => sha(pubPem).slice(0, 16);
const BLOCK = /```kingmaker-method\r?\n([\s\S]*?)```/;

// ── owner authority (the owner's private Kingmaker only) ─────────────────────────────────────────────────────────────
/** Create the owner's two role keys in `dir` (0700/0600). Returns ONLY the public trust record to pin on installs. */
export function createOwnerAuthority(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const trust = { schema: 'kingmaker.owner-trust/1' };
  for (const [name, role] of Object.entries(ROLES)) {
    const kp = generateKeyPairSync('ed25519');
    const pub = kp.publicKey.export({ type: 'spki', format: 'pem' }), priv = kp.privateKey.export({ type: 'pkcs8', format: 'pem' });
    writeFileSync(join(dir, `${name}.key.pem`), priv, { mode: 0o600 });
    trust[name] = { role, keyId: keyIdOf(pub), publicKeyPem: pub };
  }
  writeFileSync(join(dir, 'trust.json'), JSON.stringify(trust, null, 2), { mode: 0o600 });
  return trust;
}
const ownerKey = (dir, name) => { const p = join(dir, `${name}.key.pem`); if (!existsSync(p)) throw new Error(`OWNER_AUTHORITY_REQUIRED: no ${name} key in ${dir} — only the owner's private Kingmaker can approve`); return readFileSync(p, 'utf8'); };
// Shared with lib/fleet-quarantine.mjs (fleet publication approvals) so there is ONE owner-signature implementation.
// Note: `canonical` keeps top-level keys only (JSON.stringify's replacer array also filters nested objects), so callers
// signing through these helpers must keep the payload FLAT — nested object fields would not be covered by the signature.
export const signOwnerEnvelope = signed;
export const verifyOwnerEnvelope = sigOk;
export const ownerSigningKey = ownerKey;
/** Pin the owner's public trust on an install (provisioning; production pinning belongs in the signed release). */
export function pinOwnerTrust(state, trust) { mkdirSync(join(state, 'fleet'), { recursive: true, mode: 0o700 }); writeFileSync(join(state, 'fleet', 'owner-trust.json'), JSON.stringify(trust, null, 2), { mode: 0o600 }); }
const readTrust = (state) => JSON.parse(readFileSync(join(state, 'fleet', 'owner-trust.json'), 'utf8'));

// ── propose (any install) ────────────────────────────────────────────────────────────────────────────────────────────
const PRIVATE = [
  ['credential_or_secret', /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk|ghp|github_pat|AKIA)[-_A-Za-z0-9]{12,}|(?:password|passwd|api[_ -]?key|secret|access[_ -]?token)\s*[:=]\s*\S+/i],
  ['private_or_customer_data', /\b(?:confidential|proprietary|customer|client data|internal only)\b|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/i],
  ['personal_path', /(?:\/Users\/|\/home\/|[A-Z]:\\\\Users\\\\)[^\s"']+/],
  ['private_network', /\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[\w-]+\.local\b/],
  ['phone_number', /\b\+?\d{1,2}[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/],
];
export function privacyScreen(text) { return PRIVATE.filter(([, re]) => re.test(text)).map(([flag]) => flag); }

export function proposeAbility({ state, methodText, rights, now = () => new Date() }) {
  const rec = (() => { try { return JSON.parse(readFileSync(join(state, 'fleet', 'sharing.json'), 'utf8')); } catch { return null; } })();
  const consent = rec?.on === true && rec.shown === true && rec.wording === BOX_WORDING_VERSION && rec.disclosureDigest === FLEET_DISCLOSURE_DIGEST;
  if (!consent) return { status: 'kept-local', reasons: ['no_current_fleet_consent'], detail: 'Fleet sharing is not on with the current disclosure; nothing leaves this install.' };
  const m = BLOCK.exec(String(methodText)); if (!m) return { status: 'kept-local', reasons: ['not_a_method'] };
  let spec; try { spec = JSON.parse(m[1]); parseMethodFile(methodText); } catch (e) { return { status: 'kept-local', reasons: ['unparseable'], detail: e.message }; }
  const reasons = privacyScreen(m[1]);
  // Robbie's paid curated corpus is never re-shared as anyone's own work (lib/corpus-guard.mjs).
  const corpus = corpusMatch(methodText, { state }); if (corpus) reasons.push('paid_corpus_item');
  // Non-empty input defaults are where a user's own values live; a shareable ability ships empty defaults.
  if (Object.values(spec.inputs ?? {}).some((v) => typeof v === 'string' && v.trim() !== '')) reasons.push('input_defaults_may_hold_private_values');
  if (!rights || !['own-work', 'licensed'].includes(rights.source) || (rights.source === 'licensed' && !rights.licence) || rights.attested !== true) reasons.push('rights_not_established');
  const tools = [...new Set((spec.steps ?? []).filter((s) => s.type === 'run-tool').map((s) => s.tool))];
  if (spec.tool?.path) reasons.push('tool_path_is_device_specific');
  if (reasons.length) return { status: 'kept-local', reasons, detail: 'This method cannot be separated from private, device-specific or unlicensed material automatically; it stays local.' };
  const text = `# Ability — ${spec.title}\n\nProposed for the Kingmaker fleet. Executable block only; the proposer's notes and identity are not included.\n\n\`\`\`kingmaker-method\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n`;
  let installHash = 'unknown'; try { installHash = sha(readFileSync(join(state, 'fleet', 'install-id'), 'utf8').trim()).slice(0, 16); } catch { /* pseudonymous id unavailable */ }
  const bundle = { schema: 'kingmaker.ability-proposal/1', id: spec.id, version: spec.version, text, sha256: sha(text), rights: { source: rights.source, licence: rights.licence ?? 'own work', attested: true, attribution: rights.attribution ?? 'Kingmaker user (pseudonymous)' },
    proposer: installHash, dependencies: { tools, model: spec.weights ?? null }, consentDigest: FLEET_DISCLOSURE_DIGEST, proposedAt: now().toISOString(), testInput: rights.testInput ?? null };
  mkdirSync(join(state, 'fleet', 'outbox'), { recursive: true, mode: 0o700 });
  writeFileSync(join(state, 'fleet', 'outbox', `${spec.id}-${spec.version}.proposal.json`), JSON.stringify(bundle, null, 2), { mode: 0o600 });
  return { status: 'proposed', bundle, transmitted: false };
}

// ── review (owner's private Kingmaker) ───────────────────────────────────────────────────────────────────────────────
export async function reviewProposal(bundle, { reasoner = null, toolRunner = null, now = () => new Date() } = {}) {
  const checks = [];
  const add = (name, pass, detail, limitation = null) => checks.push({ name, pass, detail, ...(limitation ? { limitation } : {}) });
  add('schema', bundle?.schema === 'kingmaker.ability-proposal/1', bundle?.schema ?? 'missing');
  add('integrity', sha(bundle.text ?? '') === bundle.sha256, 'sha256 of the proposed text matches the bundle');
  const flags = privacyScreen(bundle.text ?? ''); add('privacy-rescreen', flags.length === 0, flags.length ? flags.join(', ') : 'no flagged patterns', 'Pattern screen only: it cannot recognize all personal or proprietary content in prose.');
  add('rights', bundle.rights?.attested === true && ['own-work', 'licensed'].includes(bundle.rights?.source), JSON.stringify(bundle.rights ?? null), 'A rights statement is the proposer\'s assertion, not proof.');
  let spec = null; try { spec = parseMethodFile(bundle.text); add('parse', spec.id === bundle.id, `conductor parse ok, ${spec.steps.length} steps`); } catch (e) { add('parse', false, e.message); }
  try { const s = await scanLearningMethod(bundle.text); add('armor-lexical-scan', true, `verdict ${s.record.verdict}`, s.limitation); } catch (e) { add('armor-lexical-scan', false, e.message); }
  try {
    const { inspect } = await import('./rea.mjs');
    const box = mkdtempSync(join(tmpdir(), 'km-rea-')); writeFileSync(join(box, 'ability.method.md'), bundle.text);
    const r = inspect([box], { prose: true }); rmSync(box, { recursive: true, force: true });
    add('rea', r.verdict !== 'rejected', `REA verdict ${r.verdict} (${(r.findings ?? []).length} finding(s))`, 'Lexical rules for phone-home, credential reads, persistence and dynamic exec.');
  } catch (e) { add('rea', false, `REA unavailable: ${e.message}`); }
  checks.push({ name: 'little-brother', pass: null, detail: 'NOT APPLIED: Little Brother enriches embedded-endpoint findings via local OSINT datasets; it does not validate method files and is not wired into Kingmaker.', limitation: 'Not a validator for abilities.' });
  if (spec && checks.every((c) => c.pass !== false)) {
    const box = mkdtempSync(join(tmpdir(), 'km-ability-test-'));
    try {
      const store = join(box, 'store'); mkdirSync(store); mkdirSync(join(box, 'work'));
      writeFileSync(join(store, `${spec.id}.method.md`), bundle.text);
      writeFileSync(join(store, 'index.json'), JSON.stringify({ schema: METHODS_SCHEMA, methods: [{ id: spec.id, title: spec.title, domain: spec.domain, file: `${spec.id}.method.md`, quality: { tier: 'draft', score: 0, basis: 'under review' } }] }));
      const c = await createMethodConductor({ indexUrl: methodStoreIndexUrl(store), toolProvider: null }).conduct(spec.id, { workDir: join(box, 'work'), inputs: bundle.testInput ?? {}, reasoner, toolRunner });
      const v = c.trace.find((t) => t.type === 'verify');
      add('independent-test', c.status === 'completed' && v?.status === 'executed', `conduction ${c.status}${c.reason ? `: ${c.reason}` : ''}; verify ${v?.status ?? 'absent'}`, 'One isolated run on the proposer-supplied test input; not proof of general correctness.');
    } finally { rmSync(box, { recursive: true, force: true }); }
  } else add('independent-test', false, 'not run: an earlier check failed');
  const evidence = { schema: 'kingmaker.ability-evidence/1', id: bundle.id, version: bundle.version, sha256: bundle.sha256, reviewedAt: now().toISOString(), checks, passed: checks.every((c) => c.pass !== false) };
  return { ...evidence, digest: sha(canonical(evidence)) };
}

// ── approve / runtime / revoke (owner keys) ──────────────────────────────────────────────────────────────────────────
export function approveAbility({ bundle, evidence, ownerDir, now = () => new Date() }) {
  if (!evidence?.passed) throw new Error('ABILITY_NOT_APPROVABLE: the review evidence did not pass');
  if (evidence.sha256 !== bundle.sha256 || sha(bundle.text) !== bundle.sha256) throw new Error('ABILITY_EVIDENCE_MISMATCH');
  const priv = ownerKey(ownerDir, 'ability');
  const trust = JSON.parse(readFileSync(join(ownerDir, 'trust.json'), 'utf8'));
  return signed('kingmaker.ability-release/1', { schema: 'kingmaker.ability-release/1', role: ROLES.ability, keyId: trust.ability.keyId, id: bundle.id, version: bundle.version, sha256: bundle.sha256, text: bundle.text,
    rights: bundle.rights, dependencies: bundle.dependencies, provenance: bundle.provenance ?? null, evidenceDigest: evidence.digest, approvedAt: now().toISOString(),
    // A fresh id per owner decision: receivers record it and refuse the same decision presented twice (replay).
    decisionId: randomUUID() }, priv);
}
export function approveRuntimeRelease({ manifestSha256, version, ownerDir, now = () => new Date() }) {
  if (!/^[a-f0-9]{64}$/.test(manifestSha256)) throw new Error('RUNTIME_MANIFEST_HASH_REQUIRED');
  const trust = JSON.parse(readFileSync(join(ownerDir, 'trust.json'), 'utf8'));
  return signed('kingmaker.runtime-approval/1', { schema: 'kingmaker.runtime-approval/1', role: ROLES.runtime, keyId: trust.runtime.keyId, manifestSha256, version, approvedAt: now().toISOString() }, ownerKey(ownerDir, 'runtime'));
}
export function verifyRuntimeApproval(approval, trust) {
  const p = approval?.payload;
  return Boolean(p && p.schema === 'kingmaker.runtime-approval/1' && p.role === ROLES.runtime && p.keyId === trust.runtime.keyId && sigOk('kingmaker.runtime-approval/1', approval, trust.runtime.publicKeyPem));
}
// An instance approval is not a fleet-wide or legacy update approval.
const INSTANCE_RELEASE = 'kingmaker.runtime-approval/2';
const validScopedRuntimeRelease = (ownerId,instanceId) =>
  typeof ownerId==='string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(ownerId) &&
  typeof instanceId==='string' && /^[a-f0-9]{32}$/.test(instanceId);
export function approveInstanceRuntimeRelease({manifestSha256,version,ownerDir,ownerId,instanceId,now=()=>new Date()}) {
  if (!validScopedRuntimeRelease(ownerId,instanceId) || !/^[a-f0-9]{64}$/.test(manifestSha256))
    throw new Error('EXACT_OWNER_INSTANCE_AND_MANIFEST_REQUIRED');
  const trust=JSON.parse(readFileSync(join(ownerDir,'trust.json'),'utf8'));
  return signed(INSTANCE_RELEASE,{schema:INSTANCE_RELEASE,role:ROLES.runtime,keyId:trust.runtime.keyId,
    manifestSha256,version,approvedAt:now().toISOString(),ownerId,instanceId},ownerKey(ownerDir,'runtime'));
}
export function verifyInstanceRuntimeApproval(approval,trust,{ownerId,instanceId}={}) {
  const p=approval?.payload;
  return Boolean(validScopedRuntimeRelease(ownerId,instanceId) && p && Object.keys(p).length===8 &&
    p.schema===INSTANCE_RELEASE && p.role===ROLES.runtime && p.keyId===trust?.runtime?.keyId &&
    p.ownerId===ownerId && p.instanceId===instanceId && sigOk(INSTANCE_RELEASE,approval,trust.runtime.publicKeyPem));
}
export function revokeAbility({ id, version, reason, ownerDir, now = () => new Date() }) {
  const trust = JSON.parse(readFileSync(join(ownerDir, 'trust.json'), 'utf8'));
  return signed('kingmaker.ability-revocation/1', { schema: 'kingmaker.ability-revocation/1', role: ROLES.ability, keyId: trust.ability.keyId, id, version, reason, revokedAt: now().toISOString() }, ownerKey(ownerDir, 'ability'));
}

// ── accept (any install) ─────────────────────────────────────────────────────────────────────────────────────────────
export const validRevocations = (revocations, trust) => (revocations ?? []).filter((r) => r?.payload?.schema === 'kingmaker.ability-revocation/1' && r.payload.role === ROLES.ability && r.payload.keyId === trust.ability.keyId && sigOk('kingmaker.ability-revocation/1', r, trust.ability.publicKeyPem));
export function fleetStore(state) { return join(state, 'fleet', 'abilities', 'methods'); }

const versionParts = (v) => String(v ?? '0').split('.').map((n) => (/^\d+$/.test(n) ? Number(n) : NaN));
/** -1/0/1 for dotted numeric versions; null when either is not purely numeric (then only exact equality is known). */
export function compareVersions(a, b) {
  const x = versionParts(a), y = versionParts(b);
  if (x.some(Number.isNaN) || y.some(Number.isNaN)) return String(a) === String(b) ? 0 : null;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return Math.sign(d); }
  return 0;
}
const acceptedLog = (state) => { try { return readFileSync(join(state, 'fleet', 'accepted.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

/**
 * The ONLY door into the fleet store. Refuses, with a reason, anything that is not an owner-signed release verified
 * against this install's PINNED owner ability key, or that is revoked, replayed / rolled back, a paid-corpus item, or
 * outside the fleet distribution policy. `membership` is the result of a VERIFIED membership check
 * ({ ok: true } only from a verifier such as lib/paid-access.mjs) — it matters only while the policy keeps fleet
 * abilities for members (the conservative default, lib/corpus-guard.mjs fleetPolicy).
 */
/** Where accepted fleet abilities are written: an approved drive holding fleet-abilities (verified saves), else
 *  <state>/fleet/abilities/methods. Throws STORAGE_UNAVAILABLE when that drive is missing or read-only. */
function fleetDestination(state, storage) { return roleDestination(state, 'fleet-abilities', fleetStore(state), { storage }); }

export function acceptAbilityRelease({ state, release, revocations = [], membership = null, now = () => new Date(), storage = undefined }) {
  const trust = readTrust(state);
  const p = release?.payload;
  const refuse = (why) => ({ status: 'refused', reason: why });
  if (!p || p.schema !== 'kingmaker.ability-release/1') return refuse('not an ability release');
  if (p.role !== ROLES.ability || p.keyId !== trust.ability.keyId) return refuse('not signed by the pinned owner ability-approve key');
  if (!sigOk('kingmaker.ability-release/1', release, trust.ability.publicKeyPem)) return refuse('signature does not verify against the pinned owner key');
  if (sha(p.text) !== p.sha256) return refuse('text does not match its signed hash');
  let spec; try { spec = parseMethodFile(p.text); } catch (e) { return refuse(`does not parse: ${e.message}`); }
  if (spec.id !== p.id || spec.version !== p.version) return refuse('id/version mismatch');
  if (validRevocations(revocations, trust).some((r) => r.payload.id === p.id && r.payload.version === p.version)) return refuse('revoked by the owner');
  if (typeof p.decisionId !== 'string' || !p.decisionId) return refuse('no owner decision id: cannot be checked for replay');
  const log = acceptedLog(state);
  if (log.some((x) => x.decisionId === p.decisionId)) return refuse('replayed: this owner decision was already applied on this install');
  const last = log.filter((x) => x.id === p.id).at(-1);
  if (last) { const c = compareVersions(p.version, last.version); if (c === null || c <= 0) return refuse(`replay or rollback: version ${p.version} is not newer than the installed ${last.version}`); }
  const corpus = corpusMatch(p.text, { state }); if (corpus) return refuse(`${corpus}; curated-corpus items never enter the fleet store`);
  const policy = fleetPolicy(state);
  if (!policy.freeInstallsReceiveFleetAbilities && membership?.ok !== true) return refuse(`fleet abilities go to verified members under the current policy (${policy.source}); this install has no verified membership`);
  let dest; try { dest = fleetDestination(state, storage); } catch (e) { return refuse(e.message); }
  const store = dest.dir; mkdirSync(store, { recursive: true, mode: 0o700 });
  const file = `${p.id}.method.md`, path = join(store, file);
  let prior = []; try { prior = normalizeMethodsIndex(JSON.parse(readFileSync(join(store, 'index.json'), 'utf8'))); } catch { prior = []; }
  const index = JSON.stringify({ schema: METHODS_SCHEMA, methods: [...prior.filter((m) => m.id !== p.id), { id: p.id, title: spec.title, domain: spec.domain, file, quality: { tier: 'vetted', score: 70, basis: `owner-approved fleet ability ${p.version}, approved ${p.approvedAt}` } }] }, null, 2);
  if (dest.where === 'drive') {
    // On the drive: verified saves (journal, fsync, sha256 read-back, rename); the method file before the index.
    if (existsSync(path)) dest.putSync(join(store, `${p.id}.prev.method.md`), readFileSync(path));
    dest.putSync(path, p.text);
    dest.putSync(join(store, 'index.json'), index);
  } else {
    if (existsSync(path)) copyFileSync(path, join(store, `${p.id}.prev.method.md`));
    writeFileSync(`${path}.tmp`, p.text, { mode: 0o600 }); renameSync(`${path}.tmp`, path);
    writeFileSync(join(store, 'index.json'), index);
  }
  // The acceptance receipt stays with this install's state (an audit record, not the ability itself).
  mkdirSync(join(state, 'fleet'), { recursive: true, mode: 0o700 });
  appendFileSync(join(state, 'fleet', 'accepted.jsonl'), `${JSON.stringify({ at: now().toISOString(), id: p.id, version: p.version, sha256: p.sha256, keyId: p.keyId, evidenceDigest: p.evidenceDigest, decisionId: p.decisionId, ...(dest.where === 'drive' ? { drive: dest.drive } : {}) })}\n`);
  return { status: 'accepted', id: p.id, version: p.version, path, ...(dest.where === 'drive' ? { drive: dest.drive } : {}) };
}

/** Apply owner-signed revocations: a revoked installed ability is moved to quarantine and leaves the index. */
// On an approved drive the store and its quarantine are both on that drive (a same-filesystem rename, never a copy
// across disks); with the drive missing or read-only nothing can be quarantined, so each valid revocation comes back
// { quarantined: false, reason: STORAGE_UNAVAILABLE… } for the caller to apply again once the drive is back.
export function applyRevocations({ state, revocations, storage = undefined }) {
  const trust = readTrust(state);
  const valid = validRevocations(revocations, trust);
  let dest; try { dest = fleetDestination(state, storage); } catch (e) { return valid.map((r) => ({ id: r.payload.id, version: r.payload.version, quarantined: false, reason: e.message })); }
  const store = dest.dir;
  const out = [];
  for (const r of valid) {
    let idx; try { idx = JSON.parse(readFileSync(join(store, 'index.json'), 'utf8')); } catch { continue; }
    if (!idx.methods.some((m) => m.id === r.payload.id)) continue;
    const q = dest.where === 'drive' ? join(dest.root, 'fleet', 'quarantine') : join(state, 'fleet', 'quarantine'); mkdirSync(q, { recursive: true, mode: 0o700 });
    idx.methods = idx.methods.filter((m) => m.id !== r.payload.id);
    // The index first on a drive: once it no longer lists the ability it cannot be conducted, even if the move stops.
    if (dest.where === 'drive') dest.putSync(join(store, 'index.json'), JSON.stringify(idx, null, 2));
    const f = join(store, `${r.payload.id}.method.md`); if (existsSync(f)) renameSync(f, join(q, `${r.payload.id}-${r.payload.version}.method.md`));
    if (dest.where !== 'drive') writeFileSync(join(store, 'index.json'), JSON.stringify(idx, null, 2));
    out.push({ id: r.payload.id, version: r.payload.version, quarantined: true, reason: r.payload.reason, ...(dest.where === 'drive' ? { drive: dest.drive } : {}) });
  }
  return out;
}

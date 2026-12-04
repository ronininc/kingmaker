// lib/brain-manifest.mjs — K Office Slice 2: the brain's own manifest, adopted (docs/K-OFFICE-DESIGN.md
// §7, build order item 2).
//
// What the design names Slice 2: "adopt the office tool entries into the TS BRAIN_TOOL_MANIFEST
// (brain-tools.ts) so the local brain can call the office directly, with the Lane D inventory updated
// in the same pass (wired / not-wired, no silent omissions)." brain-tools.ts lives in the host tree,
// which this repo does not carry — the TS-side edit is a named seam (see brainToolInventory below:
// entries the brain has not adopted report NOT WIRED, never silence). What this module builds is the
// adoption contract the two sides meet at, on this repo's side of the line:
//
//   • Kingmaker (the host brain) PUBLISHES a manifest of the tools/capabilities in force between
//     the brain and the office — each entry { name, capability, inputSchema, schemaSha256 }, the
//     schema hash being the SHA-256 of the schema's canonical JSON — signed as a Phase 4 envelope
//     ({ payload, sig, alg: 'ES256' }) under the installation's cert key.
//   • The office ADOPTS it, fail-closed, through the Phase 4 gate machinery (lib/entitlement.mjs):
//     the signature must verify against the PINNED install-cert public key; the signer must be
//     Kingmaker (any other signer is unknown and refused); the manifest must bind to THIS
//     installation when the installation's identity is known; an expired manifest is refused; and
//     every entry's declared schema hash must match its schema exactly — a mismatch is schema
//     drift, and drift refuses the WHOLE manifest, never a partial adoption. No *:execute
//     capability can be adopted (the office's standing rule: no seat executes).
//   • Adoption writes the office's ONE registry of the manifest (brain-manifest.json in the office
//     folder) and ledgers the adoption (or the refusal, with its reason). Re-adoption replaces the
//     registry wholesale: a capability a newer manifest no longer declares stops existing for the
//     office from that moment.
//   • The RUNNER consults the registry at its gate (lib/runner.mjs): once a manifest is adopted, a
//     job whose capability the manifest does not declare is refused before it runs, with the
//     refusal citing the manifest (id + version). Before any adoption, the gate is exactly
//     Slice 1's — the token alone — so adoption is a state the office enters, not a new lock on
//     an office that never adopted.
//
// Signing is the host's act: signBrainManifest exists so the host (and tests) can produce the
// envelope, but the install-cert PRIVATE key never lives in this repo or the office folder — in
// production Kingmaker signs on its side of the line and hands the envelope over, exactly as the
// Phase 4 entitlement arrives signed and is only ever verified here.
import { createHash, randomBytes, sign as cryptoSign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CERT_KEY_PEM, verifyEntitlementEnvelope } from './entitlement.mjs';
import { readInstallIdentity } from './install-identity.mjs';
import { COMPANION_TOOLS } from './tools.mjs';

export const BRAIN_MANIFEST_SCHEMA = 'kingmaker.brain-manifest/1';
export const ADOPTED_MANIFEST_SCHEMA = 'kingmaker.k-office/brain-manifest-adopted/1';
export const ADOPTED_MANIFEST_FILE = 'brain-manifest.json';
export const BRAIN_MANIFEST_SIGNER = 'kingmaker';

/** Canonical JSON: object keys sorted recursively, so a schema hashes the same on both sides of the line. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/** The hash a manifest entry declares for its schema: SHA-256 over the schema's canonical JSON. */
export const schemaHash = (inputSchema) => createHash('sha256').update(canonicalJson(inputSchema), 'utf8').digest('hex');

/**
 * Build manifest claims (the host's side of the contract): each tool entry gains its schemaSha256
 * from its exact inputSchema. `tools` entries are { name, capability, description?, inputSchema }.
 */
export function buildBrainManifest({ installId, tools, version = 1, manifestId = null, issuedAt = null, expiresAt = null, signer = BRAIN_MANIFEST_SIGNER, now = Date.now } = {}) {
  if (typeof installId !== 'string' || !installId) throw new Error('a brain manifest binds to an installation (installId)');
  if (!Array.isArray(tools) || !tools.length) throw new Error('a brain manifest declares at least one tool');
  return {
    schema: BRAIN_MANIFEST_SCHEMA,
    manifestId: manifestId ?? `bm-${randomBytes(6).toString('base64url')}`,
    version,
    signer,
    installId,
    issuedAt: issuedAt ?? now(),
    ...(expiresAt ? { expiresAt } : {}),
    tools: tools.map((t) => ({
      name: t.name,
      capability: t.capability,
      ...(t.description ? { description: t.description } : {}),
      inputSchema: t.inputSchema,
      schemaSha256: schemaHash(t.inputSchema),
    })),
  };
}

/** Sign claims into the Phase 4 envelope shape. The signing key is the caller's — never the office's. */
export function signBrainManifest(claims, privateKey) {
  const payload = JSON.stringify(claims);
  const sig = cryptoSign('sha256', Buffer.from(payload, 'utf8'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
  return { payload, sig, alg: 'ES256' };
}

/**
 * Verify a brain-manifest envelope against the pinned install-cert key. `install` ({ installId })
 * binds the manifest to this installation when the identity is known. Returns { ok: true, claims }
 * or { ok: false, reason } — every defect is a refusal, never a throw, never a partial adoption.
 */
export function verifyBrainManifest(envelope, { certKeyPem = CERT_KEY_PEM, install = {}, now = Date.now } = {}) {
  const claims = verifyEntitlementEnvelope(envelope, certKeyPem);
  if (!claims) return { ok: false, reason: 'brain manifest signature did not verify against the pinned install cert' };
  if (claims.schema !== BRAIN_MANIFEST_SCHEMA) return { ok: false, reason: `not a brain manifest (schema ${claims.schema ?? 'absent'})` };
  if (claims.signer !== BRAIN_MANIFEST_SIGNER) return { ok: false, reason: `unknown signer: ${claims.signer ?? 'absent'} — the office adopts only Kingmaker's manifest` };
  if (typeof claims.installId !== 'string' || !claims.installId) return { ok: false, reason: 'brain manifest carries no installId — it binds to no installation' };
  if (install?.installId && claims.installId !== install.installId) return { ok: false, reason: 'brain manifest is bound to a different installation (installId)' };
  if (claims.expiresAt !== undefined) {
    const exp = typeof claims.expiresAt === 'number' ? claims.expiresAt : Date.parse(claims.expiresAt);
    if (!Number.isFinite(exp) || exp <= now()) return { ok: false, reason: 'brain manifest expired' };
  }
  if (!Array.isArray(claims.tools) || !claims.tools.length) return { ok: false, reason: 'brain manifest declares no tools' };
  const names = new Set();
  const caps = new Set();
  for (const tool of claims.tools) {
    if (!tool || typeof tool.name !== 'string' || !tool.name) return { ok: false, reason: 'a manifest tool entry names no tool' };
    if (typeof tool.capability !== 'string' || !tool.capability) return { ok: false, reason: `tool ${tool.name} declares no capability` };
    if (tool.capability.endsWith(':execute')) return { ok: false, reason: `capability ${tool.capability} refused: no seat executes — a manifest cannot adopt execution into the office` };
    if (!tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema)) {
      return { ok: false, reason: `tool ${tool.name} carries no input schema object` };
    }
    if (tool.schemaSha256 !== schemaHash(tool.inputSchema)) {
      return { ok: false, reason: `schema drift: tool ${tool.name}'s declared schema hash does not match its schema — the manifest refuses whole rather than adopt a drifted entry` };
    }
    if (names.has(tool.name)) return { ok: false, reason: `tool ${tool.name} is declared twice` };
    if (caps.has(tool.capability)) return { ok: false, reason: `capability ${tool.capability} is declared twice` };
    names.add(tool.name);
    caps.add(tool.capability);
  }
  return { ok: true, claims };
}

const adoptedPath = (dir) => join(dir, ADOPTED_MANIFEST_FILE);

/**
 * Adopt a brain manifest into the office: verify, then replace the office's adopted registry
 * (brain-manifest.json) wholesale and ledger the adoption. A refusal is ledgered with its reason
 * and leaves any previously adopted registry untouched. `install` defaults to the office folder's
 * recorded installation identity; pass null to adopt without an identity on file (binding then
 * rests on the signature alone, and the claims' installId is still required and recorded).
 * Returns { ok: true, manifest } (the stored registry record) or { ok: false, reason }.
 */
export function adoptBrainManifest(store, envelope, { certKeyPem = CERT_KEY_PEM, install = undefined, now = Date.now } = {}) {
  if (!store || !store.dir || typeof store.ledger !== 'function') throw new Error('adoptBrainManifest needs an office store');
  const binding = install === undefined ? (readInstallIdentity(store.dir) ?? {}) : (install ?? {});
  const v = verifyBrainManifest(envelope, { certKeyPem, install: binding, now });
  if (!v.ok) {
    store.ledger({ type: 'brain-manifest-refused', reason: v.reason });
    return { ok: false, reason: v.reason };
  }
  const { claims } = v;
  const record = {
    schema: ADOPTED_MANIFEST_SCHEMA,
    manifestId: claims.manifestId ?? null,
    version: claims.version ?? null,
    signer: claims.signer,
    installId: claims.installId,
    issuedAt: claims.issuedAt ?? null,
    adoptedAt: now(),
    tools: claims.tools.map((t) => ({
      name: t.name, capability: t.capability,
      ...(t.description ? { description: t.description } : {}),
      inputSchema: t.inputSchema, schemaSha256: t.schemaSha256,
    })),
  };
  mkdirSync(store.dir, { recursive: true });
  const tmp = join(store.dir, `.${ADOPTED_MANIFEST_FILE}.${randomBytes(6).toString('base64url')}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, adoptedPath(store.dir));
  store.ledger({
    type: 'brain-manifest-adopted', manifest: record.manifestId, version: record.version,
    tools: record.tools.map((t) => t.name),
  });
  return { ok: true, manifest: record };
}

/** The office's adopted brain-manifest registry, or null when no manifest has been adopted. */
export function loadAdoptedManifest(dir) {
  try {
    const v = JSON.parse(readFileSync(adoptedPath(dir), 'utf8'));
    return v && v.schema === ADOPTED_MANIFEST_SCHEMA && Array.isArray(v.tools) ? v : null;
  } catch { return null; }
}

/** True when the adopted manifest declares `capability`. No adopted manifest declares nothing. */
export function manifestDeclares(dir, capability) {
  const adopted = loadAdoptedManifest(dir);
  return Boolean(adopted && adopted.tools.some((t) => t.capability === capability));
}

/**
 * The Lane D inventory for the brain-manifest surface, wired / not-wired with reasons — the design's
 * rule for this slice is that NO entry is silently omitted: every companion tool and every adopted
 * manifest entry appears, and an entry the brain has not adopted says NOT WIRED and why. The
 * brain-side row states the honest position of the seam: this repo verifies and adopts; writing the
 * entries into the host's TS BRAIN_TOOL_MANIFEST is the host tree's edit, not this repo's.
 */
export function brainToolInventory(dir) {
  const adopted = loadAdoptedManifest(dir);
  const adoptedByName = new Map((adopted?.tools ?? []).map((t) => [t.name, t]));
  const rows = [];
  for (const tool of COMPANION_TOOLS) {
    const entry = adoptedByName.get(tool.name);
    rows.push({
      name: tool.name,
      capability: entry?.capability ?? null,
      office: 'wired — defined once in its home module, registered in lib/tools.mjs COMPANION_TOOLS, dispatched by lib/tools.mjs dispatchTool',
      brain: entry
        ? `wired — declared in adopted brain manifest ${adopted.manifestId} (v${adopted.version}), schema hash verified at adoption; the runner gate honors its capability`
        : 'not wired — no adopted brain manifest declares this tool (the brain-manifest surface; Kingmaker publishing a signed manifest naming it — install-cert key, Kingmaker\'s side of the line — is the remaining act on this surface, stated not hidden)',
    });
    if (entry) adoptedByName.delete(tool.name);
  }
  for (const entry of adoptedByName.values()) {
    rows.push({
      name: entry.name,
      capability: entry.capability,
      office: 'wired — an adopted manifest entry: the runner gate honors its capability (lib/runner.mjs consults lib/brain-manifest.mjs)',
      brain: `wired — declared in adopted brain manifest ${adopted.manifestId} (v${adopted.version}), schema hash verified at adoption`,
    });
  }
  return rows;
}

/** True when an adopted registry exists at `dir` (the runner's gate checks this before consulting it). */
export const hasAdoptedManifest = (dir) => existsSync(adoptedPath(dir)) && loadAdoptedManifest(dir) !== null;

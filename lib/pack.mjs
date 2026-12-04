// lib/pack.mjs — the packager core: library item in, Discord-ready package out.
//
// SKILL package: the item is staged (copied — a source library tree is never
// written to) and sealed with the real Scripture Armor (lib/armor.mjs drives
// armor.mjs wrap / wrap-repo). A single file becomes ONE sealed file; a
// folder becomes the armor's repo package (sealed manifest + per-file part
// packages). Beside the payload sits a plain JSON manifest
// (ronin.library-package/1) — the shelf index card: what it is, and the
// hashes that prove the payload. The Brain Library is proprietary but FREE:
// no entitlement, sku, or pay-gate field exists on a package — packaging and
// serving carry no entitlement check of any kind (owner doctrine, 2026-11-05).
//
// BRAIN package: models are GB-scale and cannot ride Discord attachments.
// What ships is a SEALED MANIFEST (small, attachable): ronin.brain-manifest/1
// declaring the model's parts (name, per-part sha256, sizes, total) pinned
// from the Kingmaker brain catalog, plus the pull contract the member's
// terminal command set executes — fetch parts, verify every hash, only then
// register the brain. The parts HOST is not built and no host is invented:
// pull.host is null, a named to-be-filled pointer (see docs/DESIGN.md).
//
// SIZE DISCIPLINE: Discord's standard attachment limit is 25 MB. A package
// whose largest single attachable file exceeds the limit is REFUSED unless
// --allow-oversize is set (then it is packaged, flagged oversize, and warns).
import fs from 'node:fs';
import path from 'node:path';
import { inspectPackage, sealFile, sealRepo, trustSelf } from './armor.mjs';
import { contentInventory, inventoryDigest, listTree, sha256File, sha256Hex } from './hashes.mjs';

export const PACKAGE_SCHEMA = 'ronin.library-package/1';
export const BRAIN_MANIFEST_SCHEMA = 'ronin.brain-manifest/1';
export const DEFAULT_MAX_ATTACH_BYTES = 25 * 1024 * 1024; // Discord standard attachment limit

export class OversizeError extends Error {}

function stage(workDir, input) {
  const staged = path.join(workDir, path.basename(input));
  fs.cpSync(input, staged, { recursive: true });
  return staged;
}

function sizeGate(payloadFiles, maxAttachBytes, allowOversize) {
  const largest = Math.max(0, ...payloadFiles.map((f) => f.sizeBytes));
  const oversize = largest > maxAttachBytes;
  if (oversize && !allowOversize) {
    throw new OversizeError(
      `largest attachable file is ${largest} bytes, over the ${maxAttachBytes}-byte limit — refused. ` +
      'Raise --max-attach-bytes or pass --allow-oversize if this package will not ride a standard Discord attachment.',
    );
  }
  return { limitBytes: maxAttachBytes, largestFileBytes: largest, oversize, warnings: oversize ? [`oversize: largest file ${largest} bytes exceeds the ${maxAttachBytes}-byte attachment limit (packaged under --allow-oversize)`] : [] };
}

function writeManifest(outDir, manifest) {
  const manifestPath = path.join(outDir, `${manifest.id}.package.json`);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifestPath;
}

function prepareOut(outDir, id, force) {
  fs.mkdirSync(outDir, { recursive: true });
  const manifestPath = path.join(outDir, `${id}.package.json`);
  if (fs.existsSync(manifestPath) && !force) throw new Error(`package already exists: ${manifestPath} (pass --force to repackage)`);
  for (const p of [path.join(outDir, `${id}.sealed`), path.join(outDir, `${id}.brain-manifest.sealed`)]) {
    if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
  }
  if (fs.existsSync(manifestPath)) fs.rmSync(manifestPath, { force: true });
}

export function packageSkill({ tree, armorHome, input, id, title, version = '1.0.0', outDir, to = 'self', expires = null, maxAttachBytes = DEFAULT_MAX_ATTACH_BYTES, allowOversize = false, force = false }) {
  if (!fs.existsSync(input)) throw new Error(`no such library item: ${input}`);
  prepareOut(outDir, id, force);
  if (to === 'self') trustSelf(tree, armorHome);
  const isDir = fs.statSync(input).isDirectory();
  const content = contentInventory(input);
  const work = fs.mkdtempSync(path.join(outDir, `.stage-${id}-`));
  let payloadPath; let payloadFiles; let sealInfo;
  try {
    const staged = stage(work, input);
    if (!isDir) {
      const sealed = sealFile(tree, { armorHome, file: staged, to, expires });
      payloadPath = path.join(outDir, `${id}.sealed`);
      fs.renameSync(sealed, payloadPath);
      payloadFiles = [{ path: path.basename(payloadPath), sizeBytes: fs.statSync(payloadPath).size, sha256: sha256File(payloadPath) }];
      sealInfo = inspectPackage(tree, payloadPath);
    } else {
      payloadPath = path.join(outDir, `${id}.sealed`);
      sealRepo(tree, { armorHome, dir: staged, out: payloadPath, to, expires });
      payloadFiles = listTree(payloadPath).map((rel) => {
        const p = path.join(payloadPath, rel);
        return { path: rel, sizeBytes: fs.statSync(p).size, sha256: sha256File(p) };
      });
      sealInfo = inspectPackage(tree, path.join(payloadPath, 'MANIFEST.scripture'));
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  let gate;
  try {
    gate = sizeGate(payloadFiles, maxAttachBytes, allowOversize);
  } catch (e) {
    fs.rmSync(payloadPath, { recursive: true, force: true }); // a refused package leaves nothing behind
    throw e;
  }
  const manifest = {
    schema: PACKAGE_SCHEMA,
    id, title: title || id, kind: 'skill', version,
    packagedAt: new Date().toISOString(),
    delivery: 'attachment',
    payload: {
      format: isDir ? 'scripture-armor-repo' : 'scripture-armor',
      path: path.basename(payloadPath),
      files: payloadFiles,
      totalSizeBytes: payloadFiles.reduce((a, f) => a + f.sizeBytes, 0),
    },
    content: {
      files: content,
      totalSizeBytes: content.reduce((a, f) => a + f.sizeBytes, 0),
      sha256: isDir ? inventoryDigest(content) : content[0].sha256,
      digestKind: isDir ? 'inventory-digest' : 'sha256',
    },
    seal: {
      armorTree: tree.dir, armorVia: tree.via,
      recipientLabel: to,
      recipientSealFingerprint: sealInfo.recipientSealFingerprint,
      canary: sealInfo.canary,
      signatureValid: sealInfo.signatureValid,
      format: sealInfo.format,
      expires: expires || null,
    },
    sizeGate: { limitBytes: gate.limitBytes, largestFileBytes: gate.largestFileBytes, oversize: gate.oversize },
  };
  if (gate.warnings?.length) manifest.warnings = gate.warnings;
  const manifestPath = writeManifest(outDir, manifest);
  return { manifest, manifestPath, warnings: gate.warnings || [] };
}

export function packageBrain({ tree, armorHome, catalogPath, entryId = null, repoName = null, id = null, title = null, brainClass = null, outDir, to = 'self', expires = null, maxAttachBytes = DEFAULT_MAX_ATTACH_BYTES, allowOversize = false, force = false }) {
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const entries = catalog.entries || [];
  const seed = entryId ? entries.find((e) => e.id === entryId) : entries.find((e) => e.name === repoName);
  if (!seed) throw new Error(`brain not in catalog ${catalogPath}: ${entryId || repoName}`);
  const parts = entries.filter((e) => e.name === seed.name)
    .sort((a, b) => a.file.localeCompare(b.file))
    .map((e) => ({ file: e.file, sizeBytes: e.sizeBytes, sha256: e.sha256, catalogDownloadUrl: e.downloadUrl || null }));
  id = id || seed.id;
  const cls = brainClass || (seed.name.match(/(\d+(?:\.\d+)?)B(?![a-z0-9])/) || [])[1]?.concat('B') || null;
  prepareOut(outDir, id, force);
  if (to === 'self') trustSelf(tree, armorHome);
  const brainManifest = {
    schema: BRAIN_MANIFEST_SCHEMA,
    id, kind: 'brain',
    title: title || seed.name,
    class: cls,
    model: {
      name: seed.name,
      license: seed.license || null,
      commercialUse: seed.commercialUse || null,
      abliterated: seed.abliterated ?? null,
      ramGb: seed.ramGb ?? null,
    },
    parts,
    totalSizeBytes: parts.reduce((a, p) => a + p.sizeBytes, 0),
    catalog: {
      file: path.basename(catalogPath),
      source: catalog.source || null,
      builtAt: catalog.builtAt || null,
      entryIds: entries.filter((e) => e.name === seed.name).map((e) => e.id),
    },
    pull: {
      host: null,
      hostStatus: 'TO BE FILLED BY THE OWNER — the member-facing parts host is not established. No host is invented here; the catalog downloadUrl values are recorded per part as provenance only.',
      contract: [
        'The member\'s terminal command set fetches each part from <host> by its declared file name.',
        'Every part is verified against its declared sha256 and sizeBytes BEFORE the brain registers.',
        'Any mismatch refuses registration — a brain that does not verify does not load.',
        'The brain registers only when every part verifies.',
      ],
    },
    packagedAt: new Date().toISOString(),
  };
  const work = fs.mkdtempSync(path.join(outDir, `.stage-${id}-`));
  let payloadPath; let sealInfo; let manifestBytes;
  try {
    const plainPath = path.join(work, `${id}.brain-manifest.json`);
    manifestBytes = Buffer.from(`${JSON.stringify(brainManifest, null, 2)}\n`, 'utf8');
    fs.writeFileSync(plainPath, manifestBytes);
    const sealed = sealFile(tree, { armorHome, file: plainPath, to, expires });
    payloadPath = path.join(outDir, `${id}.brain-manifest.sealed`);
    fs.renameSync(sealed, payloadPath);
    sealInfo = inspectPackage(tree, payloadPath);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  const payloadFiles = [{ path: path.basename(payloadPath), sizeBytes: fs.statSync(payloadPath).size, sha256: sha256File(payloadPath) }];
  let gate;
  try {
    gate = sizeGate(payloadFiles, maxAttachBytes, allowOversize);
  } catch (e) {
    fs.rmSync(payloadPath, { recursive: true, force: true });
    throw e;
  }
  const manifest = {
    schema: PACKAGE_SCHEMA,
    id, title: title || seed.name, kind: 'brain', version: '1.0.0',
    packagedAt: brainManifest.packagedAt,
    delivery: 'manifest-pull',
    payload: { format: 'scripture-armor', path: path.basename(payloadPath), files: payloadFiles, totalSizeBytes: payloadFiles[0].sizeBytes },
    content: { sha256: sha256Hex(manifestBytes), sizeBytes: manifestBytes.length, digestKind: 'sha256', describes: BRAIN_MANIFEST_SCHEMA },
    seal: {
      armorTree: tree.dir, armorVia: tree.via,
      recipientLabel: to,
      recipientSealFingerprint: sealInfo.recipientSealFingerprint,
      canary: sealInfo.canary,
      signatureValid: sealInfo.signatureValid,
      format: sealInfo.format,
      expires: expires || null,
    },
    sizeGate: { limitBytes: gate.limitBytes, largestFileBytes: gate.largestFileBytes, oversize: gate.oversize },
    brain: {
      class: cls,
      model: brainManifest.model,
      parts,
      totalSizeBytes: brainManifest.totalSizeBytes,
      pull: brainManifest.pull,
    },
  };
  if (gate.warnings?.length) manifest.warnings = gate.warnings;
  const manifestPath = writeManifest(outDir, manifest);
  return { manifest, manifestPath, brainManifest, warnings: gate.warnings || [] };
}

#!/usr/bin/env node
// bin/packager.mjs — package a library item into a Discord-ready Library package.
//
//   skill <file|folder> --id <item-id> [--title <t>] [--version <v>]
//         [--to <label> | --to-self] [--armor-home <dir>] [--expires <ISO>]
//         [--out <dir>] [--max-attach-bytes <n>] [--allow-oversize] [--force]
//   brain (--entry <catalog-id> | --name <repo-name>) [--catalog <path>]
//         [--id <item-id>] [--title <t>] [--class <e.g. 27B>]
//         [same seal/size options as skill]
//
// Outputs (in --out, default ./out): the sealed payload + <id>.package.json
// (schema ronin.library-package/1). Skills seal with the real Scripture
// Armor; brains ship as a sealed manifest (the model itself never rides
// Discord — see docs/DESIGN.md).
//
// Exit codes: 0 packaged · 1 refused/failed (armor refusal, oversize) · 2 usage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveArmorTree } from '../lib/armor.mjs';
import { DEFAULT_MAX_ATTACH_BYTES, OversizeError, packageBrain, packageSkill } from '../lib/pack.mjs';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DEFAULT_CATALOG = path.join(os.homedir(), 'workspace', 'kingmaker-4.4', 'work', 'merged-tree', 'lib', 'huggingbay-catalog.json');

function usage(msg) {
  if (msg) console.error(`packager: ${msg}`);
  console.error('usage:');
  console.error('  node bin/packager.mjs skill <file|folder> --id <id> [options]');
  console.error('  node bin/packager.mjs brain --entry <catalog-id> | --name <repo> [options]');
  console.error('options: --title --version --class --catalog --to <label> --armor-home <dir>');
  console.error('         --expires <ISO> --out <dir> --max-attach-bytes <n> --allow-oversize --force');
  process.exit(2);
}

const args = process.argv.slice(2);
const cmd = args[0];
if (cmd !== 'skill' && cmd !== 'brain') usage('first argument must be "skill" or "brain"');
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const has = (name) => args.includes(name);

const armorHome = opt('--armor-home') || process.env.LIBRARY_FEEDER_ARMOR_HOME || path.join(REPO, 'armor-home');
const outDir = path.resolve(opt('--out') || path.join(REPO, 'out'));
const maxAttachBytes = opt('--max-attach-bytes') ? Number(opt('--max-attach-bytes')) : DEFAULT_MAX_ATTACH_BYTES;
if (!Number.isFinite(maxAttachBytes) || maxAttachBytes <= 0) usage('--max-attach-bytes must be a positive number');
const common = {
  armorHome,
  outDir,
  to: opt('--to') || 'self',
  expires: opt('--expires'),
  maxAttachBytes,
  allowOversize: has('--allow-oversize'),
  force: has('--force'),
};

let tree;
try {
  tree = resolveArmorTree();
} catch (e) {
  console.error(`packager: ${e.message}`);
  process.exit(1);
}
console.error(`packager: armor code ${tree.dir} (via ${tree.via})`);
console.error(`packager: armor home (identity) ${armorHome}`);
if (!fs.existsSync(path.join(armorHome, 'identity.json'))) {
  console.error('packager: no armor identity in the armor home — one will be created (keys stay in that directory, never committed)');
}

try {
  let result;
  if (cmd === 'skill') {
    const input = args[1] && !args[1].startsWith('--') ? path.resolve(args[1]) : null;
    if (!input) usage('skill: no library item path given');
    const id = opt('--id');
    if (!id) usage('skill: --id is required (the shelf id, e.g. aaa-modeling)');
    result = packageSkill({
      tree, ...common,
      input, id,
      title: opt('--title'),
      version: opt('--version') || '1.0.0',
    });
  } else {
    const entryId = opt('--entry');
    const repoName = opt('--name');
    if (!entryId && !repoName) usage('brain: --entry <catalog-id> or --name <repo-name> is required');
    result = packageBrain({
      tree, ...common,
      catalogPath: opt('--catalog') || DEFAULT_CATALOG,
      entryId, repoName,
      id: opt('--id'),
      title: opt('--title'),
      brainClass: opt('--class'),
    });
  }
  for (const w of result.warnings) console.error(`packager: WARNING ${w}`);
  console.log(`packaged: ${result.manifest.id} (${result.manifest.kind})`);
  console.log(`  manifest: ${result.manifestPath}`);
  console.log(`  payload:  ${path.join(outDir, result.manifest.payload.path)} (${result.manifest.payload.totalSizeBytes} bytes, sha256 ${result.manifest.payload.files[0].sha256.slice(0, 16)}…)`);
  console.log(`  sealed to: ${result.manifest.seal.recipientLabel} (seal fp ${String(result.manifest.seal.recipientSealFingerprint).slice(0, 16)}…, canary ${result.manifest.seal.canary})`);
} catch (e) {
  if (e instanceof OversizeError) {
    console.error(`packager: REFUSED — ${e.message}`);
    process.exit(1);
  }
  console.error(`packager: FAILED — ${e.message}`);
  process.exit(1);
}

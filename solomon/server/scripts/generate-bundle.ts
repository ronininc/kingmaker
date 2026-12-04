/**
 * Bundle Generator — Operator utility for creating signed upgrade bundles.
 * Run with: NODE_OPTIONS=--experimental-sqlite npx tsx scripts/generate-bundle.ts
 *
 * Generates a valid signed bundle JSON ready for staging via POST /api/updates/stage
 */
import { randomBytes, createHash } from 'crypto';
import { initSigningKey, signBundle, computeBundleHash, canonicalJson } from '../src/runtime/update-signer.js';
import type { UpgradeBundle, UpdateClass } from '../../contracts/types.js';

function generateUpdateId(): string {
  const ts   = Date.now().toString(36);
  const rand = randomBytes(6).toString('hex');
  return `upd_${ts}_${rand}`;
}

function parseArgs(): {
  updateClass: UpdateClass;
  summary: string;
  targetVersion: string;
  files: string;
  rollbackId?: string;
  minVersion: string;
  maxVersion: string;
} {
  const args = process.argv.slice(2);
  const get  = (flag: string, def?: string): string => {
    const i = args.indexOf(flag);
    if (i !== -1 && args[i + 1]) return args[i + 1];
    if (def !== undefined) return def;
    throw new Error(`Missing required argument: ${flag}`);
  };

  return {
    updateClass:   (get('--class', 'CLASS_A_SAFE')) as UpdateClass,
    summary:       get('--summary', 'Update bundle'),
    targetVersion: get('--target', '1.4.0'),
    files:         get('--files', 'docs/,assets/'),
    rollbackId:    args.includes('--rollback') ? get('--rollback') : undefined,
    minVersion:    get('--min-version', '1.4.0'),
    maxVersion:    get('--max-version', '1.4.0'),
  };
}

async function main() {
  const params = parseArgs();

  // Initialize signing key
  initSigningKey();

  const updateId = generateUpdateId();

  // Build the unsigned content (all fields except bundleHash and signature)
  const unsigned = {
    bundleVersion:        '1.0.0',
    runtimeTargetVersion: params.targetVersion,
    releaseTimestamp:     new Date().toISOString(),
    updateClass:          params.updateClass,
    updateId,
    compatibilityRange: {
      min: params.minVersion,
      max: params.maxVersion,
    },
    rollbackId:   params.rollbackId ?? updateId,
    summary:      params.summary,
    manifest: {
      files:       params.files.split(',').map((f) => f.trim()).filter(Boolean),
      description: params.summary,
    },
  };

  const bundleHash = computeBundleHash(unsigned);
  const signature  = signBundle(unsigned);

  const bundle: UpgradeBundle = {
    ...unsigned,
    bundleHash,
    signature,
  };

  console.log(JSON.stringify(bundle, null, 2));
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});

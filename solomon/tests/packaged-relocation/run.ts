// Wraps the relocation / no-checkout-dependency proof for run-all. Copies the
// built Solomon.app outside the repo and runs its packaged sidecar with a clean
// env; skips honestly if the bundle is not built.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const proof = path.join(ROOT, 'scripts', 'solomon-relocation-proof.mjs');
const r = spawnSync('node', [proof], { stdio: 'inherit' });
process.exit(r.status ?? 1);

// Wraps the native wake-detector proof so run-all can invoke it. The proof runs
// the REAL sherpa-onnx sidecar on prerecorded speech fixtures; it skips honestly
// (exit 0) when the git-ignored venv/model are absent (e.g. CI), and fails on a
// real regression.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const proof = path.join(ROOT, 'scripts', 'solomon-wake-detector-proof.mjs');

const r = spawnSync('node', [proof], { stdio: 'inherit' });
process.exit(r.status ?? 1);

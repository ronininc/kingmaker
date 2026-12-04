#!/usr/bin/env node
/**
 * solomon-provision-fabrication.mjs  (npm run solomon:provision-fabrication)
 *
 * Provisions the CAD FABRICATION kernel so the fabrication lane can produce real
 * STEP/STL parts: a dedicated Python venv at desktop/build/fabrication-runtime/venv
 * with build123d + cadquery (the OpenCASCADE bindings).
 *
 * HONEST about the constraint: OpenCASCADE (OCP) ships as compiled wheels that lag
 * the newest Python, so a bleeding-edge interpreter (e.g. 3.14) usually has NO wheel
 * and the install fails. This script finds a SUPPORTED python (3.11/3.12/3.13),
 * builds the venv there, installs the kernel, and VERIFIES the import — and if no
 * supported python exists it says exactly that instead of leaving a half-broken venv.
 *
 * It only installs; it never runs a model or touches the network beyond pip.
 */

import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VENV = join(ROOT, 'desktop', 'build', 'fabrication-runtime', 'venv');
// OCP publishes wheels for these; 3.14 is intentionally excluded until wheels ship.
const SUPPORTED = ['python3.12', 'python3.11', 'python3.13'];
// PINNED to ONE OpenCASCADE build. Unpinned, pip took build123d 0.13 (cadquery-ocp-novtk 8.0) and the newest
// cadquery that resolves beside it, 2.7 (cadquery-ocp 7.8). Both distributions install the SAME `OCP` package,
// so the second overwrote the first and `import build123d` died ("No module named 'OCP.OCP.collections'").
// build123d 0.10.0 and cadquery 2.7.0 both require cadquery-ocp >=7.8,<7.9 — one OCP, no collision.
// (build123d >=0.11 moved to cadquery-ocp-novtk, which collides with every cadquery release.)
// ocp_gordon is capped too: build123d 0.10 accepts any >=0.1.17, and pip's newest (0.3.x) pulls
// cadquery-ocp-proxy 8.0 — the shim whose OCP/collections/__init__.py produced the import error above.
// The 0.1.x line is built on cadquery-ocp 7.8. Verified with `pip install --dry-run --report`: the set
// resolves to exactly one OpenCASCADE package (cadquery-ocp 7.8.1) and nothing needs the proxy or novtk.
const KERNEL_PINS = ['build123d==0.10.0', 'cadquery==2.7.0', 'ocp_gordon>=0.1.17,<0.2'];
const VERIFY = 'import build123d, cadquery; print("build123d", build123d.__version__, "| cadquery", cadquery.__version__)';

function log(msg) { process.stdout.write(`[provision-fabrication] ${msg}\n`); }

function pythonVersion(bin) {
  try {
    const out = execFileSync(bin, ['-c', 'import sys;print("%d.%d"%sys.version_info[:2])'], { stdio: ['ignore', 'pipe', 'ignore'] });
    return String(out).trim();
  } catch { return null; }
}

function findSupportedPython() {
  const explicit = process.env.SOLOMON_FABRICATION_BASE_PYTHON;
  if (explicit && pythonVersion(explicit)) return explicit;
  for (const name of SUPPORTED) {
    const v = pythonVersion(name);
    if (v) return name;
  }
  // Last resort: a generic python3 that happens to be a supported minor.
  const generic = pythonVersion('python3');
  if (generic && ['3.11', '3.12', '3.13'].includes(generic)) return 'python3';
  return null;
}

function main() {
  const base = findSupportedPython();
  if (!base) {
    log('NO SUPPORTED PYTHON FOUND. The CAD kernel (cadquery-ocp) needs Python 3.11, 3.12, or 3.13 —');
    log('the OpenCASCADE wheels do not exist for newer versions yet. Install one, e.g.:');
    log('  brew install python@3.12    (macOS)');
    log('then re-run: npm run solomon:provision-fabrication');
    log('Or point SOLOMON_FABRICATION_BASE_PYTHON at a supported interpreter.');
    process.exit(2);
  }
  log(`Using base interpreter: ${base} (Python ${pythonVersion(base)})`);

  // A venv whose kernel will not import (e.g. the OCP collision above) is moved aside, never deleted, and
  // rebuilt clean — reinstalling over corrupted OCP files does not repair them.
  if (existsSync(join(VENV, 'bin', 'python'))) {
    const probe = spawnSync(join(VENV, 'bin', 'python'), ['-c', 'import build123d, cadquery'], { stdio: 'ignore' });
    if (probe.status !== 0) {
      const aside = `${VENV}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      renameSync(VENV, aside);
      log(`Existing venv could not import the kernel — moved aside to ${aside} (delete it when you like).`);
    }
  }

  if (!existsSync(join(VENV, 'bin', 'python'))) {
    mkdirSync(dirname(VENV), { recursive: true });
    log(`Creating venv at ${VENV}`);
    const mk = spawnSync(base, ['-m', 'venv', VENV], { stdio: 'inherit' });
    if (mk.status !== 0) { log('venv creation failed.'); process.exit(1); }
  } else {
    log('venv already present — reusing.');
  }

  const venvPy = join(VENV, 'bin', 'python');
  log('Upgrading pip …');
  spawnSync(venvPy, ['-m', 'pip', 'install', '--upgrade', 'pip', 'wheel'], { stdio: 'inherit' });

  log(`Installing the CAD kernel: ${KERNEL_PINS.join(' + ')} (one cadquery-ocp / OpenCASCADE build — a few hundred MB) …`);
  const install = spawnSync(venvPy, ['-m', 'pip', 'install', ...KERNEL_PINS], { stdio: 'inherit' });
  if (install.status !== 0) {
    log('CAD kernel install FAILED. Most often this is a missing OCP wheel for this Python minor —');
    log('use Python 3.12 (brew install python@3.12) and re-run. Nothing was half-wired.');
    process.exit(1);
  }

  log('Verifying the kernel imports …');
  const verify = spawnSync(venvPy, ['-c', VERIFY], { stdio: 'inherit' });
  if (verify.status !== 0) { log('Kernel installed but failed to import — see the error above.'); process.exit(1); }

  log('DONE. The fabrication lane is now live: SOLOMON_FABRICATION_PYTHON is auto-resolved to this venv.');
  log(`  -> ${venvPy}`);
}

main();

#!/usr/bin/env node
// Native SearXNG for Solomon's research lane: a pinned checkout in its own Python venv — no Docker, no VM
// (~76 MB resident on an 8 GB Mac). scripts/solomon-bootstrap-sovereign-services.mjs --start then runs it on
// loopback. That script only STARTS an existing venv ("installed out of band"); this is the out-of-band
// install, used by the first-run installer's Research node.
//   node scripts/solomon-searxng-native-setup.mjs [--dry-run]
// Idempotent: an existing venv at the pinned commit is left as-is. Never touches Docker. SearXNG is AGPL-3.0
// and runs unmodified as a separate local service — no SearXNG code is copied into Solomon.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SEARXNG_REPO = 'https://github.com/searxng/searxng.git';
export const SEARXNG_PIN = '12f8b6515ca77c3c3bc1498584950ef5daca1433';
const root = process.env.SOLOMON_SEARXNG_NATIVE_ROOT
  || join(homedir(), 'Library', 'Application Support', 'solomon-desktop', 'services', 'searxng-native');
const src = join(root, 'src');
const venv = join(root, 'venv');
const py = join(venv, 'bin', 'python');
const dry = process.argv.includes('--dry-run');

function pickPython() {
  for (const c of ['python3.12', 'python3.13', 'python3.11', 'python3']) {
    const r = spawnSync(c, ['-c', 'import sys;print("%d.%d"%sys.version_info[:2])'], { encoding: 'utf8' });
    const v = String(r.stdout || '').trim().split('.').map(Number);
    if (r.status === 0 && (v[0] > 3 || (v[0] === 3 && v[1] >= 10))) return c;
  }
  return null;
}
const plan = [];
const step = (label, cmd, args, cwd) => plan.push({ label, cmd, args, cwd });

const pinned = existsSync(join(root, 'commit.txt')) && readFileSync(join(root, 'commit.txt'), 'utf8').trim() === SEARXNG_PIN;
if (pinned && existsSync(py)) {
  console.log(`SearXNG native already installed at ${root} (commit ${SEARXNG_PIN.slice(0, 12)}).`);
  process.exit(0);
}
const python = pickPython();
if (!python) { console.error('Python 3.10+ not found. Install Python from https://www.python.org/downloads/macos/ and retry.'); process.exit(1); }
if (!existsSync(join(src, '.git'))) step('clone SearXNG', 'git', ['clone', '--quiet', '--filter=blob:none', SEARXNG_REPO, src]);
step(`check out pinned commit ${SEARXNG_PIN.slice(0, 12)}`, 'git', ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', SEARXNG_PIN], src);
if (!existsSync(py)) step('create venv', python, ['-m', 'venv', venv]);
step('install build tools', py, ['-m', 'pip', 'install', '--quiet', '-U', 'pip', 'setuptools', 'wheel', 'pyyaml', 'msgspec']);
step('install SearXNG', py, ['-m', 'pip', 'install', '--quiet', '--use-pep517', '--no-build-isolation', '-e', src]);

if (dry) { for (const s of plan) console.log(`would: ${s.label} — ${s.cmd} ${s.args.join(' ')}`); process.exit(0); }
mkdirSync(root, { recursive: true });
for (const s of plan) {
  console.log(`▸ ${s.label}`);
  const r = spawnSync(s.cmd, s.args, { cwd: s.cwd, stdio: 'inherit' });
  if (r.status !== 0) { console.error(`FAILED: ${s.label}`); process.exit(r.status || 1); }
}
writeFileSync(join(root, 'commit.txt'), `${SEARXNG_PIN}\n`);
console.log(`SearXNG native installed at ${root}. Start: node scripts/solomon-bootstrap-sovereign-services.mjs --start`);

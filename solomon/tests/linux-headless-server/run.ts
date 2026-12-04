#!/usr/bin/env tsx
// LINUX HEADLESS SERVER PROOF — the pieces that turn the packaged runtime into an always-on Linux service.
//
//   LAYOUT / BOOTSTRAP   desktop/headless-server.mjs resolves the same bundle + runtime home the desktop shell
//                        does, writes the first-start .env key-for-key like main.mjs, never overwrites it, 0600.
//   PROCESS              a REAL launcher process against a stub bundle: it starts the "server", --wait-healthy
//                        sees /api/health ok, SIGTERM is a clean stop (exit 0), a crashed server is a failure
//                        (non-zero, so systemd restarts it), and a missing bundle exits 78 (no restart loop).
//   PACKAGING            build.files ships the launcher + its imports; linux.extraResources ships desktop/linux;
//                        the systemd units carry restart-on-failure, start-at-boot and a health gate; the shell
//                        scripts parse; the 64 GB profile and the Ollama drop-in agree.
//   PLATFORM BRANCHES    Godot window driver per OS, macOS-only installer downloads refused off macOS, managed
//                        tools root on Linux, the Linux packager's plan and disclosure.
//   SYSTEMD (Linux only) systemd-analyze verify on the units when the tool exists.

import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
let n = 0;
let skipped = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }
function skip(id: string, why: string): void { skipped += 1; console.log(`SKIP ${id} ${why}`); }

function freePort(): Promise<number> {
  return new Promise((res, rej) => { const s = createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });
}

/** The KEY= names in main.mjs defaultRuntimeEnv(), read from source (main.mjs imports electron, so it cannot be loaded). */
function mainRuntimeEnvKeys(): string[] {
  const src = readFileSync(join(ROOT, 'desktop', 'main.mjs'), 'utf8');
  const start = src.indexOf('function defaultRuntimeEnv()');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  return [...body.matchAll(/^\s*['`]([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
}

/** A stub runtime bundle whose "server" answers /api/health (or crashes when STUB_CRASH=1). */
function stubBundle(): string {
  const res = mkdtempSync(join(tmpdir(), 'solomon-headless-res-'));
  const r = join(res, 'solomon-runtime');
  mkdirSync(join(r, 'server'), { recursive: true });
  mkdirSync(join(r, 'app', 'dist'), { recursive: true });
  writeFileSync(join(r, 'authority-bootstrap.json'), '{}');
  writeFileSync(join(r, 'solomon-build.json'), '{"buildId":"stub"}');
  writeFileSync(join(r, 'runtime-manifest.json'), '{"runtimeEdition":"PAID_CORE","defaultRuntimeSurface":"operator"}');
  writeFileSync(join(r, 'server', 'index.mjs'), `
import http from 'node:http';
if (process.env.STUB_CRASH === '1') { console.error('stub server crashing'); process.exit(3); }
const seen = { port: process.env.PORT, envPath: process.env.SOLOMON_ENV_PATH, headless: process.env.SOLOMON_HEADLESS, surface: process.env.SOLOMON_RUNTIME_SURFACE, electronMb: process.env.SOLOMON_BUDGET_ELECTRON_MB, fromEnvFile: process.env.STUB_FROM_ENV_FILE ?? null };
const server = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.url === '/api/health' ? { ok: true, seen } : { ok: false })); });
server.listen(Number(process.env.PORT), '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`);
  return res;
}

async function main(): Promise<void> {
  const h = await import('../../desktop/headless-server.mjs');

  // ── LAYOUT ──────────────────────────────────────────────────────────────────────────────────────
  const packaged = h.resolveLayout({ scriptPath: '/opt/Solomon/resources/app.asar/desktop/headless-server.mjs', env: {} });
  check('LAYOUT-01', packaged.packaged && packaged.resourceRoot === '/opt/Solomon/resources' && packaged.serverEntry === '/opt/Solomon/resources/solomon-runtime/server/index.mjs', 'packaged: resources = the dir holding app.asar; server = solomon-runtime/server/index.mjs');
  const checkout = h.resolveLayout({ scriptPath: join(ROOT, 'desktop', 'headless-server.mjs'), env: {} });
  check('LAYOUT-02', !checkout.packaged && checkout.runtimeBundleRoot === join(ROOT, 'desktop', 'build', 'runtime'), 'checkout: serves desktop/build/runtime (npm run build:all output)');
  const overridden = h.resolveLayout({ scriptPath: join(ROOT, 'desktop', 'headless-server.mjs'), env: { SOLOMON_RESOURCE_ROOT: '/srv/res' } });
  check('LAYOUT-03', overridden.runtimeBundleRoot === '/srv/res/solomon-runtime', 'SOLOMON_RESOURCE_ROOT points at an unpacked package');

  // ── RUNTIME HOME ────────────────────────────────────────────────────────────────────────────────
  check('HOME-01', h.resolveRuntimeHome({ STATE_DIRECTORY: '/var/lib/solomon' }, '/home/x') === '/var/lib/solomon/runtime', 'system unit: $STATE_DIRECTORY/runtime');
  check('HOME-02', h.resolveRuntimeHome({}, '/home/x') === '/home/x/.config/solomon-desktop/runtime', 'user mode: the desktop app profile (shared data)');
  check('HOME-03', h.resolveRuntimeHome({ SOLOMON_HEADLESS_HOME: '/data/sol', STATE_DIRECTORY: '/var/lib/solomon' }, '/home/x') === '/data/sol', 'SOLOMON_HEADLESS_HOME wins');

  // ── BOOTSTRAP ───────────────────────────────────────────────────────────────────────────────────
  const mainKeys = mainRuntimeEnvKeys();
  const ourKeys = h.defaultRuntimeEnv({}).split('\n').map((l: string) => /^([A-Z][A-Z0-9_]*)=/.exec(l)?.[1]).filter(Boolean);
  check('BOOT-01', mainKeys.length >= 20 && JSON.stringify(mainKeys) === JSON.stringify(ourKeys), `first-start .env has main.mjs's ${mainKeys.length} keys in the same order`);
  const home = mkdtempSync(join(tmpdir(), 'solomon-headless-home-'));
  const b1 = h.ensureRuntimeBootstrap({ runtimeHome: home, env: { SOLOMON_PRIMARY_OWNER_EMAIL: 'Owner@Example.com' }, port: 3001, searchPort: 8890, runtimeEdition: 'PAID_CORE', runtimeSurface: 'merchant' });
  const envText = readFileSync(b1.envPath, 'utf8');
  check('BOOT-02', /SOLOMON_PRIMARY_OWNER_EMAIL=owner@example.com/.test(envText) && /PORT=3001/.test(envText), 'owner email (lower-cased) + port written at first start');
  const mode = (p: string) => statSync(p).mode & 0o777;
  check('BOOT-03', mode(b1.envPath) === 0o600 && mode(join(b1.keysDir, 'runtime-seal.key')) === 0o600 && b1.workerEnrollmentToken.length === 64, '.env + keys are 0600; enrollment token is 32 random bytes');
  writeFileSync(b1.envPath, 'OPERATOR_EDITED=1\n', { mode: 0o644 });
  const b2 = h.ensureRuntimeBootstrap({ runtimeHome: home, env: { SOLOMON_PRIMARY_OWNER_EMAIL: 'other@example.com' }, port: 4000, searchPort: 8890, runtimeEdition: 'PAID_CORE', runtimeSurface: 'merchant' });
  check('BOOT-04', readFileSync(b2.envPath, 'utf8') === 'OPERATOR_EDITED=1\n' && mode(b2.envPath) === 0o600 && b2.workerEnrollmentToken === b1.workerEnrollmentToken, 'an existing .env is never rewritten (only re-chmodded); keys are stable');
  let refused = false;
  try { h.ensureRuntimeBootstrap({ runtimeHome: mkdtempSync(join(tmpdir(), 'solomon-headless-bad-')), env: { SOLOMON_PRIMARY_OWNER_EMAIL: 'a#b@example.com' }, port: 3001, searchPort: 8890 }); } catch (e) { refused = (e as { exitCode?: number }).exitCode === h.EX_CONFIG; }
  check('BOOT-05', refused, 'an owner email the .env cannot store fails closed with exit 78');
  rmSync(home, { recursive: true, force: true });

  // ── BACKEND ENV ─────────────────────────────────────────────────────────────────────────────────
  const res = stubBundle();
  const layout = h.resolveLayout({ scriptPath: '/x', env: { SOLOMON_RESOURCE_ROOT: res } });
  const fakeBoot = { runtimeHome: '/rh', dataDir: '/rh/data', envPath: '/rh/.env', workerEnrollmentToken: 't'.repeat(64) };
  const env1 = h.buildBackendEnv({ env: { HOME: '/home/x', OLLAMA_MAX_LOADED_MODELS: '4', PORT: '9999', SOLOMON_LOCAL_CODING_MODEL: 'qwen2.5-coder:7b' }, layout, bootstrap: fakeBoot, port: 3001, searchPort: 8890, runtimeEdition: 'PAID_CORE', runtimeSurface: 'operator' });
  check('ENV-01', env1.OLLAMA_MAX_LOADED_MODELS === '4' && env1.SOLOMON_LOCAL_CODING_MODEL === 'qwen2.5-coder:7b', 'operator env (the 64 GB profile) overrides the 8 GB defaults');
  check('ENV-02', env1.PORT === '3001' && env1.ELECTRON_RUN_AS_NODE === '1' && env1.SOLOMON_HEADLESS === '1' && env1.SOLOMON_ENV_PATH === '/rh/.env', 'launcher-owned keys are fixed (a stray PORT cannot move the runtime)');
  const env2 = h.buildBackendEnv({ env: { HOME: '/home/x' }, layout, bootstrap: fakeBoot, port: 3001, searchPort: 8890, runtimeEdition: 'PAID_CORE', runtimeSurface: 'merchant' });
  check('ENV-03', env2.OLLAMA_MAX_LOADED_MODELS === '1' && env2.SOLOMON_LOCAL_CODING_MODEL === 'qwen2.5-coder:1.5b' && env2.SOLOMON_BUDGET_ELECTRON_MB === '0', 'defaults = the desktop shell\'s 8 GB defaults; no Electron renderer budget headless');
  check('ENV-04', !('SOLOMON_DESKTOP_CONTROL_NONCE' in env2) && !('SOLOMON_VOICE_ATTESTATION_KEY' in env2), 'no desktop-only control secrets are invented headless');
  const workerEnv = h.buildWorkerEnv({ backendEnv: env2, layout, bootstrap: fakeBoot, port: 3001, workerPort: 3901 });
  check('ENV-07', workerEnv.SOLOMON_WORKER_ARTIFACT_STORE_ROOT === '/rh/data/worker-node/artifact-store' && workerEnv.SOLOMON_WORKER_STATE_ROOT === '/rh/data/worker-node', 'the worker keeps its artifact store in its writable state root, never inside the (read-only) bundle');
  const mainSrc = readFileSync(join(ROOT, 'desktop', 'main.mjs'), 'utf8');
  check('ENV-08', /SOLOMON_WORKER_ARTIFACT_STORE_ROOT: process\.env\.SOLOMON_WORKER_ARTIFACT_STORE_ROOT \|\| join\(bootstrap\.dataDir, 'worker-node', 'artifact-store'\)/.test(mainSrc), 'the desktop shell does the same on macOS/Windows (not inside the signed .app / install dir)');
  const voiceRes = mkdtempSync(join(tmpdir(), 'solomon-voice-res-'));
  for (const f of ['voice-runtime/stt/whisper-cli', 'voice-runtime/models/stt/ggml-base.bin', 'voice-runtime/models/vad/ggml-silero-v5.1.2.bin', 'linux/voice/kokoro_tts.py']) { mkdirSync(dirname(join(voiceRes, f)), { recursive: true }); writeFileSync(join(voiceRes, f), ''); }
  const v = h.stagedVoiceEnv(voiceRes);
  check('ENV-05', v.SOLOMON_WHISPERCPP_BIN?.endsWith('stt/whisper-cli') && v.SOLOMON_WHISPERCPP_MODEL?.endsWith('ggml-base.bin') && v.SOLOMON_KOKORO_ENTRY?.endsWith('linux/voice/kokoro_tts.py'), 'staged whisper.cpp + models + Kokoro entry are handed to the server');
  check('ENV-06', Object.keys(h.stagedVoiceEnv(join(voiceRes, 'nope'))).length === 0, 'nothing staged ⇒ nothing claimed');

  // ── PROCESS (real launcher process, stub server) ────────────────────────────────────────────────
  const port = await freePort();
  const runHome = mkdtempSync(join(tmpdir(), 'solomon-headless-run-'));
  const launcher = join(ROOT, 'desktop', 'headless-server.mjs');
  const baseEnv = { ...process.env, SOLOMON_RESOURCE_ROOT: res, SOLOMON_HEADLESS_HOME: runHome, SOLOMON_PORT: String(port), PORT: '1' };
  const plan = spawnSync(process.execPath, [launcher, '--print-plan'], { env: baseEnv, encoding: 'utf8' });
  const printed = JSON.parse(plan.stdout);
  check('PROC-01', plan.status === 0 && printed.port === port && printed.runtimeSurface === 'operator' && !JSON.stringify(printed).includes(readFileSync(join(runHome, 'data', 'keys', 'worker-enrollment.token'), 'utf8').trim()), '--print-plan resolves port + surface and never prints a secret');
  writeFileSync(join(runHome, '.env'), `${readFileSync(join(runHome, '.env'), 'utf8')}STUB_FROM_ENV_FILE=yes\n`);
  const child = spawn(process.execPath, [launcher], { env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { out += String(d); });
  // Generous: under emulation or a loaded host the first node start can take a while.
  const waited = spawnSync(process.execPath, [launcher, '--wait-healthy', '120'], { env: baseEnv, encoding: 'utf8' });
  check('PROC-02', waited.status === 0, `--wait-healthy saw /api/health ok on :${port} (the ExecStartPost gate)${waited.status === 0 ? '' : ` — launcher said: ${out.slice(-800)} | wait said: ${waited.stderr.slice(-300)}`}`);
  const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json() as { seen: Record<string, string | null> };
  check('PROC-03', health.seen.port === String(port) && health.seen.headless === '1' && health.seen.envPath === join(runHome, '.env') && health.seen.fromEnvFile === 'yes' && health.seen.electronMb === '0', 'the server got the launcher env AND the runtime .env (--env-file)');
  const exitCode = await new Promise<number | null>((r) => { child.once('exit', (code) => r(code)); child.kill('SIGTERM'); });
  check('PROC-04', exitCode === 0 && /"event":"stopping"/.test(out), 'SIGTERM (systemctl stop) is a clean stop: exit 0');
  const crashed = spawnSync(process.execPath, [launcher], { env: { ...baseEnv, STUB_CRASH: '1' }, encoding: 'utf8', timeout: 120_000 });
  check('PROC-05', crashed.status === 3, `a crashed server exits the launcher with its code (${crashed.status}) so Restart= fires`);
  const missing = spawnSync(process.execPath, [launcher], { env: { ...baseEnv, SOLOMON_RESOURCE_ROOT: join(res, 'nope') }, encoding: 'utf8' });
  check('PROC-06', missing.status === 78 && /FAIL_CLOSED/.test(missing.stderr), 'a missing bundle exits 78 (RestartPreventExitStatus=78: no restart loop)');
  const unhealthy = spawnSync(process.execPath, [launcher, '--wait-healthy', '3'], { env: { ...baseEnv, SOLOMON_PORT: String(await freePort()) }, encoding: 'utf8' });
  check('PROC-07', unhealthy.status === 1, '--wait-healthy fails when nothing answers (the unit then fails and restarts)');
  rmSync(runHome, { recursive: true, force: true });
  rmSync(res, { recursive: true, force: true });

  // ── PACKAGING ───────────────────────────────────────────────────────────────────────────────────
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const files: string[] = pkg.build.files;
  const launcherImports = [...readFileSync(launcher, 'utf8').matchAll(/from '\.\/([\w./-]+\.mjs)'/g)].map((m) => `desktop/${m[1]}`);
  check('PKG-01', files.includes('desktop/headless-server.mjs') && launcherImports.length >= 2 && launcherImports.every((f) => files.includes(f)), `build.files ships the launcher and its imports (${launcherImports.join(', ')})`);
  const extra: Array<{ from: string; to: string }> = pkg.build.linux.extraResources ?? [];
  check('PKG-02', extra.some((e) => e.from === 'desktop/linux' && e.to === 'linux') && extra.every((e) => existsSync(join(ROOT, e.from))), 'linux.extraResources ships desktop/linux (+ the Kokoro entry and pins) and every source exists');
  check('PKG-03', pkg.scripts['package:linux'] === 'node scripts/solomon-package-linux.mjs', 'package:linux runs the Linux packager (clean compile, optional runtimes, disclosure)');
  const lin = join(ROOT, 'desktop', 'linux');
  const exec = (f: string) => (statSync(join(lin, f)).mode & 0o111) !== 0;
  check('PKG-04', ['solomon-server', 'install-server.sh', 'setup-voice.sh', 'proof-server.sh'].every(exec), 'solomon-server, install-server.sh, setup-voice.sh, proof-server.sh are executable');
  const shOk = ['solomon-server', 'install-server.sh', 'setup-voice.sh', 'proof-server.sh'].every((f) => spawnSync('sh', ['-n', join(lin, f)]).status === 0);
  check('PKG-05', shOk, 'the shell scripts parse (sh -n)');
  const unit = readFileSync(join(lin, 'solomon.service'), 'utf8');
  const has = (text: string, line: string) => text.split('\n').some((l) => l.trim() === line);
  check('UNIT-01', ['Restart=always', 'RestartPreventExitStatus=78', 'WantedBy=multi-user.target', 'StateDirectory=solomon', 'User=solomon', 'ExecStart=/opt/Solomon/resources/linux/solomon-server', 'ExecStartPost=/opt/Solomon/resources/linux/solomon-server --wait-healthy 300', 'EnvironmentFile=-/etc/solomon/solomon.env'].every((l) => has(unit, l)), 'system unit: restart on failure, start at boot, health-gated, own user + state dir, env file');
  const installer = readFileSync(join(lin, 'install-server.sh'), 'utf8');
  check('UNIT-02', !/^SupplementaryGroups=/m.test(unit) && /usermod -aG "\$g" solomon/.test(installer) && /^ProtectSystem=full$/m.test(unit) && /^NoNewPrivileges=yes$/m.test(unit), 'GPU groups via the account (no SupplementaryGroups= to fail with 216/GROUP) + basic hardening');
  const userUnit = readFileSync(join(lin, 'solomon-user.service'), 'utf8');
  check('UNIT-03', has(userUnit, 'Restart=always') && has(userUnit, 'WantedBy=default.target') && has(userUnit, 'EnvironmentFile=-%h/.config/solomon/solomon.env'), 'user unit variant (lingering desktop user)');
  const profile = readFileSync(join(lin, 'profiles', 'strix-halo-64gb.env'), 'utf8');
  const dropin = readFileSync(join(lin, 'ollama-solomon.conf'), 'utf8');
  const val = (text: string, key: string) => new RegExp(`^(?:Environment=)?${key}=(.+)$`, 'm').exec(text)?.[1]?.trim();
  check('UNIT-04', ['OLLAMA_MAX_LOADED_MODELS', 'OLLAMA_NUM_PARALLEL'].every((k) => val(profile, k) && val(profile, k) === val(dropin, k)) && val(dropin, 'OLLAMA_HOST') === '127.0.0.1:11434', 'the 64 GB profile and the Ollama drop-in agree; Ollama stays on loopback');
  const coder = val(profile, 'SOLOMON_LOCAL_CODING_MODEL') ?? '';
  check('UNIT-05', coder !== '' && !/qwen2\.5-coder:3b/.test(coder), `64 GB coding model ${coder} is not the non-commercial qwen2.5-coder:3b`);

  // ── BUILT LINUX PACKAGE (only after npm run package:linux on this host) ────────────────────────
  const unpacked = process.env.SOLOMON_PACKAGED_APP || join(ROOT, 'desktop', 'dist', 'linux-unpacked');
  const pres = join(unpacked, 'resources');
  if (process.platform === 'linux' && existsSync(join(pres, 'app.asar'))) {
    const lr = join(pres, 'linux');
    check('PKG-06', ['solomon-server', 'install-server.sh', 'setup-voice.sh', 'proof-server.sh'].every((f) => (statSync(join(lr, f)).mode & 0o111) !== 0) && existsSync(join(lr, 'solomon.service')) && existsSync(join(lr, 'voice', 'kokoro_tts.py')) && existsSync(join(lr, 'profiles', 'strix-halo-64gb.env')), 'the built package carries resources/linux with its exec bits intact');
    const vr = join(pres, 'voice-runtime');
    if (existsSync(join(vr, 'manifest.json'))) {
      const manifest = JSON.parse(readFileSync(join(vr, 'manifest.json'), 'utf8'));
      const sums = JSON.parse(readFileSync(join(vr, 'checksums.json'), 'utf8')) as Record<string, string>;
      const { createHash } = await import('node:crypto');
      const sumsOk = Object.entries(sums).every(([rel, want]) => createHash('sha256').update(readFileSync(join(vr, rel))).digest('hex') === want);
      const elf = spawnSync('file', ['-b', join(vr, 'stt', 'whisper-cli')], { encoding: 'utf8' }).stdout;
      const text = readFileSync(join(vr, 'manifest.json'), 'utf8') + readFileSync(join(vr, 'checksums.json'), 'utf8');
      check('PKG-07', manifest.platform === 'linux' && manifest.smoke?.ok === true && sumsOk && /ELF 64-bit/.test(elf) && !/\.solomon-upstreams|\/src\/|\/Users\//.test(text), `packaged voice runtime: linux manifest, smoke transcription ok at build, ${Object.keys(sums).length} checksums match, ELF, no build-host paths`);
      // Every ELF in stt/ may load only base-system libraries from outside stt/ (a clean Ubuntu has no libgomp etc.).
      const base = /^(linux-vdso\.so|ld-linux[\w-]*\.so|libc\.so|libm\.so|libdl\.so|libpthread\.so|librt\.so|libstdc\+\+\.so|libgcc_s\.so|libvulkan\.so)/;
      const sttDir = join(vr, 'stt');
      const elfFiles = (await import('node:fs')).readdirSync(sttDir).filter((f) => f.startsWith('whisper-') || /\.so(\.\d+)*$/.test(f));
      const leaks: string[] = [];
      for (const f of elfFiles) {
        const out = spawnSync('ldd', [join(sttDir, f)], { encoding: 'utf8', env: { ...process.env, LD_LIBRARY_PATH: '' } }).stdout;
        if (/not found/.test(out)) leaks.push(`${f}: unresolved`);
        for (const m of out.matchAll(/^\s*(\S+) => (\/\S+)/gm)) if (!base.test(m[1]) && !m[2].startsWith(`${sttDir}/`)) leaks.push(`${f} -> ${m[2]}`);
      }
      const cli = spawnSync('ldd', [join(sttDir, 'whisper-cli')], { encoding: 'utf8', env: { ...process.env, LD_LIBRARY_PATH: '' } }).stdout;
      check('PKG-08', leaks.length === 0 && /libwhisper\.so\.\d+ => .*voice-runtime\/stt\//.test(cli), `packaged speech binaries load only base-system libraries from outside stt/ ($ORIGIN)${leaks.length ? ` — leaks: ${leaks.join('; ')}` : ''}`);
    } else {
      skip('PKG-07..08', 'no voice runtime in this package (see LINUX_BUILD_DISCLOSURE.txt)');
    }
  } else {
    skip('PKG-06..08', 'no built Linux package on this host (npm run package:linux)');
  }

  // ── PLATFORM BRANCHES ───────────────────────────────────────────────────────────────────────────
  const gd = await import('../../server/src/runtime/godot-display-driver.js');
  check('PLAT-01', JSON.stringify(gd.godotWindowDriver('darwin', {})) === JSON.stringify({ ok: true, args: ['--display-driver', 'macos', '--rendering-driver', 'metal'] }), 'macOS keeps the proven macos + metal driver');
  const lx = gd.godotWindowDriver('linux', { DISPLAY: ':0' });
  check('PLAT-02', lx.ok && lx.args.join(' ') === '--display-driver x11 --rendering-driver vulkan', 'Linux with X: x11 + vulkan');
  const headless = gd.godotWindowDriver('linux', {});
  check('PLAT-03', !headless.ok && headless.code === 'GODOT_NO_DISPLAY', 'headless Linux refuses with GODOT_NO_DISPLAY instead of crashing Godot');
  const ni = await import('../../desktop/node-installer.mjs');
  check('PLAT-04', !ni.fitCheck({ url: 'https://download.blender.org/release/Blender5.2/blender-5.2.2-macos-arm64.dmg' }, { platform: 'linux', arch: 'x64', ramGB: 64 }).fits && ni.fitCheck({ url: 'https://download.blender.org/release/Blender5.2/blender-5.2.2-macos-arm64.dmg' }, { platform: 'darwin', arch: 'arm64', ramGB: 8 }).fits, 'a macOS .dmg does not "fit" a Linux device; still fits the Mac');
  const mt = await import('../../desktop/managed-tools.mjs');
  check('PLAT-05', mt.managedToolsRoot({ HOME: '/home/x' }, undefined, 'linux') === '/home/x/.local/share/solomon/tools' && mt.managedToolsRoot({ HOME: '/Users/x' }, undefined, 'darwin') === '/Users/x/Library/Application Support/Solomon/tools', 'managed tools: XDG data dir on Linux, unchanged on macOS');
  const pl = await import('../../scripts/solomon-package-linux.mjs');
  const notLinux = spawnSync(process.execPath, ['-e', `import('${join(ROOT, 'scripts', 'solomon-package-linux.mjs')}').then(m=>process.exit(m.main({argv:['--dry-run'],platform:'darwin'})))`], { encoding: 'utf8' });
  check('PLAT-06', notLinux.status === 1 && /LINUX_BUILD_REQUIRES_LINUX/.test(notLinux.stderr), 'the Linux packager refuses a non-Linux host (native addons are host-built)');
  const disclosure = pl.buildLinuxDisclosure({ targets: ['AppImage', 'deb'], included: ['voice-runtime'], omitted: [{ id: 'guardrails-runtime', reason: 'macOS-only build', howToGet: 'port it' }] });
  check('PLAT-07', /omittedOptionalRuntimes=guardrails-runtime/.test(disclosure) && /NOT BUNDLED — macOS-only build/.test(disclosure) && /install-server\.sh/.test(disclosure), 'the disclosure names every omitted runtime and the headless install command');
  const linPlan = pl.optionalLinuxRuntimePlan({ rootDir: ROOT, env: {}, exists: () => false, listDir: () => [], homedir: '/home/x', upstreamRoot: '/up', modelRoot: '/models' });
  check('PLAT-08', linPlan.find((r: { id: string }) => r.id === 'voice-runtime')?.inputsPresent === false && linPlan.filter((r: { buildable: boolean }) => !r.buildable).every((r: { missingReason: string }) => /macOS/.test(r.missingReason)), 'no sources ⇒ voice omitted; non-buildable runtimes say why (macOS-only)');

  // ── SYSTEMD ─────────────────────────────────────────────────────────────────────────────────────
  const sa = spawnSync('systemd-analyze', ['--version'], { encoding: 'utf8' });
  if (process.platform === 'linux' && sa.status === 0) {
    // verify needs the ExecStart binary to exist; point a copy of the unit at a stub path that does.
    const d = mkdtempSync(join(tmpdir(), 'solomon-unit-'));
    const stub = join(d, 'solomon-server');
    writeFileSync(stub, '#!/bin/sh\nexit 0\n'); chmodSync(stub, 0o755);
    writeFileSync(join(d, 'solomon.service'), unit.replaceAll('/opt/Solomon/resources/linux/solomon-server', stub));
    const v2 = spawnSync('systemd-analyze', ['verify', join(d, 'solomon.service')], { encoding: 'utf8' });
    const problems = `${v2.stdout}${v2.stderr}`.split('\n').filter((l) => l.trim() && !/ollama\.service|network-online|Unit .* not found|Failed to (prepare|load) .*ollama|Cannot add dependency job/i.test(l));
    check('SYSD-01', problems.length === 0, `systemd-analyze verify solomon.service: clean${problems.length ? ` — ${problems.join(' | ')}` : ''}`);
    rmSync(d, { recursive: true, force: true });
  } else {
    skip('SYSD-01', 'systemd-analyze not available on this host (runs in the Linux proof container)');
  }

  console.log(`\nLINUX HEADLESS SERVER: ${n}/${n} passed${skipped ? `, ${skipped} skipped` : ''} — launcher, bootstrap, supervision, packaging and platform branches.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });

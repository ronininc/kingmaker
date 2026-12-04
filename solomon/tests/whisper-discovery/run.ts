// WHISPER-DISCOVERY (M9) — speech-to-text discovery uses only the provisioned asset root (the pinned
// whisper.cpp build + model files `npm run provision` writes, found the way the voice build finds them)
// and Homebrew's whisper-cli. The old ~/Hermes/whisper.cpp (and ~/whisper.cpp) developer fallbacks are
// gone from every discovery site, and a machine with none of the supported sources is told the fix.
// Everything runs against fakes in temp dirs; nothing is installed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');

let passed = 0;
let failed = 0;
let skipped = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passed += 1; else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
}
function skip(name: string, why: string): void { skipped += 1; console.log(`SKIP ${name}: ${why}`); }

const scratch = mkdtempSync(join(tmpdir(), 'whisper-discovery-'));
const touch = (path: string, body = ''): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body, { mode: 0o755 }); return path; };
// A ggml magic header so the server resolver's model sniff accepts the fake model.
const GGML = Buffer.from([0x6c, 0x6d, 0x67, 0x67, 0, 0, 0, 0]);
const hostBrewCli = ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'].find((p) => existsSync(p)) ?? null;

// A developer home that still has the OLD layouts. None of it may be picked up.
const legacyHome = join(scratch, 'legacy-home');
touch(join(legacyHome, 'Hermes', 'whisper.cpp', 'build', 'bin', 'whisper-cli'));
touch(join(legacyHome, 'Hermes', 'whisper.cpp', 'models', 'ggml-base.en.bin'));
writeFileSync(join(legacyHome, 'Hermes', 'whisper.cpp', 'models', 'ggml-base.en.bin'), GGML);
touch(join(legacyHome, 'whisper.cpp', 'build', 'bin', 'whisper-cli'));

async function main(): Promise<void> {
try {
  // ── 1) no ~/Hermes (or ~/whisper.cpp) path remains in discovery code ──────
  {
    const discovery = [
      'scripts/solomon-desktop-run.mjs',
      'scripts/solomon-build-voice-runtime.mjs',
      'scripts/solomon-whisper-bridge.mjs',
      'server/src/runtime/native-control/whisper-bridge-runtime.ts',
      'server/src/runtime/voice/local-voice-sidecar.ts',
    ];
    for (const rel of discovery) {
      const src = read(rel);
      check(`WD-01 ${rel} names no Hermes path`, !/Hermes/.test(src));
      check(`WD-02 ${rel} searches no home-directory whisper.cpp`, !/join\((?:home|HOME)[^)]*whisper\.cpp/.test(src) && !/homedir\(\)[^;]*whisper/.test(src));
    }
    let hits = '';
    try {
      hits = execFileSync('git', ['-C', ROOT, 'grep', '-n', '-E', "Hermes/whisper\\.cpp|'Hermes', 'whisper\\.cpp'", '--', 'scripts', 'desktop', 'server/src', 'app/src'], { encoding: 'utf8' });
    } catch { hits = ''; } // git grep exits 1 when nothing matches
    // The relocation proof may assert that a relocated rpath does NOT contain the old path; that is a negative check, not discovery.
    const discoveryHits = hits.split('\n').filter(Boolean).filter((l) => !l.startsWith('scripts/solomon-relocation-proof.mjs:'));
    check('WD-03 no ~/Hermes/whisper.cpp path anywhere in scripts, desktop, server/src or app/src', discoveryHits.length === 0, discoveryHits.join(' | ') || 'none');
  }

  // ── 2) desktop:run dev fallback (scripts/solomon-desktop-run.mjs) ─────────
  {
    const run = await import('../../scripts/solomon-desktop-run.mjs');
    const cleanEnv = (extra: Record<string, string> = {}): Record<string, string | undefined> => {
      const env: Record<string, string | undefined> = { ...process.env, HOME: legacyHome, USERPROFILE: legacyHome };
      for (const k of ['SOLOMON_WAKE_PY', 'SOLOMON_WAKE_SCRIPT', 'SOLOMON_WAKE_MODEL_DIR', 'SOLOMON_WAKE_KEYWORDS', 'SOLOMON_WHISPERCPP_BIN', 'SOLOMON_STT_MODEL', 'SOLOMON_VAD_MODEL', 'SOLOMON_SPEAKER_PY', 'SOLOMON_SPEAKER_SCRIPT', 'SOLOMON_UPSTREAM_ROOT', 'SOLOMON_MODEL_ROOT', 'HOMEBREW_PREFIX']) delete env[k];
      return { ...env, ...extra };
    };
    const wakeKit = (root: string) => {
      touch(join(root, '.solomon-upstreams', 'venv-wake', 'bin', 'python'));
      mkdirSync(join(root, '.solomon-upstreams', 'models', 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01'), { recursive: true });
      touch(join(root, 'server', 'voice-sidecar', 'wake_spotter.py'));
      touch(join(root, '.solomon-models', 'whisper-cpp', 'ggml-base.bin'));
    };

    // provisioned
    const prov = join(scratch, 'prov-checkout');
    wakeKit(prov);
    const provCli = touch(join(prov, '.solomon-upstreams', 'whisper.cpp', 'build', 'bin', 'whisper-cli'));
    const a = run.checkVoiceRuntime(prov, cleanEnv(), { platform: 'darwin' });
    check('WD-04 desktop:run wires the provisioned pinned whisper.cpp build', a.wiredEnv.SOLOMON_WHISPERCPP_BIN === provCli && a.ok === true, String(a.wiredEnv.SOLOMON_WHISPERCPP_BIN));

    // provisioned root in a PARENT dir (a nested checkout/worktree) — the M20 discovery
    const parent = join(scratch, 'parent-root');
    const nested = join(parent, 'nested', 'TSS');
    const parentCli = touch(join(parent, '.solomon-upstreams', 'whisper.cpp', 'build', 'bin', 'whisper-cli'));
    mkdirSync(nested, { recursive: true });
    const roots = run.devVoiceAssetRoots(nested, cleanEnv());
    check('WD-05 desktop:run finds a provisioned root in a parent dir, like provision + the voice build', roots.upstream === join(parent, '.solomon-upstreams'), roots.upstream);
    check('WD-05b …and takes whisper-cli from it', run.devVoiceCandidates(nested, cleanEnv(), 'linux').whisperBin.includes(parentCli));
    check('WD-05c an explicit SOLOMON_UPSTREAM_ROOT still wins (relative to the checkout)', run.devVoiceAssetRoots(nested, cleanEnv({ SOLOMON_UPSTREAM_ROOT: 'my-up' })).upstream === join(nested, 'my-up'));

    // Homebrew (fake prefix) with no provisioned build
    const brewOnly = join(scratch, 'brew-checkout');
    wakeKit(brewOnly);
    const brewPrefix = join(scratch, 'fake-homebrew');
    const brewCli = touch(join(brewPrefix, 'bin', 'whisper-cli'));
    const b = run.checkVoiceRuntime(brewOnly, cleanEnv({ HOMEBREW_PREFIX: brewPrefix }), { platform: 'darwin' });
    check('WD-06 desktop:run wires a Homebrew whisper-cli (HOMEBREW_PREFIX) when nothing is provisioned', b.wiredEnv.SOLOMON_WHISPERCPP_BIN === brewCli, String(b.wiredEnv.SOLOMON_WHISPERCPP_BIN));
    const bothCandidates = run.devVoiceCandidates(prov, cleanEnv({ HOMEBREW_PREFIX: brewPrefix }), 'darwin').whisperBin as Array<string | null>;
    check('WD-07 the provisioned build is preferred over Homebrew', bothCandidates.indexOf(provCli) >= 0 && bothCandidates.indexOf(provCli) < bothCandidates.indexOf(brewCli));
    for (const [asset, list] of Object.entries(run.devVoiceCandidates(prov, cleanEnv(), 'darwin')) as Array<[string, Array<string | null | undefined>]>) {
      check(`WD-08 ${asset}: no candidate under the home directory`, !list.some((c) => typeof c === 'string' && c.startsWith(legacyHome)));
    }

    // only the legacy ~/Hermes layout
    const none = join(scratch, 'none-checkout');
    wakeKit(none);
    const c = run.checkVoiceRuntime(none, cleanEnv(), { platform: 'linux' });
    check('WD-09 a ~/Hermes-only machine gets no whisper-cli wired', c.wiredEnv.SOLOMON_WHISPERCPP_BIN === undefined && c.missing.includes('whisper-cli'), String(c.wiredEnv.SOLOMON_WHISPERCPP_BIN));
    check('WD-10 the message names the provision command and the Homebrew fix', /npm run provision/.test(c.detail) && /brew install whisper-cpp/.test(c.detail) && /SOLOMON_WHISPERCPP_BIN/.test(c.detail), c.detail);
    check('WD-10b the launch remediation names both fixes too', /npm run provision/.test(c.remediation) && /brew install whisper-cpp/.test(c.remediation));
  }

  // ── 3) the server's local-ASR resolver (whisper-bridge-runtime.ts) ────────
  {
    const saved = { ...process.env };
    const fakeUp = join(scratch, 'srv-up');
    const fakeModels = join(scratch, 'srv-models');
    const emptyDir = join(scratch, 'srv-empty');
    mkdirSync(emptyDir, { recursive: true });
    const srvCli = touch(join(fakeUp, 'whisper.cpp', 'build', 'bin', 'whisper-cli'));
    const srvModel = touch(join(fakeModels, 'whisper-cpp', 'ggml-base.bin'));
    writeFileSync(srvModel, GGML);
    const pathBin = join(scratch, 'path-bin');
    const pathCli = touch(join(pathBin, 'whisper-cli'), '#!/bin/sh\nexit 0\n');
    try {
      const { resolveWhisperCliPath, resolveWhisperModelPath } = await import('../../server/src/runtime/native-control/whisper-bridge-runtime.js');
      for (const k of ['SOLOMON_WHISPER_CLI', 'SOLOMON_LOCAL_ASR_MODEL', 'SOLOMON_WHISPER_MODEL']) delete process.env[k];
      process.env.HOME = legacyHome;
      process.env.SOLOMON_UPSTREAM_ROOT = fakeUp;
      process.env.SOLOMON_MODEL_ROOT = fakeModels;
      process.env.PATH = `${pathBin}:/usr/bin:/bin`;
      check('WD-11 server resolver: the provisioned whisper-cli wins (even over one on PATH)', resolveWhisperCliPath() === srvCli, String(resolveWhisperCliPath()));
      check('WD-12 server resolver: the provisioned ggml model is found', resolveWhisperModelPath() === srvModel, String(resolveWhisperModelPath()));
      process.env.SOLOMON_UPSTREAM_ROOT = emptyDir;
      process.env.SOLOMON_MODEL_ROOT = emptyDir;
      check('WD-13 server resolver: a Homebrew whisper-cli on PATH is found when nothing is provisioned', resolveWhisperCliPath() === pathCli, String(resolveWhisperCliPath()));
      process.env.PATH = '/usr/bin:/bin';
      if (hostBrewCli) skip('WD-14 server resolver ignores ~/Hermes and ~/whisper.cpp', `this host has a real ${hostBrewCli}`);
      else {
        const cli = resolveWhisperCliPath();
        check('WD-14 server resolver: ~/Hermes/whisper.cpp and ~/whisper.cpp are NOT found', cli === null, String(cli));
      }
      if (existsSync('/opt/homebrew/share/whisper-cpp/ggml-base.en.bin')) skip('WD-15 server resolver ignores the ~/Hermes model', 'this host has a real Homebrew model');
      else check('WD-15 server resolver: the ~/Hermes model is NOT found', resolveWhisperModelPath() === null, String(resolveWhisperModelPath()));
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  }

  // ── 4) the voice sidecar inventory (local-voice-sidecar.ts) ───────────────
  {
    const saved = { ...process.env };
    const fakeUp = join(scratch, 'side-up');
    const fakeModels = join(scratch, 'side-models');
    const sideCli = touch(join(fakeUp, 'whisper.cpp', 'build', 'bin', 'whisper-cli'));
    touch(join(fakeModels, 'whisper-cpp', 'ggml-base.bin'));
    try {
      delete process.env.SOLOMON_WHISPERCPP_BIN;
      delete process.env.SOLOMON_WHISPERCPP_MODEL;
      process.env.HOME = legacyHome;
      process.env.SOLOMON_UPSTREAM_ROOT = fakeUp;
      process.env.SOLOMON_MODEL_ROOT = fakeModels;
      // Roots are resolved at module load, so import AFTER the env is set.
      const { voiceComponentInventory } = await import('../../server/src/runtime/voice/local-voice-sidecar.js');
      const lane = voiceComponentInventory().find((c: { lane: string }) => c.lane === 'whisper.cpp');
      if (existsSync(join(ROOT, 'desktop', 'build', 'voice-runtime', 'stt', 'whisper-cli'))) {
        skip('WD-16 sidecar inventory uses the provisioned whisper.cpp', 'a staged desktop/build/voice-runtime exists here and is preferred');
      } else {
        check('WD-16 sidecar inventory reports the provisioned whisper.cpp build, not ~/Hermes', lane?.path === sideCli && lane?.present === true, String(lane?.path));
      }
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
}

main().then(() => {
  console.log(`whisper discovery: ${passed} passed, ${failed} failed, ${skipped} skipped`);
  process.exit(failed ? 1 : 0);
}, (error) => {
  console.error('FAIL whisper discovery crashed:', error);
  process.exit(1);
});

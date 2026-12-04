#!/usr/bin/env tsx
/**
 * FRESH-INSTALL ACTIVATION (2026-09-30, operator report: "Not a seamless startup — I had nothing but problems trying to
 * get this activated", fresh 8 GB M3, macOS 26) — hermetic proofs for the documented path
 * SETUP.md → ./install.sh → npm run setup → launch.
 *
 * install.sh runs END TO END as "Darwin arm64" with fake uname / sysctl / xcode-select / brew / curl / node / npm on
 * PATH. HOME is a temp dir, so the real ~/.zprofile is never touched. Nothing touches the network.
 *
 *   FIA-A  bare Mac, Node missing, no Homebrew:
 *            01 interactive yes → the password prompt is announced BEFORE Homebrew's official installer runs; brew is
 *               found afterwards, shellenv evaluated, node@24 installed through it → ✓ Node, READY
 *            02 non-interactive → honest stop: exit 1, the exact Homebrew command, nothing downloaded or run
 *            03 interactive "n" → honest stop, nothing downloaded
 *   FIA-B  Xcode CLT dialog: 01 install.sh polls `xcode-select -p` and CONTINUES (no exit + re-run); 02 a timeout stops
 *          with a clear message
 *   FIA-C  ~/.zprofile: 01 one marked block (brew shellenv + node@24 keg), idempotent across re-runs, other lines kept;
 *          02 SOLOMON_NO_PROFILE_EDIT=1 never edits; 03 non-interactive never edits unless SOLOMON_PROFILE_EDIT=1;
 *          04 nothing to add (brew + node already on the login PATH) → no block
 *   FIA-D  ./solomon launcher: 01 puts the keg-only node@24 on PATH itself and runs `npm run desktop:run` (args passed
 *          through); 02 no usable Node → clear "run ./install.sh" stop; 03 committed executable, bash -n clean
 *   FIA-E  voice on by default on Apple silicon: 01 interactive default → base setup (no launch prompt of its own), then
 *          SOLOMON_PROVISION_BUNDLES=voice + SOLOMON_PROVISION_SKIP_SETUP=1 npm run provision; 02 --no-voice /
 *          SOLOMON_SKIP_VOICE=1 skip → loud "VOICE NOT INSTALLED — run: ./install.sh --voice", exit 0; 03 non-interactive
 *          needs SOLOMON_VOICE=1; 04 provision failure is never fatal, loud line names why; 05 --voice runs ONLY the
 *          voice bundle (exit 4 when it fails); 06 an Intel Mac is not offered the arm64-only voice runtime
 *   FIA-F  launch prompt: 01 interactive READY + yes → ./solomon runs npm run desktop:run; 02 never asked non-interactive
 *          or with SOLOMON_NO_LAUNCH=1
 *   FIA-G  npm run setup: 01 launchPromptWanted only for a TTY person (not CI, not under install.sh); 02 offerLaunch asks,
 *          launches ./solomon on yes / Enter, not on "n"; 03 setup calls it at READY; its voice line names --voice
 *   FIA-H  provision SOLOMON_PROVISION_SKIP_SETUP=1 (dry run): bundles only, no base setup run or sized
 *
 * Run:  cd server && node --experimental-sqlite node_modules/tsx/dist/cli.mjs ../tests/fresh-install-activation/run.ts
 */
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');
let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) { pass += 1; console.log(`  PASS ${name}`); } else { fail += 1; console.log(`  FAIL ${name}${detail ? `\n${detail}` : ''}`); }
}
const scratch = mkdtempSync(join(tmpdir(), 'fresh-install-activation-'));
const NODE = JSON.stringify(process.execPath);
// install.sh runs `node -e "import … from './scripts/lib/….mjs'"` from its own dir, so the temp repo needs those
// modules (and whatever they import relatively) next to it — derived from install.sh, not a hand-kept list.
const INSTALL_SH_MODULES = (() => {
  const seen = new Set<string>();
  const queue = [...read('install.sh').matchAll(/from ['"]\.\/(scripts\/lib\/[\w.-]+\.mjs)['"]/g)].map((m) => m[1]);
  for (let rel = queue.shift(); rel !== undefined; rel = queue.shift()) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    for (const m of read(rel).matchAll(/(?:from |import\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)) queue.push(posix.join(posix.dirname(rel), m[1]));
  }
  return [...seen];
})();

type Scenario = {
  args?: string[];
  env?: Record<string, string>;
  /** Answers typed at the prompts (joined with \n). undefined → non-interactive. */
  answers?: string[];
  /** Mac flavour. */
  arm64?: boolean;
  /** Node on PATH: 'ok' (real), 'old' (too old), 'none'. */
  node?: 'ok' | 'old' | 'none';
  /** Homebrew: 'path' = on PATH (shims), 'outside' = SOLOMON_BREW outside PATH, 'none' = absent (installable via curl). */
  brew?: 'path' | 'outside' | 'none';
  /** xcode-select -p succeeds after this many failed calls (0 = installed); -1 = never. */
  cltFailures?: number;
  setupExit?: number;
  provisionExit?: number;
  /** Seed ~/.zprofile. */
  zprofile?: string;
  /** Reuse a HOME (idempotency). */
  home?: string;
  /** Copy the ./solomon launcher into the temp repo. */
  launcher?: boolean;
};
type Result = { code: number; out: string; calls: string; home: string; zprofile: string | null };

let seq = 0;
let unsafeFixtureCalls = 0;
function runInstall(sc: Scenario): Promise<Result> {
  seq += 1;
  const dir = join(scratch, `run-${seq}`);
  const shims = join(dir, 'shims');
  const late = join(dir, 'late-bin'); // on PATH, empty until the fake Homebrew installer drops brew into it
  const repo = join(dir, 'Solo mon');
  const outside = join(dir, 'brew home', 'bin');
  const n24 = join(dir, 'node@24 prefix');
  const state = join(dir, 'state');
  const home = sc.home ?? join(dir, 'home');
  for (const d of [shims, late, repo, outside, join(n24, 'bin'), state, home]) mkdirSync(d, { recursive: true });
  cpSync(join(REPO, 'install.sh'), join(repo, 'install.sh'));
  for (const rel of INSTALL_SH_MODULES) { mkdirSync(join(repo, dirname(rel)), { recursive: true }); cpSync(join(REPO, rel), join(repo, rel)); }
  if (sc.launcher && existsSync(join(REPO, 'solomon'))) { cpSync(join(REPO, 'solomon'), join(repo, 'solomon')); chmodSync(join(repo, 'solomon'), 0o755); }
  if (sc.zprofile !== undefined) writeFileSync(join(home, '.zprofile'), sc.zprofile);
  const calls = join(dir, 'calls.log');
  const rec = `echo "$(basename "$0") $*" >> '${calls}'`;
  const put = (d: string, f: string, body: string[]) => { writeFileSync(join(d, f), ['#!/bin/sh', rec, ...body, ''].join('\n')); chmodSync(join(d, f), 0o755); };
  const arm = sc.arm64 !== false;
  put(shims, 'uname', [`case "$1" in -s) echo Darwin ;; -m) echo ${arm ? 'arm64' : 'x86_64'} ;; *) echo Darwin ;; esac`]);
  put(shims, 'sysctl', [`case "$*" in *hw.optional.arm64*) echo ${arm ? 1 : 0} ;; *) echo 0 ;; esac`]);
  const clt = sc.cltFailures ?? 0;
  put(shims, 'xcode-select', [
    'if [ "$1" = "-p" ]; then',
    `  n=$(cat '${state}/clt' 2>/dev/null || echo 0); n=$((n + 1)); echo $n > '${state}/clt'`,
    clt < 0 ? '  exit 2' : `  if [ "$n" -gt ${clt} ]; then echo /Library/Developer/CommandLineTools; exit 0; fi; exit 2`,
    'fi',
    'exit 0',
  ]);
  put(shims, 'ollama', ['exit 0']);
  // The real node, reporting arm64 (the Rosetta check asks `node -p process.arch`).
  const nodeBody = ['if [ "$1" = "-p" ] && [ "$2" = "process.arch" ]; then echo arm64; exit 0; fi', `exec ${NODE} "$@"`];
  const node = sc.node ?? 'ok';
  if (node === 'ok') put(shims, 'node', nodeBody);
  if (node === 'old') put(shims, 'node', ['case "$1" in -v) echo v20.0.0 ;; esac', 'exit 1']);
  put(join(n24, 'bin'), 'node', nodeBody);
  const npmBody = [
    `echo "npm $* | BUNDLES=\${SOLOMON_PROVISION_BUNDLES:-} SKIP_SETUP=\${SOLOMON_PROVISION_SKIP_SETUP:-} NO_LAUNCH_PROMPT=\${SOLOMON_SETUP_NO_LAUNCH_PROMPT:-} NODE=$(command -v node)" >> '${calls}'`,
    `case "$2" in setup) exit ${sc.setupExit ?? 0} ;; provision) exit ${sc.provisionExit ?? 0} ;; esac`,
    'exit 0',
  ];
  put(shims, 'npm', npmBody);
  // install.sh probes absolute Homebrew paths before PATH. Pin the fixture brew below,
  // and keep every local engine/service command behind a recording shim as well.
  put(shims, 'ollama', ['exit 0']);
  put(shims, 'launchctl', ['exit 91']);
  put(shims, 'lsof', ['exit 92']);
  put(join(n24, 'bin'), 'npm', npmBody);
  const brewBody = [
    'case "$1" in',
    '  shellenv) echo "export HOMEBREW_PREFIX=/opt/homebrew" ;;',
    '  list) exit 1 ;;',
    '  deps|outdated) : ;;',
    `  --prefix) echo '${n24}' ;;`,
    '  install) exit 0 ;;',
    'esac',
    'exit 0',
  ];
  const brewMode = sc.brew ?? 'path';
  if (brewMode === 'path') put(shims, 'brew', brewBody);
  if (brewMode === 'outside') put(outside, 'brew', brewBody);
  // curl: the Homebrew installer download writes a fake installer that drops brew into late-bin (on PATH).
  writeFileSync(join(state, 'brew-body'), ['#!/bin/sh', rec, ...brewBody, ''].join('\n'));
  put(shims, 'curl', [
    'out=""; prev=""; for a; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done',
    'case "$*" in',
    `  *Homebrew/install*) printf '%s\\n' '#!/bin/sh' 'echo "(fake Homebrew installer ran)"' "cp '${state}/brew-body' '${late}/brew'; chmod 755 '${late}/brew'" > "$out" ;;`,
    '  *) exit 7 ;;',
    'esac',
  ]);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${shims}:${late}:/usr/bin:/bin`, HOME: home, NO_COLOR: '1', SOLOMON_MIN_FREE_GB: '0', SOLOMON_CLT_POLL: '1',
    SOLOMON_INTERACTIVE: sc.answers ? '1' : '0',
    ...(brewMode === 'outside' ? { SOLOMON_BREW: join(outside, 'brew') }
      : brewMode === 'path' ? { SOLOMON_BREW: join(shims, 'brew') } : {}),
    ...sc.env,
  };
  // The Ollama models dir install.sh mkdirs resolves from these (else from the temp HOME): keep the host's out.
  for (const k of ['OLLAMA_HOST', 'SOLOMON_OLLAMA_ENDPOINT', 'SOLOMON_SKIP_VOICE', 'SOLOMON_VOICE', 'SOLOMON_NO_LAUNCH', 'SOLOMON_NO_PROFILE_EDIT', 'SOLOMON_PROFILE_EDIT', 'SOLOMON_BREW_ALLOW_UPGRADE', 'CI',
    'SOLOMON_OLLAMA_MODELS_DIR', 'OLLAMA_MODELS', 'SOLOMON_USER_DATA_DIR', 'SOLOMON_DESKTOP_RUNTIME_HOME', 'XDG_CONFIG_HOME']) if (!sc.env || !(k in sc.env)) delete env[k];
  if (brewMode === 'none' && !(sc.env && 'SOLOMON_BREW' in sc.env)) delete env.SOLOMON_BREW;
  if (env.SOLOMON_BREW && env.SOLOMON_BREW !== 'none' && !env.SOLOMON_BREW.startsWith(dir + '/')) {
    throw new Error('Refusing non-fixture Homebrew');
  }
  if (brewMode === 'none' && ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].some(p => existsSync(p))) {
    throw new Error('Absent-Homebrew scenario requires an actually absent host; do not probe real Homebrew');
  }
  return new Promise((done) => {
    const child = execFile('bash', [join(repo, 'install.sh'), ...(sc.args ?? [])], { cwd: dir, env, timeout: 60_000 }, (error, stdout, stderr) => {
      const zp = join(home, '.zprofile');
      const recorded = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
      if (/^(?:launchctl |lsof |brew services (?:start|restart))/m.test(recorded)) unsafeFixtureCalls++;
      done({
        code: error ? Number((error as { code?: unknown }).code ?? 1) : 0,
        out: `${stdout}${stderr}`,
        calls: recorded,
        home,
        zprofile: existsSync(zp) ? readFileSync(zp, 'utf8') : null,
      });
    });
    child.stdin?.end(sc.answers ? `${sc.answers.join('\n')}\n` : '');
  });
}
const BLOCK_BEGIN = '# >>> Solomon (added by TSS/install.sh — delete this block to undo) >>>';
const count = (s: string, sub: string) => s.split(sub).length - 1;
const npmCalls = (r: Result) => r.calls.split('\n').filter((l) => l.startsWith('npm ') && l.includes(' | '));
const LOUD = 'VOICE NOT INSTALLED — run: ./install.sh --voice';

async function main(): Promise<void> {
  const hostHasBrew = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].some((p) => existsSync(p));
  if (process.platform === 'win32') {
    console.log('  SKIP FIA-A..F install.sh: needs bash');
  } else {
    // ── A: bare Mac — Homebrew offered ───────────────────────────────────────────────────────────────
    if (hostHasBrew) {
      console.log('  SKIP FIA-A: this host has Homebrew at /opt/homebrew or /usr/local, so install.sh finds it by absolute path');
    } else {
      const yes = await runInstall({ node: 'none', brew: 'none', args: ['--no-voice'], answers: ['y', 'y', 'n'] });
      const pw = yes.out.indexOf('ask for your Mac login PASSWORD');
      const ran = yes.out.indexOf('(fake Homebrew installer ran)');
      check('FIA-A-01 bare Mac, interactive yes: password prompt announced BEFORE Homebrew\'s official installer; brew found + node@24 installed through it → READY',
        yes.code === 0 && pw > 0 && ran > pw && /Install Homebrew now\? \[Y\/n\]/.test(yes.out) && /✓ Homebrew installed/.test(yes.out)
          && /curl -fsSL https:\/\/raw\.githubusercontent\.com\/Homebrew\/install\/HEAD\/install\.sh/.test(yes.calls)
          && /^brew install node@24$/m.test(yes.calls) && /✓ Node v\d+/.test(yes.out) && /READY\. Launch Solomon with/.test(yes.out)
          && !/sudo /.test(yes.calls),
        `${yes.out}\n--- calls ---\n${yes.calls}`);
      const nonInt = await runInstall({ node: 'none', brew: 'none' });
      check('FIA-A-02 bare Mac, non-interactive: honest stop (exit 1) with the exact Homebrew command; nothing downloaded or run',
        nonInt.code === 1 && /\/bin\/bash -c "\$\(curl -fsSL https:\/\/raw\.githubusercontent\.com\/Homebrew\/install\/HEAD\/install\.sh\)"/.test(nonInt.out)
          && !/Install Homebrew now\?/.test(nonInt.out) && !/curl/.test(nonInt.calls) && !/fake Homebrew installer ran/.test(nonInt.out) && npmCalls(nonInt).length === 0,
        `${nonInt.out}\n--- calls ---\n${nonInt.calls}`);
      const no = await runInstall({ node: 'none', brew: 'none', answers: ['n'] });
      check('FIA-A-03 bare Mac, interactive "n": honest stop naming brew.sh / nodejs.org, nothing downloaded',
        no.code === 1 && /Install Homebrew now\?/.test(no.out) && /https:\/\/brew\.sh/.test(no.out) && /nodejs\.org/.test(no.out) && !/curl/.test(no.calls),
        `${no.out}\n--- calls ---\n${no.calls}`);
    }

    // ── B: Xcode CLT ─────────────────────────────────────────────────────────────────────────────────
    const clt = await runInstall({ cltFailures: 2, args: ['--no-voice'] });
    check('FIA-B-01 CLT dialog: install.sh opens it, polls `xcode-select -p` and CONTINUES to READY (no exit + re-run)',
      clt.code === 0 && /^xcode-select --install$/m.test(clt.calls) && count(clt.calls, 'xcode-select -p') >= 3
        && /WAITS for them/.test(clt.out) && /✓ Xcode command-line tools installed — continuing/.test(clt.out) && /READY\. Launch Solomon with/.test(clt.out),
      `${clt.out}\n--- calls ---\n${clt.calls}`);
    const cltTimeout = await runInstall({ cltFailures: -1, env: { SOLOMON_CLT_WAIT: '2' } });
    check('FIA-B-02 CLT never arrives: bounded wait, then a clear timeout naming xcode-select --install; nothing else runs',
      cltTimeout.code === 1 && /Timed out: the Xcode command-line tools were still not installed/.test(cltTimeout.out) && /xcode-select --install/.test(cltTimeout.out) && npmCalls(cltTimeout).length === 0,
      cltTimeout.out);

    // ── C: ~/.zprofile ──────────────────────────────────────────────────────────────────────────────
    const seed = 'export EDITOR=vim\n';
    const p1 = await runInstall({ node: 'old', brew: 'outside', args: ['--no-voice'], answers: ['y', 'n'], zprofile: seed });
    const p2 = await runInstall({ node: 'old', brew: 'outside', args: ['--no-voice'], answers: ['y', 'n'], home: p1.home });
    const zp = p2.zprofile ?? '';
    check('FIA-C-01 one marked ~/.zprofile block (brew shellenv + node@24 keg bin); a re-run replaces it, never duplicates; other lines kept',
      p1.code === 0 && p2.code === 0 && count(zp, BLOCK_BEGIN) === 1 && count(zp, '# <<< Solomon <<<') === 1 && zp.startsWith(seed)
        && /brew home\/bin\/brew shellenv/.test(zp.replace(/\\ /g, ' ')) && /node@24 prefix\/bin/.test(zp.replace(/\\ /g, ' ')) && /✓ Added the Solomon PATH block/.test(p1.out),
      `${p1.out}\n--- zprofile ---\n${zp}`);
    // The block is valid shell that really puts the keg first.
    const sourced = spawnSync('bash', ['-c', `. '${join(p2.home, '.zprofile')}'; command -v node`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: p2.home } });
    check('FIA-C-01b the block is valid shell: sourcing it puts the node@24 keg first on PATH', /node@24 prefix\/bin\/node$/.test(sourced.stdout.trim()), `${sourced.stdout}${sourced.stderr}`);
    const optOut = await runInstall({ node: 'old', brew: 'outside', args: ['--no-voice'], answers: ['n'], env: { SOLOMON_NO_PROFILE_EDIT: '1' } });
    check('FIA-C-02 SOLOMON_NO_PROFILE_EDIT=1: ~/.zprofile untouched; says ./solomon sets PATH itself and prints the lines',
      optOut.code === 0 && optOut.zprofile === null && /SOLOMON_NO_PROFILE_EDIT=1/.test(optOut.out) && /\.\/solomon/.test(optOut.out) && !/Add it so node\/npm work/.test(optOut.out),
      optOut.out);
    const quiet = await runInstall({ node: 'old', brew: 'outside', args: ['--no-voice'] });
    const allowed = await runInstall({ node: 'old', brew: 'outside', args: ['--no-voice'], env: { SOLOMON_PROFILE_EDIT: '1' } });
    check('FIA-C-03 non-interactive never edits ~/.zprofile unless SOLOMON_PROFILE_EDIT=1',
      quiet.code === 0 && quiet.zprofile === null && /Non-interactive run: .*\.zprofile left alone/.test(quiet.out)
        && allowed.code === 0 && count(allowed.zprofile ?? '', BLOCK_BEGIN) === 1,
      `${quiet.out}\n---\n${allowed.out}`);
    const nothing = await runInstall({ args: ['--no-voice'], answers: ['n'] });
    check('FIA-C-04 brew + node already on the login PATH → no profile question, no block',
      nothing.code === 0 && nothing.zprofile === null && !/A NEW terminal would not find/.test(nothing.out), nothing.out);

    // ── E: voice ────────────────────────────────────────────────────────────────────────────────────
    const v1 = await runInstall({ answers: ['', 'n'] });
    const v1npm = npmCalls(v1);
    check('FIA-E-01 Apple silicon, interactive default (Enter): base setup (told not to ask about launching), then ONE voice prompt with size/time, then the voice bundle only (skip-setup)',
      v1.code === 0 && v1npm.length === 2 && /^npm run setup \| BUNDLES= SKIP_SETUP= NO_LAUNCH_PROMPT=1/.test(v1npm[0])
        && /^npm run provision \| BUNDLES=voice SKIP_SETUP=1/.test(v1npm[1]) && count(v1.out, 'Install voice now? [Y/n]') === 1
        && /about 15 GB .*20–45 minutes/.test(v1.out) && /✓ Voice installed and staged/.test(v1.out) && !v1.out.includes(LOUD),
      `${v1.out}\n--- calls ---\n${v1.calls}`);
    const noVoice = await runInstall({ args: ['--no-voice'] });
    const skipEnv = await runInstall({ env: { SOLOMON_SKIP_VOICE: '1' } });
    check('FIA-E-02 --no-voice / SOLOMON_SKIP_VOICE=1: no voice provision; ends with the loud VOICE NOT INSTALLED line; exit 0',
      noVoice.code === 0 && skipEnv.code === 0 && !/provision/.test(noVoice.calls) && !/provision/.test(skipEnv.calls)
        && noVoice.out.includes(LOUD) && skipEnv.out.includes(LOUD) && /skipped by request/.test(noVoice.out)
        && noVoice.out.lastIndexOf(LOUD) > noVoice.out.indexOf('READY. Launch Solomon with'),
      `${noVoice.out}\n---\n${skipEnv.out}`);
    const vQuiet = await runInstall({});
    const vForced = await runInstall({ env: { SOLOMON_VOICE: '1' } });
    check('FIA-E-03 non-interactive: voice only with SOLOMON_VOICE=1 (else skipped, loud line says how)',
      vQuiet.code === 0 && !/provision/.test(vQuiet.calls) && vQuiet.out.includes(LOUD) && /SOLOMON_VOICE=1 installs it/.test(vQuiet.out)
        && vForced.code === 0 && /npm run provision \| BUNDLES=voice SKIP_SETUP=1/.test(vForced.calls) && !vForced.out.includes(LOUD),
      `${vQuiet.out}\n---\n${vForced.out}`);
    const vFail = await runInstall({ env: { SOLOMON_VOICE: '1' }, provisionExit: 4 });
    check('FIA-E-04 voice provision fails → install still exits 0 (READY for typed use); loud line with the reason',
      vFail.code === 0 && /READY\. Launch Solomon with/.test(vFail.out) && vFail.out.includes(LOUD) && /the voice provisioner exited 4/.test(vFail.out), vFail.out);
    const vOnly = await runInstall({ args: ['--voice'] });
    const vOnlyFail = await runInstall({ args: ['--voice'], provisionExit: 4 });
    check('FIA-E-05 --voice: ONLY the voice bundle (no setup), no prompt; exit 4 + loud line when it fails',
      vOnly.code === 0 && npmCalls(vOnly).length === 1 && /npm run provision \| BUNDLES=voice SKIP_SETUP=1/.test(vOnly.calls) && !/Install voice now\?/.test(vOnly.out) && /Voice READY/.test(vOnly.out)
        && vOnlyFail.code === 4 && vOnlyFail.out.includes(LOUD),
      `${vOnly.out}\n---\n${vOnlyFail.out}`);
    const vNo = await runInstall({ answers: ['n', 'n'] });
    const intel = await runInstall({ arm64: false, answers: ['n'] });
    check('FIA-E-06 answering "n" skips (loud line); an Intel Mac is never offered the arm64-only voice runtime (no prompt, no loud line)',
      vNo.code === 0 && !/provision/.test(vNo.calls) && vNo.out.includes(LOUD) && /you answered no/.test(vNo.out)
        && intel.code === 0 && !/Install voice now/.test(intel.out) && !intel.out.includes(LOUD) && !/provision/.test(intel.calls),
      `${vNo.out}\n---\n${intel.out}`);

    // ── F: launch prompt ────────────────────────────────────────────────────────────────────────────
    const launch = await runInstall({ args: ['--no-voice'], answers: ['y'], launcher: true });
    check('FIA-F-01 interactive READY: "Launch Solomon now? [Y/n]" → yes runs ./solomon → npm run desktop:run',
      launch.code === 0 && /Launch Solomon now\? \[Y\/n\]/.test(launch.out) && /^npm run desktop:run \|/m.test(launch.calls), `${launch.out}\n--- calls ---\n${launch.calls}`);
    const noAsk = await runInstall({ args: ['--no-voice'], launcher: true });
    const noAsk2 = await runInstall({ args: ['--no-voice'], answers: [], launcher: true, env: { SOLOMON_NO_LAUNCH: '1' } });
    check('FIA-F-02 never asked non-interactive or with SOLOMON_NO_LAUNCH=1 (nothing launched)',
      !/Launch Solomon now\?/.test(noAsk.out) && !/desktop:run \|/.test(noAsk.calls) && !/Launch Solomon now\?/.test(noAsk2.out) && !/desktop:run \|/.test(noAsk2.calls),
      `${noAsk.out}\n---\n${noAsk2.out}`);

    // ── D: the launcher ─────────────────────────────────────────────────────────────────────────────
    if (!existsSync(join(REPO, 'solomon'))) {
      check('FIA-D-01 ./solomon exists in the repo root', false, 'missing: ./solomon');
    } else {
      const dir = join(scratch, 'launcher');
      const repo = join(dir, 'Solo mon');
      const oldBin = join(dir, 'old');
      const n24 = join(dir, 'node@24 prefix', 'bin');
      const brewDir = join(dir, 'brew home');
      for (const d of [repo, oldBin, n24, brewDir]) mkdirSync(d, { recursive: true });
      cpSync(join(REPO, 'solomon'), join(repo, 'solomon')); chmodSync(join(repo, 'solomon'), 0o755);
      const log = join(dir, 'npm.log');
      writeFileSync(join(oldBin, 'node'), '#!/bin/sh\ncase "$1" in -v) echo v20.0.0 ;; esac\nexit 1\n');
      writeFileSync(join(n24, 'node'), `#!/bin/sh\nexec ${NODE} "$@"\n`);
      writeFileSync(join(n24, 'npm'), `#!/bin/sh\necho "npm $* | node=$(command -v node) cwd=$(pwd)" >> '${log}'\n`);
      writeFileSync(join(brewDir, 'brew'), `#!/bin/sh\ncase "$1" in shellenv) echo 'export HOMEBREW_PREFIX=/opt/homebrew' ;; --prefix) echo '${join(dir, 'node@24 prefix')}' ;; esac\n`);
      for (const f of [join(oldBin, 'node'), join(n24, 'node'), join(n24, 'npm'), join(brewDir, 'brew')]) chmodSync(f, 0o755);
      const env = { PATH: `${oldBin}:/usr/bin:/bin`, HOME: dir, SOLOMON_BREW: join(brewDir, 'brew') };
      const r1 = spawnSync(join(repo, 'solomon'), [], { cwd: dir, env, encoding: 'utf8' });
      const r2 = spawnSync(join(repo, 'solomon'), ['--require-voice'], { cwd: dir, env, encoding: 'utf8' });
      const lines = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
      check('FIA-D-01 ./solomon from any cwd: puts the keg-only node@24 first (old node on PATH), runs npm run desktop:run in the repo; args pass through',
        r1.status === 0 && r2.status === 0 && lines.length === 2 && /^npm run desktop:run \| node=.*node@24 prefix\/bin\/node cwd=.*Solo mon$/.test(lines[0])
          && /^npm run desktop:run -- --require-voice \|/.test(lines[1]),
        `${r1.stdout}${r1.stderr}\n${lines.join('\n')}`);
      const r3 = spawnSync(join(repo, 'solomon'), [], { cwd: dir, env: { PATH: `${oldBin}:/usr/bin:/bin`, HOME: dir, SOLOMON_BREW: 'none' }, encoding: 'utf8' });
      check('FIA-D-02 no usable Node (and no Homebrew keg) → exit 1 "Run ./install.sh first", nothing launched',
        r3.status === 1 && /Run \.\/install\.sh first/.test(r3.stderr) && (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0) === 2, `${r3.stdout}${r3.stderr}`);
    }
  }
  const mode = existsSync(join(REPO, 'solomon')) ? statSync(join(REPO, 'solomon')).mode : 0;
  const lsMode = spawnSync('git', ['ls-files', '-s', 'solomon'], { cwd: REPO, encoding: 'utf8' }).stdout;
  const syntax = spawnSync('bash', ['-n', join(REPO, 'solomon')], { encoding: 'utf8' });
  check('FIA-D-03 ./solomon is executable (100755 when committed), bash -n clean, and runs npm run desktop:run',
    (mode & 0o111) !== 0 && (lsMode === '' || lsMode.startsWith('100755')) && syntax.status === 0 && mode !== 0 && /exec npm run desktop:run$/m.test(read('solomon')),
    `mode=${(mode & 0o777).toString(8)} git=${lsMode.trim()} ${syntax.stderr}`);

  // ── G: npm run setup's launch prompt + voice line ────────────────────────────────────────────────
  {
    const lp = await import(pathToFileURL(join(REPO, 'scripts', 'lib', 'solomon-launch-prompt.mjs')).href);
    const tty = { stdinIsTTY: true, stdoutIsTTY: true };
    check('FIA-G-01 launchPromptWanted: only a person at a TTY — never CI, a pipe, under install.sh, or SOLOMON_NO_LAUNCH=1',
      lp.launchPromptWanted({ env: {}, ...tty }) === true
        && lp.launchPromptWanted({ env: { CI: 'true' }, ...tty }) === false
        && lp.launchPromptWanted({ env: {}, stdinIsTTY: false, stdoutIsTTY: true }) === false
        && lp.launchPromptWanted({ env: {}, stdinIsTTY: true, stdoutIsTTY: false }) === false
        && lp.launchPromptWanted({ env: { SOLOMON_SETUP_NO_LAUNCH_PROMPT: '1' }, ...tty }) === false
        && lp.launchPromptWanted({ env: { SOLOMON_NO_LAUNCH: '1' }, ...tty }) === false
        && lp.launcherCommand({ repo: '/r', os: 'darwin', exists: () => true }).cmd === join('/r', 'solomon')
        && lp.launcherCommand({ repo: '/r', os: 'win32', exists: () => true }).cmd === 'npm run desktop:run');
    const ask = async (answer: string, env: Record<string, string> = {}) => {
      const stdin = new PassThrough() as PassThrough & { isTTY?: boolean };
      const stdout = new PassThrough() as PassThrough & { isTTY?: boolean };
      stdin.isTTY = true; stdout.isTTY = true;
      let text = ''; stdout.on('data', (d) => { text += String(d); });
      const spawned: unknown[][] = [];
      const p = lp.offerLaunch({ repo: REPO, os: 'darwin', env, stdin, stdout, endpoint: 'http://10.0.0.2:11434', spawn: (...a: unknown[]) => { spawned.push(a); return { status: 0 }; } });
      setTimeout(() => stdin.write(`${answer}\n`), 20);
      const outcome = await p;
      return { outcome, text, spawned };
    };
    const y = await ask('');
    const n = await ask('n');
    const skipped = await ask('', { SOLOMON_SETUP_NO_LAUNCH_PROMPT: '1' });
    const spawnEnv = (y.spawned[0]?.[2] as { env?: Record<string, string> } | undefined)?.env ?? {};
    check('FIA-G-02 offerLaunch asks "Launch Solomon now? [Y/n]"; Enter launches ./solomon (endpoint carried), "n" does not; under install.sh it never asks',
      y.outcome === 'launched' && /Launch Solomon now\? \[Y\/n\]/.test(y.text) && y.spawned.length === 1 && String(y.spawned[0][0]).endsWith('solomon') && spawnEnv.SOLOMON_OLLAMA_ENDPOINT === 'http://10.0.0.2:11434'
        && n.outcome === 'declined' && n.spawned.length === 0 && skipped.outcome === 'not-asked' && skipped.spawned.length === 0,
      JSON.stringify({ y: y.outcome, n: n.outcome, s: skipped.outcome }));
    const fresh = read('scripts/fresh-clone-setup.mjs');
    const readyAt = fresh.indexOf("bold('READY')");
    const offerAt = fresh.indexOf('await offerLaunch(');
    check('FIA-G-03 setup offers the launch at READY (after the READY block, before its exit); its voice line names ./install.sh --voice; install.sh tells setup not to ask',
      readyAt > 0 && offerAt > readyAt && fresh.indexOf('await exitAfterFlush(EXIT_READY);', offerAt) > offerAt
        && fresh.includes("'VOICE NOT INSTALLED — run: ./install.sh --voice") && !fresh.includes('run ./install.sh --full (or npm run provision) for wake word')
        && /^export SOLOMON_SETUP_NO_LAUNCH_PROMPT=1$/m.test(read('install.sh')));
  }

  // ── H: provision voice-only without the base setup ───────────────────────────────────────────────
  {
    const up = join(scratch, 'h up');
    const base = { ...process.env, SOLOMON_PROVISION_DRY_RUN: '1', SOLOMON_PROVISION_BUNDLES: 'voice', SOLOMON_UPSTREAM_ROOT: up, SOLOMON_MODEL_ROOT: join(scratch, 'h models'), SOLOMON_OLLAMA_ENDPOINT: 'http://127.0.0.1:9' };
    const skip = spawnSync(process.execPath, [join(REPO, 'scripts', 'solomon-provision-all.mjs')], { env: { ...base, SOLOMON_PROVISION_SKIP_SETUP: '1' }, encoding: 'utf8', timeout: 120_000 });
    const full = spawnSync(process.execPath, [join(REPO, 'scripts', 'solomon-provision-all.mjs')], { env: base, encoding: 'utf8', timeout: 120_000 });
    check('FIA-H-01 SOLOMON_PROVISION_SKIP_SETUP=1: the voice bundle only — no base setup run or sized; without it the base setup still runs last',
      skip.status === 0 && !/Device-adaptive base setup/.test(skip.stdout) && /base setup skipped: SOLOMON_PROVISION_SKIP_SETUP=1/.test(skip.stdout) && !/then the (first )?base setup/.test(skip.stdout)
        && /Provisioning bundles for this machine: \[voice\]/.test(skip.stdout)
        && full.status === 0 && /Device-adaptive base setup/.test(full.stdout),
      `${skip.stdout}${skip.stderr}\n---\n${full.stdout.slice(-800)}`);
  }

  // ── docs ─────────────────────────────────────────────────────────────────────────────────────────
  {
    const setup = read('SETUP.md');
    check('FIA-I-01 SETUP.md documents the bare-Mac path: CLT wait, Homebrew offer + password, the ~/.zprofile block + opt-out, ./solomon, voice default/skip/--voice, the launch prompt',
      /waits/.test(setup) && /Install Homebrew now\? \[Y\/n\]/.test(setup) && /Mac login password/.test(setup) && setup.includes('SOLOMON_NO_PROFILE_EDIT=1')
        && setup.includes('~/.zprofile') && setup.includes('./solomon') && setup.includes('VOICE NOT INSTALLED — run: ./install.sh --voice')
        && setup.includes('./install.sh --no-voice') && setup.includes('SOLOMON_SKIP_VOICE=1') && setup.includes('Launch Solomon now? [Y/n]'));
  }

  if (process.platform !== 'win32') check('FIA-I-02 fixture scenarios never invoke an engine/service command', seq > 0 && unsafeFixtureCalls === 0);
  rmSync(scratch, { recursive: true, force: true });
  console.log(`\n=== FRESH-INSTALL ACTIVATION: ${pass}/${pass + fail} passed | ${fail} failed ===\n`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });

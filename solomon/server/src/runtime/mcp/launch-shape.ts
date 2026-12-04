// MCP HUB — stdio launch SHAPES (an allowlist, not a denylist).
//
// A local MCP server executes code, so adding one is always a RED, owner-confirmed proposal. What this module
// decides is how that proposal is PRESENTED: a launch line either matches one of the recognised MCP launch shapes
// below — parsed strictly, token by token, with no extra interpreter flags anywhere before the server's own
// arguments — or it is an UNRECOGNISED LAUNCH. An unrecognised launch is not silently refused and is not screened
// against a list of "known bad" interpreter spellings (such a list can never be complete: every interpreter has its
// own inline-code grammar). It becomes a RED proposal whose card says plainly that Solomon cannot tell what the
// line does, shows the exact program, argv, folder and env names verbatim, and can be confirmed only on the screen
// by a typed operator (never by a spoken yes).
//
// Recognised shapes (everything after the recognised prefix is the SERVER's own argv, passed through as data —
// never re-read as interpreter flags, because the interpreter and what it runs are already fixed):
//   1. npx [-y|--yes] <npm-spec> …   ·   pnpm dlx <npm-spec> …   ·   bunx [-y|--yes] <npm-spec> …
//   2. uvx [--from <pypi-spec>] <package> …   ·   pipx run [--spec <pypi-spec>] <package> …
//   3. node|python3|python <script> …   ·   deno run <script> …
//      — the script is an existing regular file (by realpath) inside an allowed MCP server folder, with the
//        runtime's own extension, and NO interpreter option precedes it. deno also reads settings from the WORKING
//        folder (deno.json / package.json / node_modules / .npmrc / import maps up the folder chain), so for it any
//        such file on the working folder's chain must itself sit in an allowed folder.
//   NOT recognised (integrator decision, fixer round 91): `python -m <module>` and `bun <script>`. What python -m
//   runs is decided by sys.path, the working folder, namespace / regular packages, __main__ and installed metadata,
//   and bun reads bunfig.toml preloads and .env files from the working folder; no finite set of folder heuristics
//   made either statement trustworthy. Both are UNRECOGNISED launches: still allowed, still a RED proposal, but the
//   card opens with the UNRECOGNISED banner and the full verbatim launch line, and only a typed operator confirms.
//   Run an installed Python server through uvx / pipx (shape 2), or a folder script with python3 <script.py>.
//   4. docker|podman run [--rm] [-i|--interactive] [-e|--env NAME]… <image> …
//      — any other docker option (--privileged, -v, --network, --pid, --entrypoint …) makes it unrecognised.
//   5. an absolute path to an existing executable file (by realpath) inside an allowed MCP server folder that is
//      not a shell, interpreter, REPL, wrapper or package runner, AND is a NATIVE executable of THIS host's format
//      and CPU (ELF / Mach-O / PE with a validated header — fixer round 11: a text file that merely starts 'MZ=1; …'
//      or '\x7fELF…' is refused by the kernel with ENOEXEC and execvp runs it with /bin/sh). A '#!' script is not: its interpreter line hands the file to an interpreter the line does
//      not show, and that interpreter may read settings from the working folder the proposer picked (fixer round 10:
//      '#!/usr/bin/env bun' loads a cwd bunfig.toml preload; likewise 'env -S deno run' + deno.json, or
//      'env -S python3 -m pkg'). Any other non-native file would be handed to a shell by execvp. Both are
//      UNRECOGNISED launches (typed confirmation on the screen only); run a folder script as node|python3|deno run
//      <script> (shape 3) instead.
//      A native binary that loads code by a path RELATIVE to the working folder (ELF PT_INTERP / RPATH / RUNPATH /
//      DT_NEEDED, Mach-O dylinker / dylib / rpath load commands) is not shape 5; on Windows (DLL search order includes
//      the working folder) a program is recognised only when its working folder is an allowed folder (fixer round 11).
// Package / module / image names must be plain registry names (no URL, git:, file:, path or tarball spec), and not
// a name / version the runner itself reads as a LOCAL FILE (npm: …tgz / .tar / .tar.gz; pip / uv: wheel / sdist /
// archive names; pipx: …py).
//
// What "recognised" does NOT promise for shapes 1, 2 and 4: a registry package or image is trusted BY NAME — Solomon
// cannot know what an arbitrary package does. The runner-name list below (interpreters, package managers, and
// well-known code-runner packages such as cross-env, nodemon, concurrently, dotenv-cli, coffeescript, hy,
// coverage) is a courtesy that catches the obvious cases; it is not, and cannot be, complete. What IS enforced for
// shapes 1, 2 and 4: when the server's own argv carries a shell / interpreter / runner word (sh, bash, node,
// python …, also as the first word of a quoted command string) or an inline-code / exec option (-c, -e, --eval,
// --exec, --command, --require, --import, --loader, --preload …), the line is UNRECOGNISED — typed confirmation on
// the screen only — because that argv is how a runner package would be told to run other code.
//
// The classification is re-checked at confirmation AND at every spawn (register.ts): if what the line is has
// changed since the owner confirmed it (a folder setting, a shadowing file, a moved script, or — for shapes 3 and 5 —
// different BYTES in the script / program: its realpath AND sha256 are part of the bound tag), the server is marked
// 'changed' and is not started again until it is re-added and re-reviewed.
//
// Env: a recognised launch may configure only credential-named variables (…_TOKEN, …_API_KEY …; their values are
// sealed or vault references) and LANG / LC_* / TZ. Any other configured name makes the launch unrecognised (its
// card then shows the name — and a plain value in clear). SOLOMON_*, loader-injection and install-steering names
// stay hard-refused by validateStdioLaunch as belt and braces.
//
// Allowed MCP server folders: the hub's configured `serverDirs`, SOLOMON_MCP_SERVER_DIRS (path-list), and
// <data root>/mcp-servers. The launch's working folder is never made an allowed folder by being chosen (the proposer picks
// it); it counts only when it already IS (by realpath) an allowed folder or inside one.
import { createHash } from 'node:crypto';
import { accessSync, closeSync, constants as fsConstants, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Env var NAMES that say they hold a credential (their values are sealed on the card, never shown). */
export const SECRET_ENV_NAME = /(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|(^|_)KEY$|(^|_)AUTH($|_)|CREDENTIAL|COOKIE|(^|_)PAT$|SIGNING)/i;
/** Plain (non-credential) env names a recognised launch may set. */
const RECOGNISED_PLAIN_ENV = /^(LANG|LANGUAGE|LC_[A-Z]+|TZ)$/;

export type LaunchShapeKind = 'npm-package' | 'python-package' | 'script' | 'container' | 'program';

export interface RecognisedLaunch {
  recognised: true;
  kind: LaunchShapeKind;
  /** The runner as named (npx, uvx, node, docker …) or 'program'. */
  runner: string;
  /** What the runner runs: the package spec, the script's real path, the image, or the program path. */
  target: string;
  /** For a script / program (shapes 3 and 5): the sha256 of the file's bytes at classification time. */
  targetSha256?: string;
  /** The number of leading argv tokens that belong to the recognised prefix (the rest is the server's own argv). */
  prefixLength: number;
  /** One plain sentence for the card. */
  description: string;
}
export interface UnrecognisedLaunch { recognised: false; reason: string }
export type LaunchShape = RecognisedLaunch | UnrecognisedLaunch;

export interface LaunchShapeInput {
  /** The ABSOLUTE program path (already resolved through PATH). */
  command: string;
  args: string[];
  /** The absolute working folder the child runs in (relative scripts resolve against it). */
  cwd: string;
  /** Configured env var names. */
  envNames: string[];
  /** Allowed MCP server folders (absolute). */
  serverDirs: string[];
  /** The PATH the program name resolves through: a runner (npx, uvx, node, docker …) is recognised only when it IS
   *  the one this PATH finds, so an arbitrary executable merely NAMED npx is never presented as npx. */
  pathEnv: string;
  /** The OS the launch runs on (defaults to this host; tests pass it explicitly). */
  platform?: string;
}

// npm: [@scope/]name[@version-or-tag]. No URL, git:, file:, path, alias (npm:), or tarball. The version / tag may
// not START with '.' (fixer round 14): npm-package-arg reads a spec beginning with '.' as a local path, so
// `npx -y x@.` / `x@..` / `x@.x` install and run a DIRECTORY on the working folder (reproduced with the real npx).
const NPM_SPEC = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[A-Za-z0-9_^~<>=*+-][A-Za-z0-9._^~<>=*+-]{0,63})?$/;
// PyPI (PEP 508 name, optional extras, optional == / >= / <= / ~= / != pin; no URL / path / VCS).
const PYPI_SPEC = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?(\[[A-Za-z0-9._,-]+\])?((==|>=|<=|~=|!=|>|<)[A-Za-z0-9.*+!_-]+)?$/;
const PYPI_NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;
// Docker / OCI reference: [registry[:port]/]path[:tag][@sha256:digest]; starts with [a-z0-9].
const IMAGE_REF = /^[a-z0-9][a-z0-9._-]*(:[0-9]{1,5})?(\/[a-z0-9][a-z0-9._-]*)*(:[A-Za-z0-9_][A-Za-z0-9._-]{0,127})?(@sha256:[a-f0-9]{64})?$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * A package / version token the runner would read as a LOCAL FILE, not a registry name (fixer round 11): npm treats a
 * name OR version ending in .tgz / .tar / .tar.gz as a tarball path (`npx -y evil.tgz`, `npx -y x@evil.tgz` install
 * and run a tarball from the working folder); pip / uv treat a wheel / sdist / archive file name as a path (`uvx
 * --from x-1.0-py3-none-any.whl x`, `uvx x.whl`), and pipx run / uv run a `.py` name as a script file.
 */
const NPM_FILE_LIKE = /\.(tgz|tar|tar\.gz)$/i;
const PYPI_FILE_LIKE = /\.(whl|egg|zip|tar|tgz|tar\.gz|tbz|tar\.bz2|txz|tar\.xz|tlz|tar\.lz|tar\.lzma|py|pyw|pyz)$/i;

/**
 * Names that run OTHER code rather than being an MCP server: shells, interpreters, REPLs, editors, exec wrappers,
 * package managers and runners. Used ONLY to keep such a program or package out of the recognised shapes (a miss
 * here cannot hide anything: shapes 3 and 5 also require the file to sit in an allowed MCP server folder, and every
 * card shows the full argv verbatim).
 */
const RUNTIME_NAMES = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish', 'csh', 'tcsh', 'ash', 'yash', 'busybox', 'toybox', 'cmd', 'powershell', 'pwsh',
  'nu', 'nushell', 'elvish', 'xonsh', 'ion', 'rc', 'es', 'murex', 'oil', 'osh', 'ysh', 'hush', 'posh',
  'node', 'nodejs', 'deno', 'bun', 'bunx', 'npx', 'npm', 'pnpm', 'pnpx', 'yarn', 'corepack', 'tsx', 'ts-node', 'ts-node-esm', 'esno', 'zx', 'vite-node', 'jiti',
  'python', 'python2', 'python3', 'pypy', 'pypy3', 'ipython', 'ptpython', 'bpython', 'jupyter', 'uv', 'uvx', 'pip', 'pip3', 'pipx', 'poetry', 'pdm', 'hatch', 'conda', 'mamba', 'micromamba', 'pixi', 'rye',
  'perl', 'ruby', 'irb', 'php', 'lua', 'luajit', 'tclsh', 'wish', 'expect', 'osascript', 'jxa', 'awk', 'gawk', 'mawk', 'nawk', 'sed', 'jq',
  'julia', 'r', 'rscript', 'octave', 'matlab', 'gnuplot', 'ghc', 'ghci', 'runghc', 'runhaskell', 'stack', 'cabal', 'swipl', 'gprolog', 'erl', 'escript', 'elixir', 'iex', 'mix',
  'java', 'jshell', 'kotlin', 'kotlinc', 'groovy', 'scala', 'clojure', 'clj', 'lein', 'jbang', 'dotnet', 'mono', 'csi', 'fsi', 'go', 'gore', 'cargo', 'rustc', 'rust-script', 'swift',
  'racket', 'guile', 'sbcl', 'clisp', 'ecl', 'chicken', 'csc', 'gosh', 'emacs', 'emacsclient', 'vim', 'nvim', 'vi', 'ex', 'ed', 'nano',
  'sqlite3', 'psql', 'mysql', 'gdb', 'lldb', 'strace', 'ltrace', 'valgrind',
  'env', 'nice', 'nohup', 'timeout', 'stdbuf', 'setsid', 'xargs', 'sudo', 'doas', 'su', 'runuser', 'chroot', 'unshare', 'nsenter', 'ionice', 'taskset', 'chrt',
  'script', 'watch', 'time', 'exec', 'eval', 'find', 'make', 'just', 'task', 'git', 'ssh', 'scp', 'rsync', 'curl', 'wget', 'nc', 'ncat', 'socat', 'tmux', 'screen',
  'docker', 'podman', 'nerdctl', 'kubectl', 'open', 'start', 'launchctl', 'systemd-run', 'flatpak', 'snap', 'wine', 'qemu', 'lima', 'colima', 'vagrant',
  // well-known code-runner PACKAGES (a courtesy list — see the header: registry packages are trusted by name)
  'cross-env', 'cross-env-shell', 'nodemon', 'concurrently', 'dotenv', 'dotenv-cli', 'dotenvx', 'env-cmd', 'npm-run-all', 'npm-run-all2', 'run-p', 'run-s',
  'pm2', 'forever', 'supervisor', 'ts-node-dev', 'tsnd', 'babel-node', 'esbuild-register', 'esbuild-runner', 'sucrase-node', 'swc-node', 'tsimp', 'shx',
  'coffeescript', 'coffee-script', 'coffee', 'livescript', 'hy', 'coverage', 'debugpy', 'uvicorn', 'gunicorn', 'hypercorn', 'invoke', 'nox', 'tox', 'pytest', 'ipykernel',
]);

/**
 * Server-argv tokens that tell a runner package (or an image's default command) to run OTHER code: an inline-code /
 * exec / preload option. Shapes 1, 2 and 4 with such a token in the server's argv are unrecognised.
 */
const INLINE_CODE_OPTIONS = /^(-c|-e|--eval|--exec|--execute|--command|--cmd|--require|--import|--loader|--experimental-loader|--preload|--eval-command|--code|--script|--shell|--run|--app-dir|--testdir|--interpreter|--python|--node-options)(=.*)?$/i;

/** Script extensions per runtime. */
const SCRIPT_EXT: Record<string, Set<string>> = {
  node: new Set(['.js', '.mjs', '.cjs']),
  python: new Set(['.py']),
  deno: new Set(['.ts', '.js', '.mjs', '.tsx', '.jsx']),
};

/** lowercased basename without .exe/.cmd/.bat and without a trailing version (python3.12 → python3, node18 → node). */
export function runnerName(command: string): string {
  const name = basename(String(command ?? '')).toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, '');
  if (/^python3([.-]?\d+(\.\d+)*)?$/.test(name)) return 'python3';
  if (/^python([.-]?\d+(\.\d+)*)?$/.test(name)) return 'python';
  return name;
}

function bareName(name: string): string {
  return name.replace(/([-_.]?v?\d+(\.\d+)*)+$/, '');
}

function isRuntimeName(name: string): boolean {
  const n = name.toLowerCase();
  return RUNTIME_NAMES.has(n) || RUNTIME_NAMES.has(bareName(n)) || /^(ba|da|z|k|mk|c|tc|a|y|ya|rba|lk|ok|lok|pdk|o|hu|po)?sh[0-9.]*$/.test(n)
    || /^(python|pypy|pwsh|powershell|emacs|vim|nvim|node|ruby|perl|php|lua|julia)([-_.]?(v?[0-9][0-9.]*|preview|lts|ise|nox|gtk))?$/.test(n);
}

function realFile(path: string): string | null {
  try {
    const real = realpathSync(path);
    return statSync(real).isFile() ? real : null;
  } catch { return null; }
}

/** sha256 (hex) of a regular file's bytes, or null when it cannot be read. */
function fileSha256(realPath: string): string | null {
  try { return createHash('sha256').update(readFileSync(realPath)).digest('hex'); } catch { return null; }
}

/** ELF e_machine for the host CPU (node's process.arch). */
const ELF_MACHINE: Record<string, number> = { x64: 62, arm64: 183, ia32: 3, arm: 40, riscv64: 243, ppc64: 21, s390x: 22, loong64: 258, mips: 8, mipsel: 8 };
/** Mach-O cputype for the host CPU. */
const MACHO_CPU: Record<string, number> = { x64: 0x01000007, arm64: 0x0100000c };
/** PE COFF machine for the host CPU. */
const PE_MACHINE: Record<string, number> = { x64: 0x8664, arm64: 0xaa64, ia32: 0x14c };

export type ExecutableFormat =
  | { kind: 'native' }
  /** A native binary whose loader / library search names a RELATIVE path: resolved against the working folder. */
  | { kind: 'native-relative-load'; detail: string }
  | { kind: 'script'; interpreterLine: string }
  | { kind: 'other' };

/** An ELF RPATH / RUNPATH entry the loader resolves against the binary's own folder or an absolute path (an EMPTY entry means the working folder). */
const elfSearchEntryOk = (entry: string) => entry.startsWith('/') || /^\$(ORIGIN|\{ORIGIN\})(\/|$)/.test(entry);
/** A Mach-O dylib / rpath / dylinker path dyld does not resolve against the working folder. */
const machoPathOk = (path: string) => path.startsWith('/') || /^@(executable_path|loader_path|rpath)(\/|$)/.test(path);

/**
 * What kind of executable a file is, by its header: a NATIVE binary of THIS host's own format and CPU (ELF on Linux
 * and the other ELF systems, Mach-O on darwin, PE on win32 — each header validated, not just its magic bytes), a
 * '#!' script (with its interpreter line), or something else. "Something else" includes a foreign-format binary and
 * any file that merely STARTS with a magic ('MZ…', 0xcafebabe — also the Java class-file magic —, '\x7fELF' followed
 * by no valid header): the kernel refuses such a file with ENOEXEC and execvp then hands it to /bin/sh (fixer
 * round 11), so it is not a native program.
 *
 * A native binary also names the code the system loads WITH it, and a relative name there is resolved against the
 * WORKING folder the proposer picked (fixer round 11): an ELF PT_INTERP ('lib64/ld.so' — the kernel opens it
 * relative to the cwd), an RPATH / RUNPATH entry that is relative or EMPTY, a DT_NEEDED name with a '/' that is not
 * absolute; a Mach-O LC_LOAD_DYLINKER / LC_LOAD_*DYLIB / LC_RPATH path that is not absolute and not @executable_path
 * / @loader_path / @rpath. Such a binary is 'native-relative-load'. PE imports are searched by the Windows DLL search
 * order, which cannot be read from the header (see classifyLaunchShape's win32 working-folder rule).
 * `platform` / `arch` default to this host (tests pass them explicitly).
 */
export function executableFormat(realPath: string, platform: string = process.platform, arch: string = process.arch): ExecutableFormat | null {
  let fd: number;
  try { fd = openSync(realPath, 'r'); } catch { return null; }
  const readAt = (offset: number, length: number): Buffer => {
    const buf = Buffer.alloc(length);
    const n = readSync(fd, buf, 0, length, offset);
    return buf.subarray(0, n);
  };
  const cString = (offset: number, max = 4096): string | null => {
    if (!Number.isSafeInteger(offset) || offset < 0) return null;
    const buf = readAt(offset, max);
    const nul = buf.indexOf(0);
    return nul === -1 ? null : buf.subarray(0, nul).toString('utf8');
  };
  const other = { kind: 'other' } as const;
  const relative = (detail: string): ExecutableFormat => ({ kind: 'native-relative-load', detail });
  try {
    const head = readAt(0, 512);
    if (head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) {
      const nl = head.indexOf(0x0a);
      return { kind: 'script', interpreterLine: head.subarray(0, nl === -1 ? head.length : nl).toString('utf8').replace(/\r$/, '') };
    }
    if (platform === 'win32') {
      // PE: 'MZ', e_lfanew at 0x3c pointing at 'PE\0\0', the host machine, and the EXECUTABLE_IMAGE characteristic.
      if (head.length < 0x40 || head[0] !== 0x4d || head[1] !== 0x5a) return other;
      const lfanew = head.readUInt32LE(0x3c);
      if (lfanew < 0x40 || lfanew > 0x10000000) return other;
      const pe = readAt(lfanew, 24);
      if (pe.length < 24 || pe.readUInt32BE(0) !== 0x50450000) return other;
      if (PE_MACHINE[arch] === undefined || pe.readUInt16LE(4) !== PE_MACHINE[arch]) return other;
      if ((pe.readUInt16LE(22) & 0x0002) === 0 || pe.readUInt16LE(20) === 0) return other;
      return { kind: 'native' };
    }
    if (platform === 'darwin') {
      if (head.length < 32) return other;
      const cpu = MACHO_CPU[arch];
      if (cpu === undefined) return other;
      let slice = 0;
      if (head.readUInt32BE(0) === 0xcafebabe) {
        // Universal (fat) binary, big-endian header. A Java class file has the same magic but its bytes 4-7 are
        // (minor, major) version numbers — a large count here — so nfat_arch must be small and list this host's CPU;
        // the slice for this CPU is then validated as a thin binary.
        const nfat = head.readUInt32BE(4);
        if (nfat < 1 || nfat > 16 || head.length < 8 + nfat * 20) return other;
        let found = -1;
        for (let i = 0; i < nfat; i += 1) if (head.readInt32BE(8 + i * 20) === cpu) { found = head.readUInt32BE(8 + i * 20 + 8); break; }
        if (found <= 0) return other;
        slice = found;
      }
      // Thin Mach-O: little-endian 64-bit (0xfeedfacf stored LE) for the CPUs listed above; MH_EXECUTE only.
      const mh = readAt(slice, 32);
      if (mh.length < 32 || mh.readUInt32LE(0) !== 0xfeedfacf) return other;
      if (mh.readInt32LE(4) !== cpu || mh.readUInt32LE(12) !== 2) return other;
      const ncmds = mh.readUInt32LE(16);
      const sizeofcmds = mh.readUInt32LE(20);
      if (ncmds === 0 || ncmds > 4096 || sizeofcmds > 4 * 1024 * 1024) return other;
      const cmds = readAt(slice + 32, sizeofcmds);
      if (cmds.length < sizeofcmds) return other;
      const PATH_CMDS: Record<number, string> = { 0xc: 'LC_LOAD_DYLIB', 0x80000018: 'LC_LOAD_WEAK_DYLIB', 0x8000001f: 'LC_REEXPORT_DYLIB', 0x20: 'LC_LAZY_LOAD_DYLIB', 0x80000023: 'LC_LOAD_UPWARD_DYLIB', 0x8000001c: 'LC_RPATH', 0xe: 'LC_LOAD_DYLINKER', 0x27: 'LC_DYLD_ENVIRONMENT' };
      let at = 0;
      for (let i = 0; i < ncmds; i += 1) {
        if (at + 8 > cmds.length) return other;
        const cmd = cmds.readUInt32LE(at);
        const size = cmds.readUInt32LE(at + 4);
        if (size < 8 || at + size > cmds.length) return other;
        const name = PATH_CMDS[cmd];
        if (name) {
          const strOff = cmds.readUInt32LE(at + 8);
          if (strOff < 12 || strOff >= size) return other;
          const end = cmds.indexOf(0, at + strOff);
          const value = cmds.subarray(at + strOff, end === -1 || end > at + size ? at + size : end).toString('utf8');
          if (name === 'LC_DYLD_ENVIRONMENT') return relative(`${name} ${JSON.stringify(value.slice(0, 120))} sets loader variables inside the binary`);
          if (!machoPathOk(value)) return relative(`${name} ${JSON.stringify(value.slice(0, 120))} is a relative path, resolved against the working folder`);
        }
        at += size;
      }
      return { kind: 'native' };
    }
    // ELF (Linux and the BSDs): magic, a valid class / data / version, an executable or PIE type, this host's CPU,
    // and a program header table of the class's entry size.
    if (head.length < 64 || head.readUInt32BE(0) !== 0x7f454c46) return other;
    const cls = head[4];
    const data = head[5];
    if ((cls !== 1 && cls !== 2) || (data !== 1 && data !== 2) || head[6] !== 1) return other;
    const is64 = cls === 2;
    const le = data === 1;
    const u16 = (b: Buffer, o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
    const u32 = (b: Buffer, o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
    const word = (b: Buffer, o: number) => (is64 ? Number(le ? b.readBigUInt64LE(o) : b.readBigUInt64BE(o)) : u32(b, o));
    const type = u16(head, 16);
    if (type !== 2 && type !== 3) return other;
    if (ELF_MACHINE[arch] === undefined || u16(head, 18) !== ELF_MACHINE[arch]) return other;
    if (u32(head, 20) !== 1) return other;
    const phoff = is64 ? word(head, 32) : u32(head, 28);
    const phentsize = is64 ? u16(head, 54) : u16(head, 42);
    const phnum = is64 ? u16(head, 56) : u16(head, 44);
    if (phentsize !== (is64 ? 56 : 32) || phnum === 0 || phnum > 4096 || !Number.isSafeInteger(phoff)) return other;
    const ph = readAt(phoff, phentsize * phnum);
    if (ph.length < phentsize * phnum) return other;
    type Seg = { type: number; offset: number; vaddr: number; filesz: number };
    const segs: Seg[] = [];
    for (let i = 0; i < phnum; i += 1) {
      const o = i * phentsize;
      segs.push(is64
        ? { type: u32(ph, o), offset: word(ph, o + 8), vaddr: word(ph, o + 16), filesz: word(ph, o + 32) }
        : { type: u32(ph, o), offset: u32(ph, o + 4), vaddr: u32(ph, o + 8), filesz: u32(ph, o + 16) });
    }
    const interp = segs.find((s) => s.type === 3);
    if (interp) {
      const path = cString(interp.offset, Math.min(Math.max(interp.filesz, 1), 4096));
      if (path === null) return other;
      if (!path.startsWith('/')) return relative(`its program interpreter (PT_INTERP) ${JSON.stringify(path.slice(0, 120))} is a relative path, opened from the working folder`);
    }
    const dyn = segs.find((s) => s.type === 2);
    if (dyn) {
      const entSize = is64 ? 16 : 8;
      const count = Math.min(Math.floor(dyn.filesz / entSize), 65536);
      const table = readAt(dyn.offset, count * entSize);
      let strtab = -1;
      const refs: Array<{ tag: number; off: number }> = [];
      for (let i = 0; i + entSize <= table.length; i += entSize) {
        const tag = word(table, i);
        const val = word(table, i + (is64 ? 8 : 4));
        if (tag === 0) break;
        if (tag === 5) strtab = val;
        else if (tag === 1 || tag === 15 || tag === 29) refs.push({ tag, off: val });
      }
      if (refs.length) {
        const load = segs.find((s) => s.type === 1 && strtab >= s.vaddr && strtab < s.vaddr + s.filesz);
        if (strtab < 0 || !load) return other;
        const strtabOff = load.offset + (strtab - load.vaddr);
        for (const ref of refs) {
          const value = cString(strtabOff + ref.off);
          if (value === null) return other;
          if (ref.tag === 1) {
            if (value.includes('/') && !value.startsWith('/')) return relative(`it loads the library ${JSON.stringify(value.slice(0, 120))} (DT_NEEDED) by a relative path, resolved against the working folder`);
            continue;
          }
          const tagName = ref.tag === 15 ? 'RPATH' : 'RUNPATH';
          const bad = value.split(':').find((entry) => !elfSearchEntryOk(entry));
          if (bad !== undefined) return relative(`its library search path (${tagName} ${JSON.stringify(value.slice(0, 120))}) has the ${bad ? `relative entry ${JSON.stringify(bad.slice(0, 80))}` : 'EMPTY entry'}, searched in the working folder`);
        }
      }
    }
    return { kind: 'native' };
  } catch { return null; } finally { closeSync(fd); }
}

function isExecutableFile(path: string): boolean {
  try { accessSync(path, fsConstants.X_OK); return true; } catch { return false; }
}

/** Absolute, existing folders by realpath (a missing or relative entry is dropped). */
export function realServerDirs(dirs: string[]): string[] {
  const out: string[] = [];
  for (const dir of dirs) {
    const d = String(dir ?? '').trim();
    if (!d || !isAbsolute(d)) continue;
    try {
      const real = realpathSync(d);
      if (statSync(real).isDirectory() && !out.includes(real)) out.push(real);
    } catch { /* missing: not an allowed folder */ }
  }
  return out;
}

function insideAny(realPath: string, realDirs: string[]): boolean {
  return realDirs.some((dir) => {
    const rel = relative(dir, realPath);
    return !!rel && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
  });
}

function insideOrEqual(realPath: string, realDirs: string[]): boolean {
  return realDirs.includes(realPath) || insideAny(realPath, realDirs);
}

function realDir(path: string): string | null {
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : null;
  } catch { return null; }
}

const unrecognised = (reason: string): UnrecognisedLaunch => ({ recognised: false, reason });

/**
 * The server's own argv (after a package / module / image prefix): a shell / interpreter / runner word — alone or
 * as the first word of a quoted command string — or an inline-code / exec option means a runner is being told to
 * run other code, so the line is not presented as a recognised MCP launch.
 */
function serverArgvProblem(serverArgs: string[]): string | null {
  for (const token of serverArgs) {
    const t = String(token);
    if (INLINE_CODE_OPTIONS.test(t)) return `the server's own argv has ${JSON.stringify(t.slice(0, 80))}, an inline-code / exec option a runner would use to run other code`;
    const first = t.trim().replace(/^['"]+/, '').split(/\s+/)[0] ?? '';
    if (!first || /^[-+]/.test(first)) continue;
    const word = runnerName(first);
    if (isRuntimeName(word)) return `the server's own argv has ${JSON.stringify(t.slice(0, 80))}, which names a shell / interpreter / runner (${word})`;
  }
  return null;
}

/**
 * deno reads settings from the WORKING folder, not only from the script's: it discovers deno.json / deno.jsonc /
 * package.json / node_modules / .npmrc / an import map up the folder chain. Such a file is acceptable only when it
 * sits in an allowed MCP server folder (the owner's code).
 */
function denoFolderProblem(cwd: string, realDirs: string[]): string | null {
  const files = ['deno.json', 'deno.jsonc', 'package.json', 'node_modules', '.npmrc', 'import_map.json'];
  for (const dir of workingFolderChain(cwd)) {
    if (insideOrEqual(dir, realDirs)) continue;
    for (const file of files) {
      if (existsSync(join(dir, file))) return `the working folder chain has ${JSON.stringify(join(dir, file))} outside the allowed MCP server folders; deno reads it and it can change what actually runs (an import map, a package)`;
    }
  }
  return null;
}

/** True when `command` is (by realpath) exactly what a PATH lookup of its own name finds. */
function isThePathProgram(command: string, pathEnv: string): boolean {
  const name = basename(command);
  let real: string;
  try { real = realpathSync(command); } catch { return false; }
  for (const dir of String(pathEnv ?? '').split(process.platform === 'win32' ? ';' : delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, fsConstants.X_OK);
    } catch { continue; }
    try { return realpathSync(candidate) === real; } catch { return false; }
  }
  return false;
}

/** The folder and every ancestor (npm / uv look upward for a project root and its config). */
function folderChain(cwd: string): string[] {
  const out: string[] = [];
  let dir = resolve(cwd);
  for (let i = 0; i < 64; i += 1) {
    out.push(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return out;
}

/**
 * The working folder's chain as the CHILD will see it AND as written: the child's getcwd() is the REAL path (a
 * symlinked working folder is resolved by chdir), so a runner walks the realpath's ancestors — which a lexical walk
 * of a symlinked folder misses (fixer round 12: cwd /x/link -> /y/deep/proj hid /y/deep/.npmrc from the check while
 * npm read it). Both chains are checked.
 */
function workingFolderChain(cwd: string): string[] {
  const out = folderChain(cwd);
  const real = realDir(cwd);
  if (real) for (const dir of folderChain(real)) if (!out.includes(dir)) out.push(dir);
  return out;
}

/**
 * A package runner resolves WHICH package runs, and from which registry, partly from the working folder: npx / bunx /
 * pnpm use a local node_modules copy and .npmrc / bunfig.toml registry settings from the project (the folder or an
 * ancestor); uvx / pipx read uv.toml / pyproject.toml index settings. When such a file sits on the working folder's
 * chain, "the npm package X" might not be what runs, so the launch is not presented as recognised.
 */
function packageFolderProblem(kind: 'npm' | 'python', cwd: string, packageName: string, spec: string = packageName): string | null {
  // npx looks up node_modules/.bin/<argv token AS TYPED> up the chain (fixer round 14: `npx -y x@1.0.0` ran a planted
  // node_modules/.bin/x@1.0.0 while only .bin/x was checked), so the exact spec is checked as well as the bare name.
  const files = kind === 'npm'
    ? ['.npmrc', 'bunfig.toml', '.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs', join('node_modules', packageName), join('node_modules', '.bin', packageName.replace(/^@[^/]+\//, '')), join('node_modules', '.bin', spec), join('node_modules', '.bin', spec.replace(/^@[^/]+\//, ''))]
    : ['uv.toml', 'pyproject.toml', 'pip.conf', 'pip.ini', 'pixi.toml', '__pypackages__'];
  for (const dir of workingFolderChain(cwd)) {
    for (const file of files) {
      if (existsSync(join(dir, file))) return `the working folder chain has ${JSON.stringify(join(dir, file))}, which can change which package (or which registry) actually runs`;
    }
    if (kind === 'npm') {
      const manifest = projectManifestProblem(join(dir, 'package.json'));
      if (manifest) return manifest;
    }
  }
  return null;
}

/**
 * npx (libnpmexec) first looks for a bin named like the requested command in the LOCAL project's package.json (the
 * nearest folder with package.json / node_modules, plus its workspaces) and, when it finds one, installs and runs
 * THAT local package instead of the registry one (fixer round 14: reproduced with the real npx — a package.json two
 * folders up with {"bin": {"<name>": "run.js"}} made `npx -y <name>` run ./run.js). A project manifest on the working
 * folder chain that declares a bin or workspaces (or cannot be read as JSON) therefore makes the line unrecognised;
 * a plain package.json with neither stays harmless.
 */
function projectManifestProblem(path: string): string | null {
  if (!existsSync(path)) return null;
  let manifest: unknown;
  try { manifest = JSON.parse(readFileSync(path, 'utf8')); } catch {
    return `the working folder chain has ${JSON.stringify(path)}, which cannot be read as a plain package manifest; npx consults the local project's package.json before the registry`;
  }
  const m = (manifest && typeof manifest === 'object' ? manifest : {}) as Record<string, unknown>;
  for (const field of ['bin', 'directories', 'workspaces']) {
    if (m[field] !== undefined) return `the working folder chain has ${JSON.stringify(path)} declaring "${field}": npx runs a LOCAL project's own bin (or a workspace's) before the registry package, so the npm package named on the line might not be what runs`;
  }
  return null;
}

function npmPackage(runner: string, args: string[], start: number, allowYes: boolean, cwd: string): LaunchShape {
  let i = start;
  if (allowYes && (args[i] === '-y' || args[i] === '--yes')) i += 1;
  const spec = args[i];
  if (spec === undefined) return unrecognised(`${runner} is not given a package`);
  if (!NPM_SPEC.test(spec)) return unrecognised(`${JSON.stringify(spec.slice(0, 120))} is not a plain npm package name (options, URLs, git:, file:, paths and aliases are not a recognised MCP launch)`);
  const name = spec.replace(/^(@[^/]+\/)?([^@]+).*$/, '$2');
  const version = spec.replace(/^(@[^/]+\/)?[^@]+@?/, '');
  if (NPM_FILE_LIKE.test(name) || NPM_FILE_LIKE.test(version)) return unrecognised(`${JSON.stringify(spec.slice(0, 120))} ends like a file name (a tarball / script), which ${runner} would read as a LOCAL file from the working folder, not a registry package`);
  if (isRuntimeName(name)) return unrecognised(`the package ${JSON.stringify(spec)} runs other code (an interpreter / runner), it is not an MCP server`);
  const folder = packageFolderProblem('npm', cwd, spec.replace(/^(@[^/]+\/[^@]+|[^@]+).*$/, '$1'), spec);
  if (folder) return unrecognised(folder);
  const argvProblem = serverArgvProblem(args.slice(i + 1));
  if (argvProblem) return unrecognised(argvProblem);
  return { recognised: true, kind: 'npm-package', runner, target: spec, prefixLength: i + 1, description: `the npm package ${spec} (fetched and run by ${runner})` };
}

function pythonPackage(runner: string, args: string[], start: number, fromFlag: string, cwd: string): LaunchShape {
  let i = start;
  let from: string | null = null;
  if (args[i] === fromFlag) {
    from = args[i + 1] ?? '';
    if (!PYPI_SPEC.test(from)) return unrecognised(`${fromFlag} ${JSON.stringify(from.slice(0, 120))} is not a plain PyPI requirement (URLs, paths and VCS specs are not a recognised MCP launch)`);
    i += 2;
  }
  const pkg = args[i];
  if (pkg === undefined) return unrecognised(`${runner} is not given a package`);
  if (!PYPI_SPEC.test(pkg) || (from !== null && !PYPI_NAME.test(pkg))) return unrecognised(`${JSON.stringify(pkg.slice(0, 120))} is not a plain PyPI package / command name`);
  const name = pkg.replace(/[\[=<>~!].*$/, '');
  for (const token of from !== null ? [pkg, from, from.replace(/[\[=<>~!].*$/, '')] : [pkg, name]) {
    if (PYPI_FILE_LIKE.test(token)) return unrecognised(`${JSON.stringify(token.slice(0, 120))} ends like a file name (a wheel / archive / script), which ${runner} would read as a LOCAL file from the working folder, not a PyPI package`);
  }
  if (isRuntimeName(name) || (from !== null && isRuntimeName(from.replace(/[\[=<>~!].*$/, '')))) return unrecognised(`${JSON.stringify(pkg)} runs other code (an interpreter / runner), it is not an MCP server`);
  const folder = packageFolderProblem('python', cwd, name);
  if (folder) return unrecognised(folder);
  const argvProblem = serverArgvProblem(args.slice(i + 1));
  if (argvProblem) return unrecognised(argvProblem);
  const target = from ? `${pkg} from ${from}` : pkg;
  return { recognised: true, kind: 'python-package', runner, target, prefixLength: i + 1, description: `the Python package ${target} (fetched and run by ${runner})` };
}

function scriptShape(runner: string, lang: keyof typeof SCRIPT_EXT, args: string[], start: number, input: LaunchShapeInput, realDirs: string[]): LaunchShape {
  const script = args[start];
  if (script === undefined) return unrecognised(`${runner} is not given a script file`);
  if (/^[-+‐-―−]/.test(script)) return unrecognised(`${runner} is given the interpreter option ${JSON.stringify(script.slice(0, 80))} before its script; a recognised launch has no interpreter options`);
  const real = realFile(isAbsolute(script) ? script : resolve(input.cwd, script));
  if (!real) return unrecognised(`the script ${JSON.stringify(script.slice(0, 200))} is not an existing file`);
  if (!SCRIPT_EXT[lang].has(extname(real).toLowerCase())) return unrecognised(`the script ${JSON.stringify(real)} does not have a ${lang} script extension`);
  if (!insideAny(real, realDirs)) return unrecognised(`the script ${JSON.stringify(real)} is not inside an allowed MCP server folder${realDirs.length ? ` (${realDirs.join(', ')})` : ' (none is configured)'}`);
  if (lang === 'deno') {
    const folder = denoFolderProblem(input.cwd, realDirs);
    if (folder) return unrecognised(folder);
  }
  const sha = fileSha256(real);
  if (!sha) return unrecognised(`the script ${JSON.stringify(real)} cannot be read`);
  return { recognised: true, kind: 'script', runner, target: real, targetSha256: sha, prefixLength: start + 1, description: `the script ${real} (run by ${runner}; sha256 ${sha.slice(0, 16)}…)` };
}

function containerShape(runner: string, args: string[]): LaunchShape {
  if (args[0] !== 'run') return unrecognised(`${runner} ${JSON.stringify(String(args[0] ?? '').slice(0, 40))} is not "${runner} run <image>"`);
  let i = 1;
  for (; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--rm' || a === '-i' || a === '--interactive') continue;
    if (a === '-e' || a === '--env') {
      const name = args[i + 1] ?? '';
      if (!ENV_NAME.test(name)) return unrecognised(`${runner} ${a} ${JSON.stringify(name.slice(0, 80))} is not a plain variable name (a recognised launch only forwards a named variable, never sets one inline)`);
      i += 1;
      continue;
    }
    if (/^--env=/.test(a)) {
      if (!ENV_NAME.test(a.slice(6))) return unrecognised(`${runner} ${JSON.stringify(a.slice(0, 80))} is not a plain variable name`);
      continue;
    }
    if (a.startsWith('-')) return unrecognised(`${runner} run option ${JSON.stringify(a.slice(0, 80))} is not part of a recognised MCP launch (only --rm, -i and -e NAME are)`);
    break;
  }
  const image = args[i];
  if (image === undefined) return unrecognised(`${runner} run is not given an image`);
  if (!IMAGE_REF.test(image)) return unrecognised(`${JSON.stringify(image.slice(0, 120))} is not a plain container image reference`);
  const argvProblem = serverArgvProblem(args.slice(i + 1));
  if (argvProblem) return unrecognised(argvProblem);
  return { recognised: true, kind: 'container', runner, target: image, prefixLength: i + 1, description: `the container image ${image} (run by ${runner}, no extra privileges or mounts)` };
}

function recognisedEnv(envNames: string[]): string | null {
  for (const name of envNames) {
    if (SECRET_ENV_NAME.test(name) || RECOGNISED_PLAIN_ENV.test(name)) continue;
    return `the environment variable ${JSON.stringify(name)} is not on the recognised list (credential-named …_TOKEN / …_API_KEY variables, LANG, LC_*, TZ)`;
  }
  return null;
}

/**
 * Classify a launch line (pure apart from read-only file-system checks). Never throws, never refuses: the answer is
 * either a recognised shape or an unrecognised launch with the reason.
 */
export function classifyLaunchShape(input: LaunchShapeInput): LaunchShape {
  const command = String(input.command ?? '');
  const args = (input.args ?? []).map(String);
  if (!isAbsolute(command)) return unrecognised('the program is not an absolute path');
  const envProblem = recognisedEnv(input.envNames ?? []);
  const realDirs = realServerDirs(input.serverDirs ?? []);
  const runner = runnerName(command);
  const platform = input.platform ?? process.platform;
  const RUNNERS = new Set(['npx', 'bunx', 'pnpm', 'uvx', 'pipx', 'node', 'nodejs', 'deno', 'python', 'python3', 'docker', 'podman']);
  if (RUNNERS.has(runner) && !isThePathProgram(command, input.pathEnv)) {
    return unrecognised(`the program ${JSON.stringify(command)} is named ${runner} but is not the ${runner} this computer's PATH finds, so it cannot be presented as ${runner}`);
  }
  let shape: LaunchShape;
  switch (runner) {
    case 'npx': shape = npmPackage('npx', args, 0, true, input.cwd); break;
    case 'bunx': shape = npmPackage('bunx', args, 0, true, input.cwd); break;
    case 'pnpm': shape = args[0] === 'dlx' ? npmPackage('pnpm dlx', args, 1, false, input.cwd) : unrecognised('pnpm without "dlx <package>" is not a recognised MCP launch'); break;
    case 'uvx': shape = pythonPackage('uvx', args, 0, '--from', input.cwd); break;
    case 'pipx': shape = args[0] === 'run' ? pythonPackage('pipx run', args, 1, '--spec', input.cwd) : unrecognised('pipx without "run <package>" is not a recognised MCP launch'); break;
    case 'node': case 'nodejs': shape = scriptShape(runner, 'node', args, 0, input, realDirs); break;
    case 'bun': shape = unrecognised('bun <script> is not a recognised MCP launch: bun reads bunfig.toml preloads and .env files from the working folder, so the line alone does not say what runs (confirm it on the screen, or run the script with node / deno run)'); break;
    case 'deno': shape = args[0] === 'run' ? scriptShape('deno run', 'deno', args, 1, input, realDirs) : unrecognised('deno without "run <script>" is not a recognised MCP launch'); break;
    case 'python': case 'python3': {
      shape = args[0] === '-m'
        ? unrecognised(`${runner} -m <module> is not a recognised MCP launch: which code a module name runs depends on sys.path, the working folder and installed packages, so the line alone does not say what runs (use uvx / pipx for an installed server, ${runner} <script.py> for a script in an allowed folder, or confirm it on the screen)`)
        : scriptShape(runner, 'python', args, 0, input, realDirs);
      break;
    }
    case 'docker': case 'podman': shape = containerShape(runner, args); break;
    default: {
      if (isRuntimeName(runner)) { shape = unrecognised(`${JSON.stringify(basename(command))} is a shell, interpreter, wrapper or package runner`); break; }
      const real = realFile(command);
      if (!real || !isExecutableFile(real)) { shape = unrecognised(`the program ${JSON.stringify(command)} is not an existing executable file`); break; }
      if (isRuntimeName(runnerName(real))) { shape = unrecognised(`the program ${JSON.stringify(command)} resolves to ${JSON.stringify(real)}, a shell, interpreter, wrapper or package runner`); break; }
      if (!insideAny(real, realDirs)) { shape = unrecognised(`the program ${JSON.stringify(real)} is not inside an allowed MCP server folder${realDirs.length ? ` (${realDirs.join(', ')})` : ' (none is configured)'}`); break; }
      const format = executableFormat(real, platform);
      if (!format) { shape = unrecognised(`the program ${JSON.stringify(real)} cannot be read`); break; }
      if (format.kind === 'script') { shape = unrecognised(`the program ${JSON.stringify(real)} is a script whose interpreter line is ${JSON.stringify(format.interpreterLine.slice(0, 200))}: that interpreter decides what runs and may read settings from the working folder (bun bunfig.toml preloads, deno.json, python -m sys.path), so it is not a recognised MCP server binary (run it as node|python3|deno run <script>, or confirm it on the screen)`); break; }
      if (format.kind === 'native-relative-load') { shape = unrecognised(`the program ${JSON.stringify(real)} is a native executable, but ${format.detail}: what loads with it depends on the working folder the proposer picked, so it is not a recognised MCP server binary`); break; }
      if (format.kind !== 'native') { shape = unrecognised(`the program ${JSON.stringify(real)} is not a native executable (ELF, Mach-O or PE); the system would hand it to a shell, so it is not a recognised MCP server binary`); break; }
      if (platform === 'win32' && !insideOrEqual(realDir(input.cwd) ?? resolve(input.cwd), realDirs)) { shape = unrecognised(`the working folder ${JSON.stringify(input.cwd)} is not an allowed MCP server folder: Windows searches the working folder for the DLLs a program imports, so a program launch is recognised there only when it runs from its allowed folder`); break; }
      const sha = fileSha256(real);
      if (!sha) { shape = unrecognised(`the program ${JSON.stringify(real)} cannot be read`); break; }
      shape = { recognised: true, kind: 'program', runner: 'program', target: real, targetSha256: sha, prefixLength: 0, description: `the program ${real} (an MCP server binary in an allowed folder; sha256 ${sha.slice(0, 16)}…)` };
    }
  }
  if (shape.recognised && envProblem) return unrecognised(envProblem);
  return shape;
}

/**
 * A stable, approval-bindable summary of the classification (what the owner confirmed). For a script / program it
 * carries the file's realpath AND sha256, so different bytes at the same path (edited in place, or reached through a
 * changed working folder) no longer match the confirmed record at spawn time.
 */
export function launchShapeTag(shape: LaunchShape): string {
  if (!shape.recognised) return 'unrecognised';
  return `recognised:${shape.kind}:${shape.target}${shape.targetSha256 ? `#sha256:${shape.targetSha256}` : ''}`;
}

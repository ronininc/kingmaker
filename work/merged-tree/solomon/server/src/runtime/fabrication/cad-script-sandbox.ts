// CAD SCRIPT CONTAINMENT — how the fabrication lane runs MODEL-WRITTEN Python.
//
// runCadFabrication() asks a coding model for a build123d script and then executes it. That script is
// untrusted: a prompt-injected or simply wrong script must not be able to read Solomon's secrets, reach the
// network, or write outside its own job directory. Three layers, each one independent of the others:
//
//   1. ENVIRONMENT ALLOWLIST — the interpreter gets PATH/LANG plus HOME and TMPDIR pointed at the job
//      directory and the explicit SOLOMON_CAD_* paths. Nothing from Solomon's own environment
//      (NVIDIA/Kimi/Poe keys, RONIN_CRM_MCP_TOKEN, …) is inherited.
//   2. STATIC CHECK — before anything runs, the SAME interpreter parses the script with Python's ast module
//      and refuses imports of os/sys/subprocess/socket/urllib/http/requests/shutil/ctypes/importlib/…,
//      eval/exec/compile/__import__/getattr-style dynamic access, dunder escapes (__class__, __globals__…)
//      and open() outside the job directory. The refusal is a plain-text list the repair loop feeds back to
//      the model. The runner then executes the script with restricted builtins (no eval/exec/getattr, a
//      job-directory-only open, an import hook that re-applies the module denylist). This is a fast, honest
//      fail — NOT the security boundary: Python cannot be sandboxed from inside Python.
//   3. OS SANDBOX — the boundary. The interpreter runs under the shared os-command-sandbox 'trial' profile:
//      macOS sandbox-exec / Linux bubblewrap, no network at all, writes only to the job directory, and the
//      operator's home, temp roots, data root and .env hidden except for the interpreter's own install and
//      the job directory. When the host has no usable OS sandbox (e.g. Linux without bubblewrap), layers 1
//      and 2 still apply and the result says so; SOLOMON_CAD_OS_SANDBOX=require makes that case fail closed.

import { execFile, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, sep } from 'node:path';
import { buildOsSandboxInvocation, detectOsSandbox, osSandboxUsable, osSandboxUsableAsync, type OsSandboxKind } from '../os-command-sandbox.js';
import { getDataRoot, getEnvPath } from '../../utils/runtime-paths.js';

/** Printed by the guard on a clean check. A check only passes when this line is seen, so an interpreter
 *  that exits 0 without running the guard never counts as a pass. */
export const CAD_SCRIPT_GUARD_OK = 'CAD_SCRIPT_GUARD_OK';
/** Prefix of every static refusal (stderr of the guard, exit code 3). */
export const CAD_SCRIPT_REFUSED = 'CAD_SCRIPT_REFUSED';

// The guard + runner, executed as `python -I -B -c CAD_SCRIPT_GUARD_PY check|run <script>`. Python 3.9+
// (the macOS system python is 3.9). Kept free of backticks and template placeholders: it is a raw string.
export const CAD_SCRIPT_GUARD_PY = String.raw`
import ast, sys

OK = 'CAD_SCRIPT_GUARD_OK'
MAX_SOURCE = 200000
DENIED_MODULES = frozenset((
    'os', 'posix', 'nt', 'posixpath', 'ntpath', 'sys', 'subprocess', 'pty', 'tty', 'termios', 'fcntl', 'resource',
    'signal', 'multiprocessing', 'concurrent', 'socket', 'ssl', 'select', 'selectors', 'asyncio', 'urllib', 'urllib2',
    'urllib3', 'http', 'httplib', 'requests', 'httpx', 'aiohttp', 'websocket', 'websockets', 'ftplib', 'smtplib',
    'poplib', 'imaplib', 'telnetlib', 'nntplib', 'xmlrpc', 'socketserver', 'webbrowser', 'shutil', 'pathlib', 'io',
    'codecs', 'tempfile', 'glob', 'fileinput', 'linecache', 'tokenize', 'zipfile', 'tarfile', 'mmap', 'sqlite3', 'dbm',
    'shelve', 'pickle', 'cPickle', 'marshal', 'configparser', 'ctypes', '_ctypes', 'cffi', 'importlib', 'imp', 'pkgutil',
    'runpy', 'zipimport', 'builtins', '__builtin__', 'code', 'codeop', 'pydoc', 'inspect', 'gc', 'sysconfig', 'site',
    'operator', 'pwd', 'grp', 'platform', 'logging', 'distutils', 'setuptools', 'pip',
))
# Module names that also may not appear as a bare name or attribute (build123d.exporters.os, sys.modules…).
ESCAPE_NAMES = frozenset((
    'os', 'sys', 'subprocess', 'socket', 'shutil', 'ctypes', 'importlib', 'builtins', '__builtin__', 'posix', 'nt',
    'pty', 'multiprocessing', 'pathlib', 'urllib', 'http', 'requests', 'pickle', 'marshal', 'inspect', 'gc', 'io',
    'codecs',
))
DENIED_CALLS = frozenset((
    'eval', 'exec', 'compile', '__import__', 'globals', 'locals', 'vars', 'getattr', 'setattr', 'delattr',
    'breakpoint', 'input', 'help', 'memoryview',
))
DENIED_ATTRS = frozenset((
    'system', 'popen', 'spawnl', 'spawnle', 'spawnlp', 'spawnlpe', 'spawnv', 'spawnve', 'spawnvp', 'spawnvpe',
    'posix_spawn', 'posix_spawnp', 'execl', 'execle', 'execlp', 'execlpe', 'execv', 'execve', 'execvp', 'execvpe',
    'fork', 'forkpty', 'environ', 'environb', 'getenv', 'getenvb', 'putenv', 'unsetenv', 'rmtree', 'symlink',
    'chown', 'chmod', 'listdir', 'scandir', 'load_module', 'exec_module', 'f_globals', 'f_locals', 'f_builtins',
    'f_back', 'f_code', 'gi_frame', 'gi_code', 'cr_frame', 'cr_code', 'ag_frame', 'ag_code', 'tb_frame', 'tb_next',
    'func_globals', 'func_code',
)) | ESCAPE_NAMES
SAFE_DUNDER_ATTRS = frozenset(('__init__', '__name__', '__doc__'))
SAFE_DUNDER_NAMES = frozenset(('__name__', '__file__', '__doc__'))
STAR_IMPORT_OK = frozenset(('build123d', 'cadquery', 'math'))
FIX = ('Fix: write pure build123d geometry. Import only build123d (and math). Export with '
       'export_step(part, SOLOMON_CAD_OUT_STEP) and export_stl(part, SOLOMON_CAD_OUT_STL): those two output paths are '
       'predefined globals, so do not import os or read the environment. No sys/subprocess/socket/network, no file '
       'access outside the job directory, no eval/exec/compile/__import__/getattr, no dunder attributes.')


def is_dunder(name):
    return len(name) > 4 and name.startswith('__') and name.endswith('__')


def job_relative_literal(node):
    if not (isinstance(node, ast.Constant) and isinstance(node.value, str)):
        return False
    path = node.value.replace('\\', '/')
    if not path or path.startswith('/') or path.startswith('~') or ':' in path[:3]:
        return False
    return '..' not in path.split('/')


def screen(source):
    if len(source) > MAX_SOURCE:
        return ['the script is %d characters; the limit is %d' % (len(source), MAX_SOURCE)]
    try:
        tree = ast.parse(source, filename='part.py')
    except SyntaxError as error:
        return ['line %s: syntax error: %s' % (error.lineno, error.msg)]
    problems = []

    def refuse(node, why):
        line = 'line %s: %s' % (getattr(node, 'lineno', '?'), why)
        if line not in problems:
            problems.append(line)

    def check_module(node, dotted):
        parts = dotted.split('.')
        if parts[0] == 'os':
            refuse(node, "import of 'os' is not allowed; the output paths are the predefined globals SOLOMON_CAD_OUT_STEP and SOLOMON_CAD_OUT_STL")
        elif parts[0] in DENIED_MODULES:
            refuse(node, "import of '%s' is not allowed" % parts[0])
        elif any(part in ESCAPE_NAMES for part in parts[1:]):
            refuse(node, "import of '%s' is not allowed" % dotted)

    open_calls = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == 'open':
            open_calls.add(id(node.func))
            target = node.args[0] if node.args else next((kw.value for kw in node.keywords if kw.arg == 'file'), None)
            if target is None or not job_relative_literal(target):
                refuse(node, 'open() may only name a literal relative path inside the job directory')

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                check_module(node, alias.name)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                refuse(node, 'relative imports are not allowed')
                continue
            module = node.module or ''
            check_module(node, module)
            for alias in node.names:
                if alias.name == '*':
                    if module.split('.')[0] not in STAR_IMPORT_OK:
                        refuse(node, "'from %s import *' is not allowed" % module)
                elif alias.name in DENIED_MODULES or alias.name in DENIED_CALLS or alias.name in DENIED_ATTRS or is_dunder(alias.name):
                    refuse(node, "importing '%s' from '%s' is not allowed" % (alias.name, module))
        elif isinstance(node, ast.Name):
            if node.id in DENIED_CALLS:
                refuse(node, '%s() is not allowed' % node.id)
            elif node.id == 'open' and id(node) not in open_calls:
                refuse(node, 'open may only be called directly, with a literal relative path')
            elif node.id in ESCAPE_NAMES:
                refuse(node, "'%s' is not available in the CAD sandbox" % node.id)
            elif is_dunder(node.id) and node.id not in SAFE_DUNDER_NAMES:
                refuse(node, "'%s' is not allowed" % node.id)
        elif isinstance(node, ast.Attribute):
            if is_dunder(node.attr) and node.attr not in SAFE_DUNDER_ATTRS:
                refuse(node, "access to '.%s' is not allowed" % node.attr)
            elif node.attr in DENIED_ATTRS:
                refuse(node, "access to '.%s' is not allowed" % node.attr)
    return problems


def refusal(problems):
    shown = problems[:12]
    more = len(problems) - len(shown)
    lines = ['CAD_SCRIPT_REFUSED: the fabrication sandbox refused this script before it ran.']
    lines += [' - ' + problem for problem in shown]
    if more > 0:
        lines.append(' - (%d more)' % more)
    lines.append(FIX)
    return '\n'.join(lines) + '\n'


def run(path, source):
    import builtins, os, traceback
    job = os.path.realpath(os.getcwd())
    real_open = builtins.open
    real_import = builtins.__import__

    def job_open(file, *args, **kwargs):
        if not isinstance(file, str):
            raise PermissionError('CAD sandbox: open() takes a path inside the job directory')
        target = os.path.realpath(os.path.join(job, file))
        if target != job and not target.startswith(job + os.sep):
            raise PermissionError('CAD sandbox: open() outside the job directory is not allowed: %s' % file)
        return real_open(target, *args, **kwargs)

    def job_import(name, globals=None, locals=None, fromlist=(), level=0):
        parts = name.split('.')
        names = [str(item) for item in (fromlist or ())]
        if level or parts[0] in DENIED_MODULES or any(part in ESCAPE_NAMES for part in parts[1:]) or any(item in DENIED_MODULES or item in DENIED_ATTRS for item in names):
            raise ImportError('CAD sandbox: import of %s is not allowed' % name)
        return real_import(name, globals, locals, fromlist, level)

    safe = dict(builtins.__dict__)
    for name in DENIED_CALLS:
        safe.pop(name, None)
    safe['__import__'] = job_import
    safe['open'] = job_open
    scope = {
        '__name__': '__main__',
        '__file__': path,
        '__builtins__': safe,
        'SOLOMON_CAD_OUT_STEP': os.environ.get('SOLOMON_CAD_OUT_STEP') or os.path.join(job, 'part.step'),
        'SOLOMON_CAD_OUT_STL': os.environ.get('SOLOMON_CAD_OUT_STL') or os.path.join(job, 'part.stl'),
    }
    code = compile(source, path, 'exec')
    try:
        exec(code, scope)
    except SystemExit:
        raise
    except BaseException as error:
        # Drop this runner's own frame so the repair loop sees only the script's traceback.
        traceback.print_exception(type(error), error, error.__traceback__.tb_next)
        sys.exit(1)


def main():
    if len(sys.argv) < 3 or sys.argv[1] not in ('check', 'run'):
        sys.stderr.write('CAD_SCRIPT_GUARD usage: check|run <script.py or ->\n')
        sys.exit(2)
    mode, path = sys.argv[1], sys.argv[2]
    if path == '-':
        source = sys.stdin.read()
    else:
        with open(path, 'r', encoding='utf-8') as handle:
            source = handle.read()
    problems = screen(source)
    if problems:
        sys.stderr.write(refusal(problems))
        sys.exit(3)
    if mode == 'check':
        sys.stdout.write(OK + '\n')
        return
    run(path, source)


main()
`;

/** Interpreter flags for every CAD child: -I isolated mode (no PYTHON* env, no user site, no cwd on
 *  sys.path), -B no bytecode writes. */
export const CAD_PYTHON_FLAGS = ['-I', '-B'];

/** The whole environment a CAD child gets. Nothing is inherited from Solomon's process except PATH and
 *  locale; HOME and the temp dirs point at the job directory. */
export function cadChildEnv(jobDir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH || '/usr/bin:/bin' };
  // Locale, plus the two Windows system-directory variables CPython needs to start there. None is a secret.
  for (const name of ['LANG', 'LC_ALL', 'LC_CTYPE', 'SYSTEMROOT', 'WINDIR']) if (process.env[name]) env[name] = process.env[name];
  env.HOME = jobDir;
  env.TMPDIR = env.TMP = env.TEMP = jobDir;
  env.PYTHONDONTWRITEBYTECODE = '1';
  env.PYTHONNOUSERSITE = '1';
  return { ...env, ...extra };
}

export interface CadContainment {
  /** The OS sandbox the interpreter ran under, or null when this host has none usable. */
  osSandbox: OsSandboxKind | null;
  envScrubbed: true;
  /** True when the script passed the static ast check before it ran. */
  staticCheck: boolean;
  detail: string;
}

let sandboxKind: OsSandboxKind | null | undefined;

/** The usable OS sandbox on this host (probed once per process), or null. */
export function cadOsSandbox(): OsSandboxKind | null {
  if (sandboxKind === undefined) {
    const kind = detectOsSandbox();
    sandboxKind = kind && osSandboxUsable(kind) ? kind : null;
  }
  return sandboxKind;
}

/** cadOsSandbox without blocking the event loop (the live voice path must stay interruptible). */
export async function cadOsSandboxAsync(): Promise<OsSandboxKind | null> {
  if (sandboxKind === undefined) {
    const kind = detectOsSandbox();
    sandboxKind = kind && await osSandboxUsableAsync(kind) ? kind : null;
  }
  return sandboxKind;
}

function cadSandboxRequired(): boolean {
  return /^(require|required|1|true)$/i.test((process.env.SOLOMON_CAD_OS_SANDBOX ?? '').trim());
}

function real(path: string): string | null {
  try { return existsSync(path) ? realpathSync(path) : null; } catch { return null; }
}

function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);
}

/** Roots whose CONTENTS the script may not read: the operator's home, the temp roots other processes share,
 *  Solomon's data root and .env. Nested entries are dropped (the outer root already hides them, and a
 *  nested deny would outrank the job-directory exception under sandbox-exec). */
export function cadHiddenRoots(): string[] {
  let dataRoot: string | null = null;
  try { dataRoot = getDataRoot(); } catch { /* unresolvable data root: home still hides the default */ }
  const candidates = [
    homedir(), tmpdir(), '/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/private/var/folders',
    dataRoot, getEnvPath(), process.env.SOLOMON_SECURE_ROOT, process.env.SOLOMON_KEYS_ROOT,
  ];
  const roots = [...new Set(candidates
    .filter((path): path is string => typeof path === 'string' && isAbsolute(path))
    .map(real)
    .filter((path): path is string => Boolean(path) && path !== '/'))];
  return roots.filter((root) => !roots.some((other) => other !== root && within(root, other)));
}

const readRootsCache = new Map<string, string[]>();
const READ_ROOTS_PROBE = 'import json, sys; print(json.dumps([sys.prefix, sys.base_prefix, sys.exec_prefix, sys.base_exec_prefix] + sys.path))';

/** What the interpreter itself must read: its bin dir, prefixes and sys.path (venv site-packages,
 *  stdlib). Asked of the interpreter once and cached. Never a root that would re-expose a hidden one. */
export function pythonReadRoots(python: string, hidden: string[]): string[] {
  let roots = readRootsCache.get(python);
  if (!roots) {
    const probe = spawnSync(python, [...CAD_PYTHON_FLAGS, '-c', READ_ROOTS_PROBE], { encoding: 'utf8', timeout: 30_000, env: cadChildEnv(tmpdir()) });
    roots = collectReadRoots(python, probe.status === 0 ? String(probe.stdout) : '');
  }
  return roots.filter((root) => !hidden.some((secret) => within(secret, root)));
}

/** pythonReadRoots without blocking the event loop; fills the same cache. */
export async function pythonReadRootsAsync(python: string, hidden: string[]): Promise<string[]> {
  if (!readRootsCache.has(python)) {
    const stdout = await new Promise<string>((resolveProbe) => {
      execFile(python, [...CAD_PYTHON_FLAGS, '-c', READ_ROOTS_PROBE], { encoding: 'utf8', timeout: 30_000, env: cadChildEnv(tmpdir()) }, (error, out) => resolveProbe(error ? '' : String(out)));
    });
    if (!readRootsCache.has(python)) collectReadRoots(python, stdout);
  }
  return pythonReadRoots(python, hidden);
}

function collectReadRoots(python: string, probeStdout: string): string[] {
  const found = new Set<string>();
  const add = (path: unknown): void => {
    if (typeof path !== 'string' || !isAbsolute(path)) return;
    const resolved = real(path);
    if (resolved) found.add(resolved);
  };
  add(dirname(python));
  const binary = real(python);
  if (binary) add(dirname(binary));
  try {
    const listed: unknown = JSON.parse(probeStdout.trim().split('\n').pop() || '[]');
    if (Array.isArray(listed)) listed.forEach(add);
  } catch { /* the interpreter printed something else: keep the binary's own directories */ }
  const roots = [...found];
  readRootsCache.set(python, roots);
  return roots;
}

export type CadChildCommand =
  | { ok: true; executable: string; args: string[]; env: NodeJS.ProcessEnv; containment: CadContainment }
  | { ok: false; detail: string };

/**
 * The contained command line for one CAD interpreter run: `python -I -B <args>` with the scrubbed
 * environment, wrapped in the OS sandbox when the host has one. `writable` is the only place the child may
 * write; `readOnly` adds inputs it must read (e.g. the STEP a thumbnail renders). Fails closed when a
 * writable directory would re-expose a hidden root, or when SOLOMON_CAD_OS_SANDBOX=require and no sandbox
 * is usable.
 */
export function containCadCommand(python: string, args: string[], options: { cwd: string; writable: string[]; readOnly?: string[]; env: Record<string, string>; staticCheck: boolean }): CadChildCommand {
  const env = cadChildEnv(options.cwd, options.env);
  const argv = [python, ...CAD_PYTHON_FLAGS, ...args];
  const kind = cadOsSandbox();
  if (!kind) {
    if (cadSandboxRequired()) {
      return { ok: false, detail: 'CAD_OS_SANDBOX_UNAVAILABLE: SOLOMON_CAD_OS_SANDBOX=require, but this host has no usable OS sandbox (macOS sandbox-exec or Linux bubblewrap), so the model-written script was not run.' };
    }
    return {
      ok: true, executable: python, args: argv.slice(1), env,
      containment: { osSandbox: null, envScrubbed: true, staticCheck: options.staticCheck, detail: 'No usable OS sandbox on this host: the script ran with a scrubbed environment and the static check only — network and file access are NOT kernel-blocked. Set SOLOMON_CAD_OS_SANDBOX=require to refuse instead.' },
    };
  }
  const hidden = cadHiddenRoots();
  const writable = options.writable.map((path) => real(path)).filter((path): path is string => Boolean(path));
  if (writable.length !== options.writable.length) return { ok: false, detail: 'CAD_SANDBOX_FAIL_CLOSED: a writable job directory does not exist.' };
  const exposing = writable.find((dir) => hidden.some((secret) => within(secret, dir)));
  if (exposing) return { ok: false, detail: `CAD_SANDBOX_FAIL_CLOSED: the job directory ${exposing} contains a protected root; refusing to make it writable.` };
  const readOnly = [...new Set([...pythonReadRoots(python, hidden), ...(options.readOnly ?? []).map((path) => real(path)).filter((path): path is string => Boolean(path))])]
    .filter((path) => !hidden.some((secret) => within(secret, path)));
  const cwd = real(options.cwd) ?? options.cwd;
  const invocation = buildOsSandboxInvocation(kind, { profile: 'trial', cwd, writable, readOnly, hidden }, argv);
  return {
    ok: true, executable: invocation.executable, args: invocation.args, env,
    containment: { osSandbox: kind, envScrubbed: true, staticCheck: options.staticCheck, detail: `${kind === 'macos-sandbox-exec' ? 'sandbox-exec' : 'bubblewrap'}: no network, writes only to the job directory, home/temp/data roots hidden except the interpreter and the job directory.` },
  };
}

/** containCadCommand for the live (async) path: the one-time sandbox and interpreter probes run off the
 *  event loop first, so building the command itself never blocks. */
export async function containCadCommandAsync(python: string, args: string[], options: { cwd: string; writable: string[]; readOnly?: string[]; env: Record<string, string>; staticCheck: boolean }): Promise<CadChildCommand> {
  if (await cadOsSandboxAsync()) await pythonReadRootsAsync(python, []);
  return containCadCommand(python, args, options);
}

/**
 * Solomon UNIVERSAL BUILDER — the operator's acceptance tests stay the operator's
 * (SOLOMON_UNIVERSAL_BUILDER.md §3.4: the model is never its own examiner).
 *
 * The acceptance tests are the proof. Three things keep the model from rewriting that proof:
 *
 *   1. WRITES   a model edit or file write to an acceptance test — or to a path that would stand in
 *               for it (Python's importer prefers a package dir `tests/test_x/`, an extension module
 *               `tests/test_x.*.so` or a cached `tests/__pycache__/test_x.*` over `tests/test_x.py`),
 *               or to the test package's `__init__.py` the scaffold wrote, or (python) to a module named
 *               like a standard-library one at the copy root or beside a test (`unittest.py` would be
 *               the test runner itself) — is REFUSED before it is applied, and reported. (Rewriting a
 *               test with identical content is a harmless no-op.) Rust's equivalent — a Cargo.toml that
 *               points a test target at another file — is cargo-layout.ts.
 *   2. BEFORE   every acceptance / suite run, every staged test is verified byte-for-byte: a regular
 *               file, reached through real directories (no symlink on the way), no shadow beside it and
 *               (python) no standard-library stand-in at the root or beside it. Anything else is
 *               restored / removed first.
 *   3. AFTER    every run it is verified again: python / go / rust code under test runs with the file
 *               system unconfined and may rewrite the tests WHILE it runs. Such a run proves nothing —
 *               the caller counts it as a FAILED attempt — and the tests are restored before the next.
 *
 * Restoring never follows a symlink: a planted link (at the file or any directory on its path) is
 * removed, not written through. Paths are compared normalised and case-insensitively (a case-
 * insensitive file system would let `Tests/Test_X.py` overwrite `tests/test_x.py`).
 */

import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, posix, resolve, sep } from 'node:path';
import { readRegularFile, spawnContainedProcess } from './contained-runner.js';
import type { StackId } from './target-stack.js';

export interface ProtectedFile {
  path: string;
  content: string;
}

/** `./tests//x.py`, `tests\\x.py`, `/tests/x.py` → `tests/x.py` (normalised, no leading slash). */
export function normalizeRelPath(path: string): string {
  const cleaned = posix.normalize(String(path ?? '').replace(/\\/g, '/').trim()).replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  return cleaned === '.' ? '' : cleaned;
}

const key = (path: string): string => normalizeRelPath(path).toLowerCase();
const dirOf = (path: string): string => { const d = posix.dirname(normalizeRelPath(path)); return d === '.' ? '' : d; };
const within = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);
const pyStem = (path: string): string | null => /^(.+)\.py$/i.exec(posix.basename(normalizeRelPath(path)))?.[1] ?? null;

/**
 * The files to protect for a build: every acceptance test, plus (python) the `__init__.py` the
 * scaffold wrote in an acceptance test's directory — code there runs before the test module does.
 */
export function protectedFilesFor(stack: StackId, acceptance: ProtectedFile[], scaffold: ProtectedFile[]): ProtectedFile[] {
  const out = new Map<string, ProtectedFile>();
  for (const file of acceptance) out.set(key(file.path), { path: normalizeRelPath(file.path), content: file.content });
  if (stack === 'python') {
    for (const file of acceptance) {
      const init = scaffold.find((s) => key(s.path) === key(within(dirOf(file.path), '__init__.py')));
      if (init && !out.has(key(init.path))) out.set(key(init.path), { path: normalizeRelPath(init.path), content: init.content });
    }
  }
  return Array.from(out.values());
}

/** Is `path` one of the protected files (normalised, case-insensitive)? */
export function isProtectedPath(protectedFiles: ProtectedFile[], path: string): boolean {
  const k = key(path);
  return protectedFiles.some((f) => key(f.path) === k);
}

/**
 * Python 3 standard-library top-level module names: CPython 3.11's `sys.stdlib_module_names`, complete
 * (checked name for name against a 3.11 interpreter by test:universal-builder). A module or package of one
 * of these names at the working-copy root (first on sys.path under `python3 -m unittest`) or beside an
 * acceptance test (on sys.path under `unittest discover -s <dir>`) would be imported in place of the
 * standard library's — `unittest.py` in place of the test runner itself. This static list is only the
 * FALLBACK: a build uses the target interpreter's own list (pythonStdlibModules), so a newer Python's
 * added modules are covered and its removed ones are not refused.
 */
export const PYTHON_STDLIB_MODULES: ReadonlySet<string> = new Set((
  '__future__ _abc _aix_support _ast _asyncio _bisect _blake2 _bootsubprocess _bz2 _codecs _codecs_cn ' +
  '_codecs_hk _codecs_iso2022 _codecs_jp _codecs_kr _codecs_tw _collections _collections_abc _compat_pickle ' +
  '_compression _contextvars _crypt _csv _ctypes _curses _curses_panel _datetime _dbm _decimal _elementtree ' +
  '_frozen_importlib _frozen_importlib_external _functools _gdbm _hashlib _heapq _imp _io _json _locale ' +
  '_lsprof _lzma _markupbase _md5 _msi _multibytecodec _multiprocessing _opcode _operator _osx_support ' +
  '_overlapped _pickle _posixshmem _posixsubprocess _py_abc _pydecimal _pyio _queue _random _scproxy _sha1 ' +
  '_sha256 _sha3 _sha512 _signal _sitebuiltins _socket _sqlite3 _sre _ssl _stat _statistics _string ' +
  '_strptime _struct _symtable _thread _threading_local _tkinter _tokenize _tracemalloc _typing _uuid ' +
  '_warnings _weakref _weakrefset _winapi _zoneinfo abc aifc antigravity argparse array ast asynchat ' +
  'asyncio asyncore atexit audioop base64 bdb binascii bisect builtins bz2 cProfile calendar cgi cgitb chunk ' +
  'cmath cmd code codecs codeop collections colorsys compileall concurrent configparser contextlib ' +
  'contextvars copy copyreg crypt csv ctypes curses dataclasses datetime dbm decimal difflib dis distutils ' +
  'doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ' +
  'ftplib functools gc genericpath getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html ' +
  'http idlelib imaplib imghdr imp importlib inspect io ipaddress itertools json keyword lib2to3 linecache ' +
  'locale logging lzma mailbox mailcap marshal math mimetypes mmap modulefinder msilib msvcrt ' +
  'multiprocessing netrc nis nntplib nt ntpath nturl2path numbers opcode operator optparse os ossaudiodev ' +
  'pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix posixpath pprint profile ' +
  'pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue quopri random re readline reprlib ' +
  'resource rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtpd smtplib ' +
  'sndhdr socket socketserver spwd sqlite3 sre_compile sre_constants sre_parse ssl stat statistics string ' +
  'stringprep struct subprocess sunau symtable sys sysconfig syslog tabnanny tarfile telnetlib tempfile ' +
  'termios textwrap this threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty ' +
  'turtle turtledemo types typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser ' +
  'winreg winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo'
).split(/\s+/).map((name) => name.toLowerCase()));

export interface PythonStdlibList {
  /** Lower-cased top-level standard-library module names. */
  modules: ReadonlySet<string>;
  /** `interpreter`: the target interpreter's own sys.stdlib_module_names; `static-fallback`: PYTHON_STDLIB_MODULES. */
  source: 'interpreter' | 'static-fallback';
  interpreter: string | null;
  /** The interpreter's version (null for the fallback). */
  version: string | null;
  /** Where the list came from, or why the fallback was used. */
  detail: string;
}

/** Prints the interpreter's version, then its standard-library module names (NO_LIST before 3.10). Trusted: nothing from a working copy. */
const PYTHON_STDLIB_PROBE = "import sys\nprint(sys.version.split()[0])\nnames = getattr(sys, 'stdlib_module_names', None)\nprint('NO_LIST' if names is None else '\\n'.join(sorted(names)))\n";

const stdlibCache = new Map<string, PythonStdlibList>();

/**
 * The standard-library module names of the interpreter a build will run (`sys.stdlib_module_names`), read
 * once per interpreter path by running it contained (isolated mode, no site, a private empty temp dir as its
 * cwd — no working copy and no model code involved). Falls back to the static CPython 3.11 list, saying so,
 * when there is no interpreter, it predates the list (< 3.10), or it answers with anything but a list of
 * module names.
 */
export async function pythonStdlibModules(interpreter: string | null): Promise<PythonStdlibList> {
  const fallback = (why: string): PythonStdlibList => ({ modules: PYTHON_STDLIB_MODULES, source: 'static-fallback', interpreter, version: null, detail: `static CPython 3.11 list (${PYTHON_STDLIB_MODULES.size} names): ${why}` });
  if (!interpreter) return fallback('no python interpreter was found');
  const cached = stdlibCache.get(interpreter);
  if (cached) return cached;
  const dir = mkdtempSync(join(tmpdir(), 'solomon-py-stdlib-'));
  let list: PythonStdlibList;
  try {
    const run = await spawnContainedProcess([interpreter, '-I', '-S', '-B', '-c', PYTHON_STDLIB_PROBE], {
      cwd: dir, env: { HOME: dir, TMPDIR: dir, PATH: Array.from(new Set([dirname(interpreter), '/usr/bin', '/bin'])).join(delimiter), LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }, timeoutMs: 20_000,
    });
    const lines = run.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
    const [version, ...names] = lines;
    if (run.timedOut || run.error || run.status !== 0) list = fallback(`${interpreter} could not report its module list (${run.error ?? (run.timedOut ? 'timed out' : `exit ${run.status ?? run.signal}`)})`);
    else if (names.length === 1 && names[0] === 'NO_LIST') list = fallback(`${interpreter} (Python ${version}) predates sys.stdlib_module_names`);
    else if (names.length < 100 || !names.every((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) || !['sys', 'os', 'unittest'].every((n) => names.includes(n))) list = fallback(`${interpreter} answered something that is not a standard-library module list`);
    else list = { modules: new Set(names.map((n) => n.toLowerCase())), source: 'interpreter', interpreter, version: version ?? null, detail: `sys.stdlib_module_names of ${interpreter} (Python ${version}): ${names.length} names` };
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  // A fallback is not cached: the next build asks the interpreter again.
  if (list.source === 'interpreter') stdlibCache.set(interpreter, list);
  return list;
}

/** Test seam: forget the per-interpreter module lists. */
export function resetPythonStdlibCache(): void {
  stdlibCache.clear();
}

/** The module a file name would be imported as (`json.py`, `json.pyc`, `json.cpython-311-x86_64-linux-gnu.so` → `json`), or null. */
const pythonModuleFile = (name: string): string | null => /^([A-Za-z_][A-Za-z0-9_]*)\.(?:[^.]+\.)*(?:py|pyc|pyo|pyw|pyd|so)$/i.exec(name)?.[1]?.toLowerCase() ?? null;

/** Directories whose modules Python may import ahead of the standard library: the copy root, and each acceptance test's directory. */
const stdlibShadowDirs = (protectedFiles: ProtectedFile[]): Set<string> => new Set(['', ...protectedFiles.map((f) => dirOf(f.path).toLowerCase())]);

/** Is `rel` (normalised, lower-case) a protected file, or a directory on the way to one? */
const holdsProtected = (protectedFiles: ProtectedFile[], rel: string): boolean => protectedFiles.some((f) => key(f.path) === rel || key(f.path).startsWith(`${rel}/`));

/** The standard-library module `k` (a normalised lower-case path) would stand in for, or null. */
function stdlibShadowOf(protectedFiles: ProtectedFile[], k: string, stdlib: ReadonlySet<string>): string | null {
  if (holdsProtected(protectedFiles, k)) return null;
  for (const dir of stdlibShadowDirs(protectedFiles)) {
    const rest = dir ? (k.startsWith(`${dir}/`) ? k.slice(dir.length + 1) : null) : k;
    if (rest === null) continue;
    const parts = rest.split('/');
    // `<dir>/json.py` (a module), or anything under `<dir>/json/` (a package once it has an __init__ — the
    // model has no reason to write there at all).
    const asModule = parts.length === 1 ? pythonModuleFile(parts[0]) : null;
    if (asModule && stdlib.has(asModule)) return asModule;
    if (parts.length >= 2 && stdlib.has(parts[0]) && !holdsProtected(protectedFiles, within(dir, parts[0]))) return parts[0];
  }
  return null;
}

/**
 * Why a model write to `path` is refused (null when it may go ahead). `content`, when given, lets an
 * identical rewrite of a protected file through as the no-op it is. `stdlib`: the target interpreter's
 * standard-library module names (pythonStdlibModules); the static fallback list when omitted.
 */
export function refuseProtectedWrite(stack: StackId, protectedFiles: ProtectedFile[], path: string, content?: string, stdlib: ReadonlySet<string> = PYTHON_STDLIB_MODULES): string | null {
  const k = key(path);
  const hit = protectedFiles.find((f) => key(f.path) === k);
  if (hit) return content !== undefined && content === hit.content ? null : `${normalizeRelPath(path)} is the operator's acceptance test (or its test package); the model may not write it.`;
  if (stack !== 'python') return null;
  for (const file of protectedFiles) {
    const stem = pyStem(file.path);
    if (!stem || stem === '__init__') continue;
    const dir = dirOf(file.path).toLowerCase();
    const s = stem.toLowerCase();
    const base = within(dir, s);
    const shadows = k === base || k.startsWith(`${base}/`) || (dirOf(k) === dir && posix.basename(k).startsWith(`${s}.`)) || k.startsWith(`${within(dir, '__pycache__')}/${s}.`);
    if (shadows) return `${normalizeRelPath(path)} would stand in for the operator's acceptance test ${file.path} when Python imports it; the model may not write it.`;
  }
  const shadowed = stdlibShadowOf(protectedFiles, k, stdlib);
  if (shadowed) return `${normalizeRelPath(path)} would be imported in place of the standard library's ${shadowed}${shadowed === 'unittest' ? ' (the test runner itself)' : ''}; the model may not write it (put project code under its own package).`;
  return null;
}

/** Entries in the copy that would be imported in place of a standard-library module (`stdlib`: see pythonStdlibModules). lstat-based. */
function pythonStdlibShadows(copyPath: string, files: ProtectedFile[], stdlib: ReadonlySet<string>): Array<{ path: string; module: string }> {
  const out: Array<{ path: string; module: string }> = [];
  for (const dir of stdlibShadowDirs(files)) {
    let names: string[];
    try { names = readdirSync(join(copyPath, dir)); } catch { continue; }
    for (const name of names) {
      const rel = within(dir, name);
      if (holdsProtected(files, rel.toLowerCase())) continue;
      let st;
      try { st = lstatSync(join(copyPath, rel)); } catch { continue; }
      const asFile = pythonModuleFile(name);
      if (asFile && stdlib.has(asFile)) { out.push({ path: rel, module: asFile }); continue; }
      if (!stdlib.has(name.toLowerCase())) continue;
      // A symlink under a standard-library name could be a package; a real directory is one once it has an __init__.
      if (st.isSymbolicLink()) { out.push({ path: rel, module: name.toLowerCase() }); continue; }
      if (!st.isDirectory()) continue;
      let inner: string[] = [];
      try { inner = readdirSync(join(copyPath, rel)); } catch { /* unreadable */ }
      if (inner.some((n) => pythonModuleFile(n) === '__init__')) out.push({ path: rel, module: name.toLowerCase() });
    }
  }
  return out;
}

/** Python entries beside a protected test that would be imported in its place. */
function pythonShadows(copyPath: string, file: ProtectedFile): string[] {
  const stem = pyStem(file.path);
  if (!stem || stem === '__init__') return [];
  const dir = dirOf(file.path);
  const out: string[] = [];
  const list = (rel: string): string[] => { try { return readdirSync(join(copyPath, rel)); } catch { return []; } };
  for (const name of list(dir)) {
    if (name.toLowerCase() === posix.basename(file.path).toLowerCase()) continue;
    if (name.toLowerCase() === stem.toLowerCase() || name.toLowerCase().startsWith(`${stem.toLowerCase()}.`)) out.push(within(dir, name));
  }
  for (const name of list(within(dir, '__pycache__'))) {
    if (name.toLowerCase().startsWith(`${stem.toLowerCase()}.`)) out.push(within(within(dir, '__pycache__'), name));
  }
  return out;
}

/** An absolute path for `rel` inside the copy (throws on an escape — protected paths are operator-supplied and pre-validated). */
function inside(copyPath: string, rel: string): string {
  const root = resolve(copyPath);
  const target = resolve(root, rel);
  if (target !== root && !target.startsWith(root + sep)) throw new Error(`${rel} escapes the working copy.`);
  return target;
}

/**
 * What is wrong with the staged protected files (empty = every one is exactly as the operator wrote it).
 * lstat-based: nothing is followed. `stdlib` as for refuseProtectedWrite.
 */
export function verifyProtectedFiles(stack: StackId, copyPath: string, files: ProtectedFile[], stdlib: ReadonlySet<string> = PYTHON_STDLIB_MODULES): string[] {
  const problems: string[] = [];
  for (const file of files) {
    const parts = normalizeRelPath(file.path).split('/');
    let current = resolve(copyPath);
    let broken = false;
    for (const part of parts.slice(0, -1)) {
      current = join(current, part);
      let st;
      try { st = lstatSync(current); } catch { problems.push(`${file.path}: its directory ${part}/ is missing`); broken = true; break; }
      if (st.isSymbolicLink()) { problems.push(`${file.path}: its directory ${part}/ was replaced by a symlink`); broken = true; break; }
      if (!st.isDirectory()) { problems.push(`${file.path}: its directory ${part}/ was replaced by a file`); broken = true; break; }
    }
    if (broken) continue;
    const target = join(current, parts[parts.length - 1]);
    let st;
    try { st = lstatSync(target); } catch { problems.push(`${file.path}: deleted`); continue; }
    if (st.isSymbolicLink()) { problems.push(`${file.path}: replaced by a symlink`); continue; }
    if (!st.isFile()) { problems.push(`${file.path}: replaced by something that is not a regular file`); continue; }
    if (st.nlink > 1) problems.push(`${file.path}: hard-linked to another file`);
    const text = readRegularFile(target, Math.max(2 * 1024 * 1024, Buffer.byteLength(file.content) + 1));
    if (text !== file.content) problems.push(`${file.path}: its content was changed`);
    if (stack === 'python') for (const shadow of pythonShadows(copyPath, file)) problems.push(`${file.path}: ${shadow} would be imported in its place`);
  }
  if (stack === 'python') {
    for (const s of pythonStdlibShadows(copyPath, files, stdlib)) problems.push(`${s.path} would be imported in place of the standard library's ${s.module}${s.module === 'unittest' ? ' (the test runner itself)' : ''}`);
  }
  return problems;
}

/** Put every protected file back exactly as the operator wrote it (removing planted links / shadows, never following them). */
export function restoreProtectedFiles(stack: StackId, copyPath: string, files: ProtectedFile[], stdlib: ReadonlySet<string> = PYTHON_STDLIB_MODULES): void {
  for (const file of files) {
    const rel = normalizeRelPath(file.path);
    const parts = rel.split('/');
    let current = resolve(copyPath);
    for (const part of parts.slice(0, -1)) {
      current = join(current, part);
      let st = null;
      try { st = lstatSync(current); } catch { /* missing */ }
      if (st && !st.isDirectory()) rmSync(current, { force: true }); // a symlink or a file where a directory belongs: remove the link itself
      if (!st || !st.isDirectory()) mkdirSync(current);
    }
    const target = inside(copyPath, rel);
    let st = null;
    try { st = lstatSync(target); } catch { /* missing */ }
    // Always a FRESH file: whatever is there is removed first — even a regular file, which could be a hard link
    // the unconfined code made to a file outside the copy (writing into it would write that outside file).
    if (st) rmSync(target, { recursive: st.isDirectory(), force: true });
    writeFileSync(target, file.content, { encoding: 'utf8', flag: 'wx' });
    if (stack === 'python') for (const shadow of pythonShadows(copyPath, file)) rmSync(inside(copyPath, shadow), { recursive: true, force: true });
  }
  // rmSync removes a symlink itself, never its target.
  if (stack === 'python') for (const s of pythonStdlibShadows(copyPath, files, stdlib)) rmSync(inside(copyPath, s.path), { recursive: true, force: true });
}

#!/usr/bin/env node
// Make room on a Mac, so that Kingmaker can be built. One file, no dependencies, Node 22 or newer: it also works fetched
// alone into the home folder. docs/OWNER-MAC-RELEASE.md says how to use it.
//
//   node ~/make-room.mjs          look, ask once in a window with buttons, and remove only what "Make room" says yes to
//   node ~/make-room.mjs --look   look, print the list, change nothing
//
// It takes only what a program made and can make or fetch again, and only with proof on the disk: the maker's own marks, a
// seal, a checksum. A name alone proves nothing. What fails any part of its proof is left alone, and the list says why.
// It never takes what somebody made, keys, models, app data, anything in Applications, or anything out of a project with
// work that is not saved or not pushed.
//
// whyNot() holds these rules. It is asked when a folder is found, and once more just before that folder goes. A folder is
// first set aside under another name, then macOS says what is open, and only then it is removed.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, closeSync, createReadStream, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync,
  readdirSync, readlinkSync, realpathSync, renameSync, rmdirSync, statSync, statfsSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

/** What `mac-release.mjs check` asks for: less when a Kingmaker is in Applications (`kept`) than on a Mac without one
 *  (`first`). Older release scripts ask for a fixed number, which is read from them; `unknown` is the most it ever was. */
const NEED_GB = Object.freeze({ kept: 12, first: 16, unknown: 20 });
/** A little more is aimed at, because the Mac itself uses some up before the build looks. */
const SPARE = 2e9;
/** Published apps by the hash codesign shows for them (CDHash). It covers every file in the app, so an app with one of these
 *  and a whole seal is the one on GitHub, to the byte. Apple's ticket in each release, Contents/CodeResources, begins with
 *  it. Copies of older releases, from before Apple's tickets, are left alone. */
export const PUBLISHED = Object.freeze({
  '4.5.3': '2e483cadb6b7b8bece53446d7a32e901353f748b',
  '4.6.0': 'c9251bbe7057ca6180f7839523396f9d255a4c3a',
  '4.6.1': '8a83ca28266e38cce5398434859f198039903545',
  '4.6.3': '6a15d647fcb46e01ca0bce51e513693865e88640',
});
/** What can go, the safest first. A later group is only offered when the ones before it are not clearly enough. */
const GROUPS = Object.freeze({
  again: 'Left over from the last time this ran and was cut off.',
  downloads: 'Downloads that developer tools keep. They fetch them again when needed.',
  build: 'Build leftovers. The next build makes them again.',
  kingmaker: 'Spare copies of Kingmaker. Each is also on GitHub or beside it, and the installed one stays.',
  packages: 'Code packages of projects not used for three weeks. One command (npm ci) brings them back.',
  recent: 'Build leftovers of projects used in the last two weeks. Their next build takes longer.',
});
const STOP = 'Stop', LIST = 'Show the list', GO = 'Make room';
const DAY = 86_400_000, NOTE = 'agreed.jsonl', LIST_FILE = 'make-room-list.txt', FIRST_LINE = 'Making room on this Mac';

const UNREADABLE = 'It could not be read completely.', REFUSED = 'macOS did not allow it.', CLOSED = 'macOS did not let this look into it.';
const OPEN = 'Something in it is open.', HISTORY = 'A project with its own history is in it.', LINKED = 'A package in it is a link.';
const GIT_SILENT = 'Git could not say whether the work around it is saved.';

// ---- What may never go ----

const KEY = /\.(pem|key|p8|p12|pfx|jks|keystore|ppk|kdbx|gpg|age)$|^id_(rsa|dsa|ecdsa|ed25519)/i;
/** The same by what a file is called. Only for the folders around something: build folders are full of names like these. */
const KEY_NAME = /(private|signing|issuer|release|secret|master|identity)[-_. ]?(key|seed)/i;
const MODEL = /\.(gguf|ggml|safetensors|mlmodelc?|mlpackage|onnx|ckpt|pth?|tflite)$/i;
const DATA = /\.(sqlite3?|db3?|mdb|realm)$/i;
const PRIVATE = /^\.?(identit(y|ies)|secrets?|(private[-_ ]?)?keys?|keychains?|credentials?|cert(s|ificates?)|vaults?|wallets?|backups?)$/i;
const BUNDLE = new RegExp(`\\.(${['app', 'framework', 'xcframework', 'bundle', 'xcarchive', 'photoslibrary', 'musiclibrary', 'tvlibrary', 'imovielibrary',
  'fcpbundle', 'logicx', 'sparsebundle', 'dsym', 'lproj', 'xcassets', 'playground', 'rtfd'].join('|')})$`, 'i');
/** Folders in the home folder that are not searched. Hidden ones are not searched either. */
const OFF = /^(Library|Applications|Movies|Music|Pictures|Public)$/i;
/** Folders that hold everything: a key lying in one of them does not make all the rest private. */
const WIDE = new Set(['Desktop', 'Documents', 'Downloads', 'Developer']);
/** The only paths in Library and in hidden folders of the home folder that may ever go. */
const KNOWN = [
  /^\.npm\/_cacache$/, /^\.cache\/uv$/, /^go\/pkg\/mod$/, /^\.cargo\/registry\/(src|cache)\/index\.crates\.io-[0-9a-f]{16}$/,
  /^Library\/Caches\/Homebrew\/downloads$/, /^Library\/Caches\/go-build\/[0-9a-f]{2}$/, /^Library\/Caches\/pip\/http(-v2)?$/,
  /^Library\/Caches\/Kingmaker Installer\/v\d+\.\d+\.\d+\/parts$/, /^\.kingmaker-make-room-[A-Za-z0-9]{6}$/,
  /^Library\/Developer\/Xcode\/DerivedData\/[^/]+-[a-z]{28}\/(Build\/Intermediates|Index)\.noindex$/,
];

/** Why nothing may ever be taken from this path, whatever is in it, or null. */
export function forbidden(path, home) {
  const rel = relative(home, path), parts = rel.split('/'), last = parts.at(-1);
  if (!rel || rel.startsWith('..') || rel.startsWith('/')) return 'It is not in your home folder.';
  if (/[\x00-\x1f\\]/.test(rel)) return 'Its name has signs in it that this cannot check.'; // lsof spells them in its own way
  if (KNOWN.some((k) => k.test(rel))) return null;
  if (parts.length < 2) return 'It is one of your main folders.';
  if (parts[0].startsWith('.') || OFF.test(parts[0]) || /^go\/(pkg|bin)(\/|$)/.test(rel) || parts.includes('.git')) return 'It is in a folder this never touches.';
  if (parts.some((p) => PRIVATE.test(p))) return 'It is in a folder that keeps private things.';
  if (parts.slice(0, -1).some((p) => BUNDLE.test(p)) || (BUNDLE.test(last) && last !== 'Kingmaker.app')) return 'It is part of an app or a library.';
  return null;
}

// ---- Small helpers ----

/** Run a program. Never throws: { ok, code, out, err }. code is a number only when the program ended by itself. */
export function shell(cmd, args, { cwd, env = process.env, timeout = 60_000 } = {}) {
  return new Promise((done) => {
    execFile(cmd, args, { cwd, env, timeout, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' }, (error, out, err) => {
      done({ ok: !error, code: error ? error.code : 0, out: String(out ?? ''), err: String(err || error?.message || '') });
    });
  });
}
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
let breath = 0;
/** Lets the moving line move. Loops over many files wait for this; it only takes time every 50 ms. */
const breathe = () => (Date.now() - breath < 50 ? null : new Promise((r) => { setImmediate(() => { breath = Date.now(); r(); }); }));

/** lstat, so a link is seen as a link. null when there is nothing. */
const stat = (path, options) => { try { return lstatSync(path, options); } catch { return null; } };
const isDir = (path) => Boolean(stat(path)?.isDirectory());
const isFile = (path) => Boolean(stat(path)?.isFile());
/** Disk and number of a file or folder: the same two mean the very same one, whatever its name is. */
const idOf = (path) => { const s = stat(path, { bigint: true }); return s && `${s.dev}:${s.ino}`; };
const under = (parent, path) => path === parent || path.startsWith(`${parent}/`);
/** The names in a folder, without what Finder leaves in it. null when it cannot be read. */
const namesIn = (dir) => { try { return readdirSync(dir).filter((n) => n !== '.DS_Store' && n !== '.localized'); } catch { return null; } };
const foldersIn = (dir) => (namesIn(dir) ?? []).map((n) => join(dir, n)).filter(isDir);
/** Everything below a folder, one by one: { name, path, dir }. Links are not followed, nor folders that `skip` says yes to. */
async function* below(top, skip = () => false) {
  const rest = [top];
  while (rest.length) {
    const at = rest.pop();
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, e.name), dir = e.isDirectory();
      if (dir && skip(e.name, path)) continue;
      if (dir) rest.push(path);
      yield { name: e.name, path, dir };
    }
    await breathe();
  }
}
/** When a file was last written or changed in any way. An old date that was set by hand does not hide a change. */
const written = (s) => Math.max(s.mtimeMs, s.ctimeMs);
/** The newest date of these paths and of what lies directly in them. */
function newest(paths) {
  let at = 0;
  for (const p of paths) for (const q of [p, ...(namesIn(p) ?? []).map((n) => join(p, n))]) at = Math.max(at, stat(q)?.mtimeMs ?? 0);
  return at;
}
/** The beginning of a real file (not of a link to one) as text, or ''. */
function begins(file, bytes = 4096) {
  if (!isFile(file)) return '';
  const fd = openSync(file, 'r'), b = Buffer.alloc(bytes);
  try { return b.toString('utf8', 0, readSync(fd, b, 0, bytes, 0)); } finally { closeSync(fd); }
}
const jsonIn = (file) => { try { return isFile(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; } catch { return null; } };
const chunks = (file) => createReadStream(file, { highWaterMark: 1 << 22 });

const whole = (bytes) => { const n = Math.round(bytes / 1e9); return n < 1 ? 'under 1 GB' : `${n} GB`; };
const upTo = (bytes) => (bytes < 5e8 ? 'under 1 GB' : `up to ${whole(bytes)}`);
const fine = (bytes) => (bytes >= 1e8 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
const down = (bytes) => `${Math.floor(bytes / 1e9)} GB`;
const up = (bytes) => `${Math.ceil(bytes / 1e9)} GB`;
const sum = (items) => items.reduce((n, i) => n + (i.size ?? 0), 0);

/** Keeps an answer until the cache is emptied, which happens before every last look. */
const once = (mac, key, find) => { if (!mac.cache.has(key)) mac.cache.set(key, find()); return mac.cache.get(key); };
async function eachOf(items, work, atOnce = 4) {
  const rest = [...items];
  await Promise.all(Array.from({ length: atOnce }, async () => { while (rest.length) await work(rest.shift()); }));
}
/** One line in Terminal that keeps moving, so that a long look does not seem to hang. */
function liveLine(out = process.stdout) {
  const began = Date.now(); let text = '', turn = 0, timer = null;
  const draw = () => {
    const line = `${'|/-\\'[turn++ % 4]} ${text}, ${Math.round((Date.now() - began) / 1000)} s`;
    out.write(`\r\x1b[2K${line.slice(0, (out.columns || 80) - 1)}`);
  };
  return {
    say(t) { text = t; if (out.isTTY) { timer ??= setInterval(draw, 150); draw(); } },
    clear() { if (timer) { clearInterval(timer); timer = null; out.write('\r\x1b[2K'); } },
  };
}

// ---- Asking the Mac ----

const PLAIN_ENV = { ...process.env, LC_ALL: 'en_US.UTF-8' };
const GIT_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C',
};
/** Every path a program has open, at most `age` old, without what this script and its helpers have open themselves.
 *  null when the answer cannot be trusted: this script must be in it. */
function openPaths(mac, age = 20_000) {
  if (mac.opened && Date.now() - mac.opened.at < age) return mac.opened.paths;
  const ask = mac.run('/usr/sbin/lsof', ['-w', '-nP', '-F', 'pRn'], { timeout: 120_000, env: PLAIN_ENV });
  const paths = ask.then((r) => {
    const found = []; let own = false, seen = false;
    for (const line of r.out.split('\n')) {
      if (line[0] === 'p') { own = line === `p${process.pid}`; seen ||= own; }
      else if (line === `R${process.pid}`) own = true;
      else if (!own && line.startsWith('n/')) found.push(line.slice(1).replace(/^\/System\/Volumes\/Data(?=\/)/, ''));
    }
    return seen && typeof r.code === 'number' ? found : null;
  });
  mac.opened = { at: Date.now(), paths };
  return paths;
}
/** lsof writes unusual letters as \xNN, so a path is looked for in both ways. */
function isOpen(open, path) {
  const coded = [...Buffer.from(path)].map((b) => (b < 32 || b > 126 ? `\\x${b.toString(16).padStart(2, '0')}` : String.fromCharCode(b))).join('');
  return [...new Set([path, coded])].some((way) => { const inside = `${way}/`; return open.some((p) => p === way || p.startsWith(inside)); });
}
/** The command lines of all other programs, without what this script and the shell around it are, or null when the answer
 *  cannot be trusted: this script must be in it. */
const programs = (mac) => once(mac, 'programs', async () => {
  // One -o for each column: a Mac takes everything after the first "=" as the heading of that column.
  const r = await mac.run('/bin/ps', ['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command='], { timeout: 30_000, env: PLAIN_ENV });
  const all = r.out.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map(([, pid, parent, line]) => ({ pid: Number(pid), parent: Number(parent), line }));
  return r.ok && all.some((p) => p.pid === process.pid) ? all.filter((p) => ![process.pid, process.ppid].includes(p.pid) && p.parent !== process.pid).map((p) => p.line) : null;
});
/** Why now is a bad moment, or null when no program like this is running. */
async function running(mac, like, says) {
  const all = await programs(mac);
  return !all ? 'macOS could not say which programs are running.' : all.some((line) => like.test(line)) ? says : null;
}
const NPM_RUNS = /^npm (i|install|ci|add|update)(\s|$)/, PIP_RUNS = /(^|[\s/])pip[\d.]*\s+(install|download|wheel)(\s|$)/;
const CARGO_RUNS = /^(\S*\/)?(cargo|rustc|rustdoc)(\s|$)/, GO_RUNS = /^(\S*\/)?go\s/, BREW_RUNS = /\/Homebrew\/brew\.(sh|rb)(\s|$)/;
const XCODE_RUNS = /\/Contents\/MacOS\/Xcode(\s|$)|(^|\/)(xcodebuild|swift-build|XCBBuildService|SWBBuildService)(\s|$)/;
const INSTALLER_RUNS = /\/engine\.sh(\s|$)|Kingmaker Installer\.app\//;
const RELEASE_RUNS = /(mac-release|release-parts|release-gate|release-rehearsal)\.mjs|build-installer\.sh|(^|[\s/])notarytool(\s|$)/;

/** Where other disks are connected, or null when that is not known. */
const disks = (mac) => once(mac, 'disks', async () => {
  const r = await mac.run('/sbin/mount', []);
  return r.ok ? r.out.split('\n').map((l) => / on (\/.*) \([^()]*\)$/.exec(l)?.[1]).filter(Boolean) : null;
});

/** Git, only ever to look: it writes nothing and starts nothing in the project. */
const git = (mac, repo, ...args) => mac.run('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], { cwd: repo, env: GIT_ENV, timeout: 120_000 });
/** The project (git checkout) a path lies in: the nearest folder above it with a .git, or null. */
function projectAround(mac, path) {
  for (let d = dirname(path); under(mac.home, d); d = dirname(d)) if (stat(join(d, '.git'))) return d;
  return null;
}
/** Why a project counts as somebody's unfinished work, or null when all of it is saved and pushed. */
const unfinished = (mac, repo) => once(mac, `work ${repo}`, async () => {
  if (repo === mac.home) return 'Your home folder itself is a git project, and this does not look through all of it.';
  const top = await git(mac, repo, 'rev-parse', '--show-toplevel');
  const status = await git(mac, repo, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none');
  if (!top.ok || !status.ok || top.out.trim() !== repo) return GIT_SILENT;
  if (status.out.trim()) return 'The project around it has work that is not saved.';
  const aside = await git(mac, repo, 'rev-parse', '--verify', '--quiet', 'refs/stash');
  if (aside.ok) return 'The project around it has work that was set aside (a stash).';
  const ahead = await git(mac, repo, 'rev-list', '--max-count=1', 'HEAD', '--branches', '--not', '--remotes');
  if (aside.code !== 1 || !ahead.ok) return GIT_SILENT;
  return ahead.out.trim() ? 'The project around it has work that is not pushed.' : null;
});
/** Why git would miss this path, or null when git ignores all of it. */
async function missed(mac, repo, path) {
  const rel = relative(repo, path), kept = await git(mac, repo, '--literal-pathspecs', 'ls-files', '-z', '--', rel);
  if (!kept.ok) return GIT_SILENT;
  if (kept.out) return 'Git keeps files from it.';
  return (await git(mac, repo, 'check-ignore', '-q', '--', `./${rel}`)).ok ? null : 'Git does not ignore it.';
}
/** Both, for the project around a path. Outside git there is nothing to ask. */
async function inProject(mac, path) {
  const repo = projectAround(mac, path);
  return repo ? await unfinished(mac, repo) ?? await missed(mac, repo, path) : null;
}

/** Why what lies around a path keeps it safe: a key or somebody's data in any folder above it. */
function around(mac, path) {
  for (let d = dirname(path); d !== mac.home && under(mac.home, d); d = dirname(d)) {
    const names = once(mac, `names ${d}`, () => namesIn(d));
    if (!names) return UNREADABLE;
    if (names.includes('server') && isDir(join(d, 'server', 'data'))) return 'The folder around it keeps data (server/data).';
    if (!WIDE.has(relative(mac.home, d)) && names.some((n) => KEY.test(n) || KEY_NAME.test(n))) return 'A key lies in the folder around it.';
  }
  return null;
}
/** The first thing in a folder that must not go, by name only, or null. */
async function holds(dir) {
  for await (const { name } of below(dir)) {
    if (name === '.git') return HISTORY;
    if (KEY.test(name)) return 'It holds what looks like a key.';
    if (MODEL.test(name)) return 'It holds a model.';
    if (DATA.test(name)) return 'It holds data.';
  }
  return null;
}
/** The folder Kingmaker is released from, and the app or the download that another such folder may start from. */
function forRelease(mac, path) {
  if (mac.release && under(mac.release, path)) return true;
  const repo = projectAround(mac, path);
  return Boolean(repo && isFile(join(repo, 'scripts', 'mac-release.mjs')) && /^dist\/(app|from)(\/|$)/.test(relative(repo, path)));
}

/** Every reason to leave something alone, or null when it may go. Asked when it is found, and once more just before it goes. */
async function whyNot(mac, item) {
  for (const { path, id } of item.cuts) {
    const s = stat(path);
    if (!s) return 'It is not there any more.';
    if (s.isSymbolicLink()) return 'It is only a link to another place.';
    if (!(item.file ? s.isFile() : s.isDirectory()) || idOf(path) !== id) return 'Something else has taken its place.';
    if (s.dev !== mac.disk) return 'It is on another disk.';
    if (s.uid !== mac.uid) return 'It belongs to another account.';
    if (realpathSync.native(path) !== path) return 'A link leads to it.';
    const never = forbidden(path, mac.home); if (never) return never;
    if (forRelease(mac, path)) return 'A release still needs it.';
  }
  const near = item.known ? null : around(mac, item.path); if (near) return near;
  const connected = await disks(mac), open = await openPaths(mac), paths = item.cuts.map((c) => c.path);
  if (!connected) return 'macOS could not say which disks are connected.';
  if (connected.some((d) => paths.some((p) => under(p, d)))) return 'There is another disk inside it.';
  if (!open) return 'macOS could not say what is open.';
  if ([...paths, ...item.watch].some((p) => isOpen(open, p))) return OPEN;
  return item.prove();
}

// ---- What can go, and the proof for each ----

/**
 * One thing that could go. paths: exactly what is removed. watch: what must not be open besides. prove(): why not, or null.
 * clear(): the maker's own way to remove it, when there is a good one. known: in one of the KNOWN places. file: not a folder.
 */
const thing = ({ paths, watch = [], ...rest }) => ({ ...rest, watch, cuts: paths.map((path) => ({ path, id: idOf(path) })) });
const daysSince = (mac, at) => (mac.now() - at) / DAY;
const only = (dir, like, who) => ((namesIn(dir) ?? ['?']).every((n) => like.test(n)) ? null : `It holds something ${who} did not put there.`);
const notMarked = (who) => `${who} did not mark it as its own.`;

const CARGO_TAG = 'Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by cargo.\n';
/** A Rust build folder. Cargo calls these four folders internal; finished programs, docs and packages beside them stay. */
function rustFolder(mac, target) {
  const profile = (d) => isDir(join(d, '.fingerprint')) && isDir(join(d, 'deps'));
  const profiles = foldersIn(target).flatMap((d) => (profile(d) ? [d] : foldersIn(d).filter(profile)));
  const paths = profiles.flatMap((d) => ['.fingerprint', 'incremental', 'build', 'deps'].map((n) => join(d, n)).filter(isDir));
  const watch = profiles.flatMap((d) => ['.cargo-lock', '.cargo-build-lock', '.cargo-artifact-lock'].map((n) => join(d, n)));
  const item = thing({ group: 'build', path: target, paths, watch, async prove() {
    if (!begins(join(target, 'CACHEDIR.TAG')).startsWith(CARGO_TAG) || !isFile(join(target, '.rustc_info.json'))) return notMarked('Cargo');
    if (!isFile(join(dirname(target), 'Cargo.toml'))) return 'There is no project beside it.';
    const days = daysSince(mac, newest(paths)); if (days < 1) return 'It was used today.';
    item.group = days < 14 ? 'recent' : 'build';
    const why = await running(mac, CARGO_RUNS, 'A build is running.') ?? await inProject(mac, target); if (why) return why;
    for (const p of paths) { const held = await holds(p); if (held) return held; }
    return null;
  } });
  return item;
}

/** The packages npm installed for a project (node_modules). They go when `npm ci` brings back exactly the same. */
function npmPackages(mac, path) {
  const project = dirname(path), mark = join(path, '.package-lock.json');
  return thing({ group: 'packages', path, paths: [path], watch: [project], async prove() {
    const here = jsonIn(mark)?.packages, repo = projectAround(mac, path);
    if (!here) return notMarked('npm');
    if (!repo) return 'The project is not under git.';
    const file = ['package-lock.json', 'npm-shrinkwrap.json'].map((n) => join(project, n)).find(isFile), lock = file && jsonIn(file)?.packages;
    const kept = lock && await git(mac, repo, '--literal-pathspecs', 'ls-files', '--error-unmatch', '--', relative(repo, file));
    if (!kept?.ok || !isFile(join(project, 'package.json'))) return 'There is no lock file that git keeps.';
    const why = await unfinished(mac, repo) ?? await missed(mac, repo, path); if (why) return why;
    const dir = (await git(mac, repo, 'rev-parse', '--absolute-git-dir')).out.trim();
    if (daysSince(mac, newest([mark, file, join(dir, 'HEAD'), join(dir, 'logs', 'HEAD')])) < 21) return 'The project was used in the last three weeks.';
    if (await pointedAt(mac, project)) return POINTED;
    for (const [name, p] of Object.entries(here)) {
      const same = lock[name];
      if (!same || same.version !== p.version || same.integrity !== p.integrity) return 'It is not what the lock file says.';
      if (!same.inBundle && !String(same.resolved).startsWith('https://registry.npmjs.org/')) return 'It has a package that is not from npm\'s public server.';
    }
    return changedSince(mark, path, here);
  } });
}
/**
 * Why a folder of packages is not just as npm left it, or null: something npm did not put there, a link, a file newer than
 * npm's mark, or one written long after the rest of its package. npm writes a package in seconds and does not mend an old
 * one, so the last of these is somebody's own fix, even when npm ran again since.
 */
async function changedSince(mark, top, packages) {
  const limit = written(stat(mark)) + 5, shelves = [top], MORE = 'It holds something npm did not put there.', CHANGED = 'It was changed after npm made it.';
  while (shelves.length) {
    const shelf = shelves.pop(), found = [];
    for (const e of readdirSync(shelf, { withFileTypes: true })) {
      const p = join(shelf, e.name);
      if (e.name === '.DS_Store' || p === mark) continue;
      if (e.name === '.bin') { if (e.isDirectory() && readdirSync(p, { withFileTypes: true }).every((b) => b.isSymbolicLink())) continue; return MORE; }
      if (shelf === top && (e.name === '.cache' || e.name === '.vite')) { const held = await holds(p); if (held) return held; continue; }
      if (e.name.startsWith('@') && e.isDirectory()) found.push(...readdirSync(p).map((n) => join(p, n))); else found.push(p);
    }
    for (const p of found) {
      if (stat(p)?.isSymbolicLink()) return LINKED;
      if (!isDir(p) || !Object.hasOwn(packages, relative(dirname(top), p))) return MORE;
      let first = [Infinity, Infinity], last = [0, 0];
      for await (const f of below(p, (name, at) => name === 'node_modules' && shelves.push(at))) {
        if (f.name === '.git') return HISTORY;
        if (f.dir) continue;
        const s = stat(f.path); if (!s || written(s) > limit) return CHANGED;
        first = first.map((t, i) => Math.min(t, [s.mtimeMs, s.ctimeMs][i])); last = last.map((t, i) => Math.max(t, [s.mtimeMs, s.ctimeMs][i]));
        if (last.some((t, i) => t - first[i] > 600_000)) return CHANGED;
      }
    }
  }
  return null;
}
/** The same for the sources cargo unpacked: it writes .cargo-ok into each when it is done, and nothing may be newer. */
async function cratesChanged(dir) {
  for (const crate of foldersIn(dir)) {
    const ok = stat(join(crate, '.cargo-ok')); if (!ok?.isFile()) return 'Cargo did not finish unpacking all of it.';
    for await (const f of below(crate)) if (!f.dir && written(stat(f.path)) > written(ok) + 5) return 'It was changed after cargo unpacked it.';
  }
  return null;
}

/** A copy of Kingmaker outside Applications. It goes only when it is, to the byte, one that was published. */
function appCopy(mac, app) {
  const codesign = (...args) => mac.run('/usr/bin/codesign', [...args, app], { timeout: 600_000 });
  return thing({ group: 'kingmaker', path: app, paths: [app], async prove() {
    const name = await mac.run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')]);
    if (!name.ok || name.out.trim() !== 'com.ronininc.solghost') return 'It is not Kingmaker.';
    const signed = await codesign('-dv', '--verbose=4'), hash = signed.ok && /^CDHash=([0-9a-f]{40})$/m.exec(signed.err)?.[1];
    if (!hash || !Object.values(mac.published).includes(hash)) return 'It is a build of its own, not a published one, so it cannot be downloaded again.';
    const installed = mac.applications.map((d) => join(d, 'Kingmaker.app')).filter(existsSync).map((p) => realpathSync.native(p));
    if (!installed.some((p) => !under(app, p))) return 'No other Kingmaker is in Applications, so this may be the one you use.';
    if (daysSince(mac, Math.max(...[app, join(app, 'Contents')].map((p) => written(stat(p))))) < 3) return 'It was put there in the last three days.';
    const why = await running(mac, { test: (line) => line.includes(`${app}/`) }, 'It is running.') ?? (await pointedAt(mac, app) ? POINTED : await inProject(mac, app));
    return why ?? ((await codesign('--verify', '--deep', '--strict')).ok ? null : 'Its seal is broken: something in it was changed or added.');
  } });
}
/**
 * Does a service, the Dock, a shell setting, an assistant's tool list or a command start something in this folder? The files
 * are only searched for its path; nothing in them is kept or shown. Assistants also list every folder they ever worked in,
 * so there it only counts when the path goes on into the folder, or when a tool is told to work in it.
 */
async function pointedAt(mac, path) {
  const at = (rel) => join(mac.home, rel), support = 'Library/Application Support';
  const textOf = (files) => files.map((f) => { try { return statSync(f).size < 50e6 ? readFileSync(f, 'latin1') : ''; } catch { return ''; } }).join('\n');
  const starts = await once(mac, 'starts', async () => textOf([
    ...['.zshrc', '.zprofile', '.zshenv', '.bash_profile', '.bashrc', '.profile', '.pm2/dump.pm2', `${support}/Solomon/Chrome Connector/launch`, 'Library/Preferences/com.apple.dock.plist'].map(at),
    ...[at('Library/LaunchAgents'), '/Library/LaunchAgents', '/Library/LaunchDaemons'].flatMap((d) => (namesIn(d) ?? []).map((n) => join(d, n))),
  ]) + (await mac.run('/usr/bin/crontab', ['-l'])).out);
  const tools = once(mac, 'tools', () => textOf(['.claude.json', '.claude/settings.json', '.mcp.json', '.cursor/mcp.json', '.gemini/settings.json', '.codex/config.toml', '.config/zed/settings.json',
    '.codeium/windsurf/mcp_config.json', `${support}/Claude/claude_desktop_config.json`, `${support}/Code/User/mcp.json`].map(at)));
  const links = once(mac, 'links', () => {
    const dirs = new Set([...mac.applications, at('.local/bin'), at('bin'), '/usr/local/bin', '/opt/homebrew/bin', ...String(process.env.PATH ?? '').split(':').filter((d) => d.startsWith('/'))]);
    return [...dirs].flatMap((d) => (namesIn(d) ?? []).map((n) => join(d, n))).filter((l) => stat(l)?.isSymbolicLink()).map((l) => { try { return realpathSync.native(l); } catch { return ''; } });
  });
  const ways = [path, encodeURI(path), JSON.stringify(path).slice(1, -1), path.replace(mac.home, '~'), path.replace(mac.home, '$HOME')].map((w) => Buffer.from(w).toString('latin1'));
  const told = (way) => {
    for (let i = tools.indexOf(way); i >= 0; i = tools.indexOf(way, i + 1)) {
      const next = tools[i + way.length] ?? ' ', before = tools.slice(Math.max(0, i - 40), i);
      if (next === '/' || (/["'\s]/.test(next) && /(cwd|prefix|dir|directory|root|-C)["']?[\s:,=]+["']?$/i.test(before))) return true;
    }
    return false;
  };
  return ways.some((w) => starts.includes(w) || told(w)) || links.some((l) => under(path, l))
    || Object.entries(process.env).some(([k, v]) => /^(KINGMAKER|SOL_GHOST|SOLOMON)_/.test(k) && under(path, String(v)));
}
const POINTED = 'Something on this Mac starts from it.';

/** <app>.notarize.zip: the copy the release packs for Apple's check. Older releases never removed it. */
function packedCopy(mac, zip) {
  const app = zip.slice(0, -'.notarize.zip'.length);
  return thing({ group: 'kingmaker', file: true, path: zip, paths: [zip], async prove() {
    if (!isDir(app)) return 'The app is not beside it, so it may be the only copy.';
    return await running(mac, RELEASE_RUNS, 'A release is running.') ?? await inProject(mac, zip) ?? await isCopyOf(zip, app);
  } });
}
/** Why a zip is more than a second copy of the app beside it, or null. Reads the zip's own table and the app; unpacks nothing. */
export async function isCopyOf(zip, app) {
  const MORE = 'Something in it is not in the app beside it.', seen = new Set(), labels = [], table = zipTable(zip);
  if (!table) return UNREADABLE;
  for (let at = 0; at < table.length;) {
    if (table.length - at < 46 || table.readUInt32LE(at) !== 0x02014b50) return UNREADABLE;
    const length = table.readUInt16LE(at + 28), sum32 = table.readUInt32LE(at + 16), size = table.readUInt32LE(at + 24);
    const entry = table.toString('utf8', at + 46, at + 46 + length), name = entry.replace(/\/$/, ''), folder = entry !== name;
    at += 46 + length + table.readUInt16LE(at + 30) + table.readUInt16LE(at + 32);
    // ditto keeps the labels of a file (its extended attributes) in a small file "._name", beside it or below __MACOSX.
    const label = /^(?:__MACOSX\/)?((?:.*\/)?)\._([^/]+)$/.exec(entry);
    if (label) { labels.push(label[1] + label[2]); continue; }
    if (folder && under('__MACOSX', name)) continue;
    if (!under(basename(app), name) || name.split('/').includes('..')) return MORE;
    const path = join(dirname(app), name), s = stat(path);
    if (!s || folder !== s.isDirectory()) return MORE;
    if (s.isSymbolicLink()) { const to = Buffer.from(readlinkSync(path)); if (to.length !== size || crc32(to) !== sum32) return MORE; }
    else if (!folder) {
      if (!s.isFile() || s.size !== size) return MORE;
      let sum = 0; for await (const b of chunks(path)) sum = crc32(b, sum);
      if (sum !== sum32) return MORE;
    }
    seen.add(name); await breathe();
  }
  return seen.size && labels.every((l) => seen.has(l)) ? null : MORE;
}
/** The list of contents at the end of a zip, or null when it is not a whole zip. */
function zipTable(zip) {
  const fd = openSync(zip, 'r');
  try {
    const size = fstatSync(fd).size, tail = Buffer.alloc(Math.min(size, 66_000));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])); if (end < 0 || tail.length - end < 22) return null;
    const length = tail.readUInt32LE(end + 12), from = tail.readUInt32LE(end + 16); if (length > 1e8 || from + length > size) return null;
    const table = Buffer.alloc(length); return readSync(fd, table, 0, length, from) === length ? table : null;
  } finally { closeSync(fd); }
}

/** A big file in a dist folder: a part of a release or an installer. It goes when GitHub has the same bytes. */
function releaseFile(mac, path) {
  const NOT = 'GitHub does not have the same file.';
  return thing({ group: 'kingmaker', file: true, path, paths: [path], async prove() {
    const repo = projectAround(mac, path); if (!repo) return NOT;
    const why = await running(mac, RELEASE_RUNS, 'A release is running.') ?? await inProject(mac, path); if (why) return why;
    const url = (await git(mac, repo, 'config', '--get', 'remote.origin.url')).out.trim(), name = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1];
    if (!name) return NOT;
    mac.online[name] ??= mac.run('gh', ['api', `repos/${name}/releases?per_page=100`, '--paginate', '--jq', '.[] | select(.draft | not) | .assets[] | [.name, .size, .digest] | @tsv']);
    const answer = await mac.online[name]; if (!answer.ok) return 'GitHub could not be asked.';
    const { size } = stat(path), same = answer.out.split('\n').map((l) => l.split('\t')).filter(([n, bytes, digest]) => n === basename(path) && Number(bytes) === size && digest);
    if (!same.length) return NOT;
    const hash = createHash('sha256'); for await (const b of chunks(path)) hash.update(b);
    const digest = `sha256:${hash.digest('hex')}`; return same.some(([, , d]) => d === digest) ? null : NOT;
  } });
}

/** The places where developer tools keep what they can fetch or make again, each with the marks of its tool. */
function knownPlaces(mac) {
  const at = (rel) => join(mac.home, rel), caches = 'Library/Caches', found = [];
  const add = (rel, prove, more = {}) => {
    const path = at(rel); if (stat(path)) found.push(thing({ group: 'downloads', known: true, path, paths: [path], prove: () => prove(path), ...more }));
  };
  for (const n of namesIn(mac.home) ?? []) {
    if (!/^\.kingmaker-make-room-[A-Za-z0-9]{6}$/.test(n)) continue;
    add(n, async (d) => (agreedIn(d) ? running(mac, /(^|[\s/])make-room\.mjs(\s|$)/, 'This is still at work in another window.') : 'It only has the name of something this left behind.'),
      { group: 'again', note: (agreedIn(at(n)) ?? []).map((a) => a.from) });
  }
  // Tools started with npx run on from another folder beside it, so they do not mind.
  add('.npm/_cacache', async (d) => await running(mac, NPM_RUNS, 'npm is installing something.')
    ?? (isDir(join(d, 'content-v2')) && isDir(join(d, 'index-v5')) ? only(d, /^(content-v2|index-v5|tmp|_lastverified)$/, 'npm') : notMarked('npm')));
  add(`${caches}/Homebrew/downloads`, async (d) => await running(mac, BREW_RUNS, 'Homebrew is running.') ?? only(d, /^[0-9a-f]{64}--/, 'Homebrew'));
  for (const n of ['http', 'http-v2']) add(`${caches}/pip/${n}`, async (d) => await running(mac, PIP_RUNS, 'pip is installing something.') ?? only(d, /^[0-9a-f]$/, 'pip'));
  for (const kind of ['src', 'cache']) for (const n of namesIn(at(`.cargo/registry/${kind}`)) ?? []) {
    if (!/^index\.crates\.io-[0-9a-f]{16}$/.test(n)) continue; // what comes from a private server may not be there again
    add(`.cargo/registry/${kind}/${n}`, async (d) => {
      if (!begins(at('.cargo/registry/CACHEDIR.TAG')).startsWith(CARGO_TAG)) return notMarked('Cargo');
      return await running(mac, CARGO_RUNS, 'A build is running.') ?? (kind === 'src' ? cratesChanged(d) : null);
    });
  }
  for (const n of namesIn(at(`${caches}/Kingmaker Installer`)) ?? []) {
    if (!/^v\d+\.\d+\.\d+$/.test(n)) continue;
    add(`${caches}/Kingmaker Installer/${n}/parts`, async (d) => await running(mac, INSTALLER_RUNS, 'The installer is running.')
      ?? (daysSince(mac, newest([d])) < 1 ? 'It was used today.' : only(d, /^Kingmaker-[\w.]+\.part\d+(\.ok|\.partial(\.httpcode)?)?$/, 'the installer')));
  }

  // Go locks these folders against changes, and uv says never to touch its files by hand: their own commands clear them.
  const go = (...args) => mac.run('go', args, { cwd: mac.home, env: { ...process.env, GOTOOLCHAIN: 'local', GOFLAGS: '' }, timeout: 600_000 });
  add('go/pkg/mod', async (d) => {
    const answer = await go('env', '-json', 'GOMODCACHE', 'GOPRIVATE', 'GONOPROXY', 'GONOSUMDB', 'GOPROXY');
    let env; try { env = JSON.parse(answer.out); } catch { return 'The go command, which clears it, is not here.'; }
    if (env.GOMODCACHE !== d) return 'Go keeps them somewhere else.';
    if (env.GOPRIVATE || env.GONOPROXY || env.GONOSUMDB || !/^https:\/\/proxy\.golang\.org\b/.test(env.GOPROXY)) return 'It may hold private modules.';
    return await running(mac, GO_RUNS, 'Go is running.') ?? (isDir(join(d, 'cache', 'download')) ? only(d, /^cache$|\./, 'Go') : notMarked('Go'));
  }, { clear: async () => (await go('clean', '-modcache')).ok });
  const uv = (...args) => mac.run('uv', args, { cwd: mac.home, env: { ...process.env, UV_LOCK_TIMEOUT: '10' }, timeout: 600_000 });
  add('.cache/uv', async (d) => {
    const answer = await uv('cache', 'dir'), settings = [at('.config/uv/uv.toml'), '/etc/uv/uv.toml'].map((f) => begins(f, 65_536)).join('\n');
    if (!answer.ok) return 'The uv command, which clears it, is not here.';
    if (answer.out.trim() !== d) return 'uv keeps them somewhere else.';
    if (process.env.UV_LINK_MODE === 'symlink' || /^\s*link-mode\s*=\s*["']symlink/m.test(settings)) return 'Python programs on this Mac are only linked to it.';
    return isFile(join(d, 'CACHEDIR.TAG')) ? null : notMarked('uv');
  }, { clear: async () => (await uv('cache', 'clean')).ok });

  const built = at(`${caches}/go-build`), sorted = foldersIn(built).filter((d) => /^[0-9a-f]{2}$/.test(basename(d))); // "fuzz" beside them stays
  if (sorted.length) found.push(thing({ group: 'build', known: true, path: built, paths: sorted, async prove() {
    return begins(join(built, 'README')).startsWith('This directory holds cached build artifacts from the Go build system.') ? running(mac, GO_RUNS, 'Go is running.') : notMarked('Go');
  } }));
  for (const d of foldersIn(at('Library/Developer/Xcode/DerivedData'))) {
    const paths = ['Build/Intermediates.noindex', 'Index.noindex'].map((n) => join(d, n)).filter(isDir); // finished apps and logs stay
    if (paths.length && /-[a-z]{28}$/.test(d)) found.push(thing({ group: 'build', known: true, path: d, paths, async prove() {
      const of = await mac.run('/usr/bin/plutil', ['-extract', 'WorkspacePath', 'raw', '-o', '-', join(d, 'info.plist')]);
      if (!of.ok || !of.out.trim().startsWith('/')) return notMarked('Xcode');
      const why = await running(mac, XCODE_RUNS, 'Xcode is running.') ?? (daysSince(mac, newest(paths)) < 14 ? 'It was used in the last two weeks.' : null); if (why) return why;
      for (const p of paths) { const held = await holds(p); if (held) return held; }
      return null;
    } }));
  }
  return found;
}
/** What an earlier run set aside after a yes, when that is all there is in the folder. null otherwise. */
function agreedIn(dir) {
  let notes; try { notes = readFileSync(join(dir, NOTE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return null; }
  const agreed = namesIn(dir)?.filter((n) => n !== NOTE).map((n) => notes.find((a) => a.n === n && a.id === idOf(join(dir, n))));
  return agreed?.every(Boolean) ? agreed : null;
}

// ---- Looking ----

/** Folders that belong to a tool. There is nothing in them for this script, and they hold most of the files on a developer's Mac. */
const TOOLS = /^(\.git|\.hg|\.svn|\.venv|venv|site-packages|__pycache__|\.build|\.next|\.cache|\.gradle|\.terraform|\.tox|Pods)$/;
/** One pass over the ordinary folders of the home folder. It stops at everything it knows, so what is in there is not read. */
async function search(mac) {
  const connected = new Set(await disks(mac) ?? []), rest = [{ dir: mac.home, depth: 0, dist: false }], found = []; let seen = 0;
  const closed = (path) => mac.left.push({ path, size: 0, why: CLOSED });
  while (rest.length) {
    const { dir, depth, dist } = rest.pop(); let list; try { list = readdirSync(dir, { withFileTypes: true }); } catch { closed(dir); continue; }
    const names = new Set(list.map((e) => e.name)), main = depth === 0;
    if (++seen % 500 === 0) mac.live.say(`Looking through your folders, ${seen} so far`);
    if (!main && names.has('CACHEDIR.TAG') && names.has('.rustc_info.json')) { found.push(rustFolder(mac, dir)); continue; }
    if (names.has('.git') && isFile(join(dir, 'scripts', 'mac-release.mjs'))) mac.makers.add(dir);
    for (const e of list) {
      const path = join(dir, e.name), n = e.name;
      if (e.isFile()) {
        if (n.endsWith('.app.notarize.zip')) found.push(packedCopy(mac, path));
        else if (dist && stat(path)?.size >= mac.worth) found.push(releaseFile(mac, path));
      }
      if (!e.isDirectory() || (main && (n.startsWith('.') || OFF.test(n)))) continue;
      if (n === 'node_modules') { found.push(npmPackages(mac, path)); continue; }
      if (n === 'Kingmaker.app') { found.push(appCopy(mac, path)); continue; }
      if (n === 'target' && names.has('Cargo.toml') && !isFile(join(path, '.rustc_info.json'))) { mac.left.push({ path, why: notMarked('Cargo') }); continue; }
      if (TOOLS.test(n) || BUNDLE.test(n) || depth > 11 || connected.has(path) || relative(mac.home, path) === 'go/pkg' || stat(path)?.dev !== mac.disk) continue;
      if (main && WIDE.has(n) && !(await mayLook(mac, path))) { closed(path); continue; }
      rest.push({ dir: path, depth: depth + 1, dist: dist || n === 'dist' });
    }
    await breathe();
  }
  return found.filter((f) => f.cuts.length);
}
/** macOS may ask first whether Terminal may look into Documents and the like. A child process waits for the answer, not this one. */
async function mayLook(mac, dir) {
  mac.live.say(`Looking into ${basename(dir)}. If macOS asks, press Allow`);
  return (await mac.run('/bin/ls', [dir], { timeout: 180_000 })).ok;
}

/** The finds that may go, measured. Everything else is added to what is left alone, with its reason. */
async function proven(mac, finds) {
  const offers = []; let done = 0;
  await eachOf(finds, async (item) => {
    const why = await whyNot(mac, item).catch(() => UNREADABLE);
    if (why) mac.left.push({ ...item, why });
    else { item.size = await measure(mac, item.cuts.map((c) => c.path)); if (item.size >= mac.worth) offers.push(item); else mac.small += 1; }
    done += 1; mac.live.say(`Checking what can go, ${done} of ${finds.length}, ${whole(sum(offers))} found`);
  });
  return offers;
}
/** Bytes in these folders, by the Mac's own du. Copies that share their space count in full, so this is "up to". */
async function measure(mac, paths) {
  const r = await mac.run('/usr/bin/du', ['-skx', ...paths], { timeout: 600_000 });
  return [...r.out.matchAll(/^(\d+)\t/gm)].reduce((n, m) => n + Number(m[1]) * 1024, 0);
}
/** How big what was left alone is. Only the list and a bad ending need it, so nobody waits for it before. */
async function weighLeft(mac) {
  const rest = mac.left.filter((l) => l.size === undefined && stat(l.path)?.isSymbolicLink() === false); let done = 0;
  await eachOf(rest, async (l) => {
    if (!mac.quiet) mac.live.say(`Measuring what was left alone, ${done} of ${rest.length}`);
    l.size ??= await measure(mac, l.cuts?.length ? l.cuts.map((c) => c.path) : [l.path]); done += 1;
  });
  mac.weighed = true;
}
/** What is worth offering: group after group, until there is clearly more than is missing. */
function choose(mac, offers, free) {
  const missing = mac.need + SPARE - free, enough = (items) => sum(items) >= 1.5 * missing, items = [];
  for (const group of Object.keys(GROUPS)) if (!enough(items)) items.push(...offers.filter((o) => o.group === group));
  return { items, plenty: enough(items), more: items.length < offers.length };
}
/** Big things that are only named, never taken: they lie in Applications or in app data. */
function onlyNamed(mac) {
  const before = mac.applications.flatMap((d) => (namesIn(d) ?? []).filter((n) => /^\.Kingmaker\b.*\.app$/.test(n)).map((n) => join(d, n)));
  const packed = foldersIn(join(mac.home, 'Library/Application Support/org.ronininc.launcher/downloads'));
  return [...before.map((path) => ({ path, why: 'A hidden Kingmaker, kept as the way back to the version before. This never touches Applications.' })),
    ...packed.map((path) => ({ path, why: 'The Ronin Launcher keeps it in its app data. This never touches app data.' }))];
}
/** The folder the release is made in: the one Terminal is in, or the clone of Kingmaker that asked GitHub last. On main, if there is one. */
function releaseFolder(mac) {
  const is = (d) => isFile(join(d, 'scripts', 'mac-release.mjs')) && Boolean(stat(join(d, '.git')));
  const climb = (d) => (is(d) ? d : dirname(d) === d ? null : climb(dirname(d)));
  const onMain = (d) => begins(join(d, '.git', 'HEAD')).trim() === 'ref: refs/heads/main', asked = (d) => stat(join(d, '.git', 'FETCH_HEAD'))?.mtimeMs ?? 0;
  const here = [climb(mac.cwd), climb(dirname(mac.script))].filter(Boolean), clones = [...new Set([...foldersIn(mac.home).filter(is), ...mac.makers])];
  return [...here, ...clones.sort((a, b) => asked(b) - asked(a))].find(onMain) ?? here[0] ?? null;
}

/** What the release needs to have free, in bytes, as `check` in the folder it is made in would say. */
function needed(mac) {
  const source = mac.release && begins(join(mac.release, 'scripts', 'mac-release.mjs'), 65_536), fixed = /const FREE_GB = (\d+);/.exec(source ?? '')?.[1];
  return 1e9 * Number(fixed ?? (source === null ? NEED_GB.unknown : existsSync(join(mac.applications[0], 'Kingmaker.app')) ? NEED_GB.kept : NEED_GB.first));
}

// ---- Asking the owner ----

const WINDOW = [
  'on run argv',
  'set r to display dialog (item 1 of argv) with title (item 2 of argv) buttons {item 3 of argv, item 4 of argv, item 5 of argv} default button (item 4 of argv) cancel button (item 3 of argv)',
  'return button returned of r', 'end run'].join('\n');
/** A real Mac window with three buttons: 'go', 'list' or 'stop'. Anything but the exact word on a button is a stop. */
export async function askInWindow(text, { run = shell } = {}) {
  const r = await run('/usr/bin/osascript', ['-e', WINDOW, text, 'Kingmaker', STOP, LIST, GO], { timeout: 0 }), said = r.out.trim();
  if (!r.ok) return said || /-128/.test(r.err) ? 'stop' : 'no window';
  return said === GO ? 'go' : said === LIST ? 'list' : 'stop';
}
const groupsOf = (items) => Object.keys(GROUPS).map((g) => [GROUPS[g], items.filter((i) => i.group === g)]).filter(([, of]) => of.length).sort((a, b) => sum(b[1]) - sum(a[1]));

function windowText(mac, { items, plenty, more }, free, again = false) {
  const total = sum(items), missing = mac.need - free - total;
  return [`${again ? `That was not quite enough: ${down(free)} is free now.` : `${down(free)} is free on this Mac.`} Building Kingmaker needs about ${up(mac.need)}.`, '', 'This can go. Nothing you made is in it:', '',
    ...groupsOf(items).map(([says, of]) => `${whole(sum(of))}  ${says}`), '',
    `Together that is ${upTo(total)}. What you made, your keys, your models and the apps in Applications stay as they are.`,
    ...(missing > 0 ? [`This is not enough by itself: about ${up(missing)} will still be missing.`] : plenty && more ? ['More could go, but this is enough.'] : [])].join('\n');
}
const short = (mac, path) => (under(mac.home, path) ? `~${path.slice(mac.home.length)}` : path);
/** Exactly what goes, in lines: a folder by itself, or folders beside each other on one line. */
function exactly(mac, item) {
  const by = Map.groupBy(item.cuts.map((c) => c.path), (p) => dirname(p)), names = (paths) => paths.map((p) => basename(p));
  const lines = [...by].map(([d, paths]) => (paths.length === 1 ? short(mac, paths[0])
    : `${short(mac, d)}: the ${paths.length > 8 ? `${paths.length} folders from ${names(paths)[0]} to ${names(paths).at(-1)}` : `folders ${names(paths).join(', ')}`}`));
  return [...lines.map((l, i) => `${i ? ' '.repeat(10) : fine(item.size).padStart(8)}  ${l}`), ...(item.note ?? []).map((n) => `${' '.repeat(12)}from ${short(mac, n)}`)];
}
function listText(mac, items, free, title) {
  const big = (list) => [...list].sort((a, b) => (b.size ?? 0) - (a.size ?? 0)), reasons = [...Map.groupBy(mac.left, (l) => l.why)].sort((a, b) => sum(b[1]) - sum(a[1]));
  return [`${FIRST_LINE}, ${new Date(mac.now()).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })}`,
    `${down(free)} is free. Building Kingmaker needs about ${up(mac.need)}.`, '', title,
    ...groupsOf(items).flatMap(([says, of]) => ['', `${says} ${whole(sum(of))}`, ...big(of).flatMap((i) => exactly(mac, i))]), ...(items.length ? [] : ['', 'Nothing.']), '',
    'LEFT ALONE', ...reasons.flatMap(([why, of]) => ['', `${why} (${of.length})`, ...big(of).map((l) => `${(l.size ? fine(l.size) : '').padStart(8)}  ${short(mac, l.path)}`)]),
    ...(mac.small ? ['', `${mac.small} more could go, but each is smaller than ${fine(mac.worth)}.`] : []), '',
    'NEVER TAKEN', 'Documents, pictures, mail and everything else you made; keys; models; the data of your apps; everything in Applications;',
    'and anything from a project with work that is not saved or not pushed.', ''].join('\n');
}
/** The list as a text file in the home folder. It never replaces a file of that name that this did not write. */
function writeList(mac, text) {
  for (let i = 1; ; i++) {
    const file = join(mac.home, i === 1 ? LIST_FILE : LIST_FILE.replace('.', `-${i}.`)), fresh = `${file}.${process.pid}.${Date.now()}`;
    if (stat(file) && !begins(file).startsWith(FIRST_LINE)) continue;
    writeFileSync(fresh, text, { mode: 0o600, flag: 'wx' }); renameSync(fresh, file); return file;
  }
}
/** Shows the window, and the list as often as it is asked for. 'go' only for the button that says so. */
async function decide(mac, pick, free, again) {
  const text = windowText(mac, pick, free, again); let measured = null;
  for (;;) {
    mac.live.say('Waiting for your answer in the window'); mac.quiet = true; measured ??= weighLeft(mac).catch(() => {});
    const answer = await askInWindow(text, mac); mac.quiet = false;
    if (answer !== 'list') return answer;
    mac.live.say('Writing the list'); await measured;
    const file = writeList(mac, listText(mac, pick.items, free, `WHAT CAN GO, ${upTo(sum(pick.items))}. Nothing goes before you press "${GO}".`));
    if (!(await mac.run('/usr/bin/open', ['-e', file])).ok) await mac.run('/usr/bin/open', [file]);
    mac.print(`The list is open; it is in ${short(mac, file)}. The window with the buttons comes back in front of it.`); await mac.wait(2000);
  }
}

// ---- Removing ----

/** Node's rm, from the bottom up and a few folders at a time: a big tree then does not fill the memory of a small Mac. */
async function erase(path) {
  const inside = isDir(path) ? readdirSync(path, { withFileTypes: true }).filter((e) => e.isDirectory()) : [];
  await eachOf(inside, (e) => erase(join(path, e.name)), 8);
  await rm(path, { recursive: true, force: true, maxRetries: 3 });
}
/**
 * Removes exactly these things: { gone, kept }. Each is looked at once more. What still passes is set aside in a new folder
 * in the home folder, which takes no time and no space. Then macOS says what is open: what somebody opened in between goes
 * back to its place, and the rest is removed. One failure does not stop the others.
 */
async function removeAll(mac, items) {
  const gone = [], kept = [], aside = []; let hold = null, n = 0;
  const keep = (item, why) => kept.push({ ...item, why }), refused = (error) => (/^E(PERM|ACCES)$/.test(error.code) ? REFUSED : 'It could not be removed.');
  /** Puts back what was set aside. A path that somebody has used again in the meantime is not written over. */
  const putBack = (item, moved, why) => {
    const stuck = moved.toReversed().filter(({ from, to }) => { try { if (stat(from)) return true; mac.move(to, from); return false; } catch { return true; } });
    keep(item, stuck.length ? `${why} It is now in ${short(mac, hold)}, and ${NOTE} there says where it was.` : why);
  };
  for (const [i, item] of items.entries()) {
    mac.live.say(`Looking at each folder once more, ${i + 1} of ${items.length}`); mac.cache.clear(); if (item.clear) mac.opened = null;
    const why = await whyNot(mac, item).catch(() => UNREADABLE); if (why) { keep(item, why); continue; }
    if (item.clear) {
      mac.live.say(`Clearing ${short(mac, item.path)}`);
      if (await item.clear().catch(() => false)) gone.push(item); else keep(item, 'Its own program did not clear it.');
      continue;
    }
    const moved = [];
    try {
      hold ??= mkdtempSync(join(mac.home, '.kingmaker-make-room-'));
      for (const { path, id } of item.cuts) {
        const to = join(hold, String(++n));
        appendFileSync(join(hold, NOTE), `${JSON.stringify({ n: String(n), from: path, id })}\n`, { mode: 0o600 });
        mac.move(path, to); moved.push({ from: path, to });
        if (idOf(to) !== id) throw Error('Something else was in its place.');
      }
      aside.push({ item, moved });
    } catch (error) { putBack(item, moved, refused(error)); }
  }
  const open = aside.length ? await openPaths(mac, 0) : [];
  for (const [i, { item, moved }] of aside.entries()) {
    mac.live.say(`Removing, ${i + 1} of ${aside.length}, ${down(mac.free())} is free now`);
    if (!open || [...moved.flatMap(({ from, to }) => [from, to]), ...item.watch].some((p) => isOpen(open, p))) { putBack(item, moved, open ? OPEN : 'macOS could not say what is open.'); continue; }
    try { for (const { to } of moved) await erase(to); gone.push(item); } catch (error) { keep(item, `${refused(error)} What is left of it is in ${short(mac, hold)}.`); }
  }
  if (hold && namesIn(hold)?.every((x) => x === NOTE)) { unlinkSync(join(hold, NOTE)); rmdirSync(hold); }
  return { gone, kept };
}
/** macOS gives space back in steps after a big removal. Wait until the number stands still, a minute at most. */
async function settled(mac) {
  let last = mac.free();
  for (let i = 0, still = 0; i < 60 && still < 5; i++) { await mac.wait(1000); const f = mac.free(); still = Math.abs(f - last) < 2e7 ? still + 1 : 0; last = f; }
  return last;
}

// ---- The whole of it ----

/** Returns 0 when there is room for the build (or, with look, when the list was printed), 1 otherwise. The settings are for tests. */
export async function makeRoom({
  look = false, home = homedir(), applications = ['/Applications', join(homedir(), 'Applications')], run = shell, print = console.log, live = liveLine(), free = null,
  need = null, worth = 50e6, published = PUBLISHED, now = Date.now, wait = sleep, move = renameSync, cwd = process.cwd(), script = fileURLToPath(import.meta.url),
  platform = process.platform, root = process.getuid?.() === 0, uid = process.getuid?.(), disk = null,
} = {}) {
  if (platform !== 'darwin') { print('✗ This makes room on the Mac that builds Kingmaker. This is not a Mac.'); return 1; }
  if (root) { print('✗ Run this as yourself, without sudo.'); return 1; }
  const real = realpathSync.native(home), mac = {
    home: real, applications, run, live, worth, published, now, wait, move, cwd, script, uid, need: 0, disk: disk ?? lstatSync(real).dev, print: (text) => { live.clear(); print(text); },
    free: free ?? (() => { const s = statfsSync(real); return s.bavail * s.bsize; }), cache: new Map(), online: {}, left: [], small: 0, makers: new Set(), release: null, quiet: false, weighed: false,
  };
  const before = mac.free(), gone = [], kept = []; let current = before, stopped = null;
  const settle = () => { mac.release = releaseFolder(mac); mac.need = need === null ? needed(mac) : need * 1e9; }; settle();
  try {
    if (before >= mac.need && !look) { mac.print(`✓ ${down(before)} is free on this Mac, and building Kingmaker needs about ${up(mac.need)}. Nothing has to go.\n${nextStep(mac)}`); return 0; }
    mac.print('Looking for room on this Mac. Nothing is removed before you press a button.'); mac.live.say('Looking');
    let offers = await proven(mac, knownPlaces(mac)), searched = false;
    while (look || current < mac.need) {
      if (!searched && (look || !choose(mac, offers, current).plenty)) {
        const finds = await search(mac); searched = true; mac.weighed = false; settle(); mac.cache.clear();
        offers.push(...await proven(mac, finds)); mac.left.push(...onlyNamed(mac));
      }
      const pick = choose(mac, offers, current);
      if (look) {
        await weighLeft(mac); mac.print(listText(mac, offers, current, `WHAT CAN GO, ${upTo(sum(offers))}. Nothing was changed.`));
        if (pick.items.length) mac.print(`The window would say:\n\n${windowText(mac, pick, current)}\n`); return 0;
      }
      if (!pick.items.length) break;
      const answer = await decide(mac, pick, current, gone.length > 0); if (answer !== 'go') { stopped = answer; break; }
      mac.print(`Removing. ${pick.items.length === 1 ? 'One thing' : `${pick.items.length} things`} to look at once more; this can take some minutes.`);
      // A zip first: it is proven by the app beside it, which may go as well.
      const done = await removeAll(mac, pick.items.sort((a, b) => Number(b.path.endsWith('.zip')) - Number(a.path.endsWith('.zip')) || b.size - a.size));
      gone.push(...done.gone); kept.push(...done.kept); mac.left.push(...done.kept); offers = offers.filter((o) => !pick.items.includes(o));
      mac.live.say('Waiting for macOS to give the space back'); current = await settled(mac);
    }
    return await finish(mac, { before, current, gone, kept, stopped });
  } finally { live.clear(); }
}

function nextStep(mac, says = 'Build Kingmaker with this line:') {
  const at = mac.release, tilde = at && short(mac, at), plain = tilde && (/^~?[\w./-]+$/.test(tilde) ? tilde : `'${at.replaceAll('\'', '\'\\\'\'')}'`);
  return `\n${says}\n\n  ${plain ? `cd ${plain} && ` : ''}node scripts/mac-release.mjs build${plain ? '' : '\n\nType it in the folder with Kingmaker\'s source.'}`;
}
/** Says what really happened, by the measured space, and what comes next. */
async function finish(mac, { before, current, gone, kept, stopped }) {
  const enough = current >= mac.need, lines = [];
  if (stopped === 'no window') lines.push('✗ macOS did not show the window.');
  if (gone.length || kept.length) {
    const file = writeList(mac, listText(mac, gone, current, `WHAT WENT, ${upTo(sum(gone))}.`));
    lines.push(gone.length ? `${enough ? '✓' : '✗'} ${down(current)} is free now. It was ${down(before)}. What went is listed in ${short(mac, file)}.` : `Nothing could be removed. ${short(mac, file)} says why.`);
  } else lines.push(stopped ? 'Nothing was removed.' : 'Nothing was found that can go.');
  if (kept.length) lines.push(`${kept.length} of these changed or could not be removed, so ${kept.length === 1 ? 'it was' : 'they were'} left alone.`);
  if (sum(gone) > 1e9 && current - before < 0.5 * sum(gone)) {
    const held = /com\.apple\.TimeMachine/.test((await mac.run('/usr/bin/tmutil', ['listlocalsnapshots', '/'])).out);
    lines.push(held ? 'Less came back than their sizes add up to: macOS still holds the removed files in a snapshot for Time Machine, and lets go of them within a day.'
      : 'Less came back than their sizes add up to. Folders can share their space with others that are still there.');
  }
  if (enough) { mac.print(`${lines.join('\n')}\n${nextStep(mac)}`); return 0; }

  lines.push(`Building Kingmaker needs about ${up(mac.need)}, so ${up(mac.need - current)} is still missing.`);
  if (!stopped) await weighLeft(mac); // after a "Stop" nobody should wait
  if (mac.weighed) {
    const biggest = mac.left.filter((l) => l.size && l.size >= mac.worth).sort((a, b) => b.size - a.size).slice(0, 3);
    if (biggest.length) lines.push('', 'The biggest things that were left alone, for you to decide:', '', ...biggest.flatMap((l) => [`  ${whole(l.size)}  ${short(mac, l.path)}`, `        ${l.why}`]));
  }
  // macOS removes its own swap files at every start. The number is what they take now.
  const swap = 1048576 * Number(/total = ([\d.]+)M/.exec((await mac.run('/usr/sbin/sysctl', ['-n', 'vm.swapusage'])).out)?.[1] ?? 0);
  lines.push('', `${swap >= 1e9 ? `A restart gives back about ${whole(swap)} for a while. ` : ''}The Trash may hold more; emptying it is up to you.`);
  mac.print(`${lines.join('\n')}\n${nextStep(mac, 'When there is room, build Kingmaker with this line:')}`); return 1;
}

const invoked = () => { try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (invoked()) {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--look')) { console.error('usage: node make-room.mjs [--look]'); process.exit(2); }
  makeRoom({ look: args.includes('--look') }).then((code) => process.exit(code), (error) => { console.error(`✗ This stopped before it was finished: ${error.message}`); process.exit(1); });
}

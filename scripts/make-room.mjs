#!/usr/bin/env node
// Make room on a Mac, so that Kingmaker can be built. One file, no dependencies, Node 22.2 or newer: it also works fetched
// alone into the home folder. docs/OWNER-MAC-RELEASE.md says how to use it.
//
//   node ~/make-room.mjs          look, ask once in a window with buttons, and remove only what "Make room" says yes to
//   node ~/make-room.mjs --look   look, print the list, change nothing
//
// It takes only what a program made and can make or fetch again, and only with proof on the disk: every file in it is called
// what its maker calls it, or carries the maker's own checksum or seal. The name of a folder proves nothing. What fails any
// part of its proof is left alone, and the list says why.
// It never takes what somebody made, keys, models, app data, anything in Applications, or anything out of a project with
// work that is not saved or not pushed. The packages of a project (node_modules) and uv's folder stay too, and are only
// named: nothing on the disk shows for certain that nobody changed something in them or kept something there.
//
// whyNot() holds these rules. It is asked when a folder is found, and once more just before that folder goes. A folder is
// first set aside under another name, then macOS says what is open, and only then it is removed.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, closeSync, createReadStream, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync,
  readdirSync, readlinkSync, realpathSync, renameSync, rmdirSync, statSync, statfsSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { rmdir, unlink } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const REPO = 'ronininc/kingmaker';
/** What `mac-release.mjs check` works out from the sizes of 4.6.3: less when a Kingmaker is in Applications (`kept`) than on a
 *  Mac without one (`first`). What the release has in its dist folder already is taken off, as there. A test holds the two
 *  scripts together. Older release scripts ask for a fixed number, which is read from them; `unknown` is the most it ever was. */
const NEED_GB = Object.freeze({ kept: 11.23, first: 15.24, unknown: 20 });
/** A little more is aimed at, because the Mac itself uses some up before the build looks. */
const SPARE = 2e9;
/** As long as something can still go, "enough" means this much more than needed. */
const MARGIN = 1e9;
/** Published apps by the hash codesign shows for them (CDHash). It covers every file in the app, so an app with one of these
 *  and a whole seal is the one on GitHub, to the byte. Copies of older releases are left alone. */
export const PUBLISHED = Object.freeze({
  '4.5.3': '2e483cadb6b7b8bece53446d7a32e901353f748b',
  '4.6.0': 'c9251bbe7057ca6180f7839523396f9d255a4c3a',
  '4.6.1': '8a83ca28266e38cce5398434859f198039903545',
  '4.6.3': '6a15d647fcb46e01ca0bce51e513693865e88640',
});
/** What can go, the safest first. A later group is only offered when the ones before it are not clearly enough. */
const GROUPS = Object.freeze({
  again: 'The rest of what was being removed when this was cut off.',
  downloads: 'Downloads that developer tools keep. They fetch them again when needed.',
  build: 'Build leftovers. The next build makes them again.',
  kingmaker: 'Spare copies of Kingmaker. The same is on GitHub or in the folder next to it.',
  recent: 'Build leftovers of projects used in the last two weeks. Their next build takes longer.',
});
const STOP = 'Stop', LIST = 'Show the list', GO = 'Make room';
const DAY = 86_400_000, NOTE = 'agreed.jsonl', HOLD = /^\.kingmaker-make-room-[A-Za-z0-9]{6}$/, LIST_FILE = 'make-room-list.txt';

const UNREADABLE = 'It could not be read completely.', REFUSED = 'macOS did not allow it.', CLOSED = 'macOS did not let this look into it.';
const OPEN = 'Something in it is open.', NOT_SAID = 'macOS could not say what is open.', HISTORY = 'A project with its own history is in it.', ELSEWHERE = 'There is another disk inside it.';
const GIT_SILENT = 'Git could not say whether the work around it is saved.', NO_GIT = 'The project is not under git, so its source may exist only here.';
const AWAY = 'Part of it is only in iCloud now.', RELEASE = 'A release still needs it.', PACKAGES = 'Packages of a project. npm fetches them again, but not a change somebody made in them.', UV = 'Tools that uv starts can keep their own data in it.';

// ---- What may never go ----

const KEY = /\.(pem|key|p8|p12|pfx|jks|keystore|ppk|kdbx|gpg|age|asc|sec|keychain|keychain-db)$|^id_(rsa|dsa|ecdsa|ed25519)/i;
const MODEL = /\.(gguf|ggml|safetensors|mlmodelc?|mlpackage|onnx|ckpt|pth?|tflite)$|^ggml[-_.].*\.bin$/i;
const DATA = /\.(sqlite3?|db3?|mdb|realm|duckdb)$/i;
/** What people make or keep, and no build does. */
const MADE = /^\.env(\.|$)|\.(docx?|xlsx?|pptx?|pages|numbers|csv|pdf|heic|mov|mp4|psd|dmg|pkg|ipa|app|xcarchive)$/i;
const REPOSITORY = /^\.(git|hg|jj|svn)$|\.git$/;
/** The words in a name: "signing-keys", "SigningKeys" and "signing keys" are the same two. */
const words = (name) => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
const among = (list) => { const set = new Set(list.split(' ')); return (name) => words(name).some((w) => set.has(w)); };
/** Folders that keep private things, by any word in their name. */
const privateFolder = among('identity identities secret secrets key keys keychain keychains credential credentials cert certs certificate certificates vault vaults wallet wallets backup backups signing recovery ssh');
/** Files that hold a key or what opens one. Only for the folders around something: build folders are full of names like these. */
const secretWord = among('private secret secrets signing issuer seed seeds mnemonic wallet wallets keychain keystore credential credentials password passwords ed');
const SECRET = /(private|signing|issuer|release|secret|master|identity|recovery|seed)[-_. ]?(key|seed|phrase|words)/i;
/** Source code and pages are about keys; they are none. */
const CODE = /\.(css|[cm]?[jt]sx?|rs|go|py|swift|c|cc|cpp|h|hpp|mm?|rb|java|kt|sql)$/i, PAGE = /\.(md|html?)$/i;
const WHOLE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|AGE-SECRET-KEY-1|PuTTY-User-Key-File|untrusted comment: .*secret key|"(private_?key|secret_?key)"\s*:/i;
const BUNDLE = new RegExp(`\\.(${['app', 'framework', 'xcframework', 'bundle', 'xcarchive', 'photoslibrary', 'musiclibrary', 'tvlibrary', 'imovielibrary',
  'fcpbundle', 'logicx', 'sparsebundle', 'dsym', 'lproj', 'xcassets', 'playground', 'rtfd'].join('|')})$`, 'i');
/** Folders in the home folder that are not searched. Hidden ones are not searched either. */
const OFF = /^(Library|Applications|Movies|Music|Pictures|Public)$/i;
/** Folders that hold everything: a key lying in one of them does not make all the rest private. */
const WIDE = new Set(['Desktop', 'Documents', 'Downloads', 'Developer']);
/** The only paths in Library and in hidden folders of the home folder that may ever go. */
const KNOWN = [
  /^\.npm\/_cacache\/(content-v2|index-v5)$/, /^go\/pkg\/mod$/, /^\.cargo\/registry\/(src|cache)\/index\.crates\.io-[0-9a-f]{16}$/,
  /^Library\/Caches\/Homebrew\/downloads$/, /^Library\/Caches\/go-build\/[0-9a-f]{2}$/, /^Library\/Caches\/pip\/http(-v2)?$/,
  /^Library\/Caches\/Kingmaker Installer\/v\d+\.\d+\.\d+\/parts$/, /^\.kingmaker-make-room-[A-Za-z0-9]{6}\/\d+$/,
  /^Library\/Developer\/Xcode\/DerivedData\/[^/]+-[a-z]{28}\/(Build\/Intermediates|Index)\.noindex$/,
];

/** Why nothing may ever be taken from this path, whatever is in it, or null. */
export function forbidden(path, home) {
  const rel = relative(home, path), parts = rel.split('/'), last = parts.at(-1);
  if (!rel || rel.startsWith('..') || rel.startsWith('/')) return 'It is not in your home folder.';
  if (/[\x00-\x1f\\]/.test(rel)) return 'Its name has signs in it that this cannot check.'; // lsof spells them in its own way
  if (KNOWN.some((k) => k.test(rel))) return null;
  if (parts.length < 2) return 'It is one of your main folders.';
  if (parts[0].startsWith('.') || OFF.test(parts[0]) || /^go\/(pkg|bin)(\/|$)/i.test(rel) || parts.includes('.git')) return 'It is in a folder this never touches.';
  if (parts.some(privateFolder)) return 'It is in a folder that keeps private things.';
  if (parts.slice(0, -1).some((p) => BUNDLE.test(p)) || (BUNDLE.test(last) && last !== 'Kingmaker.app')) return 'It is part of an app or a library.';
  return null;
}
/** Why a file or folder with this name is somebody's own, in the few places where a build may use any name. Or null. */
function somebodys(name) {
  if (REPOSITORY.test(name)) return HISTORY;
  if (KEY.test(name)) return 'It holds what looks like a key.';
  if (MODEL.test(name)) return 'It holds a model.';
  if (DATA.test(name)) return 'It holds data.';
  return MADE.test(name) ? 'It holds something a build does not make.' : null;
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
const isLink = (path) => Boolean(stat(path)?.isSymbolicLink());
/** Where a link leads in the end, or ''. */
const leadsTo = (link) => { try { return realpathSync.native(link); } catch { return ''; } };
/** Disk and number of a file or folder: the same two mean the very same one, whatever its name is. */
const idOf = (path) => { const s = stat(path, { bigint: true }); return s && `${s.dev}:${s.ino}`; };
const under = (parent, path) => path === parent || path.startsWith(`${parent}/`);
/** macOS takes capitals and small letters, and ö written as one sign or as two, for the same name. */
const fold = (text) => text.normalize('NFC').toLowerCase();
/** The names in a folder, without what Finder leaves in it. null when it cannot be read. */
const namesIn = (dir) => { try { return readdirSync(dir).filter((n) => n !== '.DS_Store' && n !== '.localized'); } catch { return null; } };
const pathsIn = (dir) => (namesIn(dir) ?? []).map((n) => join(dir, n));
const foldersIn = (dir) => pathsIn(dir).filter(isDir);
/** Everything below a folder, one by one: { name, path, dir }. Links are not followed. */
async function* below(top) {
  const rest = [top];
  while (rest.length) {
    const at = rest.pop();
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, e.name), dir = e.isDirectory();
      if (dir) rest.push(path);
      yield { name: e.name, path, dir };
    }
    await breathe();
  }
}
/** macOS can keep a file only in iCloud: its name and size are here, none of its bytes, and it is fetched when somebody reads it. */
const away = (s) => s.isFile() && s.size > 0 && s.blocks === 0;
async function partlyAway(path) { const s = stat(path); if (!s.isDirectory()) return away(s); for await (const f of below(path)) if (!f.dir && away(stat(f.path))) return true; return false; }
/** When a file was last written, or changed or moved in any way. An old date that was set by hand does not hide a change. */
const written = (s) => Math.max(s.mtimeMs, s.ctimeMs);
/** The newest date of these paths and of what lies directly in them. */
const newest = (paths) => { let at = 0; for (const p of paths) for (const q of [p, ...pathsIn(p)]) at = Math.max(at, stat(q)?.mtimeMs ?? 0); return at; };
/** The beginning of a real file (not of a link to one) as text, or ''. */
function begins(file, bytes = 4096) {
  if (!isFile(file)) return '';
  const fd = openSync(file, 'r'), b = Buffer.alloc(bytes);
  try { return b.toString('utf8', 0, readSync(fd, b, 0, bytes, 0)); } finally { closeSync(fd); }
}
const jsonIn = (file) => { try { return isFile(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; } catch { return null; } };
const chunks = (file) => createReadStream(file, { highWaterMark: 1 << 22 });
async function sha256(file) { const h = createHash('sha256'); for await (const b of chunks(file)) h.update(b); return h.digest('hex'); }
/** Bytes in a file or in all files of a folder. */
const holds = (path) => { const s = stat(path); return !s ? 0 : s.isDirectory() ? readdirSync(path).reduce((n, e) => n + holds(join(path, e)), 0) : s.size; };

const rounded = (bytes) => Math.round(bytes / 1e9);
const gb = (n) => (n < 1 ? 'under 1 GB' : `${n} GB`);
const whole = (bytes) => gb(rounded(bytes));
const upTo = (n) => (n < 1 ? 'under 1 GB' : `up to ${n} GB`);
const fine = (bytes) => (bytes >= 1e8 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
const down = (bytes) => `${Math.floor(bytes / 1e9)} GB`;
const up = (bytes) => `${Math.ceil(bytes / 1e9)} GB`;
const sum = (items) => items.reduce((n, i) => n + (i.size ?? 0), 0);
const many = (n, one, more = `${one}s`) => (n === 1 ? `1 ${one}` : `${n} ${more}`);

/** Keeps an answer until its cache is emptied. `mac.cache` is emptied before every last look, `mac.steady` once before removing. */
const once = (mac, key, find, cache = mac.cache) => { if (!cache.has(key)) cache.set(key, find()); return cache.get(key); };
async function eachOf(items, work, atOnce = 4) {
  const rest = [...items];
  await Promise.all(Array.from({ length: atOnce }, async () => { while (rest.length) await work(rest.shift()); }));
}
/** One line in Terminal that keeps moving, so that a long look does not seem to hang. While it only waits, it counts no seconds. */
function liveLine(out = process.stdout) {
  let began = Date.now(), text = '', turn = 0, timer = null, waiting = false;
  const draw = () => {
    const line = `${waiting ? '-' : '|/-\\'[turn++ % 4]} ${text}${waiting ? '' : `, ${Math.round((Date.now() - began) / 1000)} s`}`;
    out.write(`\r\x1b[2K${line.slice(0, (out.columns || 80) - 1)}`);
  };
  return {
    say(t, wait = false) { if (waiting && !wait) began = Date.now(); text = t; waiting = wait; if (out.isTTY) { timer ??= setInterval(draw, 150); draw(); } },
    clear() { if (timer) { clearInterval(timer); timer = null; out.write('\r\x1b[2K'); } },
  };
}

// ---- Asking the Mac ----

const PLAIN_ENV = { ...process.env, LC_ALL: 'en_US.UTF-8' };
const GIT_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C',
};
/** A path as lsof and mount say it, in one spelling: without the prefix macOS puts before it now and then, and with the
 *  letters that lsof writes as \xNN put back, one by one or all of them. */
const plainPath = (said) => fold(said.replace(/^\/System\/Volumes\/Data(?=\/)/, '').replace(/(\\x[0-9a-f]{2})+/gi, (m) => Buffer.from(m.replaceAll('\\x', ''), 'hex').toString('utf8')));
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
      else if (!own && line.startsWith('n/')) found.push(plainPath(line.slice(1)));
    }
    return seen && typeof r.code === 'number' ? found : null;
  });
  mac.opened = { at: Date.now(), paths };
  return paths;
}
const isOpen = (open, path) => { const key = fold(path), inside = `${key}/`; return open.some((p) => p === key || p.startsWith(inside)); };
/** The command lines of all other programs, without this script, what it started, and the shells it was started from. null
 *  when the answer cannot be trusted: this script must be in it. */
const programs = (mac) => once(mac, 'programs', async () => {
  // One -o for each column: a Mac takes everything after the first "=" as the heading of that column.
  const r = await mac.run('/bin/ps', ['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command='], { timeout: 30_000, env: PLAIN_ENV });
  const all = r.out.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map(([, pid, parent, line]) => ({ pid: Number(pid), parent: Number(parent), line }));
  const parents = new Map(all.map((p) => [p.pid, p.parent])), line = (pid) => { const up = []; for (let p = pid; p > 1 && !up.includes(p); p = parents.get(p)) up.push(p); return up; }, own = new Set(line(process.pid));
  return r.ok && parents.has(process.pid) ? all.filter((p) => !own.has(p.pid) && !line(p.pid).includes(process.pid)).map((p) => p.line) : null;
});
/** What ends by itself: when that is why something stays, waiting helps. */
const SOON = new Set([OPEN]);
const soon = (says) => { SOON.add(says); return says; };
/** Why now is a bad moment, or null when no program like this is running. */
async function running(mac, like, says) {
  const all = await programs(mac);
  return !all ? 'macOS could not say which programs are running.' : all.some((line) => like.test(line)) ? soon(says) : null;
}
const NPM_RUNS = /^npm (i|install|ci|add|update)(\s|$)/, PIP_RUNS = /(^|[\s/])pip[\d.]*\s+(install|download|wheel)(\s|$)/;
const CARGO_RUNS = /^(\S*\/)?(cargo|rustc|rustdoc)(\s|$)/, GO_RUNS = /^(\S*\/)?go\s/, BREW_RUNS = /\/Homebrew\/brew\.(sh|rb)(\s|$)/;
const XCODE_RUNS = /\/Contents\/MacOS\/Xcode(\s|$)|(^|\/)(xcodebuild|swift-build|XCBBuildService|SWBBuildService)(\s|$)/;
const INSTALLER_RUNS = /\/engine\.sh(\s|$)|Kingmaker Installer\.app\//;
const RELEASE_RUNS = /(mac-release|release-parts|release-gate|release-rehearsal)\.mjs|build-installer\.sh|(^|[\s/])notarytool(\s|$)/;
/** Is a program running that was started from this folder, or that was told about it? In full, or as seen from the home folder. */
const usedBy = (mac, path, says) => {
  const all = fold(path).slice(1), rel = fold(relative(mac.home, path));
  return running(mac, { test: (line) => { const text = fold(line); return named(text, all) || named(text.replaceAll(`/${rel}`, ' '), rel); } }, says);
};

/** What is connected where: { from, at }. null when that is not known. */
const disks = (mac) => once(mac, 'disks', async () => {
  const r = await mac.run('/sbin/mount', []);
  return r.ok ? r.out.split('\n').map((l) => /^(.*) on (\/.*) \([^()]*\)$/.exec(l)).filter(Boolean).map(([, from, at]) => ({ from: plainPath(from), at: plainPath(at) })) : null;
});
/** Something in these folders is locked (in Finder, or with chflags), or may not be written to: somebody wants it to stay. And
 *  removing would stop halfway there. */
async function locked(mac, paths) {
  const r = await mac.run('/usr/bin/find', [...paths, '(', '-flags', '+uchg,uappnd,schg,sappnd', '-o', '-type', 'd', '!', '-perm', '-0300', ')', '-print', '-quit'], { timeout: 600_000 });
  return !r.ok ? UNREADABLE : r.out.trim() ? 'Something in it is locked.' : null;
}

/**
 * Does this text name the folder `rel` (as seen from the home folder), or something in it? That covers /Users/me/a/b, ~/a/b,
 * "$HOME"/a/b and "cd a/b" alike. With `only`, it has to be the folder itself. Both have gone through fold().
 */
function named(text, rel, only = false) {
  if (!rel) return false; // the home folder itself; and looking for nothing would never end
  for (let i = text.indexOf(rel); i >= 0; i = text.indexOf(rel, i + 1)) {
    const before = text.slice(Math.max(0, i - 24), i), after = text.slice(i + rel.length, i + rel.length + 2);
    if (/^([\p{L}\p{N}_-]|\.[\p{L}\p{N}])/u.test(after) || (only && /^\/[^\s"'<]/.test(after))) continue; // a longer name, or something in it
    if (/[/\\]$/.test(before) || (rel.includes('/') ? !/[\p{L}\p{N}_.-]$/u.test(before) : /(^|[\s"';&|(])(cd|-c|--prefix|--cwd|--dir|--directory)[\s=]+["']?$/.test(before))) return true;
  }
  return false;
}

/** Git, only ever to look: it writes nothing and starts nothing in the project. */
const git = (mac, repo, ...args) => mac.run('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], { cwd: repo, env: GIT_ENV, timeout: 120_000 });
/** The projects (git checkouts) a path lies in: every folder above it with a .git, the nearest first. */
function projectsAround(mac, path) {
  const all = []; for (let d = dirname(path); under(mac.home, d); d = dirname(d)) if (stat(join(d, '.git'))) all.push(d);
  return all;
}
const oneLine = (r) => r.out.replace(/\n$/, '');
const UNSAVED = 'The project around it has work that is not saved.', UNPUSHED = 'The project around it has work that is not pushed.';
/** Why one folder of a project (a worktree) counts as unfinished work, or null. */
async function unsaved(mac, dir) {
  const status = await git(mac, dir, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none');
  const files = await git(mac, dir, 'ls-files', '-v', '-s', '-z'), own = await git(mac, dir, 'rev-parse', '--absolute-git-dir');
  if (!status.ok || !files.ok || !own.ok) return GIT_SILENT;
  if (status.out.trim()) return UNSAVED;
  if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply', 'sequencer'].some((n) => stat(join(oneLine(own), n)))) return UNSAVED;
  for (const [, mark, kind, path] of files.out.split('\0').map((l) => /^(\S) (\d+) \S+ \d\t(.*)$/s.exec(l)).filter(Boolean)) {
    // Git was told not to look at this file: small letters always, S unless the file was never put here at all.
    if (/[a-z]/.test(mark) || (mark === 'S' && stat(join(dir, path)))) return UNSAVED;
    if (kind === '160000' && stat(join(dir, path, '.git'))) { const why = await unfinished(mac, join(dir, path)); if (why) return why; } // a project inside it
  }
  return null;
}
/** Why a project counts as somebody's unfinished work, or null when all of it is saved, in each of its folders, and all of it
 *  is on a server. A server is another computer: a folder on this Mac that it was pushed to does not count. */
const unfinished = (mac, repo) => once(mac, `work ${repo}`, async () => {
  if (repo === mac.home) return 'Your home folder itself is a git project, and this does not look through all of it.';
  const top = await git(mac, repo, 'rev-parse', '--show-toplevel'), list = await git(mac, repo, 'worktree', 'list', '--porcelain');
  if (!top.ok || !list.ok || oneLine(top) !== repo) return GIT_SILENT;
  const folders = list.out.split('\n\n').map((t) => ({ path: /^worktree (.*)$/m.exec(t)?.[1], head: /^HEAD ([0-9a-f]+)$/m.exec(t)?.[1], bare: /^bare$/m.test(t) })).filter((t) => t.path);
  for (const { path } of folders.filter((t) => !t.bare)) {
    const why = isDir(path) ? await unsaved(mac, path) : path.startsWith('/Volumes/') ? GIT_SILENT : null; if (why) return why; // that disk is not connected now
  }
  const aside = await git(mac, repo, 'rev-parse', '--verify', '--quiet', 'refs/stash');
  if (aside.ok) return 'The project around it has work that was set aside (a stash).';
  const urls = await git(mac, repo, 'config', '--get-regexp', '^remote\\..*\\.url$'), servers = [...urls.out.matchAll(/^remote\.(.*)\.url (.*)$/gm)].filter(([, , url]) => (url.includes('://') ? !/^file:/i.test(url) : /^[^/]+:/.test(url)));
  const ahead = await git(mac, repo, 'rev-list', '--max-count=1', 'HEAD', ...folders.map((t) => t.head).filter(Boolean), '--branches', '--tags', '--not', ...servers.map(([, name]) => `--remotes=${name}`));
  if (aside.code !== 1 || !ahead.ok) return GIT_SILENT;
  return ahead.out.trim() ? UNPUSHED : null;
});
/** Why git would miss this path, or null when git ignores all of it. */
async function missed(mac, repo, path) {
  const rel = relative(repo, path), kept = await git(mac, repo, '--literal-pathspecs', 'ls-files', '-z', '--', rel);
  if (!kept.ok) return GIT_SILENT;
  if (kept.out) return 'Git keeps files from it.';
  return (await git(mac, repo, 'check-ignore', '-q', '--', `./${rel}`)).ok ? null : 'Git does not ignore it.';
}
/** Both, for every project around a path. Outside git there is nothing to ask. */
async function inProject(mac, path) {
  const all = projectsAround(mac, path);
  for (const repo of all) { const why = await unfinished(mac, repo); if (why) return why; }
  return all.length ? missed(mac, all[0], path) : null;
}

/** Why what lies around a path keeps it safe: a key or somebody's data in any folder above it. */
function around(mac, path) {
  for (let d = dirname(path); d !== mac.home && under(mac.home, d); d = dirname(d)) { const why = once(mac, `around ${d}`, () => guards(mac, d)); if (why) return why; }
  return null;
}
/** The same for one folder. Old Kingmakers kept their data in server/data, some of them one folder further down. */
function guards(mac, dir) {
  const all = namesIn(dir), main = !relative(mac.home, dir).includes('/'), data = (d) => isDir(join(d, 'server', 'data'));
  if (!all) return UNREADABLE;
  if (data(dir) || (!main && all.some((n) => data(join(dir, n))))) return 'The folder around it keeps data (server/data).';
  if (WIDE.has(relative(mac.home, dir))) return null;
  const key = (n) => { const p = join(dir, n), s = stat(p); return KEY.test(n) || (!CODE.test(n) && (SECRET.test(n) || (secretWord(n) && !PAGE.test(n) && s?.isFile()))) || (s?.isFile() && s.size < 65_536 && WHOLE_KEY.test(begins(p, 8192))); };
  return all.some(key) ? 'A key lies in the folder around it.' : null;
}
/** The folder Kingmaker is released from, and everything any such folder has put together (dist): the next step may need it. */
function forRelease(mac, path) {
  if (mac.release && under(mac.release, path)) return true;
  return projectsAround(mac, path).some((repo) => isFile(join(repo, 'scripts', 'mac-release.mjs')) && under(join(repo, 'dist'), path));
}

/** Every reason to leave something alone, or null when it may go. Asked when it is found, and once more just before it goes. */
async function whyNot(mac, item) {
  for (const { path, id } of item.cuts) {
    const s = stat(path);
    if (!s) return 'It is not there any more.';
    if (s.isSymbolicLink()) return 'It is only a link to another place.';
    if (!(item.file ? s.isFile() : item.any || s.isDirectory()) || idOf(path) !== id) return 'Something else has taken its place.';
    if (s.dev !== mac.disk) return 'It is on another disk.';
    if (s.uid !== mac.uid) return 'It belongs to another account.';
    if (realpathSync.native(path) !== path) return 'A link leads to it.';
    const never = forbidden(path, mac.home); if (never) return never;
    if (forRelease(mac, path)) return RELEASE;
  }
  const near = item.known ? null : around(mac, item.path); if (near) return near;
  const connected = await disks(mac), open = await openPaths(mac), paths = item.cuts.map((c) => c.path), keys = paths.map(fold);
  if (!connected) return 'macOS could not say which disks are connected.';
  if (connected.some(({ at }) => keys.some((p) => under(p, at)))) return ELSEWHERE;
  // An app that was opened where it was downloaded runs from a hidden place that is connected to it.
  if (connected.some(({ from }) => from.startsWith('/') && keys.some((p) => under(p, from) || under(from, p)))) return OPEN;
  if (!open) return NOT_SAID;
  if ([...paths, ...item.watch].some((p) => isOpen(open, p))) return OPEN;
  if (!item.known) for (const p of paths) if (await partlyAway(p)) return AWAY; // from here on it is read
  return await item.prove() ?? (item.clear ? null : locked(mac, paths));
}

// ---- What can go, and the proof for each ----

/**
 * One thing that could go. paths: exactly what is removed. watch: what must not be open besides. prove(): why not, or null.
 * clear(): the maker's own way to remove it, when there is a good one. known: in one of the KNOWN places. file: not a folder.
 */
const thing = ({ paths, watch = [], ...rest }) => ({ ...rest, watch, cuts: paths.map((path) => ({ path, id: idOf(path) })) });
const daysSince = (mac, at) => (mac.now() - at) / DAY;
const notMarked = (who) => `${who} did not mark it as its own.`;
/** Why a folder holds more than its maker put there, or null: every file in it, however deep, has to be called what the
 *  maker calls its files. `like` is asked about the path as seen from the folder. */
async function strange(dir, like, who) {
  for await (const { name, path, dir: folder } of below(dir)) if (!folder && name !== '.DS_Store' && !like.test(path.slice(dir.length + 1))) return `It holds something ${who} did not put there.`;
  return null;
}

const CARGO_TAG = 'Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by cargo.\n';
/**
 * The folders in a Rust build folder that cargo calls internal, and what cargo and rustc call the files in them. Cargo changed
 * this in 2026: "build" now holds one folder for each package and build, and in it "fingerprint", "out" and "run"; before,
 * "deps" and ".fingerprint" lay beside it. What marks the folder as cargo's goes last, so that a removal that is cut off can
 * still be recognised.
 */
const HASH = '[0-9a-f]{16}', KIND = '((test|doc|run|check)-)?(lib|bin|example|test|bench|integration-test|build-script|custom-build)', TRACE = `(invoked\\.timestamp|((dep|output)-)?${KIND}-[^/]+)`;
export const CARGO_NAMES = Object.freeze({
  incremental: /^[\w-]+-[0-9a-z]{9,14}\/s-[0-9a-z]+-[0-9a-z]+(\.lock|-[0-9a-z]+\/([0-9a-z]{20,30}([.-][\w.-]*)?\.(o|dwo|bc|ll|s)|(dep-graph|query-cache|work-products|thin-lto-past-keys)(\.part)?\.bin|metadata\.rmeta))$/,
  deps: new RegExp(`^((lib)?[^/]+-${HASH}(\\.[^/]+)?(/Contents/.+)?|[\\w-]+\\.(rlib|rmeta|d|a|so|dylib|dll|lib|pdb|wasm|exe))$`),
  build: new RegExp(`^([^/]+-${HASH}/(build[-_]script[-_][^/]*(/Contents/.+)?|invoked\\.timestamp|output|root-output|stderr|out/.+)|[^/]+/${HASH}/(fingerprint/${TRACE}|run/(invoked\\.timestamp|root-output|stdout|stderr)|out/.+))$`),
  '.fingerprint': new RegExp(`^[^/]+-${HASH}/${TRACE}$`),
});
/** The folders of single builds in "build", by the newer way of cargo. */
const buildsIn = (build) => foldersIn(build).flatMap(foldersIn).filter((d) => isDir(join(d, 'fingerprint')));
/** A Rust build folder. Finished programs, docs and packages beside those folders stay. */
function rustFolder(mac, target) {
  const profile = (d) => (isDir(join(d, '.fingerprint')) && isDir(join(d, 'deps'))) || buildsIn(join(d, 'build')).length > 0, project = dirname(target);
  const profiles = foldersIn(target).flatMap((d) => (profile(d) ? [d] : foldersIn(d).filter(profile)));
  const paths = profiles.flatMap((d) => Object.keys(CARGO_NAMES).map((n) => join(d, n)).filter(isDir)), builds = paths.filter((p) => basename(p) === 'build');
  const item = thing({ group: 'build', path: target, paths, watch: project !== mac.home && isFile(join(project, 'Cargo.toml')) ? [project] : [], async prove() {
    if (!begins(join(target, 'CACHEDIR.TAG')).startsWith(CARGO_TAG) || !isFile(join(target, '.rustc_info.json'))) return notMarked('Cargo');
    if (!isFile(join(project, 'Cargo.toml'))) return 'There is no project beside it.';
    if (!projectsAround(mac, target).length) return NO_GIT;
    const days = daysSince(mac, newest([...paths, ...profiles, ...builds.flatMap(buildsIn).map((d) => join(d, 'fingerprint'))])); if (days < 1) return 'It was used today.';
    item.group = days < 14 ? 'recent' : 'build';
    const why = await running(mac, CARGO_RUNS, 'A build is running.') ?? await usedBy(mac, project, 'A program from it is running.') ?? await inProject(mac, target) ?? await pointedAt(mac, project); if (why) return why;
    // The debug symbols of a finished program: a link beside it that leads into these folders, or parts of the program that
    // are only kept for that. A new build does not make the same ones again.
    if (profiles.flatMap((d) => [d, join(d, 'examples')]).flatMap(pathsIn).filter(isLink).some((l) => paths.some((p) => under(p, leadsTo(l))))) return 'A link beside it leads into it.';
    for (const p of paths) {
      const other = await strange(p, CARGO_NAMES[basename(p)], 'Cargo') ?? (builds.includes(p) ? await outChanged(p) : null); if (other) return other;
      if (basename(dirname(p)) !== 'debug' && basename(p) !== 'incremental') for await (const { name } of below(p)) if (name.endsWith('.rcgu.o')) return 'It holds the debug symbols of a finished program.';
    }
    return null;
  } });
  return item;
}
/**
 * Everything in "out" was there when cargo wrote down that this build had ended: whatever is newer was put there, or changed,
 * by somebody else. What a build script writes can have any name; what rustc writes begins with the name of the package.
 */
async function outChanged(build) {
  const all = [...foldersIn(build).map((d) => ({ d, ends: [join(d, 'output')], script: true })), ...buildsIn(build).map((d) => ({ d, ends: ['fingerprint', 'run'].flatMap((n) => pathsIn(join(d, n))), script: isDir(join(d, 'run')) }))];
  for (const { d, ends, script } of all) {
    const out = join(d, 'out'), end = Math.max(0, ...ends.filter(isFile).map((p) => written(stat(p)))); if (!isDir(out)) continue;
    const like = ends.map((p) => new RegExp(`^${KIND}-(.+?)(\\.json)?$`).exec(basename(p))?.[4]).filter(Boolean).map((n) => new RegExp(`^(lib)?${n.replace(/\W/g, '_')}(-${HASH})?(\\.[^/]+)?(/Contents/.+)?$`));
    for await (const { name, path, dir } of below(out)) {
      const theirs = script && somebodys(name); if (theirs) return theirs; if (dir) continue;
      if (!script && !like.some((l) => l.test(relative(out, path)))) return 'It holds something Cargo did not put there.';
      if (written(stat(path)) > end + 1000) return 'It was changed after Cargo made it.';
    }
  }
  return null;
}
/** The same for the sources cargo unpacked: it writes .cargo-ok into each when it is done, and nothing may be newer. */
async function cratesChanged(dir) {
  for (const crate of pathsIn(dir)) {
    if (!isDir(crate) || !/-\d+\.\d+\.\d+[^/]*$/.test(crate)) return 'It holds something Cargo did not put there.';
    const ok = stat(join(crate, '.cargo-ok')); if (!ok?.isFile()) return 'Cargo did not finish unpacking all of it.';
    for await (const f of below(crate)) if (!f.dir && written(stat(f.path)) > written(ok) + 5) return 'It was changed after Cargo unpacked it.';
  }
  return null;
}
/**
 * Why Go's folder of modules is not exactly what Go downloaded, or null. Beside each module Go keeps a checksum of all files
 * in it (.ziphash); it is worked out again here, the way "go mod verify" does it.
 */
async function modulesChanged(top) {
  const rest = [top], MORE = 'It holds something Go did not put there.', kept = join(top, 'cache', 'download');
  if (pathsIn(join(top, 'cache', 'vcs')).length) return 'It may hold private modules.'; // fetched from where they were made, not from Go's public server
  while (rest.length) {
    const at = rest.pop();
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, e.name), rel = relative(top, path), cut = rel.lastIndexOf('@');
      if (e.name === '.DS_Store' || rel === 'cache') continue;
      if (!e.isDirectory()) return MORE;
      if (!e.name.includes('@')) rest.push(path);
      else if (await moduleSum(path, rel) !== begins(join(kept, rel.slice(0, cut), '@v', `${rel.slice(cut + 1)}.ziphash`)).trim()) return 'It was changed after Go unpacked it.';
    }
  }
  return strange(join(top, 'cache'), /^(lock|download\/(sumdb\/.+|.+\/@latest|.+\/@v\/(list|[^/]+\.(info|mod|zip|ziphash|lock))))$/, 'Go');
}
async function moduleSum(dir, rel) {
  const name = rel.replace(/!([a-z])/g, (_, c) => c.toUpperCase()), lines = []; // Go writes a capital letter as "!" and the small one
  for await (const { name: file, path, dir: folder } of below(dir)) {
    if (folder) continue; if (!isFile(path)) return null;
    // Go's own program comes as a module too, with its go.mod files under another name; Go copies them when it is used.
    if (file === 'go.mod' && isFile(join(dirname(path), '_go.mod')) && readFileSync(path).equals(readFileSync(join(dirname(path), '_go.mod')))) continue;
    lines.push([Buffer.from(`${name}/${relative(dir, path)}`), createHash('sha256').update(readFileSync(path)).digest('hex')]);
  }
  const all = createHash('sha256'); for (const [file, hash] of lines.sort((a, b) => Buffer.compare(a[0], b[0]))) all.update(`${hash}  ${file}\n`);
  return `h1:${all.digest('base64')}`;
}

const IDENTIFIER = 'com.ronininc.solghost';
const infoOf = async (mac, app, key) => { const r = await mac.run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')]); return r.ok ? r.out.trim() : ''; };
const codesign = (mac, ...args) => mac.run('/usr/bin/codesign', args, { timeout: 600_000 });
const wholeSeal = async (mac, app) => (await codesign(mac, '--verify', '--deep', '--strict', app)).ok;
/** Is version `a` the same as `b`, or a later one? */
const atLeast = (a, b) => { const n = (v) => /^\d+(\.\d+)*$/.test(v) && v.split('.').map(Number), x = n(a), y = n(b); if (!x || !y) return false; for (let i = 0; i < 4; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return true; };
/** Why this copy may be needed, or null: another Kingmaker has to be in Applications, whole, and not older than this one. */
async function noOther(mac, app, version) {
  const others = mac.applications.map((d) => leadsTo(join(d, 'Kingmaker.app'))).filter((p) => p && !under(app, p));
  if (!others.length) return 'No other Kingmaker is in Applications, so this may be the one you use.';
  for (const p of others) {
    const good = await once(mac, `good ${p}`, async () => (await infoOf(mac, p, 'CFBundleIdentifier') === IDENTIFIER && await wholeSeal(mac, p) ? infoOf(mac, p, 'CFBundleShortVersionString') : ''), mac.steady);
    if (atLeast(good, version)) return null;
  }
  return 'The Kingmaker in Applications is older or not whole, so this may be the one you need.';
}
/** A copy of Kingmaker outside Applications. It goes only when it is, to the byte, one that was published. */
function appCopy(mac, app) {
  return thing({ group: 'kingmaker', path: app, paths: [app], async prove() {
    if (await infoOf(mac, app, 'CFBundleIdentifier') !== IDENTIFIER) return 'It is not Kingmaker.';
    const signed = await codesign(mac, '-dv', '--verbose=4', app), hash = signed.ok && /^CDHash=([0-9a-f]{40})$/m.exec(signed.err)?.[1];
    if (!hash || !Object.values(mac.published).includes(hash)) return 'It is a build of its own, not a published one, so it cannot be downloaded again.';
    if (daysSince(mac, Math.max(...[app, join(app, 'Contents')].map((p) => written(stat(p))))) < 3) return 'It was put there in the last three days.';
    const why = await noOther(mac, app, await infoOf(mac, app, 'CFBundleShortVersionString')) ?? await usedBy(mac, app, 'It is running.') ?? await pointedAt(mac, app) ?? await inProject(mac, app);
    return why ?? (await wholeSeal(mac, app) ? null : 'Its seal is broken: something in it was changed or added.');
  } });
}

const POINTED = 'Something on this Mac starts from it.';
/**
 * Why something on this Mac may start from this folder, or null: a service, the Dock, a shell setting, a timed job, a tool
 * of an assistant, a command, a file to double-click. The settings are only searched for its path; nothing in them is kept
 * or shown. In a project, "from it" is also the folder of the project itself, when it is named alone.
 */
async function pointedAt(mac, path) {
  const { texts, links, aliases, closed } = await once(mac, 'starts', () => startsFrom(mac), mac.steady);
  if (closed) return `Something may start from it: ${short(mac, closed)} could not be read.`;
  const repo = projectsAround(mac, path)[0], rel = (p) => fold(relative(mac.home, p)), over = [];
  for (let d = dirname(path); d !== mac.home && (repo ? under(repo, d) : d === dirname(path) && rel(d).includes('/')); d = dirname(d)) over.push(d);
  return texts.some((t) => named(t, rel(path)) || over.some((d) => named(t, rel(d), true))) || links.some((l) => under(path, l)) || aliases.some((a) => rel(path).split('/').every((n) => a.includes(n)))
    || Object.entries(process.env).some(([k, v]) => /^(KINGMAKER|SOL_GHOST|SOLOMON)_/.test(k) && under(fold(path), fold(String(v)))) ? POINTED : null;
}
/** Everything on this Mac that says what starts from where, as plain text in one spelling. closed: a settings file in the
 *  home folder that is there but cannot be read, so nobody knows. */
async function startsFrom(mac) {
  const at = (rel) => join(mac.home, rel), support = 'Library/Application Support', texts = [], links = [], aliases = [], seen = new Set(); let closed = null;
  const read = async (file) => {
    let size; try { const s = statSync(file); if (!s.isFile()) return ''; size = s.size; } catch { return ''; }
    try {
      if (size > 100e6) throw Error('too big to be read');
      const bytes = readFileSync(file); if (!bytes.subarray(0, 8).equals(Buffer.from('bplist00'))) return bytes.toString('utf8');
      const r = await mac.run('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', file]); if (!r.ok) throw Error('not a list'); return r.out;
    } catch { return unread(file); }
  };
  /** What only an administrator can read (macOS has a few such programs) does not start a project of yours. */
  const unread = (file) => { if (under(mac.home, file)) closed ??= file; return ''; }, first = (file, bytes) => { try { return away(stat(file)) ? '' : begins(file, bytes); } catch { return unread(file); } };
  /** A path can be written with &amp;, %20, \u00f6, "\ " or with quotes in it. */
  const add = (text) => {
    const letters = text.replace(/&#x([0-9a-f]+);|\\u([0-9a-f]{4})/gi, (_, a, b) => String.fromCodePoint(Math.min(parseInt(a ?? b, 16), 0x10ffff))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
      .replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' })[n]).replace(/(%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } }).replace(/\\([^\p{L}\p{N}\s]| )/gu, '$1');
    texts.push(...new Set([text, letters, letters.replace(/["']/g, '')].map(fold)));
  };
  /** A shell setting, and the files it reads in turn. */
  const setting = async (file, depth = 0) => {
    if (seen.has(file) || depth > 3) return; seen.add(file); const text = await read(file); add(text);
    for (const [, next] of text.matchAll(/(?:^|[;&|{(]|\b(?:then|do|else))\s*(?:source|\.)\s+["']?([^\s"';&|)]+)/gm)) { const p = next.replace(/^~(?=\/)|^\$\{?HOME\}?/, mac.home); if (p.startsWith('/')) await setting(p, depth + 1); }
  };
  for (const n of ['.zshenv', '.zprofile', '.zshrc', '.zlogin', '.bash_profile', '.bash_login', '.bashrc', '.profile']) await setting(at(n));
  const lists = [at('Library/LaunchAgents'), '/Library/LaunchAgents', '/Library/LaunchDaemons', ...['Google/Chrome', 'Google/Chrome Beta', 'Google/Chrome Canary', 'Chromium', 'BraveSoftware/Brave-Browser', 'Microsoft Edge', 'Arc/User Data', 'Mozilla'].map((b) => at(`${support}/${b}/NativeMessagingHosts`))].flatMap(pathsIn);
  const again = pathsIn(at('Library/Preferences/ByHost')).filter((p) => basename(p).startsWith('com.apple.loginwindow.')); // opened again after a restart
  const tools = ['.claude/settings.json', '.mcp.json', '.cursor/mcp.json', '.gemini/settings.json', '.config/zed/settings.json', '.codeium/windsurf/mcp_config.json', `${support}/Claude/claude_desktop_config.json`, `${support}/Code/User/mcp.json`];
  for (const p of [...lists, ...again, ...[...tools, 'Library/Preferences/com.apple.dock.plist', '.pm2/dump.pm2', `${support}/Solomon/Chrome Connector/launch`].map(at), ...mac.hints]) add(await read(p));
  // These two also list every folder somebody ever worked in. That starts nothing, so only the rest is searched.
  add((await read(at('.codex/config.toml'))).replace(/^\s*\[projects\.[^\n]*$/gm, ''));
  const claude = await read(at('.claude.json')), told = [], START = /^(mcpServers|hooks|statusLine|apiKeyHelper)$/;
  if (claude) try { (function walk(v) { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (START.test(k)) told.push(x); else walk(x); })(JSON.parse(claude)); add(JSON.stringify(told)); } catch { closed ??= at('.claude.json'); }
  add((await mac.run('/usr/bin/crontab', ['-l'])).out);
  const commands = new Set([at('.local/bin'), at('bin'), '/usr/local/bin', '/opt/homebrew/bin', ...String(process.env.PATH ?? '').split(':').filter((d) => d.startsWith('/'))]);
  for (const p of [...commands].flatMap(pathsIn)) if (isLink(p)) links.push(leadsTo(p)); else if (first(p, 2) === '#!') add(first(p, 65_536));
  for (const p of [...mac.applications, at('Desktop')].flatMap(pathsIn)) {
    if (isLink(p)) links.push(leadsTo(p));
    else if (/\.(command|sh|tool|zsh|bash)$/.test(p)) add(first(p, 65_536));
    else if (first(p, 12) === 'book\0\0\0\0mark') aliases.push(fold(first(p, 4 << 20))); // an alias made in Finder
  }
  return { texts, links: links.filter(Boolean), aliases, closed };
}

/** <app>.notarize.zip: the copy the release packs for Apple's check. Older releases never removed it. */
function packedCopy(mac, zip) {
  const app = zip.slice(0, -'.notarize.zip'.length);
  return thing({ group: 'kingmaker', file: true, path: zip, paths: [zip], async prove() {
    if (!isDir(app)) return 'The app is not beside it, so it may be the only copy.';
    return await running(mac, RELEASE_RUNS, 'A release is running.') ?? await inProject(mac, zip) ?? (await partlyAway(app) ? AWAY : await isCopyOf(zip, app));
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

/** Why GitHub does not have this very file in a release of `repo`: the same name, size and checksum. Or null, when it has. */
async function notOnline(mac, repo, path) {
  const NOT = 'GitHub does not have the same file.';
  mac.online[repo] ??= mac.run('gh', ['api', `repos/${repo}/releases?per_page=100`, '--paginate', '--jq', '.[] | select(.draft | not) | .assets[] | select(.state == "uploaded") | [.name, .size, .digest] | @tsv']);
  const answer = await mac.online[repo]; if (!answer.ok) return 'GitHub could not be asked.';
  const { size } = stat(path), same = answer.out.split('\n').map((l) => l.split('\t')).filter(([n, bytes, digest]) => n === basename(path) && Number(bytes) === size && digest);
  if (!same.length) return NOT;
  const digest = `sha256:${await sha256(path)}`; return same.some(([, , d]) => d === digest) ? null : NOT;
}
/** A big file in a dist folder: a part of a release or an installer. It goes when GitHub has the same bytes. */
function releaseFile(mac, path) {
  return thing({ group: 'kingmaker', file: true, path, paths: [path], async prove() {
    const repo = projectsAround(mac, path)[0]; if (!repo) return NO_GIT;
    const why = await running(mac, RELEASE_RUNS, 'A release is running.') ?? await inProject(mac, path); if (why) return why;
    const url = oneLine(await git(mac, repo, 'config', '--get', 'remote.origin.url')), name = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url)?.[1];
    return name ? notOnline(mac, name, path) : 'It is not known where on GitHub it would be.';
  } });
}

/** The databases Xcode itself keeps in these two folders. */
const XCODE_DATA = /\/Intermediates\.noindex\/(.*\/)?XCBuildData\/build\.db$|\/Index\.noindex\/(.*\/)?(data|lock)\.mdb$/;
/** The places where developer tools keep what they can fetch or make again, each with the marks of its tool. */
function knownPlaces(mac) {
  const at = (rel) => join(mac.home, rel), caches = 'Library/Caches', found = [];
  const add = (group, rel, paths, prove, more = {}) => {
    const path = at(rel), there = paths.filter(isDir); if (there.length) found.push(thing({ group, known: true, path, paths: there, prove: () => prove(there), ...more }));
  };
  const one = (rel, prove, more) => add('downloads', rel, [at(rel)], ([d]) => prove(d), more);
  // Tools started with npx run on from another folder beside it, so they do not mind.
  const npm = ['index-v5', 'content-v2'].map((n) => at(`.npm/_cacache/${n}`)), NPM = [/^[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{60}$/, /^sha\d+\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{36,124}$/];
  add('downloads', '.npm/_cacache', npm, async ([index, content]) => await running(mac, NPM_RUNS, 'npm is installing something.')
    ?? (content ? await strange(index, NPM[0], 'npm') ?? await strange(content, NPM[1], 'npm') : notMarked('npm')));
  one(`${caches}/Homebrew/downloads`, async (d) => await running(mac, BREW_RUNS, 'Homebrew is running.') ?? strange(d, /^[0-9a-f]{64}--[^/]+$/, 'Homebrew'));
  for (const n of ['http', 'http-v2']) one(`${caches}/pip/${n}`, async (d) => await running(mac, PIP_RUNS, 'pip is installing something.') ?? strange(d, /^([0-9a-f]\/){5}[0-9a-f]{56}(\.body)?$/, 'pip'));
  for (const kind of ['src', 'cache']) for (const n of namesIn(at(`.cargo/registry/${kind}`)) ?? []) {
    if (!/^index\.crates\.io-[0-9a-f]{16}$/.test(n)) continue; // what comes from a private server may not be there again
    one(`.cargo/registry/${kind}/${n}`, async (d) => {
      if (!begins(at('.cargo/registry/CACHEDIR.TAG')).startsWith(CARGO_TAG)) return notMarked('Cargo');
      return await running(mac, CARGO_RUNS, 'A build is running.') ?? (kind === 'src' ? cratesChanged(d) : strange(d, /^[\w-]+-\d+\.\d+\.\d+[\w.+-]*\.crate$/, 'Cargo'));
    });
  }
  for (const n of namesIn(at(`${caches}/Kingmaker Installer`)) ?? []) {
    if (!/^v\d+\.\d+\.\d+$/.test(n)) continue;
    one(`${caches}/Kingmaker Installer/${n}/parts`, async (d) => {
      const why = await running(mac, INSTALLER_RUNS, 'The installer is running.') ?? (daysSince(mac, newest([d])) < 1 ? 'It was used today.' : null) ?? await strange(d, /^Kingmaker-[\w.]+\.part\d+(\.ok)?$/, 'the installer'); if (why) return why;
      for (const p of pathsIn(d).filter((x) => !x.endsWith('.ok'))) { const missing = await notOnline(mac, REPO, p); if (missing) return missing; }
      return null;
    });
  }
  // Go locks these folders against changes, so its own command clears them.
  const go = (...args) => mac.run('go', args, { cwd: mac.home, env: { ...process.env, GOTOOLCHAIN: 'local', GOFLAGS: '' }, timeout: 600_000 });
  one('go/pkg/mod', async (d) => {
    const answer = await go('env', '-json', 'GOMODCACHE', 'GOPRIVATE', 'GONOPROXY', 'GONOSUMDB', 'GOPROXY');
    let env; try { env = JSON.parse(answer.out); } catch { return 'The go command, which clears it, is not here.'; }
    if (env.GOMODCACHE !== d) return 'Go keeps them somewhere else.';
    if (env.GOPRIVATE || env.GONOPROXY || env.GONOSUMDB || !/^https:\/\/proxy\.golang\.org\b/.test(env.GOPROXY)) return 'It may hold private modules.';
    return await running(mac, GO_RUNS, 'Go is running.') ?? (isDir(join(d, 'cache', 'download')) ? modulesChanged(d) : notMarked('Go'));
  }, { clear: async () => (await go('clean', '-modcache')).ok });
  const built = at(`${caches}/go-build`), sorted = foldersIn(built).filter((d) => /^[0-9a-f]{2}$/.test(basename(d))); // "fuzz" beside them stays
  add('build', `${caches}/go-build`, sorted, async (all) => {
    if (!begins(join(built, 'README')).startsWith('This directory holds cached build artifacts from the Go build system.')) return notMarked('Go');
    const why = await running(mac, GO_RUNS, 'Go is running.'); if (why) return why;
    for (const d of all) { const other = await strange(d, /^[0-9a-f]{64}-[ad](\/[^/]+)?$/, 'Go'); if (other) return other; }
    return null;
  });
  for (const d of foldersIn(at('Library/Developer/Xcode/DerivedData')).filter((x) => /-[a-z]{28}$/.test(x))) {
    add('build', relative(mac.home, d), ['Build/Intermediates.noindex', 'Index.noindex'].map((n) => join(d, n)), async (all) => { // finished apps and logs stay
      const of = await mac.run('/usr/bin/plutil', ['-extract', 'WorkspacePath', 'raw', '-o', '-', join(d, 'info.plist')]);
      if (!of.ok || !of.out.trim().startsWith('/')) return notMarked('Xcode');
      const why = await running(mac, XCODE_RUNS, 'Xcode is running.') ?? (daysSince(mac, newest(all)) < 14 ? 'It was used in the last two weeks.' : null); if (why) return why;
      for (const p of all) for await (const { name, path } of below(p)) { const theirs = XCODE_DATA.test(path) ? null : somebodys(name); if (theirs) return theirs; }
      return null;
    });
  }
  const uv = at('.cache/uv'); if (isDir(uv)) mac.left.push({ path: uv, why: UV });
  return found;
}

// ---- What an earlier run left ----

/** The notes in a folder where things were set aside: { n: { from, id, begun } }, or null when it is not such a folder. */
function notesIn(hold) {
  const notes = {}; try { for (const line of readFileSync(join(hold, NOTE), 'utf8').split('\n').filter(Boolean)) { const { n, ...more } = JSON.parse(line); notes[n] = { ...notes[n], ...more }; } } catch { return null; }
  return notes;
}
/**
 * An earlier run may have been cut off. What it had only set aside goes back to its place, and is then looked at like
 * everything else. What it had begun to remove cannot be made whole again: that is offered, unless somebody put something
 * there since. With `look`, nothing is moved.
 */
async function leftovers(mac, look) {
  const items = []; let back = 0;
  for (const hold of foldersIn(mac.home).filter((d) => HOLD.test(basename(d)))) {
    const notes = notesIn(hold), leave = (path, why) => mac.left.push({ path, why });
    if (!notes) { leave(hold, 'It only has the name of something this left behind.'); continue; }
    const busy = await running(mac, /(^|[\s/])make-room\.mjs(\s|$)/, 'This is still at work in another window.'); if (busy) { leave(hold, busy); continue; }
    for (const path of pathsIn(hold).filter((p) => basename(p) !== NOTE)) {
      const { from, id, begun } = notes[basename(path)] ?? {};
      if (!from || id !== idOf(path)) leave(path, 'Something else has taken its place.');
      else if (begun) items.push(thing({ group: 'again', known: true, any: true, lies: true, path, paths: [path], note: from, prove: () => newerThan(path, begun) }));
      else if (stat(from) || forbidden(from, mac.home) || leadsTo(dirname(from)) !== dirname(from)) leave(path, `It was set aside when this ran before. Its place is taken now: ${short(mac, from)}.`);
      else if (look) leave(path, 'It was set aside when this ran before. The next run puts it back.');
      else try { mac.move(path, from); back += 1; } catch { leave(path, REFUSED); }
    }
    tidy(hold);
  }
  if (back) mac.print(`This was cut off when it ran before. What it had set aside is back in its place (${back}).`);
  return items;
}
async function newerThan(path, time) {
  const s = stat(path), NEW = 'Something was put there since.';
  if (!s.isDirectory()) return written(s) > time ? NEW : null;
  for await (const f of below(path)) if (!f.dir && written(stat(f.path)) > time) return NEW;
  return null;
}
/** Removes the folder for what is set aside, when only its notes are in it, and what Finder leaves in every folder. */
function tidy(hold) {
  if (!namesIn(hold)?.every((n) => n === NOTE)) return;
  try { for (const n of ['.DS_Store', '.localized', NOTE]) if (stat(join(hold, n))) unlinkSync(join(hold, n)); rmdirSync(hold); } catch { /* an empty folder is no reason to stop */ }
}

// ---- Looking ----

/** Folders that belong to a tool. There is nothing in them for this script, and they hold most of the files on a developer's Mac. */
const TOOLS = /^(\.git|\.hg|\.svn|\.venv|venv|site-packages|__pycache__|\.build|\.next|\.cache|\.gradle|\.terraform|\.tox|Pods)$/;
/** One pass over the ordinary folders of the home folder. It stops at everything it knows, so what is in there is not read. */
async function search(mac) {
  const connected = new Set((await disks(mac) ?? []).map((d) => d.at)), rest = [{ dir: mac.home, depth: 0, dist: false }], found = []; let seen = 0;
  // macOS guards whole main folders, and System Settings opens those. A folder further down that lets nobody in has rights of its own.
  const closed = (path) => { mac.closed.push(path); mac.left.push({ path, size: 0, why: CLOSED }); };
  while (rest.length) {
    const { dir, depth, dist } = rest.pop(); let list; try { list = readdirSync(dir, { withFileTypes: true }); } catch { if (depth < 2) closed(dir); else mac.left.push({ path: dir, size: 0, why: UNREADABLE }); continue; }
    const all = new Set(list.map((e) => e.name)), main = depth === 0;
    if (++seen % 500 === 0) mac.live.say(`Looking through your folders, ${seen} so far`);
    if (!main && all.has('CACHEDIR.TAG') && all.has('.rustc_info.json')) { found.push(rustFolder(mac, dir)); continue; }
    if (all.has('.git') && isFile(join(dir, 'scripts', 'mac-release.mjs'))) mac.makers.add(dir);
    if (!main) for (const n of ['.mcp.json', '.env', '.cursor/mcp.json', '.vscode/mcp.json']) if (all.has(n.split('/')[0]) && isFile(join(dir, n))) mac.hints.push(join(dir, n));
    for (const e of list) {
      const path = join(dir, e.name), n = e.name;
      if (e.isFile()) {
        if (n.endsWith('.app.notarize.zip')) found.push(packedCopy(mac, path));
        else if (dist && stat(path)?.size >= mac.worth) found.push(releaseFile(mac, path));
      }
      if (!e.isDirectory() || (main && (n.startsWith('.') || OFF.test(n)))) continue;
      if (n === 'node_modules') { mac.left.push({ path, why: PACKAGES }); continue; }
      if (n === 'Kingmaker.app') { found.push(appCopy(mac, path)); continue; }
      if (n === 'target' && all.has('Cargo.toml') && !isFile(join(path, '.rustc_info.json'))) { mac.left.push({ path, why: notMarked('Cargo') }); continue; }
      if (TOOLS.test(n) || BUNDLE.test(n) || depth > 11 || connected.has(fold(path)) || relative(mac.home, path) === 'go/pkg' || stat(path)?.dev !== mac.disk) continue;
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
async function proven(mac, finds, before = 0) {
  const offers = []; let done = 0;
  await eachOf(finds, async (item) => {
    const why = await whyNot(mac, item).catch(() => UNREADABLE);
    if (why) mac.left.push({ ...item, why });
    else { item.size = await measure(mac, item.cuts.map((c) => c.path)); if (item.size >= mac.worth || item.group === 'again') offers.push(item); else mac.small += 1; }
    done += 1; mac.live.say(`Checking what can go, ${done} of ${finds.length}, ${whole(before + sum(offers))} found`);
  });
  return offers;
}
/** Bytes in these folders, by the Mac's own du. Copies that share their space count in full, so this is "up to". */
async function measure(mac, paths) {
  const r = paths.length ? await mac.run('/usr/bin/du', ['-skx', ...paths], { timeout: 600_000 }) : { out: '' };
  return [...r.out.matchAll(/^(\d+)\t/gm)].reduce((n, m) => n + Number(m[1]) * 1024, 0);
}
/** How big what was left alone is. It is worked out while the window is open; only when somebody waits for it does it say so. */
async function weighLeft(mac) {
  const rest = mac.left.filter((l) => l.size === undefined && !isLink(l.path)); let done = 0;
  await eachOf(rest, async (l) => {
    if (mac.awaited) mac.live.say(`Measuring what was left alone, ${done} of ${rest.length}`);
    l.size ??= await measure(mac, (l.cuts?.map((c) => c.path) ?? [l.path]).filter((p) => stat(p))); done += 1;
  });
  mac.weighed = true;
}
const awaited = async (mac, work) => { mac.awaited = true; try { await work; } finally { mac.awaited = false; } };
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

/** What the release needs to have free, in bytes, as `check` in the folder it is made in would say after a "git pull". */
async function needed(mac) {
  if (!mac.release) return NEED_GB.unknown * 1e9;
  const FIXED = /const FREE_GB = (\d+);/, fixed = FIXED.exec(begins(join(mac.release, 'scripts', 'mac-release.mjs'), 65_536))?.[1];
  if (fixed) {
    // An older release script. The newest one may need less, and then the line at the end fetches it first.
    const r = await once(mac, 'newest', () => mac.run('gh', ['api', '-H', 'Accept: application/vnd.github.raw', `repos/${REPO}/contents/scripts/mac-release.mjs?ref=main`]), mac.steady);
    mac.pull = r.ok && r.out.includes('mac-release.mjs') && !FIXED.test(r.out); if (!mac.pull) return Number(fixed) * 1e9;
  }
  return Math.max(0, 1e9 * (existsSync(join(mac.applications[0], 'Kingmaker.app')) ? NEED_GB.kept : NEED_GB.first) - await alreadyThere(mac));
}
/** What this release has in its dist folder already, counted as `check` counts it. */
async function alreadyThere(mac) {
  const tag = `v${jsonIn(join(mac.release, 'package.json'))?.version}`, dist = (...p) => join(mac.release, 'dist', ...p), head = oneLine(await git(mac, mac.release, 'rev-parse', 'HEAD'));
  const signed = jsonIn(dist(`${tag}-signed.json`)), list = jsonIn(dist('release', tag, 'kingmaker-manifest.json'));
  const app = signed?.commit === head && isDir(dist('app', 'Kingmaker.app')), parts = list?.issuance?.tree?.commit === head && isFile(dist('release', tag, 'kingmaker-manifest.json.sig'));
  // An app that shares its space with the one in Applications, or that was not finished, cannot be counted from here.
  mac.partly = isDir(dist('app', 'Kingmaker.app')) && (!app || signed.copied);
  return Math.max(holds(dist('from')), app && !signed.copied ? holds(dist('app')) : 0) + holds(dist('release', tag)) + holds(dist('payload')) + (app || parts ? 1e9 : 0);
}

// ---- Asking the owner ----

/** The window. `activate` puts it in front, also when the list is open in TextEdit. */
const WINDOW = (standard) => [
  'on run argv', 'tell current application to activate',
  `set r to display dialog (item 1 of argv) with title (item 2 of argv) buttons {item 3 of argv, item 4 of argv, item 5 of argv} ${standard}cancel button (item 3 of argv)`,
  'return button returned of r', 'end run'].join('\n');
/**
 * A real Mac window with three buttons: 'go', 'list' or 'stop'. Anything but the exact word on a button is a stop. The Return
 * key never means "Make room": it shows the list, and once the list was shown (`listed`) it does nothing.
 */
export async function askInWindow(text, { run = shell, listed = false } = {}) {
  const r = await run('/usr/bin/osascript', ['-e', WINDOW(listed ? '' : 'default button (item 4 of argv) '), text, 'Kingmaker', STOP, LIST, GO], { timeout: 0 }), said = r.out.trim();
  if (!r.ok) return said || /-128/.test(r.err) ? 'stop' : 'no window';
  return said === GO ? 'go' : said === LIST ? 'list' : 'stop';
}
const groupsOf = (items) => Object.keys(GROUPS).map((g) => ({ says: GROUPS[g], of: items.filter((i) => i.group === g), shared: g === 'kingmaker' })).filter(({ of }) => of.length).sort((a, b) => sum(b.of) - sum(a.of));
/** The sizes as they are shown, added up, so that the total fits what stands above it. */
const together = (items) => groupsOf(items).reduce((n, { of }) => n + rounded(sum(of)), 0);

function windowText(mac, { items, plenty, more }, free, again = false) {
  const missing = mac.need - free - sum(items), is = `${down(free)} is free`;
  const first = !again ? `${is} on this Mac.` : free < mac.need ? `That was not quite enough: ${is} now.` : `That is only just enough: ${is} now.`;
  return [`${first} Building Kingmaker needs about ${up(mac.need)}.`, '', 'This can go. Nothing you made is in it:', '',
    ...groupsOf(items).map(({ says, of, shared }) => `${shared ? upTo(rounded(sum(of))) : whole(sum(of))}  ${says}`), '',
    `Together that is ${upTo(together(items))}. What you made, your keys, your models and the apps in Applications stay as they are.`,
    ...(missing > 0 ? [`This is not enough by itself: about ${up(missing)} will still be missing.`] : plenty && more ? ['More could go, but this should be enough.'] : []), '',
    `Press "${GO}" to remove it.`].join('\n');
}
/** A path as people read it. Signs that would start a new line or turn the text around are shown as "?". */
const short = (mac, path) => (under(mac.home, path) ? `~${path.slice(mac.home.length)}` : path).replace(/[\x00-\x1f\x7f-\x9f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, '?');
/** Exactly what goes, in lines: a folder by itself, or folders beside each other on one line. */
function exactly(mac, item) {
  const by = Map.groupBy(item.cuts.map((c) => c.path), (p) => dirname(p)), called = (paths) => paths.map((p) => basename(p));
  const lines = [...by].map(([d, paths]) => (paths.length === 1 ? short(mac, paths[0])
    : `${short(mac, d)}: the ${paths.length > 8 ? `${paths.length} folders from ${called(paths)[0]} to ${called(paths).at(-1)}` : `folders ${called(paths).join(', ')}`}`));
  return [...lines.map((l, i) => `${i ? ' '.repeat(10) : fine(item.size).padStart(8)}  ${l}`), ...(item.note ? [`${' '.repeat(12)}from ${short(mac, item.note)}`] : [])];
}
const FIRST_LINE = 'Making room on this Mac', LAST_LINE = 'Number of this page: ';
function listText(mac, items, free, title) {
  const big = (list) => [...list].sort((a, b) => (b.size ?? 0) - (a.size ?? 0)), reasons = [...Map.groupBy(mac.left, (l) => l.why)].sort((a, b) => sum(b[1]) - sum(a[1]));
  return [`${FIRST_LINE}, ${new Date(mac.now()).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })}`,
    `${down(free)} is free. Building Kingmaker needs about ${up(mac.need)}.`, '', title,
    ...groupsOf(items).flatMap(({ says, of }) => ['', `${says} ${whole(sum(of))}`, ...big(of).flatMap((i) => exactly(mac, i))]), ...(items.length ? [] : ['', 'Nothing.']), '',
    ...(reasons.length ? ['LEFT ALONE', ...reasons.flatMap(([why, of]) => ['', `${why} (${of.length})`, ...big(of).map((l) => `${(l.size ? fine(l.size) : '').padStart(8)}  ${short(mac, l.path)}`)]), ''] : []),
    ...(mac.small ? [`${many(mac.small, 'thing')} more could go, but each is smaller than ${fine(mac.worth)}.`, ''] : []),
    'NEVER TAKEN', 'Documents, pictures, mail and everything else you made; keys; models; the data of your apps; everything in Applications;',
    'and anything from a project with work that is not saved or not pushed.', ''].join('\n');
}
/** Is this page just as it was written here? Whoever wrote something into it keeps it: the next list then gets another name. */
function ownPage(file) {
  const text = begins(file, 4 << 20), at = text.lastIndexOf(LAST_LINE);
  return text.startsWith(FIRST_LINE) && at > 0 && text.slice(at) === `${LAST_LINE}${mark(text.slice(0, at))}\n`;
}
const mark = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8);
/** The list as a text file in the home folder, or null when it cannot be written (a full disk). It never replaces a file
 *  that this did not write. */
function writeList(mac, text) {
  for (let i = 1; ; i++) {
    const file = join(mac.home, i === 1 ? LIST_FILE : LIST_FILE.replace('.', `-${i}.`)), fresh = `${file}.${process.pid}.${Date.now()}`;
    if (stat(file) && !ownPage(file)) continue;
    try { writeFileSync(fresh, `${text}\n${LAST_LINE}${mark(`${text}\n`)}\n`, { mode: 0o600, flag: 'wx' }); renameSync(fresh, file); return file; }
    catch { if (stat(fresh)) unlinkSync(fresh); return null; }
  }
}
/** Shows the window, and the list as often as it is asked for. 'go' only for the button that says so. */
async function decide(mac, pick, free, again) {
  const text = windowText(mac, pick, free, again); let measured = null, listed = false;
  for (;;) {
    mac.live.say('Waiting for your answer in the window', true); measured ??= weighLeft(mac).catch(() => {});
    const answer = await askInWindow(text, { run: mac.run, listed });
    if (answer !== 'list') return answer;
    mac.live.say('Writing the list'); await awaited(mac, measured); listed = true;
    const list = listText(mac, pick.items, free, `WHAT CAN GO, ${upTo(together(pick.items))}. Nothing goes before you press "${GO}".`), file = writeList(mac, list);
    if (!file) { mac.print(`There is no room to write the list, so here it is.\n\n${list}`); continue; }
    if (!(await mac.run('/usr/bin/open', ['-e', file])).ok) await mac.run('/usr/bin/open', [file]);
    mac.print(`The list is open; it is in ${short(mac, file)}. The window with the buttons is open again too. It may be behind the list.`); await mac.wait(2000);
  }
}

// ---- Removing ----

/** Removes a file, a link or a whole folder, from the bottom up. It never goes onto another disk, and never into anything it
 *  has not looked at itself. gone.files counts what went, so that a refusal at the very first file is told from one halfway. */
async function erase(mac, path, gone) {
  const s = lstatSync(path);
  if (s.dev !== mac.disk) throw Object.assign(Error(ELSEWHERE), { code: 'EXDEV' });
  if (!s.isDirectory()) { await mac.remove(path); gone.files += 1; return; }
  const inside = readdirSync(path, { withFileTypes: true });
  await eachOf(inside.filter((e) => e.isDirectory()), (e) => erase(mac, join(path, e.name), gone), 8);
  await eachOf(inside.filter((e) => !e.isDirectory()), async (e) => { await mac.remove(join(path, e.name)); gone.files += 1; }, 8);
  await rmdir(path);
}
const GENERAL = 'It could not be removed.';
const said = (error) => (/^E(PERM|ACCES)$/.test(error.code) ? REFUSED : error.code === 'ENOSPC' ? 'The disk is too full even for that.' : error.code === 'EXDEV' ? ELSEWHERE : GENERAL);
/**
 * Removes exactly these things: { gone, kept }. Each is looked at once more. What still passes is set aside in a new folder
 * in the home folder, which takes no time and no space. Then macOS says what is open: what somebody opened in between goes
 * back to its place, and the rest is removed. One failure does not stop the others.
 */
async function removeAll(mac, items) {
  const gone = [], kept = [], aside = []; let hold = null, n = 0; mac.steady.clear();
  const keep = (item, why) => kept.push({ ...item, size: undefined, why });
  const note = (entry) => appendFileSync(join(hold, NOTE), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  /** Puts back what was set aside. A path that somebody has used again in the meantime is not written over. */
  const putBack = (item, moved, why) => {
    const stuck = moved.toReversed().filter(({ from, to }) => { try { if (stat(from)) return true; mac.move(to, from); return false; } catch { return true; } });
    keep(item, stuck.length ? `${why} It is now in ${short(mac, hold)}, and ${NOTE} there says where it was.` : why);
  };
  /** Removes one thing for good. moved: where its parts are now. What stops halfway is said as it is, and where the rest is. */
  const wipe = async (item, moved) => {
    const rest = [...moved], done = { files: 0 };
    try {
      for (const { to, n: number } of moved) { if (number) note({ n: number, begun: Date.now() }); await erase(mac, to, done); rest.shift(); }
      gone.push(item);
    } catch (error) {
      if (!done.files) { if (item.lies || rest[0].from === rest[0].to) keep(item, said(error)); else putBack(item, rest, said(error)); return; }
      const [half, ...untouched] = rest, because = said(error); for (const { from, to } of untouched) if (from !== to && !stat(from)) mac.move(to, from);
      kept.push({ path: half.to, part: true, why: `It could only be removed in part.${because === GENERAL ? '' : ` ${because}`} This is the rest of ${short(mac, half.from)}.` });
    }
  };
  const FIRST = ['again', 'downloads'], place = (i) => FIRST.indexOf(i.group) + 1 || (i.path.endsWith('.zip') ? 3 : 4); // a zip is proven by the app beside it, which may go as well
  for (const [i, item] of [...items].sort((a, b) => place(a) - place(b) || b.size - a.size).entries()) {
    mac.live.say(`Looking at each folder once more, ${i + 1} of ${items.length}`); mac.cache.clear(); if (item.clear) mac.opened = null;
    const why = await whyNot(mac, item).catch(() => UNREADABLE); if (why) { keep(item, why); continue; }
    if (item.lies) { await wipe(item, item.cuts.map(({ path }) => ({ from: item.note, to: path }))); continue; }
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
        note({ n: String(n), from: path, id }); mac.move(path, to); moved.push({ from: path, to, n: String(n) });
        if (idOf(to) !== id) throw Error('Something else was in its place.');
      }
      aside.push({ item, moved });
    } catch (error) {
      if (error.code !== 'ENOSPC' || !item.known || moved.length) { putBack(item, moved, said(error)); continue; }
      // The disk is so full that not even a note can be written. A download that was just looked at goes from where it is.
      const open = await openPaths(mac, 0); if (!open || item.cuts.some(({ path }) => isOpen(open, path))) keep(item, open ? OPEN : NOT_SAID); else await wipe(item, item.cuts.map(({ path }) => ({ from: path, to: path })));
    }
  }
  const open = aside.length ? await openPaths(mac, 0) : [];
  for (const [i, { item, moved }] of aside.entries()) {
    mac.live.say(`Removing, ${i + 1} of ${aside.length}, ${down(mac.free())} is free now`);
    if (!open || [...moved.flatMap(({ from, to }) => [from, to]), ...item.watch].some((p) => isOpen(open, p))) putBack(item, moved, open ? OPEN : NOT_SAID);
    else await wipe(item, moved);
  }
  for (const d of new Set([hold, ...items.filter((i) => i.lies).map((i) => dirname(i.path))].filter(Boolean))) tidy(d);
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
  look = false, home = homedir(), account = userInfo().homedir, applications = ['/Applications', join(homedir(), 'Applications')], run = shell, print = console.log, live = liveLine(), free = null,
  need = null, worth = 50e6, published = PUBLISHED, now = Date.now, wait = sleep, move = renameSync, remove = unlink, cwd = process.cwd(), script = fileURLToPath(import.meta.url),
  platform = process.platform, root = process.getuid?.() === 0, uid = process.getuid?.(), disk = null, env = process.env,
} = {}) {
  if (platform !== 'darwin') { print('✗ This makes room on the Mac that builds Kingmaker. This is not a Mac.'); return 1; }
  if (root) { print('✗ Run this as yourself, without sudo.'); return 1; }
  const real = leadsTo(home); if (!real || real !== leadsTo(account)) { print('✗ This Terminal does not say which home folder is yours, so nothing was looked at. Open a new Terminal window and paste the line again.'); return 1; }
  const mac = {
    home: real, applications, run, live, worth, published, now, wait, move, remove, cwd, script, uid, env, need: 0, pull: false, partly: false, disk: disk ?? lstatSync(real).dev, print: (text) => { live.clear(); print(text); },
    free: free ?? (() => { const s = statfsSync(real); return s.bavail * s.bsize; }), cache: new Map(), steady: new Map(), online: {}, left: [], closed: [], hints: [], small: 0, makers: new Set(), release: null, awaited: false, weighed: false,
  };
  const before = mac.free(), gone = [], kept = []; let current = before, stopped = null;
  const settle = async () => { mac.release = releaseFolder(mac); mac.need = need === null ? await needed(mac) : need * 1e9; };
  try {
    mac.live.say('Looking'); await settle();
    if (before >= mac.need + MARGIN && !look) { mac.print(`✓ ${down(before)} is free on this Mac, and building Kingmaker needs about ${up(mac.need)}. Nothing has to go.\n${nextStep(mac)}`); return 0; }
    mac.print('Looking for room on this Mac. This can take a few minutes. Nothing is removed before you press a button.'); mac.live.say('Looking');
    let offers = await proven(mac, [...await leftovers(mac, look), ...knownPlaces(mac)]), searched = false;
    while (look || current < mac.need + MARGIN) {
      if (!searched && (look || !choose(mac, offers, current).plenty)) {
        const finds = await search(mac); searched = true; mac.weighed = false; await settle(); mac.cache.clear();
        offers.push(...await proven(mac, finds, sum(offers))); mac.left.push(...onlyNamed(mac));
      }
      const pick = choose(mac, offers, current);
      if (look) {
        await awaited(mac, weighLeft(mac)); mac.print(listText(mac, offers, current, `WHAT CAN GO, ${upTo(together(offers))}. Nothing was changed.`));
        if (pick.items.length) mac.print(`The window would say:\n\n${windowText(mac, pick, current)}\n`); return 0;
      }
      if (!pick.items.length) break;
      const answer = await decide(mac, pick, current, gone.length > 0); if (answer !== 'go') { stopped = answer; break; }
      mac.print(`Removing ${many(pick.items.length, 'thing')}. ${pick.items.length === 1 ? 'It' : 'Each'} is checked once more first. This can take a few minutes.`);
      const done = await removeAll(mac, pick.items), was = current;
      gone.push(...done.gone); kept.push(...done.kept); mac.left.push(...done.kept); offers = offers.filter((o) => !pick.items.includes(o)); mac.weighed = false;
      mac.live.say('Waiting for macOS to give the space back'); current = await settled(mac);
      if (current < mac.need && await heldBack(mac, sum(done.gone), current - was)) { stopped = 'held'; break; }
    }
    return await finish(mac, { before, current, gone, kept, stopped });
  } finally { live.clear(); }
}
/** Did much less come back than went, and is a snapshot of Time Machine why? macOS lets go of those files by itself. */
const heldBack = async (mac, went, back) => went > 1e9 && back < 0.5 * went && /com\.apple\.TimeMachine/.test((await mac.run('/usr/bin/tmutil', ['listlocalsnapshots', '/'])).out);

/** A path so that it can be pasted: ~/a/b as it is, anything unusual in quotes. */
const pasted = (mac, path) => { const tilde = short(mac, path); return /^~?[\w./-]+$/.test(tilde) ? tilde : `'${path.replaceAll('\'', '\'\\\'\'')}'`; };
function nextStep(mac) {
  const at = mac.release, key = mac.env.KINGMAKER_RELEASE_SIGNING_KEY ? '' : '\n\nPaste it into the Terminal window you used for "check": only that one knows where the release key is.';
  return `\nBuild Kingmaker with this line:\n\n  ${at ? `cd ${pasted(mac, at)} && ${mac.pull ? 'git pull && ' : ''}` : ''}node scripts/mac-release.mjs build${at ? '' : '\n\nType it in the folder with Kingmaker\'s source.'}${key}`;
}
/** Says what really happened, by the measured space, and then one thing to do next. */
async function finish(mac, { before, current, gone, kept, stopped }) {
  const enough = current >= mac.need, lines = [], missing = mac.need - current, again = `\n\n  node ${pasted(mac, mac.script)}`, waits = stopped === 'stop' || stopped === 'no window';
  if (!waits && !enough) await awaited(mac, weighLeft(mac)); // after a "Stop" nobody should have to wait
  const page = gone.length || kept.length || !waits ? writeList(mac, listText(mac, gone, current, gone.length ? `WHAT WENT, ${upTo(together(gone))}.` : 'NOTHING WENT.')) : null, list = page && short(mac, page);
  const amount = Math.floor(current / 1e9) > Math.floor(before / 1e9) ? down : (n) => `${(Math.floor(n / 1e8) / 10).toFixed(1)} GB`;
  if (gone.length || kept.some((k) => k.part)) lines.push(`${enough ? '✓' : '✗'} ${amount(current)} is free now. It was ${amount(before)}.${list ? ` What went is listed in ${list}.` : ''}`);
  else if (kept.length) lines.push(`Nothing could be removed.${list ? ` ${list} says why.` : ''}`);
  else if (enough) lines.push(`✓ ${down(current)} is free on this Mac, and building Kingmaker needs about ${up(mac.need)}.`);
  else if (stopped === 'no window') lines.push('✗ macOS did not show the window, so nothing was removed.');
  else lines.push(waits ? 'Nothing was removed.' : `Nothing was found that can go.${list ? ` What this looked at, and why it stays, is in ${list}.` : ''}`);
  const halves = kept.filter((k) => k.part).length, others = gone.length ? kept.length - halves : 0;
  if (halves) lines.push(`${many(halves, 'thing')} could only be removed in part. The list says where the rest is.`);
  if (others) lines.push(`${many(others, 'thing')} ${others === 1 ? 'was' : 'were'} left alone after all: something changed, or it is in use. The list says why.`);
  if (stopped !== 'held' && sum(gone) > 1e9 && current - before < 0.5 * sum(gone)) lines.push('That is less than the sizes in the list. Some folders shared their space with others that are still here.');
  if (enough) { mac.print(`${lines.join('\n')}${current < mac.need + MARGIN ? '\nThis is just enough. Start the build now.' : ''}\n${nextStep(mac)}`); return 0; }

  const press = `paste this line and press "${GO}":${again}`;
  if (stopped === 'no window') lines.push(`Open Terminal on the Mac itself, not from another computer, and paste this line:${again}`);
  else if (stopped === 'stop') lines.push(gone.length ? `${up(missing)} is still missing. To go on, ${press}` : `To do it after all, ${press}`);
  else lines.push(`Building Kingmaker needs about ${up(mac.need)}, so ${up(missing)} is still missing.`, '', await wayOut(mac, missing, stopped, again));
  mac.print(lines.join('\n')); return 1;
}
/** One thing the owner can do when it is not enough: what comes by itself first, then what is quick, then what is a decision. */
async function wayOut(mac, missing, stopped, again) {
  if (stopped === 'held') return `Nothing else has to go. macOS still holds the removed files in a snapshot for Time Machine, and gives the space back by itself within a day. Paste this line tomorrow:${again}`;
  if (mac.partly && mac.release) return `Part of this release is made already, so the build may need less. This says exactly how much:\n\n  cd ${pasted(mac, mac.release)} && ${mac.pull ? 'git pull && ' : ''}node scripts/mac-release.mjs check`;
  const busy = mac.left.filter((l) => l.size && SOON.has(l.why)), first = [...busy].sort((a, b) => b.size - a.size)[0];
  if (sum(busy) >= missing) return `${whole(sum(busy))} more can go, but not at this moment. The biggest of it is ${short(mac, first.path)}: ${first.why}\nWhen that is over, paste this line:${again}`;
  // macOS removes its own swap files at every start. The number is what they take now.
  const swap = 1048576 * Number(/total = ([\d.]+)M/.exec((await mac.run('/usr/sbin/sysctl', ['-n', 'vm.swapusage'])).out)?.[1] ?? 0);
  if (swap >= missing + MARGIN) return `Restart the Mac: that gives back about ${whole(swap)}. Then paste this line:${again}`;
  if (mac.closed.length) return `macOS did not let this look into ${mac.closed.slice(0, 4).map((p) => short(mac, p)).join(', ')}. To allow it, open System Settings, Privacy & Security, Files & Folders, Terminal. Then paste this line:${again}`;
  const biggest = mac.left.filter((l) => l.size >= mac.worth && !SOON.has(l.why) && l.why !== RELEASE).sort((a, b) => b.size - a.size).slice(0, 3);
  if (!biggest.length) return `In Finder, empty the Trash if you need nothing in it, or move big files to another disk. Then paste this line:${again}`;
  return `The biggest things this looked at and left alone:\n\n${biggest.map((l) => `  ${whole(l.size)}  ${short(mac, l.path)}\n        ${l.why}`).join('\n')}\n\nIn Finder, move what you do not need from these to the Trash and empty the Trash. Then paste this line:${again}`;
}

const invoked = () => { try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (invoked()) {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--look')) { console.error('usage: node make-room.mjs [--look]'); process.exit(2); }
  makeRoom({ look: args.includes('--look') }).then((code) => process.exit(code), (error) => {
    console.error(`✗ Something went wrong, and this stopped. Paste the same line again: it carries on where it stopped.\n  (${error.message})`); process.exit(1);
  });
}

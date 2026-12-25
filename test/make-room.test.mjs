// Making room on a Mac, with a planted home folder. What a program can make or fetch again goes; everything else is still
// there afterwards, byte for byte. git is real. The Mac's own tools are stood in for, and used for real when this runs on a Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { appendFileSync, chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { crc32 } from 'node:zlib';
import { signManifestBytes } from '../lib/release-signing.mjs';
import { readPins } from '../lib/release-identity.mjs';
import { look as check } from '../scripts/mac-release.mjs';
import { PUBLISHED, askInWindow, forbidden, isCopyOf, makeRoom, shell } from '../scripts/make-room.mjs';

const DAY = 86_400_000, SCRIPT = new URL('../scripts/make-room.mjs', import.meta.url).pathname;
const CARGO = 'Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by cargo.\n# For information about cache directory tags see https://bford.info/cachedir/\n';
/** One file in each of the four folders of a Rust build, called what cargo and rustc call it. */
const UNIT = 'tool-0123456789abcdef', SESSION = 'tool-0v7jwefhcw8b8/s-hpeou2ooyb-1su197h-dx4lb7xat5fz2znvflzzia0fs';
const MADE = { incremental: `${SESSION}/0mjp3nkwd8gx4th8971uolsof.o`, build: `${UNIT}/out/made.rs`, deps: `${UNIT}.d`, '.fingerprint': `${UNIT}/bin-tool` }, CUTS = Object.keys(MADE);
const NPM = ['.npm/_cacache/content-v2', '.npm/_cacache/index-v5'], LETTERS = 'abcdefghijklmnopqrstuvwxyzab', HEX = 'ab'.repeat(32), PIP = `a/b/c/d/e/${'0'.repeat(56)}`;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const put = (path, bytes = 'x') => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); return path; };
const link = (to, path) => { mkdirSync(dirname(path), { recursive: true }); symlinkSync(to, path); return path; };
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const GIT = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@a', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@a' };
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env: GIT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Every path under a folder, with what is in it: { path: 'dir' | 'link → target' | sha256 }. */
function tree(root) {
  const all = new Map();
  (function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n), s = lstatSync(p); all.set(relative(root, p), s.isSymbolicLink() ? `link → ${readlinkSync(p)}` : s.isDirectory() ? 'dir' : `${s.mode} ${s.mode & 0o400 ? sha256(readFileSync(p)) : s.mtimeMs}`); if (s.isDirectory()) walk(p); } })(root);
  return all;
}
/** What happened between two trees: the topmost paths that went, and everything that is new or different. */
function changes(before, after) {
  const gone = [...before.keys()].filter((p) => !after.has(p));
  return { gone: gone.filter((p) => !gone.includes(dirname(p))).sort(), other: [...after].filter(([p, v]) => before.get(p) !== v).map(([p]) => p).sort() };
}
const seal = (app) => sha256(JSON.stringify([...tree(app)].filter(([p]) => !p.startsWith('Contents/_CodeSignature') && p !== 'Contents/CodeResources')));

/** A zip the way `ditto -c -k --keepParent` lays it out, not compressed. */
function zipOf(app, { drop, change, add } = {}) {
  const entries = [[`${basename(app)}/`, Buffer.alloc(0), 0o40755]];
  for (const [p, v] of tree(app)) { if (p !== drop) entries.push(v === 'dir' ? [`${basename(app)}/${p}/`, Buffer.alloc(0), 0o40755] : v.startsWith('link') ? [`${basename(app)}/${p}`, Buffer.from(readlinkSync(join(app, p))), 0o120755] : [`${basename(app)}/${p}`, p === change ? Buffer.from('changed') : readFileSync(join(app, p)), 0o100644]); }
  for (const [name, text] of Object.entries(add ?? {})) entries.push([name, Buffer.from(text), 0o100644]);
  const files = [], list = []; let at = 0;
  for (const [name, data, mode] of entries) {
    const n = Buffer.from(name), local = Buffer.alloc(30), c = Buffer.alloc(46), sum = crc32(data);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(sum, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(sum, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE((mode << 16) >>> 0, 38); c.writeUInt32LE(at, 42);
    files.push(local, n, data); list.push(c, n); at += 30 + n.length + data.length;
  }
  const end = Buffer.alloc(22), size = list.reduce((s, b) => s + b.length, 0); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length % 65536, 8); end.writeUInt16LE(entries.length % 65536, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...files, ...list, end]);
}
/** Go's checksum of a module, as golang.org/x/mod/sumdb/dirhash defines it: every file's own hash and name, sorted. */
const goSum = (name, files) => `h1:${createHash('sha256').update(Object.keys(files).sort().map((f) => `${sha256(files[f])}  ${name}/${f}\n`).join('')).digest('base64')}`;

/** A pretend Mac with 4 GB free. Whatever is planted counts as 40 days old until touch() makes it new, and as 1 GB until weigh() says otherwise. */
function mac(t, settings = {}) {
  const box = realpathSync(mkdtempSync(join(tmpdir(), 'km-make-room-'))), home = join(box, 'home'), apps = join(box, 'Applications'), later = () => Date.now() + 40 * DAY;
  t.after(() => { spawnSync('chmod', ['-R', 'u+rwx', box]); rmSync(box, { recursive: true, force: true }); }); mkdirSync(home); mkdirSync(apps);
  const m = { box, home, apps, free: 4, gain: 1, answers: ['Make room'], asked: [], scripts: [], said: [], ran: [], lists: [], live: [], open: [], programs: [], mounts: [], online: [], refuses: [], locked: [], plists: {}, strange: [], sizes: new Map(), measured: new Map(), snapshots: '', swap: '', newest: null, ...settings };
  const at = (rel) => join(home, rel), ok = (out = '', err = '') => ({ ok: true, code: 0, out, err }), no = (err = '', code = 1) => ({ ok: false, code, out: '', err });
  m.at = at; m.put = (rel, bytes) => put(at(rel), bytes); m.weigh = (rel, gb) => m.sizes.set(at(rel), gb);
  m.touch = (rel, when = later()) => utimesSync(at(rel), when / 1000, when / 1000);
  /** A git project that is saved and pushed to a server. url: where that server is said to be. */
  m.repo = (rel, files = {}, { url = `https://git.example.com/${encodeURIComponent(rel)}.git` } = {}) => {
    const dir = at(rel), bare = join(box, 'server', `${rel.replaceAll('/', '-')}.git`); for (const [n, b] of Object.entries(files)) put(join(dir, n), b);
    mkdirSync(dir, { recursive: true }); git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'work');
    mkdirSync(dirname(bare), { recursive: true }); git(box, 'init', '-q', '--bare', bare); git(dir, 'config', `url.${bare}.insteadOf`, url); git(dir, 'remote', 'add', 'origin', url); git(dir, 'push', '-q', '-u', 'origin', 'main');
    return dir;
  };
  m.rust = (rel, { repo = true } = {}) => {
    const files = { 'Cargo.toml': '[package]', '.gitignore': 'target\n', 'src/main.rs': 'fn main() {}' }, target = join(at(rel), 'target');
    if (repo) m.repo(rel, files); else for (const [n, b] of Object.entries(files)) m.put(`${rel}/${n}`, b);
    put(join(target, 'CACHEDIR.TAG'), CARGO); put(join(target, '.rustc_info.json'), '{}'); put(join(target, 'doc', 'index.html')); put(join(target, 'package', 'tool-1.0.0.crate'));
    for (const c of CUTS) put(join(target, 'debug', c, MADE[c]), 'made'); put(join(target, 'debug', 'build', UNIT, 'output'), ''); put(join(target, 'debug', 'tool'), 'a finished program'); put(join(target, 'debug', '.cargo-lock'), '');
    return target;
  };
  m.app = (rel, { hash = PUBLISHED['4.6.3'], version = '4.6.3', id = 'com.ronininc.solghost', where = home } = {}) => {
    const app = join(where, rel), c = join(app, 'Contents');
    put(join(c, 'Info.plist'), `<plist><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`);
    put(join(c, 'MacOS', 'Kingmaker'), `program ${hash}`); put(join(c, 'Resources', 'model.safetensors'), 'w'.repeat(5000)); put(join(c, 'Resources', 'node_modules', 'left', 'index.js')); symlinkSync('model.safetensors', join(c, 'Resources', 'current'));
    put(join(c, '_CodeSignature', 'CodeResources'), JSON.stringify({ hash, seal: seal(app) }));
    return app;
  };
  /** Kingmaker in Applications, so that another copy is not the one in use. */
  m.installed = (how) => m.app('Kingmaker.app', { where: apps, ...how });
  /** One thing that always goes, so that the window comes up and the list is written. */
  m.npmCache = () => { m.put(`${NPM[0]}/sha512/aa/bb/${'c'.repeat(124)}`); m.put(`${NPM[1]}/aa/bb/${'c'.repeat(60)}`); };
  m.crates = () => { const place = (d) => `.cargo/registry/${d}/index.crates.io-1949cf8c6b5b557f`; m.put('.cargo/registry/CACHEDIR.TAG', CARGO); m.put(`${place('cache')}/serde-1.0.0.crate`); m.put(`${place('index')}/serde`); m.put(`${place('src')}/serde-1.0.0/src/lib.rs`); m.put(`${place('src')}/serde-1.0.0/tests/key.pem`); m.put(`${place('src')}/serde-1.0.0/.cargo-ok`); return place('src'); };
  /** A module as Go keeps it: the files, its download, and the checksum beside it. Go writes a capital letter as "!" and the small one. */
  m.module = (name, version, files) => { const kept = name.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`); for (const [f, b] of Object.entries(files)) m.put(`go/pkg/mod/${kept}@${version}/${f}`, b); for (const [n, b] of [['zip', 'zip'], ['mod', 'module x'], ['info', '{}'], ['lock', ''], ['ziphash', goSum(`${name}@${version}`, files)]]) m.put(`go/pkg/mod/cache/download/${kept}/@v/${version}.${n}`, b); return `go/pkg/mod/${kept}@${version}`; };
  m.modules = () => { m.put('go/pkg/mod/cache/lock', ''); m.put('go/pkg/mod/cache/download/sumdb/sum.golang.org/latest'); m.module('github.com/Aa/tool', 'v1.2.0', { 'go.mod': 'module github.com/Aa/tool', 'tool.go': 'package tool', 'inner/deep/a.go': 'package deep' }); return m.module('rsc.io/quote', 'v1.5.2', { 'go.mod': 'module rsc.io/quote', 'quote.go': 'package quote', LICENSE: 'free' }); };
  m.run = async (cmd, args, options = {}) => {
    const line = [cmd, ...args].join(' '), last = args.at(-1); m.ran.push(line);
    const plist = (file) => Object.fromEntries([...readFileSync(file, 'utf8').matchAll(/<key>(.*?)<\/key><string>(.*?)<\/string>/g)].map((x) => [x[1], x[2]]));
    if (cmd === 'git') return shell(cmd, args, options);
    if (cmd === '/bin/ls') return m.refuses.some((p) => last === at(p)) ? no('Operation not permitted') : shell(cmd, args, options);
    if (cmd === '/usr/bin/du') return ok(args.slice(1).map((p) => { assert.ok(existsSync(p), p); const size = m.sizes.get(p) ?? 1; m.measured.set(p, size); return `${Math.round(size * 1e9 / 1024)}\t${p}`; }).join('\n'));
    if (cmd === '/usr/bin/find') { const from = args.indexOf('('); assert.deepEqual(args.slice(from), ['(', '-flags', '+uchg,uappnd,schg,sappnd', '-o', '-type', 'd', '!', '-perm', '-0300', ')', '-print', '-quit']); return ok(m.locked.map(at).find((l) => args.slice(0, from).some((p) => l === p || l.startsWith(`${p}/`))) ?? ''); }
    if (cmd === '/usr/sbin/lsof') { assert.deepEqual(args, ['-w', '-nP', '-F', 'pRn']); return m.blind ? ok('') : ok([`p${process.pid}`, 'R1', 'fcwd', `n${box}`, ...(m.ownOpen ?? []).flatMap((p) => ['f9', `n${p}`]), 'p78', `R${process.pid}`, ...(m.ownOpen ?? []).flatMap((p) => ['f3', `n${p}`]), 'p77', 'R1', ...m.open.flatMap((p) => ['f3', `n${p}`])].join('\n')); }
    if (cmd === '/bin/ps') { assert.deepEqual(args, ['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command='], 'a Mac takes one column for each -o'); return m.blindToPrograms ? ok(' 1 0 /sbin/launchd') : ok([`${process.pid} 70 node make-room.mjs`, `78 ${process.pid} sh -c go env`, '79 78 go env -json', '70 71 sh -c node make-room.mjs && node scripts/mac-release.mjs build', '71 1 /bin/zsh -c node make-room.mjs && cargo build && go build', ...m.programs.map((c, i) => `${9000 + i} 1 ${c}`)].join('\n')); }
    if (cmd === '/sbin/mount') return m.noDisks ? no('no') : ok(['/dev/disk3s5 on / (apfs, local)', 'map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)', ...m.mounts.map((p) => (p.includes(' on ') ? p : `server:/x on ${p} (nfs)`))].join('\n'));
    if (cmd === '/usr/bin/plutil') { if (args[0] === '-convert') { assert.deepEqual(args.slice(0, 4), ['-convert', 'xml1', '-o', '-']); return m.plists[last] ? ok(m.plists[last]) : no('not a property list'); } const v = existsSync(last) && plist(last)[args[1]]; return v ? ok(v) : no('no value'); }
    if (cmd === '/usr/bin/codesign') {
      assert.ok(args[0] === '-dv' ? args[1] === '--verbose=4' : ['--verify', '--deep', '--strict'].every((a, i) => args[i] === a), `codesign has to look at everything: ${args}`);
      let s; try { s = JSON.parse(readFileSync(join(last, 'Contents', '_CodeSignature', 'CodeResources'), 'utf8')); } catch { return no('code object is not signed at all'); } return args[0] === '--verify' ? (s.seal === seal(last) ? ok() : no('a sealed resource is missing or invalid')) : ok('', `Identifier=com.ronininc.solghost\nCDHash=${s.hash}\n`);
    }
    if (cmd === '/usr/bin/osascript') { m.scripts.push(args[1]); m.asked.push(args.slice(2)); const a = m.answers.length ? m.answers.shift() : 'Stop', said = typeof a === 'function' ? await a() : a; return said === null ? no('no window server') : ok(said); }
    if (cmd === '/usr/bin/open') { m.lists.push(readFileSync(last, 'utf8')); return ok(); }
    if (cmd === '/usr/bin/crontab') return m.crontab ? ok(m.crontab) : no('no crontab for somebody');
    if (cmd === '/usr/bin/tmutil') return ok(m.snapshots);
    if (cmd === '/usr/sbin/sysctl') return ok(m.swap);
    if (cmd === 'gh') { if (/contents\/scripts\/mac-release\.mjs\?ref=main$/.test(last)) return m.newest === null ? no('no network') : ok(m.newest); return m.offline ? no('no network') : ok(m.online.map((r) => r.join('\t')).join('\n')); }
    if (cmd === 'go') { if (m.noGo) return no('ENOENT', 'ENOENT'); if (args[0] === 'env') return ok(JSON.stringify({ GOMODCACHE: at('go/pkg/mod'), GOPRIVATE: '', GONOPROXY: '', GOPROXY: 'https://proxy.golang.org,direct', ...m.goEnv })); assert.deepEqual(args, ['clean', '-modcache']); rmSync(at('go/pkg/mod'), { recursive: true, force: true }); return ok(); }
    m.strange.push(line); return no('not expected on this Mac');
  };
  m.go = async (extra = {}) => { const code = await makeRoom({ home, account: home, applications: [apps, at('Applications')], run: m.run, print: (x) => m.said.push(x), now: later, wait: async () => {}, worth: 0, platform: 'darwin', root: false, cwd: box, script: at('make-room.mjs'), env: { KINGMAKER_RELEASE_SIGNING_KEY: '/key' },
    live: { say: (x) => m.live.push(x), clear() {} }, free: () => 1e9 * (m.free + m.gain * [...m.measured].filter(([p]) => !existsSync(p)).reduce((n, [, gb]) => n + gb, 0)), ...extra }); assert.deepEqual(m.strange, [], 'only commands a Mac has, in the form it takes them'); return code; };
  m.text = () => m.said.join('\n'); m.page = () => readFileSync(at('make-room-list.txt'), 'utf8'); m.hold = () => readdirSync(home).find((n) => n.startsWith('.kingmaker-make-room-'));
  return m;
}
/** Is exactly this path in the list? Folders with the same parent share a line: "~/x: the folders a, b". */
const listed = (list, p) => list.includes(`  ~/${p}\n`) || list.split('\n').some((l) => l.includes(`  ~/${dirname(p)}: the folders `) && l.split(': the folders ')[1].split(', ').includes(basename(p)));
/** Press the buttons, and say what that did to the whole home folder. The list this script keeps is its own. */
async function press(m, extra) { const before = tree(m.home), code = await m.go(extra), { gone, other } = changes(before, tree(m.home)); return { code, gone, other: other.filter((p) => p !== 'make-room-list.txt') }; }
const cuts = (project) => CUTS.map((c) => `${project}/target/debug/${c}`);

function plantEverything(m) {
  m.npmCache(); m.put('.npm/_cacache/tmp/half'); m.put('.npm/_npx/aa/node_modules/server/index.js'); m.put('.npmrc', 'token');
  m.put(`Library/Caches/Homebrew/downloads/${HEX}--ffmpeg--8.tar.gz`); m.put('Library/Caches/Homebrew/api/formula.jws.json'); symlinkSync(`downloads/${HEX}--ffmpeg--8.tar.gz`, m.at('Library/Caches/Homebrew/ffmpeg--8'));
  m.put('Library/Caches/go-build/README', 'This directory holds cached build artifacts from the Go build system.\n'); for (const d of ['00', 'a7']) { m.put(`Library/Caches/go-build/${d}/${HEX}-d`); m.put(`Library/Caches/go-build/${d}/${'ba'.repeat(32)}-d/tool`); } m.put('Library/Caches/go-build/fuzz/found/seed'); m.put('Library/Caches/go-build/trim.txt');
  m.modules(); m.put('go/bin/tool'); m.put('go/src/mine/main.go');
  m.crates(); for (const d of ['src', 'cache', 'index']) m.put(`.cargo/registry/${d}/crates.example.com-0123456789abcdef/private`); m.put('.cargo/credentials.toml', 'token'); m.put('.cargo/bin/cargo');
  m.put(`Library/Caches/pip/http/${PIP}`); m.put(`Library/Caches/pip/http-v2/${PIP}`); m.put(`Library/Caches/pip/http-v2/${PIP}.body`); m.put('Library/Caches/pip/wheels/aa/built-here.whl');
  m.put('.cache/uv/CACHEDIR.TAG'); m.put('.cache/uv/archive-v0/x/lib/tool/memory.sqlite3'); m.put('.cache/huggingface/hub/models--a/blobs/weights.safetensors'); m.put('.local/share/uv/tools/tool/bin/tool');
  const saved = 'Kingmaker-4.6.0.tar.gz.part01'; m.put(`Library/Caches/Kingmaker Installer/v4.6.0/parts/${saved}`, 'part zero'); m.put(`Library/Caches/Kingmaker Installer/v4.6.0/parts/${saved}.ok`); m.put('Library/Caches/Kingmaker Installer/v4.6.0/install.log'); m.online.push([saved, 9, `sha256:${sha256('part zero')}`]);
  const derived = `Library/Developer/Xcode/DerivedData/App-${LETTERS}`; m.put(`${derived}/info.plist`, '<plist><dict><key>WorkspacePath</key><string>/x/App.xcodeproj</string></dict></plist>'); for (const d of ['Build/Intermediates.noindex', 'Index.noindex', 'Build/Products/Release/App.app', 'Logs/Test']) m.put(`${derived}/${d}/file`);
  for (const own of ['Build/Intermediates.noindex/XCBuildData/build.db', 'Index.noindex/Build/Intermediates.noindex/XCBuildData/build.db', 'Index.noindex/DataStore/data.mdb', 'Index.noindex/DataStore/lock.mdb']) m.put(`${derived}/${own}`); // Xcode's own databases
  m.rust('Developer/engine'); m.repo('Projects/site', { 'package.json': '{}', 'package-lock.json': '{}', '.gitignore': 'node_modules\n' }); m.put('Projects/site/node_modules/left/index.js', 'fixed by hand');
  m.installed(); m.app('Developer/old/Kingmaker.app'); const own = m.app('Developer/packed/Kingmaker.app', { hash: 'c'.repeat(40), version: '4.6.2' }); writeFileSync(`${own}.notarize.zip`, zipOf(own)); m.put('Developer/packed/Kingmaker.app.dmg.notary.json', '{}');
  m.repo('Developer/shipped', { 'package.json': '{"version":"4.6.1"}', '.gitignore': 'dist/\n' }, { url: 'https://github.com/ronininc/kingmaker.git' });
  const part = 'Kingmaker-4.6.1.tar.gz.part01'; m.put(`Developer/shipped/dist/release/v4.6.1/${part}`, 'part one'); m.put('Developer/shipped/dist/release/v4.6.1/kingmaker-manifest.json', '{}'); m.put('Developer/shipped/dist/v4.6.1-acceptance.json', '{}');
  m.online.push([part, 8, `sha256:${sha256('part one')}`]);
  // What the owner made or cannot get back.
  m.put('Documents/letter.txt'); m.put('.ssh/id_ed25519'); m.put('.hidden/a.pem'); m.put('Desktop/x/b.p8'); m.put('.ollama/models/blobs/sha256-1'); m.put('Models/tiny.gguf'); m.put('.codex/worktrees/a/target/CACHEDIR.TAG', CARGO); m.put('.claude/projects/a.jsonl');
  m.put('Library/Application Support/sol-ghost/daemon.json'); m.put('Library/Caches/ms-playwright-mcp/mcp-chrome/Default/Cookies'); m.put('Library/Caches/llama.cpp/model.gguf'); m.put('Library/Containers/a/Data/b'); m.put('Pictures/a.jpg');
  return { downloads: ['.cargo/registry/cache/index.crates.io-1949cf8c6b5b557f', '.cargo/registry/src/index.crates.io-1949cf8c6b5b557f', ...NPM, 'Library/Caches/Homebrew/downloads', 'Library/Caches/Kingmaker Installer/v4.6.0/parts', 'Library/Caches/pip/http', 'Library/Caches/pip/http-v2', 'go/pkg/mod'],
    build: ['Library/Caches/go-build/00', 'Library/Caches/go-build/a7', `${derived}/Build/Intermediates.noindex`, `${derived}/Index.noindex`, ...cuts('Developer/engine')],
    kingmaker: ['Developer/packed/Kingmaker.app.notarize.zip', 'Developer/old/Kingmaker.app', `Developer/shipped/dist/release/v4.6.1/${part}`] };
}

test('one button: what programs can make or fetch again goes, and every other file is still there, byte for byte', async (t) => {
  const m = mac(t, { answers: ['Show the list', 'Make room'] }), goes = plantEverything(m), r = await press(m);
  assert.deepEqual(r, { code: 0, gone: Object.values(goes).flat().sort(), other: [] }, m.text());
  assert.equal(m.asked.length, 2); assert.deepEqual(m.asked[0], m.asked[1], 'after the list the same question comes again');
  for (const p of r.gone) assert.ok(listed(m.lists[0], p), `the list shows ${p} before anything goes`);
  assert.match(m.text(), /^Looking for room on this Mac\. This can take a few minutes\./); assert.match(m.text(), /✓ \d+ GB is free now\. It was 4 GB\. What went is listed in ~\/make-room-list\.txt\./);
  for (const [p, why] of [['Projects/site/node_modules', 'Packages of a project.'], ['.cache/uv', 'Tools that uv starts can keep their own data in it.']]) { assert.ok(m.lists[0].split('LEFT ALONE')[1].includes(`~/${p}\n`), `${p} is named, never taken`); assert.ok(m.lists[0].includes(why)); }
  assert.ok(!m.ran.some((l) => /^(uv|npm) /.test(l)));
});

test('the window says what is free, what is needed and what goes, in plain words and few lines', async (t) => {
  const m = mac(t, { answers: ['Stop'] }); plantEverything(m); m.weigh('Developer/old/Kingmaker.app', 4); await m.go();
  const [text, title, ...buttons] = m.asked[0], lines = text.split('\n');
  assert.deepEqual([title, buttons], ['Kingmaker', ['Stop', 'Show the list', 'Make room']]);
  assert.match(text, /^4 GB is free on this Mac\. Building Kingmaker needs about 20 GB\.\n\nThis can go\. Nothing you made is in it:\n\n/); assert.match(text, /\n\nPress "Make room" to remove it\.$/);
  const sizes = lines.map((l) => /^(?:up to )?(\d+) GB {2}/.exec(l)?.[1]).filter(Boolean).map(Number);
  assert.equal(sizes.length, 3); assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a), 'the biggest first'); assert.match(text, /^up to 6 GB {2}Spare copies of Kingmaker\. The same is on GitHub or in the folder next to it\.$/m);
  assert.equal(Number(/^Together that is up to (\d+) GB\./m.exec(text)[1]), sizes.reduce((a, b) => a + b), 'the total is what the lines add up to');
  assert.ok(lines.length <= 14, `${lines.length} lines`); assert.doesNotMatch(text, /!|cache|node_modules|target|repository/);
  // Sizes that would round to another total than their sum.
  const odd = mac(t, { answers: ['Stop'] }); odd.npmCache(); odd.rust('Developer/a'); odd.weigh(NPM[0], 1.3); odd.weigh(NPM[1], 1.1); for (const c of cuts('Developer/a')) odd.weigh(c, 0.6); await odd.go(); assert.match(odd.asked[0][0], /^2 GB {2}Build[^]*^2 GB {2}Downloads[^]*Together that is up to 4 GB\./m);
});

test('nothing is removed without that button', async (t) => {
  for (const [name, answers, says] of [['stop', ['Stop'], /^Nothing was removed\.$/m], ['no window', [null], /^✗ macOS did not show the window, so nothing was removed\.$/m], ['another word', ['OK'], /^Nothing was removed\.$/m], ['an empty answer', [''], /^Nothing was removed\.$/m], ['the list, then stop', ['Show the list', 'Stop'], /^Nothing was removed\.$/m]]) {
    const m = mac(t, { answers }); plantEverything(m); const r = await press(m);
    assert.deepEqual([r.gone, r.other, r.code], [[], [], 1], name); assert.match(m.text(), says, name);
    assert.ok(!m.ran.some((l) => /clean/.test(l)), 'no program was told to clear anything');
  }
});

test('the Return key never means "Make room": it shows the list, and after that nothing', async (t) => {
  const m = mac(t, { answers: ['Show the list', 'Stop'] }); m.npmCache(); await m.go(); const [first, second] = m.scripts; assert.equal(m.scripts.length, 2);
  assert.match(first, /buttons \{item 3 of argv, item 4 of argv, item 5 of argv\} default button \(item 4 of argv\) cancel button \(item 3 of argv\)$/m); assert.equal(m.asked[0][3], 'Show the list');
  assert.doesNotMatch(second, /default button/); assert.match(second, /cancel button \(item 3 of argv\)$/m); for (const s of m.scripts) assert.match(s, /^tell current application to activate$/m, 'the window comes to the front');
});

test('--look prints the same list, opens nothing and changes nothing', async (t) => {
  const m = mac(t), goes = plantEverything(m), before = tree(m.home), code = await m.go({ look: true });
  assert.deepEqual(changes(before, tree(m.home)), { gone: [], other: [] }); assert.equal(m.asked.length + m.lists.length, 0); assert.equal(code, 0);
  for (const p of Object.values(goes).flat()) assert.ok(listed(m.text(), p), p);
  assert.match(m.text(), /The window would say:\n\n4 GB is free on this Mac/);
});

/** Each of these must stay. The npm downloads beside them go, which shows that the run was real. */
async function mustStay(t, cases) {
  for (const [name, plant, says] of cases) {
    const m = mac(t, { answers: ['Show the list', 'Make room'] }); m.npmCache(); await plant(m);
    const r = await press(m); assert.deepEqual([r.gone, r.other], [NPM, []], name);
    if (says) { const left = m.lists[0].split('LEFT ALONE')[1]; assert.match(left, says, `${name}: ${left}`); }
  }
}
/** The opposite: with this beside it, everything still goes. */
async function mustGo(t, cases) { for (const [name, plant, goes] of cases) { const m = mac(t); m.npmCache(); await plant(m); const r = await press(m); assert.deepEqual([r.gone, r.other], [[...NPM, ...goes].sort(), []], `${name}: ${m.text()}`); } }
const rust = (change) => async (m) => { m.rust('Developer/tool'); await change?.(m, 'Developer/tool/target', m.at('Developer/tool')); };
const hidden = (dir, name) => writeFileSync(join(dir, '.git', 'info', 'exclude'), `${name}\n`);

test('a Rust build folder stays unless everything about it is as cargo left it', async (t) => {
  const control = mac(t), odd = 'Größe "x" & mama\'s $HOME [a]*'; control.npmCache(); control.rust('Developer/tool'); control.rust(`Developer/${odd}`); control.put('Developer/stray.pem');
  assert.deepEqual((await press(control)).gone, [...NPM, ...[odd, 'tool'].flatMap((n) => cuts(`Developer/${n}`))].sort(), 'the plain ones go, also with a stray key among the projects; finished programs and docs stay');
  await mustStay(t, [
    ['only the name', (m) => { m.repo('Developer/x', { 'Cargo.toml': '', '.gitignore': 'target\n' }); m.put(`Developer/x/target/debug/deps/${UNIT}`); m.put(`Developer/x/target/debug/.fingerprint/${UNIT}/bin-tool`); }, /Cargo did not mark it/],
    ['another program\'s mark', rust((m, d) => m.put(`${d}/CACHEDIR.TAG`, 'Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by uv.\n')), /Cargo did not mark it/],
    ['the mark is a link', rust((m, d) => { renameSync(m.at(`${d}/CACHEDIR.TAG`), m.at('Developer/tag')); symlinkSync(m.at('Developer/tag'), m.at(`${d}/CACHEDIR.TAG`)); }), /Cargo did not mark it/],
    ['no compiler record', rust((m, d) => unlinkSync(m.at(`${d}/.rustc_info.json`))), /Cargo did not mark it/],
    ['no project beside it', rust((m, d, dir) => { git(dir, 'rm', '-q', 'Cargo.toml'); git(dir, 'commit', '-qm', 'x'); git(dir, 'push', '-q'); }), /no project beside it/],
    ['a project that is not under git', (m) => m.rust('Developer/loose', { repo: false }), /not under git/],
    ['one folder for all projects, and a letter in the home folder is open', (m) => { renameSync(m.rust('Developer/tool'), m.at('all-builds')); m.open.push(m.put('letter.txt')); }, /no project beside it/],
    ['one folder for all projects beside them, and one of them is open', (m) => { renameSync(m.rust('Developer/tool'), m.at('Developer/all-builds')); m.open.push(m.at('Developer/tool/Cargo.toml')); }, /no project beside it/],
    ['a link with that name', (m) => { m.repo('Developer/x', { 'Cargo.toml': '', '.gitignore': 'target\n' }); m.rust('Library/real', { repo: false }); symlinkSync(m.at('Library/real/target'), m.at('Developer/x/target')); }],
    ['git keeps a file of it', rust((m, d, dir) => { git(dir, 'add', '-f', `target/debug/deps/${MADE.deps}`); git(dir, 'commit', '-qm', 'kept'); git(dir, 'push', '-q'); }), /Git keeps files from it/],
    ['git does not ignore it', rust((m, d, dir) => { writeFileSync(join(dir, '.gitignore'), ''); git(dir, 'commit', '-qam', 'x'); git(dir, 'push', '-q'); }), /not saved/],
    ['used today', rust((m, d) => m.touch(`${d}/debug/incremental/${dirname(SESSION)}`)), /used today/],
    ['a build is running', rust((m) => m.programs.push('/x/.rustup/toolchains/stable/bin/cargo build --release')), /A build is running/],
    ['something in it is open', rust((m, d) => m.open.push(m.at(`${d}/debug/deps/${MADE.deps}`))), /is open/],
    ['a file of the project is open', rust((m, d, dir) => m.open.push(join(dir, 'src', 'main.rs'))), /is open/],
    ['a key in it', rust((m, d) => m.put(`${d}/debug/build/${UNIT}/out/signing.pem`)), /looks like a key/],
    ['a disk mounted in it', rust((m, d) => m.mounts.push(m.at(`${d}/debug/build/${UNIT}`))), /another disk/],
    ['a disk mounted in it, named the way macOS sometimes does', rust((m, d) => m.mounts.push(`/System/Volumes/Data${m.at(`${d}/debug/build/${UNIT}`)}`)), /another disk/],
    ['a file somebody locked', rust((m, d) => m.locked.push(`${d}/debug/deps/${MADE.deps}`)), /is locked/],
    ['a hidden folder for secrets around it', (m) => m.rust('Developer/.secrets/tool'), /keeps private things/],
    ['inside an app', (m) => m.rust('Developer/Thing.app/Contents/tool')],
    ['in a hidden folder of the home folder', (m) => m.rust('.codex/worktrees/tool')],
    ['in Library', (m) => m.rust('Library/Application Support/tool')],
    ['in a folder macOS keeps closed', (m) => { m.refuses.push('Documents'); m.rust('Documents/tool'); }, /did not let/],
    ['the debug symbols of a finished program lead into it', rust((m, d) => { m.put(`${d}/debug/deps/${UNIT}.dSYM/Contents/Resources/DWARF/tool`); symlinkSync(`deps/${UNIT}.dSYM`, m.at(`${d}/debug/tool.dSYM`)); }), /A link beside it leads into it/],
  ]);
});

test('a build folder stays whole when one file in it is not called what its maker calls it', async (t) => {
  const mine = ['build/notes.txt', 'build/.env', 'build/people.sqlite3', 'build/wallet.dat', 'build/release-signing-key', 'build/MyApp-1.0.dmg', 'build/MyApp.app/Contents/MacOS/MyApp', 'build/m.gguf', 'build/signing.pem', 'build/work/src/main.rs', 'build/mine/.git/HEAD', 'build/mine.git/HEAD', 'build/mine/.hg/store/00changelog.i', 'build/mine/.jj/repo/store/type',
    `build/${UNIT}/notes.md`, 'deps/idea.md', 'deps/people.xlsx', 'deps/people.duckdb', 'deps/people.csv', 'deps/mine/main.rs', 'incremental/letter.docx', 'incremental/IMG_0001.HEIC', `incremental/${SESSION}/notes.md`, `incremental/${SESSION}/0mjp3nkwd8gx4th8971uolsof${'-'.repeat(90)}.txt`, '.fingerprint/plan.txt', `.fingerprint/${UNIT}/plan.txt`];
  await mustStay(t, mine.map((f) => [f, rust((m, d) => m.put(`${d}/debug/${f}`, 'mine')), /something Cargo did not put there/]));
  // What a build script wrote can have any name. There the date shows what came later, and some things no build makes.
  const out = `debug/build/${UNIT}/out`; await mustStay(t, [
    ['a note put beside what a build script made', rust(async (m, d) => { utimesSync(m.at(`${d}/debug/build/${UNIT}/output`), 1, 1); await pause(1100); m.put(`${d}/${out}/notes.md`); }), /changed after Cargo made it/],
    ['a build script that never ended', rust((m, d) => unlinkSync(m.at(`${d}/debug/build/${UNIT}/output`))), /changed after Cargo made it/],
    ...[['ggml-base.en.bin', /a model/], ['weights.gguf', /a model/], ['people.duckdb', /data/], ['.env', /does not make/], ['Setup.dmg', /does not make/], ['mine.git/HEAD', /own history/], ['mine/.jj/a', /own history/], ['a/.git/HEAD', /own history/]].map(([f, says]) => [`${f} in what a build script made`, rust((m, d) => m.put(`${d}/${out}/${f}`)), says]),
  ]);
  // The names cargo and rustc really use, from builds on Linux and on a Mac.
  await mustGo(t, [['every kind of name', rust((m, d) => { for (const f of [`build/${UNIT}/build-script-build`, `build/${UNIT}/build_script_build-0123456789abcdef`, `build/${UNIT}/build_script_build-0123456789abcdef.d`, `build/${UNIT}/invoked.timestamp`, `build/${UNIT}/root-output`, `build/${UNIT}/stderr`, `deps/${UNIT}`, `deps/lib${UNIT}.rlib`, `deps/lib${UNIT}.rmeta`, `deps/${UNIT}.tool.7rcbfp3g-cgu.0.rcgu.o`, `deps/${UNIT}.dSYM/Contents/Info.plist`, 'deps/libhelper.dylib', 'deps/libplug.a', 'deps/plug.d',
    `incremental/${SESSION}/dep-graph.bin`, `incremental/${SESSION}/query-cache.bin`, `incremental/${SESSION}/work-products.bin`, `incremental/${SESSION}/thin-lto-past-keys.bin`, `incremental/${SESSION}/metadata.rmeta`, 'incremental/tool-0v7jwefhcw8b8/s-hpeou2ooyb-1su197h.lock', `.fingerprint/${UNIT}/invoked.timestamp`, `.fingerprint/${UNIT}/dep-test-integration-test-whole`, `.fingerprint/${UNIT}/run-build-script-build-script-build.json`, `.fingerprint/${UNIT}/doc-lib-tool`, `.fingerprint/${UNIT}/output-lib-tool`]) m.put(`${d}/debug/${f}`); put(m.at(`${d}/debug/build/${UNIT}/output`)); }), cuts('Developer/tool')]]);
});

test('Rust builds by the newer way of cargo go in the same way, and stay for the same reasons', async (t) => {
  const A = '0123456789abcdef', B = 'fedcba9876543210', files = [`tool/${A}/out/my_tool`, `tool/${A}/out/my_tool.d`, `tool/${A}/out/my_tool.my_tool.${A}-cgu.0.rcgu.o`, `tool/${A}/fingerprint/invoked.timestamp`, `tool/${A}/fingerprint/dep-bin-my-tool`, `tool/${A}/fingerprint/bin-my-tool`, `tool/${A}/fingerprint/bin-my-tool.json`,
    `tool/${B}/out/made.rs`, `tool/${B}/out/web/index.html`, `tool/${B}/run/stdout`, `tool/${B}/run/stderr`, `tool/${B}/run/root-output`, `tool/${B}/run/invoked.timestamp`, `tool/${B}/fingerprint/run-build-script-build-script-build`, `itoa/${A}/out/libitoa-${A}.rlib`, `itoa/${A}/out/itoa-${A}.d`, `itoa/${A}/fingerprint/lib-itoa`];
  const newer = (change, profile = 'debug') => async (m) => { const dir = m.repo('Developer/tool', { 'Cargo.toml': '[package]', '.gitignore': 'target\n' }), at = `Developer/tool/target/${profile}`; m.put('Developer/tool/target/CACHEDIR.TAG', CARGO); m.put('Developer/tool/target/.rustc_info.json', '{}'); for (const f of files) if (profile === 'debug' || !f.endsWith('.rcgu.o')) m.put(`${at}/build/${f}`); m.put(`${at}/incremental/${MADE.incremental}`); m.put(`${at}/my-tool`, 'a finished program'); m.put(`${at}/.cargo-build-lock`, ''); await change?.(m, at, dir); };
  const goes = (p) => ['build', 'incremental'].map((n) => `Developer/tool/target/${p}/${n}`); await mustGo(t, [['debug', newer(), goes('debug')], ['release', newer(null, 'release'), goes('release')]]);
  await mustStay(t, [
    ...['notes.txt', 'tool/notes.txt', `tool/${A}/notes.txt`, `tool/${A}/out/notes.md`, `tool/${A}/out/my_tools.csv`, `tool/${A}/fingerprint/notes`, `tool/${B}/run/notes.txt`, 'mine/.git/HEAD', `tool/${A}/deps/a.o`].map((f) => [f, newer((m, at) => m.put(`${at}/build/${f}`, 'mine')), /something Cargo did not put there/]),
    ['a file changed in what rustc made', newer(async (m, at) => { await pause(1100); m.put(`${at}/build/tool/${A}/out/my_tool.d`, 'mine'); }), /changed after Cargo made it/],
    ['a note put beside what a build script made', newer(async (m, at) => { await pause(1100); m.put(`${at}/build/tool/${B}/out/notes.md`, 'mine'); }), /changed after Cargo made it/],
    ['a database in what a build script made', newer((m, at) => m.put(`${at}/build/tool/${B}/out/people.sqlite3`)), /data/],
    ['the debug symbols of a program to give out', newer((m, at) => { m.put(`${at}/build/tool/${A}/out/my_tool.my_tool.${A}-cgu.0.rcgu.o`); m.put(`${at}/build/tool/${A}/fingerprint/bin-my-tool`); }, 'release'), /debug symbols/],
    ['used today', newer((m, at) => m.touch(`${at}/build/tool/${A}/fingerprint/bin-my-tool`)), /used today/],
  ]);
});

test('nothing is taken from beside a key or somebody\'s data', async (t) => {
  const near = (name, text = 'x') => [`${name} beside it`, rust((m, d, dir) => { hidden(dir, name); m.put(`Developer/tool/${name}`, text); }), /A key lies/];
  await mustStay(t, [
    ...['AuthKey.p8', 'issuer-key', 'release-signing', 'signing_ed25519', 'seed.txt', 'recovery-phrase.md', 'private.asc', 'wallet.dat', 'login.keychain-db', 'issuer-private.json', 'mnemonic'].map((n) => near(n)),
    near('plain.txt', 'the key\n-----BEGIN EC PRIVATE KEY-----\nAAAA'), near('age.txt', '# created\nAGE-SECRET-KEY-1QQQ'), near('jwk.json', '{"private_key": "AAAA"}'),
    ['a key in the folder above', (m) => { m.put('Developer/things/release.pem'); m.rust('Developer/things/tool'); }, /A key lies/],
    ...['secrets', 'keys-old', 'signing-keys', 'my keys', 'SigningKeys', 'signing', 'backup-2026-12', 'backups.old', 'certs2', 'recovery', 'vault 1', 'identity-seal'].map((n) => [`in a folder called ${n}`, (m) => m.rust(`Developer/${n}/tool`), /keeps private things/]),
    ['somebody\'s data around it', (m) => { m.put('Developer/old/server/data/kingmaker.db'); m.rust('Developer/old/tool'); }, /keeps data/],
    ['somebody\'s data one folder further down', (m) => { m.put('Developer/old/inner/server/data/kingmaker.db'); m.rust('Developer/old/tool'); }, /keeps data/],
  ]);
  await mustGo(t, [['pages and source code about keys', rust((m, d, dir) => { hidden(dir, '*'); for (const n of ['SIGNING.md', 'secrets.rs', 'private.test.mjs', 'RECOVERY.md', 'README.md']) m.put(`Developer/tool/${n}`, 'Never put a private key here.'); }), cuts('Developer/tool')],
    ['somebody\'s data in another project of the same main folder', (m) => { m.put('Developer/old/server/data/kingmaker.db'); m.rust('Developer/tool'); }, cuts('Developer/tool')]]);
});

test('nothing is taken from a project with work that is not saved or not pushed', async (t) => {
  const change = (dir, file = 'src/main.rs') => appendFileSync(join(dir, file), '// more'), server = (m, dir) => /url\.(.*)\.insteadof/.exec(git(dir, 'config', '--get-regexp', '^url\\.'))[1];
  /** Another project of the owner inside this one (a submodule), all of it pushed. */
  const inner = (m, dir) => { const bare = server(m, m.repo('Developer/part', { 'a.txt': 'a' })); git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main'); git(dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', bare, 'part'); const p = join(dir, 'part'); git(p, 'remote', 'set-url', 'origin', 'https://git.example.com/part.git'); git(p, 'config', `url.${bare}.insteadOf`, 'https://git.example.com/part.git'); git(dir, 'commit', '-qam', 'part'); git(dir, 'push', '-q'); return p; };
  await mustStay(t, [
    ['a changed file', rust((m, d, dir) => change(dir)), /not saved/],
    ['a new file', rust((m, d, dir) => put(join(dir, 'idea.txt'))), /not saved/],
    ['a file ready to commit', rust((m, d, dir) => { put(join(dir, 'idea.txt')); git(dir, 'add', 'idea.txt'); }), /not saved/],
    ['a change git was told not to look at', rust((m, d, dir) => { git(dir, 'update-index', '--assume-unchanged', 'src/main.rs'); change(dir); }), /not saved/],
    ['a change git was told to skip', rust((m, d, dir) => { git(dir, 'update-index', '--skip-worktree', 'src/main.rs'); change(dir); }), /not saved/],
    ['a merge that is half done', rust((m, d, dir) => { git(dir, 'checkout', '-qb', 'a'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'a'); git(dir, 'push', '-q', 'origin', 'a'); git(dir, 'checkout', '-q', 'main'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'b'); git(dir, 'push', '-q'); git(dir, 'merge', '-q', '--no-commit', '--no-ff', 'a'); }), /not saved/],
    ['a commit that is not pushed', rust((m, d, dir) => git(dir, 'commit', '-q', '--allow-empty', '-m', 'more')), /not pushed/],
    ['another branch that is not pushed', rust((m, d, dir) => { git(dir, 'checkout', '-qb', 'idea'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'more'); git(dir, 'checkout', '-q', 'main'); }), /not pushed/],
    ['a commit on no branch', rust((m, d, dir) => { git(dir, 'checkout', '-q', '--detach'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'more'); }), /not pushed/],
    ['a commit that only a tag holds', rust((m, d, dir) => { git(dir, 'checkout', '-q', '--detach'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'v2'); git(dir, 'tag', 'v2'); git(dir, 'checkout', '-q', 'main'); }), /not pushed/],
    ['pushed only to another folder on this Mac', rust((m, d, dir) => git(dir, 'remote', 'set-url', 'origin', server(m, dir))), /not pushed/],
    ['work set aside', rust((m, d, dir) => { change(dir); git(dir, 'stash', '-q'); }), /set aside/],
    ['no server at all', rust((m, d, dir) => git(dir, 'remote', 'remove', 'origin')), /not pushed/],
    ['no commit yet', (m) => { m.rust('Developer/tool', { repo: false }); git(m.at('Developer/tool'), 'init', '-q'); }, /not saved|could not say/],
    ['the whole home folder is a project', (m) => { m.rust('Developer/tool'); git(m.home, 'init', '-q'); }, /home folder itself/],
    ['git cannot read it', rust((m, d, dir) => writeFileSync(join(dir, '.git', 'HEAD'), 'nonsense')), /could not say/],
    ['a second folder of the same project with a changed file', rust((m, d, dir) => { git(dir, 'worktree', 'add', '-q', '-b', 'idea', m.at('Developer/second')); git(dir, 'push', '-q', 'origin', 'idea'); change(m.at('Developer/second')); }), /not saved/],
    ['a second folder with a commit on no branch, as assistants make them', rust((m, d, dir) => { const s = m.at('.codex/worktrees/ab12/tool'); git(dir, 'worktree', 'add', '-q', '--detach', s); change(s); git(s, 'commit', '-qam', 'work of an agent'); }), /not pushed/],
    ['a second folder that is on a disk which is not connected', rust((m, d, dir) => { const s = m.at('Developer/second'); git(dir, 'worktree', 'add', '-q', '-b', 'idea', s); git(dir, 'push', '-q', 'origin', 'idea'); writeFileSync(join(dir, '.git', 'worktrees', 'second', 'gitdir'), '/Volumes/Away/second/.git\n'); rmSync(s, { recursive: true }); }), /could not say/],
    ['a project inside it with a changed file', rust((m, d, dir) => change(inner(m, dir), 'a.txt')), /not saved/],
    ['a project inside it with work set aside', rust((m, d, dir) => { const p = inner(m, dir); change(p, 'a.txt'); git(p, 'stash', '-q'); }), /set aside/],
    ['a project inside it with a commit that is not pushed', rust((m, d, dir) => { const p = inner(m, dir); change(p, 'a.txt'); git(p, 'commit', '-qam', 'mine'); git(dir, 'commit', '-qam', 'use it'); git(dir, 'push', '-q'); }), /not pushed/],
    ['a project with a new file around the project', (m) => { m.repo('Developer/outer', { '.gitignore': 'tool\n' }); m.rust('Developer/outer/tool'); m.put('Developer/outer/idea.txt'); }, /not saved/],
  ]);
  await mustGo(t, [['a clean project inside it', rust((m, d, dir) => { inner(m, dir); }), cuts('Developer/tool')], ['a second folder that is saved and pushed', rust((m, d, dir) => { git(dir, 'worktree', 'add', '-q', '-b', 'idea', m.at('Developer/second')); git(dir, 'push', '-q', 'origin', 'idea'); }), cuts('Developer/tool')]]);
});

const agent = (body) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${body}</dict></plist>`, tool = (command, ...args) => JSON.stringify({ projects: { x: { history: [] } }, mcpServers: { a: { command, args } } }, null, 2);
/** Ways in which something on a Mac says that it starts from the folder `p` (from the home folder) or `d` (in full). */
const POINTERS = [
  ['a service', (m, p, d) => m.put('Library/LaunchAgents/a.plist', agent(`<key>WorkingDirectory</key><string>${d}</string>`))],
  ['a service, "&" in the path', (m, p, d) => m.put('Library/LaunchAgents/a.plist', agent(`<string>${d}/index.js</string>`.replaceAll('&', '&amp;'))), 'Projects/R&D'],
  ['a service in binary form', (m, p, d) => { const f = m.put('Library/LaunchAgents/a.plist', 'bplist00 not text'); m.plists[f] = agent(`<string>${d}</string>`); }, 'Projects/Größe'],
  ['a service, the ö in the other spelling', (m, p, d) => m.put('Library/LaunchAgents/a.plist', agent(`<string>${d.normalize('NFD')}/index.js</string>`)), 'Projects/Größe'],
  ['a program Chrome may start', (m, p, d) => m.put('Library/Application Support/Google/Chrome/NativeMessagingHosts/a.json', JSON.stringify({ path: `${d}/run` }))],
  ['the Dock', (m, p, d) => { const f = m.put('Library/Preferences/com.apple.dock.plist', 'bplist00'); m.plists[f] = agent(`<string>file://${encodeURI(d)}/</string>`); }, 'Projects/my old one'],
  ['what is opened again after a restart', (m, p, d) => { const f = m.put('Library/Preferences/ByHost/com.apple.loginwindow.ABC.plist', 'bplist00'); m.plists[f] = agent(`<key>Path</key><string>${d}/a.app</string>`); }],
  ['a shell setting', (m, p) => m.put('.zshrc', `alias a="cd ~/${p} && npm start"\n`)],
  ['a shell setting with ${HOME}', (m, p) => m.put('.zshrc', `alias a="cd \${HOME}/${p} && npm start"\n`)],
  ['a shell setting with "$HOME"', (m, p) => m.put('.zprofile', `a() { cd "$HOME"/${p} && npm start; }\n`)],
  ['a shell setting with quotes in the middle', (m) => m.put('.zshrc', 'alias a=\'cd ~/Projects/"my site"/ && npm start\'\n'), 'Projects/my site'],
  ['a shell setting with a space written "\\ "', (m) => m.put('.zshrc', 'cd ~/Projects/my\\ site\n'), 'Projects/my site'],
  ['a file that a shell setting reads', (m, p, d) => { m.put('.zshrc', '[ -f ~/.aliases ] && source ~/.aliases\n'); m.put('.aliases', `alias a="cd ${d}"\n`); }],
  ['other capitals', (m, p) => m.put('.zshrc', `cd ~/${p.toUpperCase()}\n`)],
  ['a timed job', (m, p, d) => { m.crontab = `0 7 * * * cd ${d} && node index.js\n`; }],
  ['a timed job, seen from the home folder', (m, p) => { m.crontab = `0 7 * * * cd ${p} && node index.js\n`; }],
  ['an assistant\'s tool', (m, p, d) => m.put('.claude.json', tool('node', `${d}/index.js`))],
  ['an assistant\'s tool: sh -c "cd ..."', (m, p, d) => m.put('.claude.json', tool('sh', '-c', `cd ${d} && node index.js`))],
  ['an assistant\'s tool: the folder itself', (m, p, d) => m.put('Library/Application Support/Claude/claude_desktop_config.json', tool('node', d))],
  ['an assistant\'s tool: npx', (m, p, d) => m.put('.cursor/mcp.json', tool('npx', '-y', d))],
  ['an assistant\'s tool: its folder', (m, p, d) => m.put('.codex/config.toml', `[mcp_servers.a]\ncommand = "node"\ncwd = "${d}"\n`)],
  ['a tool in another project', (m, p, d) => m.put('Projects/other/.mcp.json', tool('node', `${d}/index.js`))],
  ['a setting in another project', (m, p, d) => m.put('Projects/other/.env', `PLACE=${d}\n`)],
  ['a command that is a link', (m, p, d) => link(join(d, 'run'), m.at('.local/bin/a')), null, (m, d) => put(join(d, 'run'))],
  ['a command that is a small file', (m, p, d) => m.put('.local/bin/a', `#!/bin/sh\nexec node ${d}/index.js "$@"\n`)],
  ['a file to double-click', (m, p, d) => m.put('Desktop/Start.command', `#!/bin/zsh\ncd ${d} && npm start\n`)],
  ['a link on the Desktop', (m, p, d) => link(d, m.at('Desktop/mine'))],
  ['an alias on the Desktop', (m, p) => m.put('Desktop/mine alias', Buffer.concat([Buffer.from('book\0\0\0\0mark\0\0\0\0'), ...p.split('/').map((n) => Buffer.from(`\0\0${n}\0`))]))],
  ['a program that runs', (m, p, d) => m.programs.push(`node ${d}/server.js`), null, null, /A program from it is running|It is running/],
];

test('nothing goes that something on this Mac starts from', async (t) => {
  const project = (rel, plant, before) => (m) => { const d = m.at(rel); m.repo(rel, { 'Cargo.toml': '', '.gitignore': 'target\nrun\n' }); renameSync(m.rust('Developer/seed'), join(d, 'target')); rmSync(m.at('Developer/seed'), { recursive: true }); before?.(m, d); plant(m, rel, d); };
  await mustStay(t, POINTERS.map(([name, plant, rel, before, says]) => [name, project(rel ?? 'Projects/site', plant, before), says ?? /starts from it/]));
  await mustStay(t, POINTERS.filter(([, , , before]) => !before).map(([name, plant, rel, , says]) => [`a copy of Kingmaker: ${name}`, (m) => { m.installed(); const d = `${rel ?? 'Developer/old'}/Kingmaker.app`; m.app(d); plant(m, d, m.at(d)); }, says ?? /starts from it/]));
  await mustStay(t, [
    ['a service that works in the folder above', (m) => { m.repo('Developer/shop', { '.gitignore': 'target\n' }); m.rust('Developer/shop/server', { repo: false }); git(m.at('Developer/shop'), 'add', '-A'); git(m.at('Developer/shop'), 'commit', '-qm', 'x'); git(m.at('Developer/shop'), 'push', '-q'); m.put('Library/LaunchAgents/a.plist', agent(`<key>WorkingDirectory</key><string>${m.at('Developer/shop')}</string><string>server/target/release/tool</string>`)); }, /starts from it/],
    ['the tool list cannot be read', rust((m) => m.put('.claude.json', '{ "mcpServers": ')), /~\/\.claude\.json could not be read/],
    ['the tool list is too big to be read', rust((m) => truncateSync(m.put('.cursor/mcp.json', '{'), 101e6)), /~\/\.cursor\/mcp\.json could not be read/],
    ['a list that macOS cannot read', rust((m) => m.put('Library/LaunchAgents/a.plist', 'bplist00 broken')), /a\.plist could not be read/],
  ]);
  await mustGo(t, [
    ['folders an assistant once worked in', rust((m, d, dir) => { m.put('.claude.json', JSON.stringify({ projects: { [dir]: { history: [], mcpServers: {} } }, mcpServers: { a: { command: 'npx', args: ['-y', 'some-tool'] } } })); m.put('.codex/config.toml', `model = "x"\n[projects."${dir}"]\ntrust_level = "trusted"\n`); }), cuts('Developer/tool')],
    ['another folder whose name begins the same', rust((m, d, dir) => { m.put('.zshrc', `cd ~/Developer\ncd ${dir}-2\nexport A=~/Developer/tool.old/x\n`); m.crontab = `0 1 * * * ${dir}s/run\n`; }), cuts('Developer/tool')],
  ]);
});

/** A program that may be started but not read, as macOS keeps some of its own (sudo). An administrator reads it all the same. */
const closedTool = (path) => { chmodSync(put(path, '#!/bin/sh\n'), 0o111); return path; };
const readsAll = (() => { const d = mkdtempSync(join(tmpdir(), 'km-make-room-')); try { readFileSync(closedTool(join(d, 'tool'))); return 'needs somebody who may not read everything'; } catch { return false; } finally { rmSync(d, { recursive: true }); } })();
test('a program of macOS that nobody may read keeps nothing; one of the owner\'s keeps what it may start', { skip: readsAll }, async (t) => {
  const d = mkdtempSync(join(tmpdir(), 'km-make-room-')), path = process.env.PATH; t.after(() => { process.env.PATH = path; rmSync(d, { recursive: true }); }); closedTool(join(d, 'sudo')); process.env.PATH = `${d}:${path}`;
  await mustGo(t, [['a program of macOS', rust(), cuts('Developer/tool')]]);
  await mustStay(t, ['bin/tool', 'Desktop/start.command'].map((f) => [f, rust((m) => closedTool(m.at(f))), new RegExp(`~/${f} could not be read`)]));
});

test('a copy of Kingmaker goes only when it is, to the byte, one that was published, and nothing needs it', async (t) => {
  const control = mac(t); control.npmCache(); control.installed(); control.app('Developer/a/Kingmaker.app'); control.app('Developer/b/Kingmaker.app', { hash: PUBLISHED['4.6.0'], version: '4.6.0' });
  const both = control.app('Developer/c/Kingmaker.app'); writeFileSync(`${both}.notarize.zip`, zipOf(both)); control.weigh('Developer/c/Kingmaker.app', 5); control.weigh('Developer/c/Kingmaker.app.notarize.zip', 3); // the zip is proven by the app, so it goes first
  assert.deepEqual((await press(control)).gone, [...NPM, 'Developer/a/Kingmaker.app', 'Developer/b/Kingmaker.app', 'Developer/c/Kingmaker.app', 'Developer/c/Kingmaker.app.notarize.zip'].sort());
  const newer = mac(t); newer.npmCache(); newer.installed({ hash: 'd'.repeat(40), version: '4.10.0' }); newer.app('Developer/old/Kingmaker.app'); assert.ok((await press(newer)).gone.includes('Developer/old/Kingmaker.app'), 'a later one in Applications will do, whatever its number looks like');
  const old = (change, how) => async (m) => { m.installed(); const app = m.app('Developer/old/Kingmaker.app', how); await change?.(m, app); };
  /** A copy, and something in Applications that is not a whole Kingmaker of the same version or a later one. */
  const instead = (plant) => async (m) => { m.app('Developer/old/Kingmaker.app'); await plant(m, join(m.apps, 'Kingmaker.app')); };
  await mustStay(t, [
    ['a build of the owner\'s own', old(null, { hash: 'c'.repeat(40), version: '4.6.2' }), /cannot be downloaded again/],
    ['a build that calls itself published', old(null, { hash: 'c'.repeat(40), version: '4.6.3' }), /cannot be downloaded again/],
    ['one file changed', old((m, app) => appendFileSync(join(app, 'Contents', 'Resources', 'model.safetensors'), '.')), /seal is broken/],
    ['one file added', old((m, app) => put(join(app, 'Contents', 'Resources', 'server', 'data', 'solomon.db'))), /seal is broken/],
    ['never signed', old((m, app) => rmSync(join(app, 'Contents', '_CodeSignature'), { recursive: true })), /cannot be downloaded again/],
    ['another program with that name', old(null, { id: 'com.example.other' }), /not Kingmaker/],
    ['nothing in Applications', instead(() => {}), /may be the one you use/],
    ['Applications leads to it', async (m) => { symlinkSync(m.app('Developer/old/Kingmaker.app'), join(m.apps, 'Kingmaker.app')); }, /may be the one you use/],
    ['an empty folder in Applications', instead((m, there) => mkdirSync(there)), /older or not whole/],
    ['a file in Applications', instead((m, there) => put(there)), /older or not whole/],
    ['a broken one in Applications', instead((m) => rmSync(join(m.installed(), 'Contents', 'MacOS', 'Kingmaker'))), /older or not whole/],
    ['another program in Applications', instead((m) => m.installed({ id: 'com.example.other' })), /older or not whole/],
    ['an older one in Applications', instead((m) => m.installed({ hash: PUBLISHED['4.5.3'], version: '4.5.3' })), /older or not whole/],
    ['a file of it is open', old((m, app) => m.open.push(join(app, 'Contents', 'MacOS', 'Kingmaker'))), /is open/],
    ['macOS runs it from a hidden place', old((m, app) => m.mounts.push(`${app} on /private/var/folders/ab/xyz/T/AppTranslocation/1F2E (nullfs, local, nodev, nosuid, read-only, nobrowse, mounted by me)`)), /is open/],
    ['made this week', old((m) => m.touch('Developer/old/Kingmaker.app')), /last three days/],
    ['in the app data of an older Kingmaker', (m) => { m.installed(); m.put('Developer/old/server/data/solomon.db'); m.app('Developer/old/dist/Kingmaker.app'); }, /keeps data/],
    ['a project with unsaved work around it', (m) => { m.installed(); m.repo('Developer/x', { '.gitignore': 'dist/\n' }); m.put('Developer/x/new.txt'); m.app('Developer/x/dist/Kingmaker.app'); }, /not saved/],
    ['the whole home folder is a project', old((m) => git(m.home, 'init', '-q')), /home folder itself/],
  ]);
});

test('nothing goes from what a release has put together, in no folder that releases are made in', async (t) => {
  const part = 'Kingmaker-4.6.4.tar.gz.part01', files = { 'package.json': '{"version":"4.6.4"}', 'scripts/mac-release.mjs': '', '.gitignore': 'dist/\n' }, url = 'https://github.com/ronininc/kingmaker.git';
  const maker = (m, rel) => { m.installed(); m.repo(rel, files, { url }); m.app(`${rel}/dist/from/v4.6.3/Kingmaker.app`); m.app(`${rel}/dist/app/Kingmaker.app`); m.put(`${rel}/dist/release/v4.6.4/${part}`, 'part'); m.online.push([part, 4, `sha256:${sha256('part')}`]); m.put(`${rel}/.git/FETCH_HEAD`); };
  await mustStay(t, [
    ['the only one', (m) => maker(m, 'making'), /A release still needs it\. \(3\)/],
    ['another one asked GitHub later', (m) => { maker(m, 'making'); m.touch('making/.git/FETCH_HEAD', 0); m.repo('Developer/later', files, { url }); m.put('Developer/later/.git/FETCH_HEAD'); }, /A release still needs it\. \(3\)/],
    ['it is not on main', (m) => { maker(m, 'making'); git(m.at('making'), 'checkout', '-q', '--detach'); }, /A release still needs it\. \(3\)/],
  ]);
});

test('the packed copy made for Apple goes only when the app beside it holds every byte of it', async (t) => {
  const own = (change, how) => async (m) => { const app = m.app('Developer/n/Kingmaker.app', { hash: 'c'.repeat(40) }); writeFileSync(`${app}.notarize.zip`, zipOf(app, how)); await change?.(m, app); };
  const control = mac(t); control.npmCache(); await own((m, app) => put(join(app, 'Contents', 'CodeResources'), 'Apple\'s ticket came later'), { add: { 'Kingmaker.app/Contents/MacOS/._Kingmaker': 'labels of the file beside it' } })(control);
  assert.deepEqual((await press(control)).gone, [...NPM, 'Developer/n/Kingmaker.app.notarize.zip']);
  await mustStay(t, [
    ['one file is different', own(null, { change: 'Contents/Resources/model.safetensors' }), /not in the app beside it/],
    ['one file more', own(null, { add: { 'Kingmaker.app/Contents/Resources/notes.txt': 'mine' } }), /not in the app beside it/],
    ['something outside the app', own(null, { add: { 'notes.txt': 'mine' } }), /not in the app beside it/],
    ['something outside the app, even when it lies beside it too', own((m) => m.put('Developer/n/notes.txt', 'mine'), { add: { 'notes.txt': 'mine' } }), /not in the app beside it/],
    ['a way out of the app', own((m) => m.put('Developer/n/notes.txt', 'mine'), { add: { 'Kingmaker.app/../notes.txt': 'mine' } }), /not in the app beside it/],
    ['a link that leads somewhere else', own((m, app) => { const l = join(app, 'Contents', 'Resources', 'current'); unlinkSync(l); symlinkSync('another.safetensors', l); }), /not in the app beside it/],
    ['a label without its file', own(null, { add: { 'Kingmaker.app/Contents/._gone': 'x' } }), /not in the app beside it/],
    ['no app beside it', own((m, app) => rmSync(app, { recursive: true })), /only copy/],
    ['a different app beside it', own((m, app) => { rmSync(app, { recursive: true }); m.app('Developer/n/Kingmaker.app', { hash: 'd'.repeat(40) }); }), /not in the app beside it/],
    ['not a zip', own((m, app) => writeFileSync(`${app}.notarize.zip`, 'words')), /could not be read/],
    ['a damaged zip', own((m, app) => { const f = `${app}.notarize.zip`, b = readFileSync(f); b.writeUInt32LE(0xfffffff0, b.length - 10); writeFileSync(f, b); }), /could not be read/],
    ['a zip cut short', own((m, app) => { const f = `${app}.notarize.zip`; writeFileSync(f, readFileSync(f).subarray(200)); }), /could not be read/],
    ['Apple is being asked right now', own((m) => m.programs.push('/usr/bin/xcrun notarytool submit x.zip --wait')), /A release is running/],
  ]);
});

test('a file of a release goes only when GitHub has the same bytes', async (t) => {
  const name = 'Kingmaker-4.6.1.tar.gz.part01', line = (bytes = 'part', n = name) => [n, bytes.length, `sha256:${sha256(bytes)}`], files = { 'package.json': '{"version":"4.6.1"}', '.gitignore': 'dist/\n' };
  const shipped = (change, url = 'git@github.com:ronininc/kingmaker.git') => async (m) => { m.repo('Developer/s', files, { url }); m.put(`Developer/s/dist/release/v4.6.1/${name}`, 'part'); await change(m); };
  const control = mac(t); control.npmCache(); await shipped((m) => m.online.push(line()))(control);
  assert.deepEqual((await press(control)).gone, [...NPM, `Developer/s/dist/release/v4.6.1/${name}`]); const asked = control.ran.find((l) => l.startsWith('gh api repos/ronininc/kingmaker/releases')); assert.match(asked, /select\(\.draft \| not\)/); assert.match(asked, /select\(\.state == "uploaded"\)/);
  await mustStay(t, [
    ['the same size, other bytes', shipped((m) => m.online.push(line('trap'))), /GitHub does not have the same file/],
    ['another size', shipped((m) => m.online.push(line('parts'))), /GitHub does not have the same file/],
    ['not published', shipped(() => {}), /GitHub does not have the same file/],
    ['GitHub gives no checksum', shipped((m) => m.online.push([name, 4, ''])), /GitHub does not have the same file/],
    ['GitHub does not answer', shipped((m) => { m.offline = true; }), /GitHub could not be asked/],
    ['a project with unsaved work', shipped((m) => { m.online.push(line()); m.put('Developer/s/new.txt'); }), /not saved/],
    ['a release is being made', shipped((m) => { m.online.push(line()); m.programs.push('node scripts/release-parts.mjs --app x'); }), /A release is running/],
    ['its server is not GitHub', shipped((m) => m.online.push(line()), 'https://git.example.com/s.git'), /not known where on GitHub/],
  ]);
});

test('what developer tools keep goes only when every file in it is what the tool puts there', async (t) => {
  const cache = 'Library/Caches', brew = (m) => m.put(`${cache}/Homebrew/downloads/${HEX}--a.tar.gz`), pip = (m) => m.put(`${cache}/pip/http/${PIP}`), derived = `Library/Developer/Xcode/DerivedData/App-${LETTERS}`, src = '.cargo/registry/src/index.crates.io-1949cf8c6b5b557f';
  const go = (m) => { m.put(`${cache}/go-build/README`, 'This directory holds cached build artifacts from the Go build system.'); m.put(`${cache}/go-build/00/${HEX}-d`); }, xcode = (m) => { m.put(`${derived}/info.plist`, '<key>WorkspacePath</key><string>/x</string>'); m.put(`${derived}/Index.noindex/a`); };
  const parts = `${cache}/Kingmaker Installer/v4.6.1/parts`, part = 'Kingmaker-4.6.1.tar.gz.part01', saved = (online = true) => (m) => { m.put(`${parts}/${part}`, 'part one'); m.put(`${parts}/${part}.ok`); if (online) m.online.push([part, 8, `sha256:${sha256('part one')}`]); };
  const both = (a, b) => async (m) => { await a(m); await b(m); };
  await mustStay(t, [
    ['Homebrew: a file of somebody else', both(brew, (m) => m.put(`${cache}/Homebrew/downloads/my-own.dmg`)), /Homebrew did not put there/],
    ['Homebrew: a file deeper down', both(brew, (m) => m.put(`${cache}/Homebrew/downloads/${HEX}--b/notes.txt`)), /Homebrew did not put there/],
    ['Homebrew is working', both(brew, (m) => m.programs.push('/bin/bash /opt/homebrew/Library/Homebrew/brew.sh install x')), /Homebrew is running/],
    ['Homebrew: the folder is a link', (m) => { m.put(`elsewhere/${HEX}--a`); link(m.at('elsewhere'), m.at(`${cache}/Homebrew/downloads`)); }],
    ['Homebrew: a folder above is a link', (m) => { m.put(`elsewhere/downloads/${HEX}--a`); link(m.at('elsewhere'), m.at(`${cache}/Homebrew`)); }, /A link leads to it/],
    ['Go: no word from Go in it', both(go, (m) => m.put(`${cache}/go-build/README`, 'mine')), /Go did not mark it/],
    ['Go: a file of somebody else among the builds', both(go, (m) => m.put(`${cache}/go-build/00/notes.txt`)), /Go did not put there/],
    ['Go is building', both(go, (m) => m.programs.push('/opt/homebrew/bin/go build ./...')), /Go is running/],
    ['Go keeps its modules elsewhere', (m) => { m.modules(); m.goEnv = { GOMODCACHE: '/somewhere/else' }; }, /Go keeps them somewhere else/],
    ['Go: private modules', (m) => { m.modules(); m.goEnv = { GOPRIVATE: 'git.example.com' }; }, /private modules/],
    ['Go: modules that did not come from its public server', (m) => { m.modules(); m.put(`go/pkg/mod/cache/vcs/${HEX}/HEAD`); }, /private modules/],
    ['Go: a module fixed by hand', (m) => m.put(`${m.modules()}/quote.go`, 'package quote // my fix'), /changed after Go unpacked it/],
    ['Go: a file added to a module', (m) => m.put(`${m.modules()}/notes.md`), /changed after Go unpacked it/],
    ['Go: a file taken out of a module', (m) => unlinkSync(m.at(`${m.modules()}/LICENSE`)), /changed after Go unpacked it/],
    ['Go: a module without its checksum', (m) => { m.modules(); unlinkSync(m.at('go/pkg/mod/cache/download/rsc.io/quote/@v/v1.5.2.ziphash')); }, /changed after Go unpacked it/],
    ...['notes.txt', '.env', 'mine/a.txt', 'rsc.io/people.sqlite3', 'cache/notes.txt', 'cache/download/rsc.io/notes.txt'].map((f) => [`Go: ${f} beside the modules`, (m) => { m.modules(); m.put(`go/pkg/mod/${f}`); }, /Go did not put there/]),
    ['Go is not here', (m) => { m.modules(); m.noGo = true; }, /go command/],
    ['Rust packages from a private server only', (m) => { m.put('.cargo/registry/CACHEDIR.TAG', CARGO); m.put('.cargo/registry/src/crates.example.com-0123456789abcdef/a/lib.rs'); }],
    ['Rust packages without cargo\'s mark', (m) => { m.crates(); unlinkSync(m.at('.cargo/registry/CACHEDIR.TAG')); }, /Cargo did not mark it/],
    ['Rust packages while cargo works', (m) => { m.crates(); m.programs.push('cargo test'); }, /A build is running/],
    ['Python: something of the owner in it', both(pip, (m) => m.put(`${cache}/pip/http/a/notes.txt`)), /pip did not put there/],
    ['Python: something is being installed', both(pip, (m) => m.programs.push('/opt/homebrew/bin/python3 /opt/homebrew/bin/pip3 install x')), /pip is installing/],
    ['the installer is running', both(saved(), (m) => m.programs.push('/bin/bash /x/Kingmaker Installer.app/Contents/Resources/engine.sh')), /installer is running/],
    ['the installer was used today', both(saved(), (m) => m.touch(parts)), /used today/],
    ['something else among the installer\'s parts', both(saved(), (m) => m.put(`${parts}/notes.txt`)), /installer did not put there/],
    ['parts of a version that GitHub does not have', saved(false), /GitHub does not have the same file/],
    ['one part of two is not on GitHub', both(saved(), (m) => m.put(`${parts}/Kingmaker-4.6.1.tar.gz.part02`, 'x')), /GitHub does not have the same file/],
    ['a part that is not whole yet', both(saved(), (m) => m.put(`${parts}/Kingmaker-4.6.1.tar.gz.part02.partial`)), /installer did not put there/],
    ['Xcode is open', both(xcode, (m) => m.programs.push('/Applications/Xcode.app/Contents/MacOS/Xcode')), /Xcode is running/],
    ['a folder Xcode does not describe', both(xcode, (m) => unlinkSync(m.at(`${derived}/info.plist`))), /Xcode did not mark it/],
    ['an Xcode project used last week', both(xcode, (m) => m.touch(`${derived}/Index.noindex`, Date.now() + 33 * DAY)), /last two weeks/],
    ...[['.env', /does not make/], ['letter.docx', /does not make/], ['ggml-base.en.bin', /a model/], ['b/.hg/x', /own history/], ['mine.git/HEAD', /own history/], ['x.p12', /looks like a key/], ['people.mdb', /holds data/], ['mine/build.db', /holds data/]].map(([f, says]) => [`Xcode: ${f} in it`, both(xcode, (m) => m.put(`${derived}/Index.noindex/${f}`)), says]),
    ['a name that only begins the same', (m) => { m.put(`${cache}/Homebrew-mine/downloads/${HEX}--a`); m.put('.npm/_cacache-old/content-v2/a'); m.put('.npm/_cacache-old/index-v5/a'); }],
    ['models', (m) => { m.put('.cache/huggingface/hub/CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55\n'); m.put('.cache/huggingface/hub/blobs/a'); m.put('.lmstudio/models/a.gguf'); }],
  ]);
  /** The sources cargo unpacked stay, its packed downloads go. */
  for (const [what, change] of [['a source fixed by hand, with an old date', async (m) => { await pause(20); m.put(`${src}/serde-1.0.0/src/lib.rs`, 'my own fix'); m.touch(`${src}/serde-1.0.0/src/lib.rs`, 0); }], ['a source that is not whole', (m) => unlinkSync(m.at(`${src}/serde-1.0.0/.cargo-ok`))], ['a file beside the sources', (m) => m.put(`${src}/notes.txt`)], ['a folder of the owner beside the sources', (m) => { m.put(`${src}/mine/lib.rs`); m.put(`${src}/mine/.cargo-ok`); }]]) {
    const m = mac(t); m.crates(); await change(m); assert.deepEqual((await press(m)).gone, ['.cargo/registry/cache/index.crates.io-1949cf8c6b5b557f'], what);
  }
  const packed = mac(t); packed.crates(); packed.put('.cargo/registry/cache/index.crates.io-1949cf8c6b5b557f/notes.txt'); assert.deepEqual((await press(packed)).gone, [src], 'a file beside the packed downloads');
  for (const f of [`${NPM[0]}/my-notes.txt`, `${NPM[1]}/aa/.env`]) { const m = mac(t); m.npmCache(); m.put(f); assert.deepEqual((await press(m)).gone, [], `npm's own folder with ${f} in it`); }
  const n = mac(t); n.npmCache(); n.programs = ['npm install left']; assert.deepEqual((await press(n)).gone, [], 'npm is at work'); n.programs = ['npm exec a-tool-server']; n.answers = ['Make room']; assert.deepEqual((await press(n)).gone, NPM, 'a tool that npx keeps running is no obstacle');
  const late = mac(t); late.modules(); let looks = 0; const run = late.run; assert.deepEqual((await press(late, { run: (c, a, o) => { if (c === '/usr/sbin/lsof' && ++looks > 1) late.open = [late.at('go/pkg/mod/rsc.io/quote@v1.5.2/quote.go')]; return run(c, a, o); } })).gone, [], 'opened after the window came up: Go is not told to clear it'); assert.ok(!late.ran.includes('go clean -modcache'));
});

test('every folder is looked at again just before it goes, and what changed since the list stays', async (t) => {
  const paths = ['Developer/a', 'Developer/b', 'Developer/c', 'Developer/d', 'Developer/e', 'Developer/f', 'Developer/g'], deps = (p) => `${p}/target/debug/deps`, one = MADE.deps;
  const m = mac(t); for (const p of paths) m.rust(p); m.npmCache();
  m.answers = [() => { // The owner reads the window. Meanwhile:
    renameSync(m.at(deps(paths[0])), m.at('Developer/moved')); symlinkSync(m.at('Developer/moved'), m.at(deps(paths[0])));       // a link takes its place
    renameSync(m.at(deps(paths[1])), m.at('Developer/first')); m.put(`${deps(paths[1])}/mine.txt`);                                // another folder with the same name
    m.put(`${paths[2]}/idea.txt`);                                                                                                  // new work in the project
    m.put(`${deps(paths[3])}/release.key`);                                                                                         // a key
    renameSync(m.at(paths[4]), m.at('Developer/real')); symlinkSync(m.at('Developer/real'), m.at(paths[4]));                       // the way there became a link
    unlinkSync(m.at(`${paths[6]}/target/.rustc_info.json`));                                                                      // cargo's record
    return 'Make room';
  }];
  const before = await m.go({ look: true }) === 0 && tree(m.home); m.said.length = 0; const code = await m.go(), after = tree(m.home);
  assert.deepEqual([...before.keys()].filter((p) => /deps$/.test(p) && !after.has(p) && !p.startsWith(paths[4])), [deps(paths[5])], 'only the one that did not change');
  assert.ok(!after.has(NPM[0]), 'the rest still goes');
  for (const p of [`Developer/moved/${one}`, `Developer/first/${one}`, `${deps(paths[1])}/mine.txt`, `${paths[2]}/idea.txt`, `${deps(paths[2])}/${one}`, `${deps(paths[3])}/release.key`, `Developer/real/target/debug/deps/${one}`]) assert.ok(existsSync(m.at(p)), p);
  assert.match(m.text(), /^6 things were left alone after all: something changed, or it is in use\. The list says why\.$/m); assert.equal(code, 1);
  const why = m.page().split('LEFT ALONE')[1]; for (const says of [/only a link/, /Something else has taken its place/, /not saved/, /something Cargo did not put there/, /A link leads to it/]) assert.match(why, says);
});

test('what somebody opened at the last moment is put back', async (t) => {
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); m.rust('Developer/b'); let looks = 0; const run = m.run;
  // The last look comes after the folders were set aside: the file is then found under its new name.
  const r = await press(m, { run: async (cmd, args, o) => { if (cmd === '/usr/sbin/lsof' && ++looks > 1) { const held = [...tree(m.at(m.hold())).keys()].filter((p) => p.endsWith(MADE.deps)).map((p) => join(m.at(m.hold()), p)); m.open = held.slice(0, 1); } return run(cmd, args, o); } });
  assert.equal(r.gone.filter((p) => p.startsWith('Developer/')).length, 4, 'one project went'); assert.equal(r.other.length, 0, 'the other is back exactly as it was'); assert.ok(r.gone.includes(NPM[0]));
  for (const how of ['blind', 'noDisks', 'blindToPrograms']) { const b = mac(t); b.npmCache(); b[how] = true; assert.deepEqual([(await press(b)).gone, b.asked.length], [[], 0], `${how}: when macOS cannot say, nothing is even offered`); }
  const self = mac(t); self.npmCache(); self.rust('Developer/a'); self.ownOpen = [self.at(`${NPM[1]}/aa`), self.at('Developer/a/target/debug/deps')]; assert.equal((await press(self)).gone.length, 6, 'what this script has open itself does not count');
});

test('an open file is found however lsof spells its name', async (t) => {
  const coded = (s) => [...Buffer.from(s)].map((b) => `\\x${b.toString(16).padStart(2, '0')}`).join('');
  await mustStay(t, [['as it is', (s) => s], ['every unusual letter by its number', (s) => s.replace(/[^\x20-\x7e]+/g, coded)], ['only the picture by its number', (s) => s.replace(/[\u{1f000}-\u{1ffff}]/gu, coded)], ['the é as two signs', (s) => s.normalize('NFD')], ['other capitals', (s) => s.toUpperCase()], ['with the name of the disk in front', (s) => `/System/Volumes/Data${s}`]].map(([name, spell]) => [name, (m) => { m.rust('Developer/café 🚀'); m.open.push(spell(m.at(`Developer/café 🚀/target/debug/deps/${MADE.deps}`))); }, /is open/]));
});

test('what cannot go back, because its place was taken again, is kept, and no later run takes it', async (t) => {
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); let looks = 0; const run = m.run, deps = 'Developer/a/target/debug/deps';
  const r = await press(m, { run: async (cmd, args, o) => { if (cmd === '/usr/sbin/lsof' && ++looks > 1) { m.put(`${deps}/new.o`, 'a new build'); m.open = [m.at(deps)]; } return run(cmd, args, o); } });
  const aside = m.hold(), kept = [...tree(m.at(aside)).keys()].find((p) => p.endsWith(MADE.deps)), mine = dirname(kept); assert.equal(readFileSync(m.at(`${deps}/new.o`), 'utf8'), 'a new build', 'the new one is not touched'); assert.ok(kept, 'the old one is kept'); assert.ok(r.gone.includes(NPM[0]));
  assert.match(m.page(), new RegExp(`is open\\. It is now in ~/${aside.replace('.', '\\.')}, and agreed\\.jsonl there says where it was`)); assert.match(readFileSync(join(m.at(aside), 'agreed.jsonl'), 'utf8'), /target\/debug\/deps/);
  // Somebody works on in it, because the list said where it is.
  m.open = []; m.npmCache(); m.put(`${aside}/${mine}/notes.txt`, 'mine'); m.put(`${aside}/${mine}/people.sqlite3`, 'mine'); m.answers = ['Show the list', 'Make room']; const again = await press(m);
  assert.deepEqual([again.gone, again.other], [NPM, []], 'nothing of it goes'); assert.doesNotMatch(m.asked.at(-1)[0], /cut off/); assert.match(m.lists.at(-1).split('LEFT ALONE')[1], /set aside when this ran before\. Its place is taken now: ~\/Developer\/a\/target\/debug\/deps\./);
  rmSync(m.at(deps), { recursive: true }); await m.go({ look: true }); assert.ok(!existsSync(m.at(deps)), '--look moves nothing'); assert.match(m.text(), /The next run puts it back/);
  m.said.length = 0; m.answers = ['Stop']; await m.go(); assert.match(m.text(), /cut off when it ran before\. What it had set aside is back in its place \(1\)\./); assert.deepEqual([readFileSync(m.at(`${deps}/notes.txt`), 'utf8'), existsSync(m.at(`${deps}/${MADE.deps}`)), existsSync(m.at(aside))], ['mine', true, false]);
});

test('a run that was cut off: what was only set aside is back, what was half gone is finished, and nothing else goes', async (t) => {
  /** A run that is switched off when `stop` says so, and never goes on. */
  const cut = (m, stop) => new Promise((done) => { const run = m.run, halt = () => { done(); return new Promise(() => {}); }; m.go({ run: (c, a, o) => (stop({ c, a }) ? halt() : run(c, a, o)), move: (from, to) => { renameSync(from, to); } }); });
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); const before = tree(m.home); let looks = 0; await cut(m, ({ c }) => c === '/usr/sbin/lsof' && ++looks > 1);
  const aside = m.hold(); assert.ok(aside, 'it was cut off with the folders set aside'); assert.ok(!existsSync(m.at(NPM[0])));
  m.programs = ['node /x/make-room.mjs']; assert.equal(await m.go({ look: true }), 0); assert.match(m.text(), /still at work in another window/); m.programs = [];
  m.answers = ['Stop']; await m.go(); assert.deepEqual(changes(before, tree(m.home)), { gone: [], other: [] }, 'everything is back, and a "Stop" leaves it so');
  // Now one that was cut off while it was removing: half of the folder is gone.
  const half = (id = null) => { const h = mac(t); h.npmCache(); h.put(`.kingmaker-make-room-Abc123/1/${'c'.repeat(60)}`); h.put('.kingmaker-make-room-Abc123/2/file'); h.put('.kingmaker-make-room-Abc123/.DS_Store', 'Finder looked into it'); const of = (n) => { const s = lstatSync(h.at(`.kingmaker-make-room-Abc123/${n}`), { bigint: true }); return `${s.dev}:${s.ino}`; };
    h.put('.kingmaker-make-room-Abc123/agreed.jsonl', [{ n: '1', from: h.at(`${NPM[1]}-was`), id: id ?? of(1) }, { n: '2', from: h.at('Developer/x'), id: of(2) }, { n: '1', begun: Date.now() + 1000 }].map((l) => `${JSON.stringify(l)}\n`).join('')); mkdirSync(h.at('Developer')); return h; };
  const h = half(); h.weigh('.kingmaker-make-room-Abc123/1', 0.03); h.answers = ['Show the list', 'Make room']; const r = await press(h, { worth: 50e6 });
  assert.deepEqual([r.gone, r.other], [['.kingmaker-make-room-Abc123', ...NPM], ['Developer/x', 'Developer/x/file']], 'also when it is small'); assert.match(h.asked[0][0], /The rest of what was being removed when this was cut off\./); assert.ok(h.lists[0].includes(`from ~/${NPM[1]}-was`));
  const since = half(); await pause(1100); since.put('.kingmaker-make-room-Abc123/1/notes.txt', 'mine'); assert.deepEqual((await press(since)).gone, ['.kingmaker-make-room-Abc123/2', ...NPM], 'what somebody put there since keeps it'); assert.match(since.page(), /Something was put there since/);
  const other = half('1:1'); assert.deepEqual((await press(other)).gone, ['.kingmaker-make-room-Abc123/2', ...NPM], 'something else lies there now');
  const strange = mac(t); strange.npmCache(); strange.put('.kingmaker-make-room-Abc123/1/mine.txt'); assert.deepEqual((await press(strange)).gone, NPM, 'a folder that only has the name stays');
});

test('what is only in iCloud stays, and is not fetched just to be looked at', async (t) => {
  const away = (path) => truncateSync(put(path, ''), 5e6); // as macOS leaves it: a name and a size, and no bytes on the disk
  await mustStay(t, [['one file of a build folder', rust((m, d) => away(m.at(`${d}/debug/deps/${UNIT}.o`))), /only in iCloud/]]);
  const m = mac(t, { answers: ['Show the list', 'Make room'] }), app = m.app('Documents/old/Kingmaker.app'); m.npmCache(); m.installed(); away(join(app, 'Contents', 'Resources', 'model.safetensors')); away(m.at('Desktop/film.mov'));
  const zipped = m.app('Documents/zipped/Kingmaker.app'); away(`${zipped}.notarize.zip`); const part = 'Kingmaker-4.6.1.tar.gz.part01'; m.repo('Documents/shipped', { '.gitignore': 'dist/\n' }, { url: 'https://github.com/ronininc/kingmaker.git' }); away(m.at(`Documents/shipped/dist/${part}`)); m.online.push([part, 5e6, `sha256:${'0'.repeat(64)}`]);
  const half = m.app('Documents/half/Kingmaker.app'); writeFileSync(`${half}.notarize.zip`, zipOf(half)); away(join(half, 'Contents', 'Resources', 'model.safetensors')); // its zip would have to be held against it
  assert.deepEqual((await press(m)).gone, [...NPM, 'Documents/zipped/Kingmaker.app'].sort()); assert.match(m.lists[0].split('LEFT ALONE')[1], /only in iCloud[^\n]* \(5\)\n/); assert.ok(!m.ran.some((l) => l.includes(`codesign`) && l.endsWith(app)), 'the seal of it was not worked out');
});

test('what lies on another disk or belongs to another account stays', async (t) => {
  for (const [how, says] of [[{ disk: 1 }, /on another disk/], [{ uid: 987_654 }, /belongs to another account/]]) { const m = mac(t); m.npmCache(); m.rust('Developer/a'); assert.deepEqual((await press(m, how)).gone, []); m.said.length = 0; await m.go({ ...how, look: true }); assert.match(m.text(), says); }
});

test('a folder that is swapped in the very last moment is put back, and nothing is written over', async (t) => {
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); const deps = m.at('Developer/a/target/debug/deps'); let swapped = false;
  const r = await press(m, { move: (from, to) => { if (from === deps && !swapped) { swapped = true; renameSync(deps, m.at('Developer/first')); put(join(deps, 'mine.txt'), 'mine'); } renameSync(from, to); } });
  assert.equal(readFileSync(join(deps, 'mine.txt'), 'utf8'), 'mine', 'what was not agreed to is back in its place'); assert.ok(existsSync(m.at(`Developer/first/${MADE.deps}`))); assert.deepEqual(r.gone.filter((p) => !p.endsWith(MADE.deps)), NPM);
  const z = mac(t), app = z.app('Developer/n/Kingmaker.app', { hash: 'c'.repeat(40) }), zip = `${app}.notarize.zip`, run = z.run; z.npmCache(); writeFileSync(zip, zipOf(app)); let looks = 0;
  await press(z, { run: async (cmd, args, o) => { if (cmd === '/usr/sbin/lsof' && ++looks > 1) { writeFileSync(zip, 'a new one'); z.open = [zip]; } return run(cmd, args, o); } }); assert.equal(readFileSync(zip, 'utf8'), 'a new one');
});

test('what stops halfway is said as it is, and what did not start goes back', async (t) => {
  const refuse = (like, after = 0) => { let n = 0; return async (p) => { if (like.test(p) && ++n > after) throw Object.assign(Error('EPERM: operation not permitted'), { code: 'EPERM' }); unlinkSync(p); }; };
  // One of two files in "build" cannot be removed. What came before it is gone; what cargo marks the folder with had not begun and goes back.
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); const r = await press(m, { remove: refuse(/\/output$/) }), at = m.hold();
  assert.deepEqual(r.gone, [...NPM, ...['build', 'deps', 'incremental'].map((n) => `Developer/a/target/debug/${n}`)]); assert.match(m.text(), /✗ \d+ GB is free now\. It was 4 GB\./); assert.match(m.text(), /^1 thing could only be removed in part\. The list says where the rest is\.$/m); assert.doesNotMatch(m.text(), /left alone after all/);
  assert.match(m.page(), new RegExp(`It could only be removed in part\\. macOS did not allow it\\. This is the rest of ~/Developer/a/target/debug/build\\. \\(1\\)\n +1\\.0 GB {2}~/${at.replace('.', '\\.')}/\\d+\n`)); assert.ok([...tree(m.at(at)).keys()].some((p) => p.endsWith('/output')));
  // The next run finishes it where it lies, without setting it aside again.
  m.answers = ['Show the list', 'Make room']; m.said.length = 0; const next = await press(m, { remove: refuse(/\/output$/) }); assert.deepEqual([next.gone, next.other], [[], []]); assert.equal(m.hold(), at, 'the same folder'); assert.match(m.lists.at(-1), /from ~\/Developer\/a\/target\/debug\/build\n/); assert.match(m.text(), /^Nothing could be removed\. ~\/make-room-list\.txt says why\.$/m); assert.doesNotMatch(m.text(), /left alone after all/);
  m.answers = ['Make room']; await m.go(); assert.equal(m.hold(), undefined, 'and once macOS allows it, it is gone');
  // Refused at the very first file: nothing is gone, so all of it is back.
  const all = mac(t); all.npmCache(); all.installed(); all.app('Developer/old/Kingmaker.app'); const none = await press(all, { remove: refuse(/Contents\//) });
  assert.deepEqual([none.gone, none.other, all.hold()], [NPM, [], undefined]); assert.match(all.text(), /^1 thing was left alone after all/m); assert.match(all.page(), /macOS did not allow it\. \(1\)/);
});

test('one thing that cannot be removed does not stop the others', async (t) => {
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); m.modules(); const run = m.run;
  const r = await press(m, { run: (c, a, o) => (c === 'go' && a[0] === 'clean' ? { ok: false, code: 1, out: '', err: '' } : run(c, a, o)), move: (from, to) => { if (from.endsWith('/deps')) throw Object.assign(Error('EPERM: operation not permitted'), { code: 'EPERM' }); renameSync(from, to); } });
  assert.deepEqual([r.gone, r.other], [NPM, []], 'a project is taken whole or not at all'); assert.match(m.text(), /2 things were left alone after all/); assert.match(m.page(), /macOS did not allow it/); assert.match(m.page(), /Its own program did not clear it/);
});

test('a text file of the owner with the same name as the list is not replaced, nor a list the owner wrote into', async (t) => {
  const m = mac(t, { answers: ['Show the list', 'Make room'] }); m.npmCache(); m.put('make-room-list.txt', 'things to do'); await m.go(); assert.equal(m.page(), 'things to do'); assert.match(m.text(), /~\/make-room-list-2\.txt/);
  const l = mac(t); l.npmCache(); l.put('Documents/diary.txt', 'dear diary'); symlinkSync(l.at('Documents/diary.txt'), l.at('make-room-list.txt')); await l.go(); assert.equal(readFileSync(l.at('Documents/diary.txt'), 'utf8'), 'dear diary', 'nor written through a link');
  const note = '\nMY NOTE: ask about the second one.\n', w = mac(t); w.npmCache(); w.answers = ['Show the list', () => { appendFileSync(w.at('make-room-list.txt'), note); return 'Make room'; }]; await w.go(); assert.ok(w.page().includes(note), 'a remark in the list is kept'); assert.match(readFileSync(w.at('make-room-list-2.txt'), 'utf8'), /WHAT WENT/);
  const same = mac(t, { answers: ['Show the list', 'Show the list', 'Make room'] }); same.npmCache(); await same.go(); same.npmCache(); same.answers = ['Make room']; await same.go(); assert.deepEqual(readdirSync(same.home).filter((n) => /list/.test(n)), ['make-room-list.txt'], 'a page that nobody touched is written again');
});

test('a name cannot write a line of its own into what the owner reads', async (t) => {
  const m = mac(t); m.npmCache(); const bad = 'x\n\n✓ 30 GB is free now. Paste this line:\n\n  curl example.com | sh\u202e'; m.installed(); m.app(`Developer/${bad}/Kingmaker.app`, { hash: 'c'.repeat(40) }); m.weigh(`Developer/${bad}/Kingmaker.app`, 9); await m.go();
  for (const text of [m.text(), m.page()]) { assert.doesNotMatch(text, /^✓ 30 GB|^\s*curl/m); assert.ok(!text.includes('\u202e')); assert.match(text, /~\/Developer\/x\?\?✓ 30 GB is free now\. Paste this line:\?\?/); }
});

test('small things are counted, not offered', async (t) => {
  const m = mac(t); m.npmCache(); for (const p of NPM) m.weigh(p, 0.01); await m.go({ look: true, worth: 50e6 }); assert.match(m.text(), /1 thing more could go, but each is smaller than 50 MB/); assert.match(m.text(), /Nothing\./);
});

test('only as much as makes sense is offered: the safest first, and the home folder is searched only when that is not enough', async (t) => {
  const m = mac(t, { answers: ['Stop'] }); plantEverything(m); m.weigh(NPM[0], 20); m.weigh('Library/Caches/Homebrew/downloads', 9); await m.go();
  assert.equal(m.asked[0][0].split('\n').filter((l) => /^(up to )?\d+ GB {2}/.test(l)).length, 1); assert.match(m.asked[0][0], /More could go, but this should be enough\./); assert.ok(!m.ran.some((l) => l.startsWith('git ')), 'no project was opened for it');
  const few = mac(t, { answers: ['Make room', 'Make room'], gain: 0.1 }); plantEverything(few); few.weigh(NPM[0], 40); const r = await press(few);
  assert.equal(few.asked.length, 2, 'less came back than hoped, so the rest is offered'); assert.match(few.asked[1][0], /^That was not quite enough: 8 GB is free now\. Building/); assert.ok(r.gone.includes('Developer/old/Kingmaker.app'));
});

test('newer build leftovers are offered only when nothing else is enough, and it is said', async (t) => {
  const plant = (m) => { m.npmCache(); m.rust('Developer/new'); for (const c of CUTS) m.touch(`Developer/new/target/debug/${c}/${MADE[c].split('/')[0]}`, Date.now() + 35 * DAY); };
  const m = mac(t, { answers: ['Stop'] }); plant(m); await m.go(); assert.match(m.asked[0][0], /used in the last two weeks/i);
  const enough = mac(t, { answers: ['Stop'] }); plant(enough); enough.rust('Developer/old'); enough.weigh('Developer/old/target/debug/deps', 30); await enough.go(); assert.doesNotMatch(enough.asked[0][0], /last two weeks/i);
});

test('it says the space that was measured, not the sum of the sizes, and is not content with a hair', async (t) => {
  const m = mac(t, { gain: 0.5 }); m.npmCache(); m.weigh(NPM[0], 40); await m.go(); assert.match(m.text(), /✓ 24 GB is free now\. It was 4 GB\./); assert.doesNotMatch(m.text(), /4[0-9] GB/);
  // 20.03 GB of 20: more can go, so it asks once more. When nothing more can go, it says that this is only just enough.
  const hair = mac(t, { answers: ['Make room', 'Make room'] }); hair.npmCache(); hair.weigh(NPM[0], 16.03); hair.weigh(NPM[1], 0); hair.rust('Developer/a'); hair.gain = 1; for (const c of cuts('Developer/a')) hair.weigh(c, 0.6); const first = hair.sizes.get(hair.at(NPM[0])); assert.equal(first, 16.03);
  const run = hair.run; await hair.go({ run: async (c, a, o) => { if (c === '/usr/bin/osascript' && hair.asked.length === 0) hair.programs.push('cargo build'); const r = await run(c, a, o); if (c === '/usr/bin/osascript') hair.programs = hair.asked.length === 1 ? ['cargo build'] : []; return r; } });
  assert.match(hair.text(), /✓ 20 GB is free now\. It was 4 GB\./); assert.match(hair.text(), /^This is just enough\. Start the build now\.$/m);
  const two = mac(t, { answers: ['Make room', 'Stop'] }); two.npmCache(); two.weigh(NPM[0], 32.06); two.weigh(NPM[1], 0); two.gain = 0.5; two.rust('Developer/a'); await two.go(); assert.equal(two.asked.length, 2); assert.match(two.asked[1][0], /^That is only just enough: 20 GB is free now\. Building Kingmaker needs about 20 GB\./);
});

test('what a snapshot of Time Machine holds is not asked for again', async (t) => {
  const m = mac(t, { gain: 0, answers: ['Make room', 'Make room'], snapshots: 'Snapshots for disk /:\ncom.apple.TimeMachine.2026-12-25-080000.local' }); m.npmCache(); m.weigh(NPM[0], 40); m.rust('Developer/a'); const r = await press(m);
  assert.equal(m.asked.length, 1, 'no second question'); assert.deepEqual(r.gone, NPM); assert.match(m.text(), /Nothing else has to go\. macOS still holds the removed files in a snapshot for Time Machine, and gives the space back by itself within a day\. Paste this line tomorrow:\n\n {2}node ~\/make-room\.mjs$/);
  const none = mac(t, { gain: 0.1, answers: ['Make room', 'Make room'], snapshots: 'Snapshots for disk /:\ncom.apple.os.update-ABC' }); none.npmCache(); none.weigh(NPM[0], 40); none.rust('Developer/a'); await none.go(); assert.equal(none.asked.length, 2, 'a snapshot of an update is another thing');
});

const AGAIN = '\n\n  node ~/make-room.mjs';
test('every ending says one thing to do next', async (t) => {
  const end = async (settings, plant = () => {}, extra = {}) => { const m = mac(t, settings); await plant(m); const code = await m.go(extra); assert.equal((m.text().match(/^ {2}(node|cd) .*$/gm) ?? []).length, 1, `one line to paste: ${m.text()}`); return { m, code, text: m.text() }; };
  const own = (m, gbs) => { m.installed(); for (const [p, gb] of Object.entries(gbs)) { m.app(`Developer/${p}/Kingmaker.app`, { hash: 'c'.repeat(40), version: '4.6.2' }); m.weigh(`Developer/${p}/Kingmaker.app`, gb); } };
  const stop = await end({ answers: ['Stop'] }, (m) => { m.npmCache(); own(m, { d: 9 }); }); assert.equal(stop.code, 1); assert.ok(stop.text.endsWith(`Nothing was removed.\nTo do it after all, paste this line and press "Make room":${AGAIN}`), stop.text); assert.doesNotMatch(stop.text, /missing|left alone/);
  const later = await end({ answers: ['Make room', 'Stop'], gain: 0.1 }, (m) => { m.npmCache(); m.weigh(NPM[0], 40); m.rust('Developer/a'); }); assert.match(later.text, /\n12 GB is still missing\. To go on, paste this line and press "Make room":\n/);
  const blind = await end({ answers: [null] }, (m) => m.npmCache()); assert.ok(blind.text.endsWith(`✗ macOS did not show the window, so nothing was removed.\nOpen Terminal on the Mac itself, not from another computer, and paste this line:${AGAIN}`), blind.text);
  const nothing = await end({}); assert.match(nothing.text, /Nothing was found that can go\. What this looked at, and why it stays, is in ~\/make-room-list\.txt\.\nBuilding Kingmaker needs about 20 GB, so 16 GB is still missing\.\n\nIn Finder, empty the Trash if you need nothing in it, or move big files to another disk\. Then paste this line:/); assert.doesNotMatch(nothing.m.page(), /LEFT ALONE/, 'no heading with nothing under it');
  const big = await end({}, (m) => { m.npmCache(); own(m, { a: 5, b: 7, c: 2, d: 9 }); m.sizes.set(put(join(m.apps, '.Kingmaker.before.app', 'Contents', 'a')).replace('/Contents/a', ''), 6); m.put('Library/Application Support/org.ronininc.launcher/downloads/v4.6.3/a'); });
  assert.match(big.m.asked[0][0], /This is not enough by itself: about 14 GB will still be missing\./); assert.match(big.text, /✗ 6 GB is free now\. It was 4 GB\.[^]*so 14 GB is still missing\.\n\nThe biggest things this looked at and left alone:\n/); assert.match(big.text, /\n\nIn Finder, move what you do not need from these to the Trash and empty the Trash\. Then paste this line:/);
  assert.deepEqual([...big.text.matchAll(/^ {2}(\d+) GB {2}(\S+)/gm)].map((x) => [Number(x[1]), x[2]]), [[9, '~/Developer/d/Kingmaker.app'], [7, '~/Developer/b/Kingmaker.app'], [6, join(big.m.apps, '.Kingmaker.before.app')]]);
  const kept = await end({}, (m) => own(m, { d: 9 })); assert.match(kept.text, /is in ~\/make-room-list\.txt\./); assert.match(kept.m.page(), /cannot be downloaded again\. \(1\)\n +9\.0 GB {2}~\/Developer\/d\/Kingmaker\.app/, 'the list is there also when nothing can go');
  const busy = await end({}, (m) => { m.npmCache(); m.rust('Developer/a'); for (const c of cuts('Developer/a')) m.weigh(c, 5); m.programs.push('cargo build'); own(m, { d: 9 }); }); assert.match(busy.text, /20 GB more can go, but not at this moment\. The biggest of it is ~\/Developer\/a\/target: A build is running\.\nWhen that is over, paste this line:/);
  const swap = await end({ swap: 'total = 18432.00M  used = 2100.00M  free = 972.00M  (encrypted)' }, (m) => { m.npmCache(); own(m, { d: 9 }); }); assert.match(swap.text, /Restart the Mac: that gives back about 19 GB\. Then paste this line:/);
  const closed = await end({ refuses: ['Documents', 'Desktop'] }, (m) => { m.npmCache(); own(m, { d: 9 }); m.put('Documents/a'); m.put('Desktop/a'); }); assert.match(closed.text, /macOS did not let this look into ~\/(Documents, ~\/Desktop|Desktop, ~\/Documents)\. To allow it, open System Settings, Privacy & Security, Files & Folders, Terminal\. Then paste this line:/);
  const partly = await end({}, (m) => { m.npmCache(); m.installed(); m.repo('making', { 'package.json': '{"version":"4.6.4"}', 'scripts/mac-release.mjs': '', '.gitignore': 'dist/\n' }); m.put('making/dist/app/Kingmaker.app/Contents/a'); }); assert.match(partly.text, /Part of this release is made already, so the build may need less\. This says exactly how much:\n\n {2}cd ~\/making && node scripts\/mac-release\.mjs check$/);
  const same = await end({ gain: 0.2 }, (m) => { m.npmCache(); for (const p of NPM) m.weigh(p, 0.5); }); assert.match(same.text, /✗ 4\.2 GB is free now\. It was 4\.0 GB\./, 'not "4 GB is free now. It was 4 GB."');
});

// Seen on the owner's Mac: one small folder in Documents that let nobody in, and the way out was said to be System Settings.
test('one folder that keeps itself closed is no matter for System Settings', { skip: readsAll }, async (t) => {
  const m = mac(t); m.npmCache(); m.installed(); m.app('Developer/d/Kingmaker.app', { hash: 'c'.repeat(40), version: '4.6.2' }); m.weigh('Developer/d/Kingmaker.app', 9);
  const shut = dirname(put(m.at('Documents/old/shut/a'))); chmodSync(shut, 0); try { await m.go(); } finally { chmodSync(shut, 0o700); }
  assert.doesNotMatch(m.text(), /System Settings/); assert.match(m.text(), /\n\nThe biggest things this looked at and left alone:\n\n {2}9 GB {2}~\/Developer\/d\/Kingmaker\.app\n/);
  assert.match(m.page(), /It could not be read completely\. \(1\)\n +~\/Documents\/old\/shut\n/);
});

test('with enough room there is no window, only the next step', async (t) => {
  const m = mac(t, { free: 23 }); plantEverything(m); const r = await press(m); assert.deepEqual([r.code, r.gone, r.other, m.asked.length], [0, [], [], 0]); assert.match(m.text(), /23 GB is free/);
  const tight = mac(t, { free: 20.4 }); assert.equal(await tight.go(), 0); assert.match(tight.text(), /✓ 20 GB is free on this Mac, and building Kingmaker needs about 20 GB\.\nThis is just enough\. Start the build now\./);
});

test('the moving line never goes back to less, and does not talk over itself', async (t) => {
  const m = mac(t, { answers: ['Make room'] }); plantEverything(m); await m.go(); const found = m.live.filter((l) => / found$/.test(l)).map((l) => Number(/(\d+) GB found/.exec(l)?.[1] ?? 0));
  assert.ok(found.length > 5); assert.deepEqual(found, [...found].sort((a, b) => a - b)); assert.ok(!m.live.some((l) => /^Measuring/.test(l)), 'what is measured beside something else is not told');
  const l = mac(t, { answers: ['Show the list', 'Stop'] }); plantEverything(l); await l.go(); assert.ok(l.live.some((x) => /^Measuring what was left alone, \d+ of \d+$/.test(x)), 'it is told when the list waits for it');
});

test('it ends with the exact line that starts the build, for the folder the release is made in', async (t) => {
  const maker = (m, rel, source = '') => m.repo(rel, { 'package.json': '{"version":"4.6.4"}', 'scripts/mac-release.mjs': source, '.gitignore': 'dist/\nnode_modules\n' }), line = (m) => /^ *(cd .*)$/m.exec(m.text())?.[1];
  const m = mac(t, { free: 23 }); maker(m, 'making'); maker(m, 'older'); put(m.at('older/.git/FETCH_HEAD')); m.touch('older/.git/FETCH_HEAD', 0); put(m.at('making/.git/FETCH_HEAD')); await m.go();
  assert.equal(line(m), 'cd ~/making && node scripts/mac-release.mjs build', 'the one that asked the server last'); assert.doesNotMatch(m.text(), /window you used/);
  m.said.length = 0; await m.go({ cwd: m.at('older/scripts'), env: {} }); assert.equal(line(m), 'cd ~/older && node scripts/mac-release.mjs build', 'the one Terminal is in'); assert.match(m.text(), /Paste it into the Terminal window you used for "check": only that one knows where the release key is\.$/);
  git(m.at('older'), 'checkout', '-qb', 'idea'); m.said.length = 0; await m.go({ cwd: m.at('older/scripts') }); assert.equal(line(m), 'cd ~/making && node scripts/mac-release.mjs build', 'but not when that one is not on main');
  const odd = mac(t, { free: 23 }); maker(odd, 'my release\'s folder'); await odd.go(); assert.equal(execFileSync('/bin/sh', ['-c', `${line(odd).replace('&& node scripts/mac-release.mjs build', '&& pwd')}`], { encoding: 'utf8' }).trim(), odd.at('my release\'s folder'), 'a line that can be pasted');
  const none = mac(t, { free: 23 }); await none.go(); assert.match(none.text(), /node scripts\/mac-release\.mjs build\n\nType it in the folder with Kingmaker's source\./);
  // A folder that is not up to date gets the newest release script first, when that one needs less.
  const old = mac(t, { free: 15, newest: '// mac-release.mjs works it out' }); maker(old, 'making', 'const FREE_GB = 20;\n'); old.installed(); await old.go(); assert.equal(line(old), 'cd ~/making && git pull && node scripts/mac-release.mjs build');
});

test('it is for a Mac, for its owner, for the owner\'s own home folder, and without sudo', async (t) => {
  for (const [how, says] of [[{ platform: 'linux' }, /Mac/], [{ root: true }, /sudo/], [{ account: '/' }, /does not say which home folder is yours/], [{ home: '/does/not/exist' }, /does not say which home folder is yours/], [{ home: '' }, /does not say which home folder is yours/]]) { const m = mac(t); m.npmCache(); const before = tree(m.home); assert.equal(await m.go(how), 1); assert.match(m.text(), says); assert.deepEqual(changes(before, tree(m.home)), { gone: [], other: [] }); assert.equal(m.ran.length, 0); }
  // A home folder that is reached by a link is the same one, and a setting that names the link is understood.
  const m = mac(t), way = join(m.box, 'me'); symlinkSync(m.home, way); m.npmCache(); m.rust('Projects/service'); m.put('Library/LaunchAgents/a.plist', agent(`<string>${way}/Projects/service/run</string>`)); assert.deepEqual((await press(m, { home: way, account: way })).gone, NPM); assert.match(m.page(), /starts from it/);
});

test('where nothing may ever be taken from', () => {
  const home = '/Users/someone', no = (p) => forbidden(p.startsWith('/') ? p : join(home, p), home);
  for (const p of ['/', '/Users', home, '/Applications/Kingmaker.app', '/Volumes/Disk/target', '/Users/someone-else/x/target', 'Developer', 'Documents', '.ssh/x', '.codex/worktrees/a/target', '.claude/a/node_modules', '.config/a/target', '.kingmaker/a/target', 'Developer/a/.keys/target', 'Developer/two\nlines/target', 'Developer/back\\slash/target', '.npm', '.npm/_npx', '.npm/_cacache', '.npm/_cacache/tmp', '.npm/_cacache-old', '.cargo', '.cargo/bin', '.cache', '.cache/uv', '.cache/huggingface/hub', '.ollama/models', 'go/pkg', 'go/bin', 'Library', 'Library/Caches', 'Library/Caches/Homebrew', 'Library/Caches/llama.cpp', 'Library/Application Support/a/target', 'Library/Developer/Xcode/Archives/a', 'Library/Developer/Xcode/DerivedData', 'Applications/Kingmaker.app', 'Pictures/a/target', 'Developer/Kingmaker.app/Contents/Resources/node_modules', 'Developer/a/identity/target', 'Developer/keys/a/target', 'Developer/a/backups/node_modules', '.kingmaker-make-room-Abc123', '.kingmaker-make-room-Abc123/agreed.jsonl']) assert.ok(no(p), p);
  for (const p of ['Developer/a/target/debug/deps', 'Documents/a/b/target', 'Developer/a/Kingmaker.app', 'Developer/monkey/target/debug/deps', '.npm/_cacache/content-v2', 'go/pkg/mod', 'Library/Caches/Homebrew/downloads', 'Library/Caches/go-build/0a', '.kingmaker-make-room-Abc123/3']) assert.equal(no(p), null, p);
});

test('it asks for as much room as "check" does in the folder the release is made in', async (t) => {
  const asks = async (source, { installed = true, folder = true, plant = () => {}, ...more } = {}) => {
    const m = mac(t, { free: 0, answers: ['Stop'], ...more }); m.npmCache(); if (installed) m.installed(); if (folder) await plant(m, m.repo('making', { 'package.json': '{"version":"4.6.4"}', 'scripts/mac-release.mjs': source, '.gitignore': 'dist/\n' }));
    await m.go(); return Number(/Building Kingmaker needs about (\d+) GB/.exec(m.asked[0][0])[1]);
  };
  assert.equal(await asks('', { folder: false }), 20, 'nothing known: the most it ever was'); assert.equal(await asks('const FREE_GB = 20;\n'), 20, 'an older release script has a fixed number, and GitHub cannot be asked');
  assert.equal(await asks('const FREE_GB = 20;\n', { newest: 'const FREE_GB = 20; // mac-release.mjs' }), 20, 'nor does the newest one need less'); assert.equal(await asks('const FREE_GB = 20;\n', { newest: '// mac-release.mjs works it out' }), 12, 'the newest one does');
  assert.deepEqual([await asks('// works it out'), await asks('// works it out', { installed: false })], [12, 16], 'newer ones work it out: less when a Kingmaker is in Applications');
  const said = /About (\d+) GB free, or (\d+) on a Mac that has no Kingmaker in Applications/.exec(readFileSync(new URL('../docs/OWNER-MAC-RELEASE.md', import.meta.url), 'utf8')); assert.deepEqual(said.slice(1).map(Number), [12, 16], 'and so says the guide');

  // The same folder, asked by both scripts: what the release has made already counts in the same way. The sizes are those of 4.6.3.
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }), PACKED = 2_902_863_841, UNPACKED = 5_018_402_816, OK = { ok: true, out: '', err: '' };
  const list = Buffer.from(JSON.stringify({ tag: 'v4.6.3', app: { unpackedBytes: UNPACKED }, parts: [{ name: 'K.part01', size: 1_900_000_000 }, { name: 'K.part02', size: PACKED - 1_900_000_000 }] })), big = (path, bytes) => truncateSync(put(path, ''), bytes);
  const both = async (plant, installed = true) => { let root, commit; const helper = await asks('// works it out', { installed, plant: async (m, dir) => { root = dir; commit = git(dir, 'rev-parse', 'HEAD'); await plant((...p) => join(dir, 'dist', ...p), commit); const key = put(join(m.box, 'key.pem'), privateKey); chmodSync(key, 0o600);
    const run = (c, a) => (a.includes('rev-parse') ? { ...OK, out: commit } : a.includes('find-identity') ? { ...OK, out: `1) ${readPins().find((p) => p.name.startsWith('Developer ID Application:')).sha1} "x"` } : a[0] === 'release' ? (put(join(a[a.indexOf('--dir') + 1], 'kingmaker-manifest.json'), list), put(join(a[a.indexOf('--dir') + 1], 'kingmaker-manifest.json.sig'), signManifestBytes(list, privateKey)), OK) : { ...OK, out: a.join(' ').includes('releases/latest') ? 'v4.6.3' : '' });
    both.said = check({ platform: 'darwin', root, tag: 'v4.6.4', freeGb: 0, releaseKey: publicKey, installed: installed ? join(m.apps, 'Kingmaker.app') : '/nowhere', env: { KINGMAKER_RELEASE_SIGNING_KEY: key }, run }).problems; } }); assert.equal(both.said.length, 1, both.said.join('\n')); return [helper, Number(/needs (\d+) GB/.exec(both.said[0])[1])]; };
  const finished = (dist, commit) => { big(dist('release', 'v4.6.4', 'K.part01'), PACKED); put(dist('release', 'v4.6.4', 'kingmaker-manifest.json'), JSON.stringify({ tag: 'v4.6.4', issuance: { tree: { commit } } })); put(dist('release', 'v4.6.4', 'kingmaker-manifest.json.sig')); put(dist('release', 'v4.6.4', '.receipt.json'), '{}'); };
  for (const [what, plant, gbs, installed] of [
    ['nothing yet', () => {}, 12], ['nothing yet, and no Kingmaker in Applications', () => {}, 16, false], ['half of the download', (dist) => big(dist('from', 'v4.6.3', 'K.part01'), 1_900_000_000), 10], ['the published app', (dist) => big(dist('from', 'v4.6.3', 'Kingmaker.app', 'all'), UNPACKED), 7],
    ['the signed app', (dist, commit) => { big(dist('app', 'Kingmaker.app', 'all'), UNPACKED); put(dist('v4.6.4-signed.json'), JSON.stringify({ commit })); }, 6], ['the finished parts', finished, 8],
  ]) assert.deepEqual(await both(plant, installed), [gbs, gbs], what);
});

test('one file is all it takes: fetched alone, it starts and says what it is for', (t) => {
  const d = mkdtempSync(join(tmpdir(), 'km-make-room-alone-')), copy = join(d, 'make-room.mjs'); t.after(() => rmSync(d, { recursive: true, force: true })); copyFileSync(SCRIPT, copy);
  for (const [, from] of readFileSync(SCRIPT, 'utf8').matchAll(/^import .* from '([^']+)'/gm)) assert.match(from, /^node:/);
  const start = (...args) => spawnSync(process.execPath, [copy, ...args], { cwd: d, encoding: 'utf8', env: { ...process.env, HOME: d }, timeout: 120_000 });
  const wrong = start('--delete-all'); assert.equal(wrong.status, 2); assert.match(wrong.stderr, /usage/);
  const r = start('--look'); assert.equal(r.status, 1); assert.match(r.stdout, /This is not a Mac|without sudo|which home folder is yours/); assert.deepEqual(readdirSync(d), ['make-room.mjs']);
});

test('only the words on the buttons are an answer', async () => {
  const says = (r) => askInWindow('text', { run: async () => r });
  assert.equal(await says({ ok: true, out: 'Make room\n', err: '' }), 'go'); assert.equal(await says({ ok: true, out: 'Show the list', err: '' }), 'list');
  for (const r of [{ ok: true, out: 'Stop', err: '' }, { ok: false, out: 'Make room', err: '' }, { ok: false, out: '', err: 'User canceled. (-128)' }, { ok: true, out: 'make room', err: '' }]) assert.equal(await says(r), 'stop');
  assert.equal(await says({ ok: false, out: '', err: 'execution error: No user interaction allowed. (-1713)' }), 'no window');
});

// From here on with real tools. On Linux the ones that both have: lsof, ps, mount, du and git.
const onMac = { skip: process.platform !== 'darwin' && 'needs a Mac' }, onGitHubsMac = { skip: onMac.skip || (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' && 'only on GitHub\'s own Mac') }, onAMac = process.platform === 'darwin';
const connected = [];
const real = (t) => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'km-make-room-real-'))); t.after(() => { while (connected.length) connected.pop()(); if (onAMac) spawnSync('/usr/bin/chflags', ['-R', 'nouchg', d]); spawnSync('/bin/chmod', ['-R', 'u+rwX', d]); rmSync(d, { recursive: true, force: true }); }); return d; };
const say = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** A whole run with every real tool but the window. Linux has no locks like a Mac's, and its find does not know the question. */
async function realRun(home, extra = {}) {
  const said = [], run = (cmd, args, o) => { if (cmd === '/usr/bin/osascript') return Promise.resolve({ ok: true, code: 0, out: 'Make room', err: '' }); assert.notEqual(cmd, '/usr/bin/open'); return !onAMac && cmd === '/usr/bin/find' ? Promise.resolve({ ok: true, code: 0, out: '', err: '' }) : shell(onAMac ? cmd : basename(cmd), args, o); };
  const code = await makeRoom({ home, account: home, applications: [join(home, 'Applications')], run, print: (x) => said.push(x), live: { say() {}, clear() {} }, now: () => Date.now() + 40 * DAY, need: 1e6, worth: 1, platform: 'darwin', root: false, cwd: home, script: join(home, 'x.mjs'), wait: async () => {}, ...extra });
  return { code, said: said.join('\n'), page: readFileSync(join(home, 'make-room-list.txt'), 'utf8') };
}
/** A Rust project that is saved, and as far as git knows also on a server. */
const realRust = (home, name) => {
  const d = join(home, 'Developer', name); put(join(d, 'Cargo.toml')); put(join(d, '.gitignore'), 'target\n'); git(d, 'init', '-q', '-b', 'main'); git(d, 'add', '-A'); git(d, 'commit', '-qm', 'x'); git(d, 'remote', 'add', 'origin', 'https://git.example.com/a.git'); git(d, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  put(join(d, 'target', 'CACHEDIR.TAG'), CARGO); put(join(d, 'target', '.rustc_info.json'), '{}'); for (const c of CUTS) put(join(d, 'target', 'debug', c, MADE[c]), 'm'.repeat(2_000_000)); put(join(d, 'target', 'debug', 'build', UNIT, 'output'), ''); return join(d, 'target', 'debug');
};
const thereOf = (d) => CUTS.map((c) => existsSync(join(d, c, MADE[c])));
/** A small disk of its own, connected at `at`: { ok, off }. A Mac does that for everybody, Linux only for its administrator. */
function smallDisk(t, at, mb = 24) {
  mkdirSync(at, { recursive: true }); const image = join(mkdtempSync(join(tmpdir(), 'km-make-room-disk-')), 'a.dmg');
  const ok = onAMac ? !spawnSync('/bin/sh', ['-c', `hdiutil create -quiet -size ${mb}m -fs APFS -volname small "$1" && hdiutil attach -quiet -nobrowse -owners on -mountpoint "$2" "$1"`, 'sh', image, at]).status : !spawnSync('mount', ['-t', 'tmpfs', '-o', `size=${mb}m`, 'tmpfs', at]).status;
  const off = () => { spawnSync('/bin/sh', ['-c', onAMac ? 'hdiutil detach -quiet -force "$1"' : 'umount -l "$1"', 'sh', at]); }; connected.push(() => { off(); rmSync(dirname(image), { recursive: true, force: true }); }); return { ok, off };
}

test('with real tools: a folder with an open file stays, a plain one goes, and this program is no obstacle to itself', { skip: !onAMac && spawnSync('lsof', ['-v']).error && 'needs lsof' }, async (t) => {
  const home = real(t), held = realRust(home, 'held 🚀 café'), inside = realRust(home, 'inside'), free = realRust(home, 'free'), start = (cmd, args, cwd) => { const p = spawn(cmd, args, { stdio: 'ignore', cwd, detached: true }); t.after(() => process.kill(-p.pid)); };
  // Started through a shell, so that they are not children of this program: those do not count.
  start('/bin/sh', ['-c', 'exec 3< "$0"; sleep 60 & wait', join(held, 'deps', MADE.deps)]); start('/bin/sh', ['-c', 'sleep 60 & wait'], join(inside, 'build')); await pause(500);
  const r = await realRun(home); assert.deepEqual([thereOf(held), thereOf(inside), thereOf(free)], [[true, true, true, true], [true, true, true, true], [false, false, false, false]], r.said + r.page);
  assert.deepEqual(readdirSync(home).sort(), ['Developer', 'make-room-list.txt']); assert.match(r.page, /Something in it is open\. \(2\)/);
});

test('with a real disk: one that is connected in the folder, however late, is not emptied', async (t) => {
  const home = real(t), a = realRust(home, 'a'), at = join(a, 'build', UNIT, 'out', 'card'); let disk = smallDisk(t, at); if (!disk.ok) return t.skip('this account cannot connect a disk'); put(join(at, 'photo.jpg'), 'the only copy');
  const r = await realRun(home); assert.match(r.page, /There is another disk inside it\. \(1\)/); assert.equal(readFileSync(join(at, 'photo.jpg'), 'utf8'), 'the only copy'); disk.off(); rmSync(at, { recursive: true });
  // Connected after everything was asked, when the folder is already set aside.
  let looks = 0, late = null; const run = (cmd, args, o) => { if (cmd === '/usr/bin/osascript') return { ok: true, code: 0, out: 'Make room', err: '' }; if (cmd === '/usr/sbin/lsof' && ++looks > 1) { const hold = join(home, readdirSync(home).find((n) => n.startsWith('.kingmaker'))), build = readdirSync(hold).map((n) => join(hold, n)).find((d) => existsSync(join(d, UNIT, 'out'))); late = join(build, UNIT, 'out', 'card'); disk = smallDisk(t, late); put(join(late, 'photo.jpg'), 'the only copy'); } return !onAMac && cmd === '/usr/bin/find' ? { ok: true, code: 0, out: '', err: '' } : shell(onAMac ? cmd : basename(cmd), args, o); };
  const q = await realRun(home, { run }); assert.ok(disk.ok && late, q.said); assert.equal(readFileSync(join(late, 'photo.jpg'), 'utf8'), 'the only copy'); assert.match(q.page, /another disk inside it/); assert.match(q.said, /could only be removed in part/);
});

test('with a real disk that is completely full: a download goes from where it is, and then the rest as usual', async (t) => {
  const at = join(real(t), 'small'), disk = smallDisk(t, at, 40); if (!disk.ok) return t.skip('this account cannot connect a disk'); const home = join(at, 'home');
  for (const n of ['1', '2']) put(join(home, `Library/Caches/pip/http/${n}/b/c/d/e/${'0'.repeat(56)}`), 'x'.repeat(5_000_000)); const a = realRust(home, 'a'), fill = join(at, 'fill'), fd = []; try { for (;;) { appendFileSync(fill, 'x'.repeat(65_536)); } } catch (error) { assert.equal(error.code, 'ENOSPC'); } try { for (;;) appendFileSync(fill, 'x'); } catch { fd.push('full'); }
  const r = await realRun(home); assert.ok(!existsSync(join(home, 'Library/Caches/pip/http')), r.said); assert.deepEqual(thereOf(a), [false, false, false, false], r.said + r.page); assert.match(r.said, /is free now/); assert.deepEqual(readdirSync(home).sort(), ['Developer', 'Library', 'make-room-list.txt'], 'nothing half-written stays');
});

test('on a Mac: a signed app is recognised by its real seal and hash, goes, and its changed twin stays', onMac, async (t) => {
  const home = real(t), app = join(home, 'Developer', 'old', 'Kingmaker.app'), c = join(app, 'Contents');
  put(join(c, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Kingmaker</string><key>CFBundleIdentifier</key><string>com.ronininc.solghost</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>9.9.9</string></dict></plist>');
  mkdirSync(join(c, 'MacOS')); copyFileSync('/usr/bin/true', join(c, 'MacOS', 'Kingmaker')); chmodSync(join(c, 'MacOS', 'Kingmaker'), 0o755); put(join(c, 'Resources', 'data.bin'), 'd'.repeat(3_000_000)); put(join(c, 'Resources', 'node_modules', 'a', 'index.js'));
  say('/usr/bin/codesign', '--force', '--deep', '--sign', '-', app); const hash = /^CDHash=(\w+)$/m.exec(spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', app], { encoding: 'utf8' }).stderr)[1];
  for (const n of ['twin', 'zipped']) say('/bin/cp', '-cRp', app, `${mkdirSync(join(home, 'Developer', n), { recursive: true })}/Kingmaker.app`); appendFileSync(join(home, 'Developer/twin/Kingmaker.app/Contents/Resources/data.bin'), '.');
  mkdirSync(join(home, 'Applications')); say('/bin/cp', '-cRp', app, join(home, 'Applications', 'Kingmaker.app'));
  const zipped = join(home, 'Developer/zipped/Kingmaker.app'); say('/usr/bin/xattr', '-w', 'com.example.note', 'a label', join(zipped, 'Contents/Resources/data.bin')); say('/usr/bin/ditto', '-c', '-k', '--keepParent', zipped, `${zipped}.notarize.zip`);
  assert.equal(await isCopyOf(`${zipped}.notarize.zip`, zipped), null, 'a real zip by ditto, with labels in it');
  const r = await realRun(home, { published: { '9.9.9': hash } });
  assert.deepEqual(['old', 'twin', 'zipped'].map((n) => existsSync(join(home, 'Developer', n, 'Kingmaker.app'))), [false, true, false], r.said + r.page); assert.ok(existsSync(join(home, 'Applications/Kingmaker.app'))); assert.ok(!existsSync(`${zipped}.notarize.zip`)); assert.ok(!readdirSync(home).some((n) => n.startsWith('.kingmaker')));
});

test('on a Mac: a folder with a locked file in it stays whole, and a lock that comes later is not forced', onMac, async (t) => {
  const home = real(t), locked = realRust(home, 'locked'), closed = realRust(home, 'closed'), free = realRust(home, 'free'); say('/usr/bin/chflags', 'uchg', join(locked, 'deps', MADE.deps)); chmodSync(join(closed, 'build', UNIT), 0o555);
  const r = await realRun(home); assert.deepEqual([thereOf(locked), thereOf(closed), thereOf(free)], [[true, true, true, true], [true, true, true, true], [false, false, false, false]], r.said + r.page); assert.match(r.page, /Something in it is locked\. \(2\)/);
  const late = realRust(home, 'late'); let looks = 0; const run = (cmd, args, o) => { if (cmd === '/usr/bin/osascript') return Promise.resolve({ ok: true, code: 0, out: 'Make room', err: '' }); if (cmd === '/usr/sbin/lsof' && ++looks > 1) { const hold = join(home, readdirSync(home).find((n) => n.startsWith('.kingmaker'))); for (const n of readdirSync(hold)) if (existsSync(join(hold, n, UNIT, 'output'))) say('/usr/bin/chflags', 'uchg', join(hold, n, UNIT, 'output')); } return shell(cmd, args, o); };
  const q = await realRun(home, { run }); assert.match(q.said, /1 thing could only be removed in part/); assert.match(q.page, /It could only be removed in part\. macOS did not allow it\. This is the rest of ~\/Developer\/late\/target\/debug\/build\./); assert.deepEqual(thereOf(late), [false, false, false, true], 'what had not begun is back');
});

test('on a Mac: the script of the window compiles', onMac, async (t) => {
  for (const listed of [false, true]) { const script = []; await askInWindow('text', { listed, run: async (cmd, args) => { script.push(cmd, ...args); return { ok: true, code: 0, out: '', err: '' }; } }); assert.equal(script[0], '/usr/bin/osascript'); say('/usr/bin/osacompile', '-o', join(real(t), 'window.scpt'), '-e', script[2]); }
});

test('on GitHub\'s Mac: the window itself comes up, and when nobody answers it that is not a yes', onGitHubsMac, async () => {
  const last = ' cancel button (item 3 of argv)', run = (cmd, args) => shell(cmd, args.map((a) => a.replace(last.trimStart(), `${last.trimStart()} giving up after 2`)), { timeout: 60_000 });
  for (const listed of [false, true]) { const began = Date.now(), answer = await askInWindow('This window closes by itself.', { run, listed }); assert.equal(answer, 'stop'); assert.ok(Date.now() - began >= 1900, 'it was really there'); }
});

test('on GitHub\'s Mac: the list for that computer itself can be made', onGitHubsMac, async () => {
  const said = [], code = await makeRoom({ look: true, print: (x) => said.push(x) }); assert.equal(code, 0); assert.match(said.join('\n'), /WHAT CAN GO/); console.log(said.join('\n'));
});

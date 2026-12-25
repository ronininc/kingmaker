// Making room on a Mac, with a planted home folder. What a program can make or fetch again goes; everything else is still
// there afterwards, byte for byte. git is real. The Mac's own tools are stood in for, and used for real when this runs on a Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { crc32 } from 'node:zlib';
import { PUBLISHED, askInWindow, forbidden, isCopyOf, makeRoom, shell } from '../scripts/make-room.mjs';

const DAY = 86_400_000, SCRIPT = new URL('../scripts/make-room.mjs', import.meta.url).pathname;
const CARGO = 'Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by cargo.\n# For information about cache directory tags see https://bford.info/cachedir/\n';
const CUTS = ['.fingerprint', 'incremental', 'build', 'deps'], LETTERS = 'abcdefghijklmnopqrstuvwxyzab', HEX = 'ab'.repeat(32);
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const put = (path, bytes = 'x') => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); return path; };
const GIT = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@a', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@a' };
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env: GIT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Every path under a folder, with what is in it: { path: 'dir' | 'link → target' | sha256 }. */
function tree(root) {
  const all = new Map();
  (function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n), s = lstatSync(p); all.set(relative(root, p), s.isSymbolicLink() ? `link → ${readlinkSync(p)}` : s.isDirectory() ? 'dir' : `${s.mode} ${sha256(readFileSync(p))}`); if (s.isDirectory()) walk(p); } })(root);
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

/** A pretend Mac with 4 GB free. Whatever is planted counts as 40 days old until touch() makes it new, and as 1 GB until weigh() says otherwise. */
function mac(t, settings = {}) {
  const box = realpathSync(mkdtempSync(join(tmpdir(), 'km-make-room-'))), home = join(box, 'home'), apps = join(box, 'Applications'), later = () => Date.now() + 40 * DAY;
  t.after(() => rmSync(box, { recursive: true, force: true })); mkdirSync(home); mkdirSync(apps);
  const m = { box, home, apps, free: 4, gain: 1, answers: ['Make room'], asked: [], said: [], ran: [], lists: [], open: [], programs: [], mounts: [], online: [], refuses: [], strange: [], sizes: new Map(), measured: new Map(), snapshots: '', swap: '', ...settings };
  const at = (rel) => join(home, rel), ok = (out = '', err = '') => ({ ok: true, code: 0, out, err }), no = (err = '', code = 1) => ({ ok: false, code, out: '', err });
  m.at = at; m.put = (rel, bytes) => put(at(rel), bytes); m.weigh = (rel, gb) => m.sizes.set(at(rel), gb);
  m.touch = (rel, when = later()) => utimesSync(at(rel), when / 1000, when / 1000);
  m.repo = (rel, files = {}, { url } = {}) => {
    const dir = at(rel), bare = join(box, 'server', `${rel.replaceAll('/', '-')}.git`); for (const [n, b] of Object.entries(files)) put(join(dir, n), b);
    mkdirSync(dir, { recursive: true }); git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'work');
    mkdirSync(dirname(bare), { recursive: true }); git(box, 'init', '-q', '--bare', bare); git(dir, 'remote', 'add', 'origin', bare); git(dir, 'push', '-q', '-u', 'origin', 'main'); if (url) git(dir, 'remote', 'set-url', 'origin', url);
    return dir;
  };
  m.rust = (rel, { repo = true } = {}) => {
    const files = { 'Cargo.toml': '[package]', '.gitignore': 'target\n', 'src/main.rs': 'fn main() {}' }, target = join(at(rel), 'target');
    if (repo) m.repo(rel, files); else for (const [n, b] of Object.entries(files)) m.put(`${rel}/${n}`, b);
    put(join(target, 'CACHEDIR.TAG'), CARGO); put(join(target, '.rustc_info.json'), '{}'); put(join(target, 'doc', 'index.html')); put(join(target, 'package', 'tool-1.0.0.crate'));
    for (const c of CUTS) put(join(target, 'debug', c, 'tool-1', 'made.o'), 'made'); put(join(target, 'debug', 'tool'), 'a finished program'); put(join(target, 'debug', '.cargo-lock'), '');
    return target;
  };
  m.npm = (rel) => {
    const packages = { 'node_modules/left': { version: '1.0.0', resolved: 'https://registry.npmjs.org/left/-/left-1.0.0.tgz' }, 'node_modules/@a/right': { version: '2.0.0', resolved: 'https://registry.npmjs.org/@a/right/-/right-2.0.0.tgz' } }, dir = at(rel);
    m.repo(rel, { 'package.json': '{"name":"site"}', 'package-lock.json': JSON.stringify({ name: 'site', lockfileVersion: 3, packages: { '': { name: 'site' }, ...packages } }), '.gitignore': 'node_modules\n', 'index.js': '1' });
    put(join(dir, 'node_modules', 'left', 'index.js')); put(join(dir, 'node_modules', 'left', 'test', 'test-key.pem'), 'a key every copy of this package has'); put(join(dir, 'node_modules', '@a', 'right', 'index.js'));
    mkdirSync(join(dir, 'node_modules', '.bin')); symlinkSync('../left/index.js', join(dir, 'node_modules', '.bin', 'left'));
    put(join(dir, 'node_modules', '.package-lock.json'), JSON.stringify({ name: 'site', lockfileVersion: 3, packages }));
    return join(dir, 'node_modules');
  };
  m.app = (rel, { hash = PUBLISHED['4.6.3'], version = '4.6.3', id = 'com.ronininc.solghost', where = home } = {}) => {
    const app = join(where, rel), c = join(app, 'Contents');
    put(join(c, 'Info.plist'), `<plist><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`);
    put(join(c, 'MacOS', 'Kingmaker'), `program ${hash}`); put(join(c, 'Resources', 'model.safetensors'), 'w'.repeat(5000)); put(join(c, 'Resources', 'node_modules', 'left', 'index.js')); symlinkSync('model.safetensors', join(c, 'Resources', 'current'));
    put(join(c, '_CodeSignature', 'CodeResources'), JSON.stringify({ hash, seal: seal(app) }));
    return app;
  };
  /** Kingmaker in Applications, so that another copy is not the one in use. */
  m.installed = () => m.app('Kingmaker.app', { where: apps });
  /** One thing that always goes, so that the window comes up and the list is written. */
  m.npmCache = () => { m.put('.npm/_cacache/content-v2/sha512/aa/bb/cc'); m.put('.npm/_cacache/index-v5/aa/bb/cc'); };
  m.crates = () => { const at = (d) => `.cargo/registry/${d}/index.crates.io-1949cf8c6b5b557f/serde-1.0.0`; m.put('.cargo/registry/CACHEDIR.TAG', CARGO); m.put(`${at('cache')}.crate`); m.put(at('index')); m.put(`${at('src')}/src/lib.rs`); m.put(`${at('src')}/tests/key.pem`); m.put(`${at('src')}/.cargo-ok`); return `${at('src')}`; };
  m.run = async (cmd, args, options = {}) => {
    const line = [cmd, ...args].join(' '), last = args.at(-1); m.ran.push(line);
    const plist = (file) => Object.fromEntries([...readFileSync(file, 'utf8').matchAll(/<key>(.*?)<\/key><string>(.*?)<\/string>/g)].map((x) => [x[1], x[2]]));
    if (cmd === 'git') return shell(cmd, args, options);
    if (cmd === '/bin/ls') return m.refuses.some((p) => last === at(p)) ? no('Operation not permitted') : shell(cmd, args, options);
    if (cmd === '/usr/bin/du') return ok(args.slice(1).map((p) => { assert.ok(existsSync(p), p); const size = m.sizes.get(p) ?? 1; m.measured.set(p, size); return `${Math.round(size * 1e9 / 1024)}\t${p}`; }).join('\n'));
    if (cmd === '/usr/sbin/lsof') { assert.deepEqual(args, ['-w', '-nP', '-F', 'pRn']); return m.blind ? ok('') : ok([`p${process.pid}`, 'R1', 'fcwd', `n${box}`, ...(m.ownOpen ?? []).flatMap((p) => ['f9', `n${p}`]), 'p78', `R${process.pid}`, ...(m.ownOpen ?? []).flatMap((p) => ['f3', `n${p}`]), 'p77', 'R1', ...m.open.flatMap((p) => ['f3', `n${p}`])].join('\n')); }
    if (cmd === '/bin/ps') { assert.deepEqual(args, ['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'command='], 'a Mac takes one column for each -o'); return m.blindToPrograms ? ok(' 1 0 /sbin/launchd') : ok([`${process.pid} 1 node make-room.mjs`, `78 ${process.pid} go env -json`, `${process.ppid} 1 sh -c node make-room.mjs && node scripts/mac-release.mjs build`, ...m.programs.map((c, i) => `${9000 + i} 1 ${c}`)].join('\n')); }
    if (cmd === '/sbin/mount') return m.noDisks ? no('no') : ok(['/dev/disk3s5 on / (apfs, local)', ...m.mounts.map((p) => `server:/x on ${p} (nfs)`)].join('\n'));
    if (cmd === '/usr/bin/plutil') { const v = existsSync(last) && plist(last)[args[1]]; return v ? ok(v) : no('no value'); }
    if (cmd === '/usr/bin/codesign') { let s; try { s = JSON.parse(readFileSync(join(last, 'Contents', '_CodeSignature', 'CodeResources'), 'utf8')); } catch { return no('code object is not signed at all'); } return args[0] === '--verify' ? (s.seal === seal(last) ? ok() : no('a sealed resource is missing or invalid')) : ok('', `Identifier=com.ronininc.solghost\nCDHash=${s.hash}\n`); }
    if (cmd === '/usr/bin/osascript') { m.asked.push(args.slice(2)); const a = m.answers.shift() ?? 'Stop', said = typeof a === 'function' ? await a() : a; return said === null ? no('no window server') : ok(said); }
    if (cmd === '/usr/bin/open') { m.lists.push(readFileSync(last, 'utf8')); return ok(); }
    if (cmd === '/usr/bin/crontab') return m.crontab ? ok(m.crontab) : no('no crontab for somebody');
    if (cmd === '/usr/bin/tmutil') return ok(m.snapshots);
    if (cmd === '/usr/sbin/sysctl') return ok(m.swap);
    if (cmd === 'gh') return m.offline ? no('no network') : ok(m.online.map((r) => r.join('\t')).join('\n'));
    if (cmd === 'go') { if (m.noGo) return no('ENOENT', 'ENOENT'); if (args[0] === 'env') return ok(JSON.stringify({ GOMODCACHE: at('go/pkg/mod'), GOPRIVATE: '', GONOPROXY: '', GOPROXY: 'https://proxy.golang.org,direct', ...m.goEnv })); assert.deepEqual(args, ['clean', '-modcache']); rmSync(at('go/pkg/mod'), { recursive: true, force: true }); return ok(); }
    if (cmd === 'uv') { if (m.uvBusy && args[1] === 'clean') return no('Cache is currently in-use'); if (args[1] === 'dir') return ok(at(m.uvDir ?? '.cache/uv')); assert.deepEqual(args, ['cache', 'clean']); rmSync(at('.cache/uv'), { recursive: true, force: true }); return ok(); }
    m.strange.push(line); return no('not expected on this Mac');
  };
  m.go = async (extra = {}) => { const code = await makeRoom({ home, applications: [apps, at('Applications')], run: m.run, print: (x) => m.said.push(x), now: later, wait: async () => {}, worth: 0, platform: 'darwin', root: false, cwd: box, script: at('make-room.mjs'),
    free: () => 1e9 * (m.free + m.gain * [...m.measured].filter(([p]) => !existsSync(p))  .reduce((n, [, gb]) => n + gb, 0)), ...extra }); assert.deepEqual(m.strange, [], 'only commands a Mac has, in the form it takes them'); return code; };
  m.text = () => m.said.join('\n');
  return m;
}
/** Is exactly this path in the list? Folders with the same parent share a line: "~/x: the folders a, b". */
const listed = (list, p) => list.includes(`  ~/${p}\n`) || list.split('\n').some((l) => l.includes(`  ~/${dirname(p)}: the folders `) && l.split(': the folders ')[1].split(', ').includes(basename(p)));
/** Press the buttons, and say what that did to the whole home folder. The list this script keeps is its own. */
async function press(m, extra) { const before = tree(m.home), code = await m.go(extra), { gone, other } = changes(before, tree(m.home)); return { code, gone, other: other.filter((p) => p !== 'make-room-list.txt') }; }

function plantEverything(m) {
  m.npmCache(); m.put('.npm/_npx/aa/node_modules/server/index.js'); m.put('.npmrc', 'token');
  m.put(`Library/Caches/Homebrew/downloads/${HEX}--ffmpeg--8.tar.gz`); m.put('Library/Caches/Homebrew/api/formula.jws.json'); symlinkSync(`downloads/${HEX}--ffmpeg--8.tar.gz`, m.at('Library/Caches/Homebrew/ffmpeg--8'));
  m.put('Library/Caches/go-build/README', 'This directory holds cached build artifacts from the Go build system.\n'); for (const d of ['00', 'a7']) m.put(`Library/Caches/go-build/${d}/${d}ff-d`); m.put('Library/Caches/go-build/fuzz/found/seed'); m.put('Library/Caches/go-build/trim.txt');
  m.put('go/pkg/mod/cache/download/github.com/a/b/@v/v1.0.0.zip'); m.put('go/pkg/mod/github.com/a/b@v1.0.0/b.go'); m.put('go/bin/tool'); m.put('go/src/mine/main.go');
  m.crates(); for (const d of ['src', 'cache', 'index']) m.put(`.cargo/registry/${d}/crates.example.com-0123456789abcdef/private`); m.put('.cargo/credentials.toml', 'token'); m.put('.cargo/bin/cargo');
  m.put('Library/Caches/pip/http/a/b/c'); m.put('Library/Caches/pip/http-v2/0/1/2'); m.put('Library/Caches/pip/wheels/aa/built-here.whl');
  m.put('.cache/uv/CACHEDIR.TAG'); m.put('.cache/uv/archive-v0/x/y.py'); m.put('.cache/huggingface/hub/models--a/blobs/weights.safetensors'); m.put('.local/share/uv/tools/tool/bin/tool');
  m.put('Library/Caches/Kingmaker Installer/v4.6.1/parts/Kingmaker-4.6.1.tar.gz.part01'); m.put('Library/Caches/Kingmaker Installer/v4.6.1/parts/Kingmaker-4.6.1.tar.gz.part01.ok'); m.put('Library/Caches/Kingmaker Installer/v4.6.1/install.log');
  const derived = `Library/Developer/Xcode/DerivedData/App-${LETTERS}`; m.put(`${derived}/info.plist`, '<plist><dict><key>WorkspacePath</key><string>/x/App.xcodeproj</string></dict></plist>'); for (const d of ['Build/Intermediates.noindex', 'Index.noindex', 'Build/Products/Release/App.app', 'Logs/Test']) m.put(`${derived}/${d}/file`);
  m.rust('Developer/engine'); m.npm('Projects/site');
  m.installed(); m.app('Developer/old/Kingmaker.app'); const own = m.app('Developer/packed/Kingmaker.app', { hash: 'c'.repeat(40), version: '4.6.2' }); writeFileSync(`${own}.notarize.zip`, zipOf(own)); m.put('Developer/packed/Kingmaker.app.dmg.notary.json', '{}');
  m.repo('Developer/shipped', { 'package.json': '{"version":"4.6.1"}', '.gitignore': 'dist/\n' }, { url: 'https://github.com/ronininc/kingmaker.git' });
  const part = 'Kingmaker-4.6.1.tar.gz.part01'; m.put(`Developer/shipped/dist/release/v4.6.1/${part}`, 'part one'); m.put('Developer/shipped/dist/release/v4.6.1/kingmaker-manifest.json', '{}'); m.put('Developer/shipped/dist/v4.6.1-acceptance.json', '{}');
  m.online.push([part, 8, `sha256:${sha256('part one')}`]);
  // What the owner made or cannot get back.
  m.put('Documents/letter.txt'); m.put('.ssh/id_ed25519'); m.put('.hidden/a.pem'); m.put('Desktop/x/b.p8'); m.put('.ollama/models/blobs/sha256-1'); m.put('Models/tiny.gguf'); m.put('.codex/worktrees/a/target/CACHEDIR.TAG', CARGO); m.put('.claude/projects/a.jsonl');
  m.put('Library/Application Support/sol-ghost/daemon.json'); m.put('Library/Caches/ms-playwright-mcp/mcp-chrome/Default/Cookies'); m.put('Library/Caches/llama.cpp/model.gguf'); m.put('Library/Containers/a/Data/b'); m.put('Pictures/a.jpg');
  return { downloads: ['.cache/uv', '.cargo/registry/cache/index.crates.io-1949cf8c6b5b557f', '.cargo/registry/src/index.crates.io-1949cf8c6b5b557f', '.npm/_cacache', 'Library/Caches/Homebrew/downloads', 'Library/Caches/Kingmaker Installer/v4.6.1/parts', 'Library/Caches/pip/http', 'Library/Caches/pip/http-v2', 'go/pkg/mod'],
    build: ['Library/Caches/go-build/00', 'Library/Caches/go-build/a7', `${derived}/Build/Intermediates.noindex`, `${derived}/Index.noindex`, ...CUTS.map((c) => `Developer/engine/target/debug/${c}`)],
    kingmaker: ['Developer/packed/Kingmaker.app.notarize.zip', 'Developer/old/Kingmaker.app', `Developer/shipped/dist/release/v4.6.1/${part}`], packages: ['Projects/site/node_modules'] };
}

test('one button: what programs can make or fetch again goes, and every other file is still there, byte for byte', async (t) => {
  const m = mac(t, { answers: ['Show the list', 'Make room'] }), goes = plantEverything(m), r = await press(m);
  assert.deepEqual(r, { code: 0, gone: Object.values(goes).flat().sort(), other: [] });
  assert.equal(m.asked.length, 2); assert.deepEqual(m.asked[0], m.asked[1], 'after the list the same question comes again');
  for (const p of r.gone) assert.ok(listed(m.lists[0], p), `the list shows ${p} before anything goes`);
  assert.match(m.text(), /^Looking for room on this Mac/); assert.match(m.text(), /GB is free now\. It was 4 GB\./);
});

test('the window says what is free, what is needed and what goes, in plain words and few lines', async (t) => {
  const m = mac(t, { answers: ['Stop'] }); plantEverything(m); m.weigh('Developer/old/Kingmaker.app', 4); await m.go();
  const [text, title, ...buttons] = m.asked[0], lines = text.split('\n');
  assert.deepEqual([title, buttons], ['Kingmaker', ['Stop', 'Show the list', 'Make room']]);
  assert.match(text, /4 GB is free on this Mac\. Building Kingmaker needs about 20 GB\./); assert.match(text, /Nothing you made/);
  const sizes = lines.map((l) => /^(\d+) GB {2}/.exec(l)?.[1]).filter(Boolean).map(Number);
  assert.equal(sizes.length, 4); assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a), 'the biggest first');
  assert.ok(lines.length <= 14, `${lines.length} lines`); assert.doesNotMatch(text, /!|cache|node_modules|target|repository/);
});

test('nothing is removed without that button', async (t) => {
  for (const [name, answers] of [['stop', ['Stop']], ['no window', [null]], ['another word', ['OK']], ['an empty answer', ['']], ['the list, then stop', ['Show the list', 'Stop']]]) {
    const m = mac(t, { answers }); plantEverything(m); const r = await press(m);
    assert.deepEqual([r.gone, r.other, r.code], [[], [], 1], name); assert.match(m.text(), /Nothing was removed/, name);
    assert.ok(!m.ran.some((l) => /clean/.test(l)), 'no program was told to clear anything');
  }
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
    const r = await press(m); assert.deepEqual([r.gone, r.other], [['.npm/_cacache'], []], name);
    if (says) { const left = m.lists[0].split('LEFT ALONE')[1]; assert.match(left, says, `${name}: ${left}`); }
  }
}
const rust = (change) => async (m) => { m.rust('Developer/tool'); await change?.(m, 'Developer/tool/target', m.at('Developer/tool')); };

test('a Rust build folder stays unless everything about it is as cargo left it', async (t) => {
  const control = mac(t), odd = 'Größe "x" & mama\'s $HOME [a]*'; control.npmCache(); control.rust('Developer/tool'); control.rust('Developer/loose', { repo: false }); control.rust(`Developer/${odd}`); control.put('Developer/stray.pem');
  assert.deepEqual((await press(control)).gone, ['.npm/_cacache', ...[odd, 'loose', 'tool'].flatMap((n) => CUTS.map((c) => `Developer/${n}/target/debug/${c}`))].sort(), 'the plain ones go, also outside git and with a stray key among the projects; finished programs and docs stay');
  await mustStay(t, [
    ['only the name', (m) => { m.repo('Developer/x', { 'Cargo.toml': '', '.gitignore': 'target\n' }); m.put('Developer/x/target/debug/deps/a'); m.put('Developer/x/target/debug/.fingerprint/a'); }, /Cargo did not mark it/],
    ['another program\'s mark', rust((m, d) => m.put(`${d}/CACHEDIR.TAG`, 'Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by uv.\n')), /Cargo did not mark it/],
    ['the mark is a link', rust((m, d) => { renameSync(m.at(`${d}/CACHEDIR.TAG`), m.at('Developer/tag')); symlinkSync(m.at('Developer/tag'), m.at(`${d}/CACHEDIR.TAG`)); }), /Cargo did not mark it/],
    ['no compiler record', rust((m, d) => unlinkSync(m.at(`${d}/.rustc_info.json`))), /Cargo did not mark it/],
    ['no project beside it', async (m) => { m.rust('Developer/tool', { repo: false }); unlinkSync(m.at('Developer/tool/Cargo.toml')); }, /no project beside it/],
    ['a link with that name', (m) => { m.repo('Developer/x', { 'Cargo.toml': '', '.gitignore': 'target\n' }); m.rust('Library/real', { repo: false }); symlinkSync(m.at('Library/real/target'), m.at('Developer/x/target')); }],
    ['git keeps a file of it', rust((m, d, dir) => { git(dir, 'add', '-f', 'target/debug/deps/tool-1/made.o'); git(dir, 'commit', '-qm', 'kept'); git(dir, 'push', '-q'); }), /Git keeps files from it/],
    ['git does not ignore it', rust((m, d, dir) => { writeFileSync(join(dir, '.gitignore'), ''); git(dir, 'commit', '-qam', 'x'); git(dir, 'push', '-q'); }), /not saved/],
    ['used today', rust((m, d) => m.touch(`${d}/debug/incremental/tool-1`)), /used today/],
    ['a build is running', rust((m) => m.programs.push('/x/.rustup/toolchains/stable/bin/cargo build --release')), /A build is running/],
    ['something in it is open', rust((m, d) => m.open.push(m.at(`${d}/debug/deps/tool-1/made.o`))), /is open/],
    ['something in it is open, and lsof spells the name in its own way', async (m) => { m.rust('Developer/Größe'); m.open.push(m.at('Developer/Größe/target/debug/deps/tool-1/made.o').replace('ö', '\\xc3\\xb6').replace('ß', '\\xc3\\x9f')); }, /is open/],
    ['a key in it', rust((m, d) => m.put(`${d}/debug/build/tool-1/signing.pem`)), /looks like a key/],
    ['a model in it', rust((m, d) => m.put(`${d}/debug/build/tool-1/out/weights.gguf`)), /a model/],
    ['a database in it', rust((m, d) => m.put(`${d}/debug/deps/people.sqlite3`)), /data/],
    ['a repository in it', rust((m, d) => m.repo(`${d}/debug/build/mine`, { 'a.txt': 'a' })), /its own history/],
    ['a disk mounted in it', rust((m, d) => m.mounts.push(m.at(`${d}/debug/build/tool-1`))), /another disk/],
    ['a key beside it', rust((m, d, dir) => { writeFileSync(join(dir, '.git', 'info', 'exclude'), '*.p8\n'); m.put('Developer/tool/AuthKey.p8'); }), /A key lies/],
    ['a key in the folder above', (m) => { m.put('Developer/signing/release.pem'); m.rust('Developer/signing/tool'); }, /A key lies/],
    ['a key without a usual ending beside it', rust((m, d, dir) => { writeFileSync(join(dir, '.git', 'info', 'exclude'), 'issuer-key\n'); m.put('Developer/tool/issuer-key'); }), /A key lies/],
    ['a hidden folder for secrets around it', (m) => m.rust('Developer/.secrets/tool'), /keeps private things/],
    ['a folder for secrets around it', (m) => m.rust('Developer/secrets/tool'), /keeps private things/],
    ['somebody\'s data around it', (m) => { m.put('Developer/old/server/data/kingmaker.db'); m.rust('Developer/old/tool'); }, /keeps data/],
    ['inside an app', (m) => m.rust('Developer/Thing.app/Contents/tool', { repo: false })],
    ['in a hidden folder of the home folder', (m) => m.rust('.codex/worktrees/tool')],
    ['in Library', (m) => m.rust('Library/Application Support/tool', { repo: false })],
    ['in a folder macOS keeps closed', (m) => { m.refuses.push('Documents'); m.rust('Documents/tool'); }, /did not let/],
  ]);
});

test('nothing is taken from a project with work that is not saved or not pushed', async (t) => {
  await mustStay(t, [
    ['a changed file', rust((m, d, dir) => appendFileSync(join(dir, 'src', 'main.rs'), '// more')), /not saved/],
    ['a new file', rust((m, d, dir) => put(join(dir, 'idea.txt'))), /not saved/],
    ['a file ready to commit', rust((m, d, dir) => { put(join(dir, 'idea.txt')); git(dir, 'add', 'idea.txt'); }), /not saved/],
    ['a commit that is not pushed', rust((m, d, dir) => git(dir, 'commit', '-q', '--allow-empty', '-m', 'more')), /not pushed/],
    ['another branch that is not pushed', rust((m, d, dir) => { git(dir, 'checkout', '-qb', 'idea'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'more'); git(dir, 'checkout', '-q', 'main'); }), /not pushed/],
    ['a commit on no branch', rust((m, d, dir) => { git(dir, 'checkout', '-q', '--detach'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'more'); }), /not pushed/],
    ['work set aside', rust((m, d, dir) => { appendFileSync(join(dir, 'src', 'main.rs'), '// more'); git(dir, 'stash', '-q'); }), /set aside/],
    ['no server at all', rust((m, d, dir) => git(dir, 'remote', 'remove', 'origin')), /not pushed/],
    ['no commit yet', (m) => { m.rust('Developer/tool', { repo: false }); git(m.at('Developer/tool'), 'init', '-q'); }, /not saved|could not say/],
    ['the whole home folder is a project', (m) => { m.rust('Developer/tool', { repo: false }); git(m.home, 'init', '-q'); }, /home folder itself/],
    ['git cannot read it', rust((m, d, dir) => writeFileSync(join(dir, '.git', 'HEAD'), 'nonsense')), /could not say/],
    ['a second folder of the same project', rust((m, d, dir) => { git(dir, 'worktree', 'add', '-q', m.at('Developer/second'), '-b', 'second'); cpSync(m.at(d), m.at('Developer/second/target'), { recursive: true }); git(m.at('Developer/second'), 'commit', '-q', '--allow-empty', '-m', 'more'); }), /not pushed/],
  ]);
});

test('the packages of a project stay unless npm can bring back exactly the same', async (t) => {
  const control = mac(t); control.npmCache(); control.npm('Projects/site'); control.put('Projects/site/node_modules/.cache/babel/a.json');
  control.put('.claude.json', JSON.stringify({ projects: { [control.at('Projects/site')]: { history: [] } } })); control.put('.codex/config.toml', `[projects."${control.at('Projects/site')}"]\ntrust_level = "trusted"\n`); // folders they once worked in
  assert.deepEqual((await press(control)).gone, ['.npm/_cacache', 'Projects/site/node_modules']);
  const npm = (change) => async (m) => { m.npm('Projects/site'); await change(m, 'Projects/site/node_modules', m.at('Projects/site')); }, edit = (dir, f) => { const p = join(dir, 'package-lock.json'), l = JSON.parse(readFileSync(p, 'utf8')); f(l); writeFileSync(p, JSON.stringify(l)); git(dir, 'commit', '-qam', 'lock'); git(dir, 'push', '-q'); };
  await mustStay(t, [
    ['changed by hand', npm(async (m, d) => { await new Promise((r) => setTimeout(r, 20)); m.put(`${d}/left/index.js`, 'my own fix'); }), /changed after npm/],
    ['changed by hand, with an old date', npm(async (m, d) => { await new Promise((r) => setTimeout(r, 20)); m.put(`${d}/left/index.js`, 'my own fix'); m.touch(`${d}/left/index.js`, 0); }), /changed after npm/],
    ['fixed by hand before npm ran again', npm((m, d) => m.touch(`${d}/left/index.js`, Date.now() - 5 * DAY)), /changed after npm/],
    ['something npm did not put there', npm((m, d) => m.put(`${d}/mine/index.js`)), /npm did not put there/],
    ['a file of the owner among the commands', npm((m, d) => m.put(`${d}/.bin/deploy`, 'mine')), /npm did not put there/],
    ['a package that is a link', npm((m, d) => { m.put('Projects/lib/index.js'); rmSync(m.at(`${d}/left`), { recursive: true }); symlinkSync(m.at('Projects/lib'), m.at(`${d}/left`)); }), /a link/],
    ['a model kept in it', npm((m, d) => m.put(`${d}/.cache/model.onnx`)), /a model/],
    ['a package from a folder', npm((m, d, dir) => edit(dir, (l) => { l.packages['node_modules/left'].resolved = 'file:../left'; })), /not from npm's public server/],
    ['a package from a private server', npm((m, d, dir) => edit(dir, (l) => { l.packages['node_modules/left'].resolved = 'https://npm.example.com/left.tgz'; })), /not from npm's public server/],
    ['another version than the lock file', npm((m, d, dir) => edit(dir, (l) => { l.packages['node_modules/left'].version = '1.0.1'; })), /not what the lock file says/],
    ['no lock file', npm((m, d, dir) => { git(dir, 'rm', '-q', 'package-lock.json'); git(dir, 'commit', '-qm', 'x'); git(dir, 'push', '-q'); }), /no lock file/],
    ['a lock file git does not keep', npm((m, d, dir) => { git(dir, 'rm', '-q', '--cached', 'package-lock.json'); writeFileSync(join(dir, '.gitignore'), 'node_modules\npackage-lock.json\n'); git(dir, 'commit', '-qam', 'x'); git(dir, 'push', '-q'); }), /no lock file/],
    ['made by another installer', npm((m, d) => unlinkSync(m.at(`${d}/.package-lock.json`))), /did not mark it/],
    ['used this week', npm((m, d) => m.touch(`${d}/.package-lock.json`)), /last three weeks/],
    ['a service starts from the project', npm((m, d, dir) => m.put('Library/LaunchAgents/a.plist', `<key>WorkingDirectory</key><string>${dir}</string>`)), /starts from it/],
    ['a timed job starts from the project', npm((m, d, dir) => { m.crontab = `0 7 * * * cd ${dir} && node index.js\n`; }), /starts from it/],
    ['an assistant starts a tool from the project', npm((m, d, dir) => m.put('.claude.json', JSON.stringify({ mcpServers: { a: { command: 'node', args: [`${dir}/index.js`] } } }))), /starts from it/],
    ['an assistant is told to work in the project', npm((m, d, dir) => m.put('Library/Application Support/Claude/claude_desktop_config.json', JSON.stringify({ mcpServers: { a: { command: 'npm', args: ['--prefix', dir, 'start'] } } }, null, 2))), /starts from it/],
    ['the same in the other way of writing', npm((m, d, dir) => m.put('.codex/config.toml', `[mcp_servers.a]\ncommand = "node"\ncwd = "${dir}"\n`)), /starts from it/],
    ['a command of the owner comes from the project', npm((m, d, dir) => { mkdirSync(m.at('.local/bin'), { recursive: true }); symlinkSync(join(dir, 'index.js'), m.at('.local/bin/site')); }), /starts from it/],
    ['a program running in the project', npm((m, d, dir) => m.open.push(dir)), /is open/],
    ['something npm did not put there, deeper down', npm((m, d) => m.put(`${d}/left/node_modules/mine/index.js`)), /npm did not put there/],
    ['a link deeper down', npm((m, d) => { mkdirSync(m.at(`${d}/left/node_modules`)); symlinkSync(m.at('Projects'), m.at(`${d}/left/node_modules/mine`)); }), /a link/],
    ['not a project under git', (m) => { m.npm('Projects/site'); rmSync(m.at('Projects/site/.git'), { recursive: true }); }, /not under git/],
    ['committed on purpose', npm((m, d, dir) => { git(dir, 'add', '-f', 'node_modules/left/index.js'); git(dir, 'commit', '-qm', 'kept'); git(dir, 'push', '-q'); }), /Git keeps files from it/],
    ['the packages of an app', (m) => m.npm('Projects/Thing.app/Contents/Resources')],
    ['work in the project', npm((m, d, dir) => put(join(dir, 'idea.txt'))), /not saved/],
  ]);
});

test('a copy of Kingmaker goes only when it is, to the byte, one that was published, and nothing needs it', async (t) => {
  const control = mac(t); control.npmCache(); control.installed(); control.app('Developer/a/Kingmaker.app'); control.app('Developer/b/Kingmaker.app', { hash: PUBLISHED['4.6.0'], version: '4.6.0' });
  const both = control.app('Developer/c/Kingmaker.app'); writeFileSync(`${both}.notarize.zip`, zipOf(both)); control.weigh('Developer/c/Kingmaker.app', 5); control.weigh('Developer/c/Kingmaker.app.notarize.zip', 3); // the zip is proven by the app, so it goes first
  assert.deepEqual((await press(control)).gone, ['.npm/_cacache', 'Developer/a/Kingmaker.app', 'Developer/b/Kingmaker.app', 'Developer/c/Kingmaker.app', 'Developer/c/Kingmaker.app.notarize.zip']);
  const old = (change, how) => async (m) => { m.installed(); const app = m.app('Developer/old/Kingmaker.app', how); await change?.(m, app); };
  await mustStay(t, [
    ['a build of the owner\'s own', old(null, { hash: 'c'.repeat(40), version: '4.6.2' }), /cannot be downloaded again/],
    ['a build that calls itself published', old(null, { hash: 'c'.repeat(40), version: '4.6.3' }), /cannot be downloaded again/],
    ['one file changed', old((m, app) => appendFileSync(join(app, 'Contents', 'Resources', 'model.safetensors'), '.')), /seal is broken/],
    ['one file added', old((m, app) => put(join(app, 'Contents', 'Resources', 'server', 'data', 'solomon.db'))), /seal is broken/],
    ['never signed', old((m, app) => rmSync(join(app, 'Contents', '_CodeSignature'), { recursive: true })), /cannot be downloaded again/],
    ['another program with that name', old(null, { id: 'com.example.other' }), /not Kingmaker/],
    ['nothing in Applications', (m) => m.app('Developer/old/Kingmaker.app'), /may be the one you use/],
    ['Applications leads to it', async (m) => { symlinkSync(m.app('Developer/old/Kingmaker.app'), join(m.apps, 'Kingmaker.app')); }, /may be the one you use/],
    ['it is running', old((m, app) => m.programs.push(`${app}/Contents/MacOS/Kingmaker --hidden`)), /is running/],
    ['a file of it is open', old((m, app) => m.open.push(join(app, 'Contents', 'MacOS', 'Kingmaker'))), /is open/],
    ['a setting names it', old((m, app) => m.put('.zshrc', `export KINGMAKER_APP="${app}"\n`)), /starts from it/],
    ['a service names it', old((m, app) => m.put('Library/LaunchAgents/a.plist', `<string>${app}/Contents/MacOS/Kingmaker</string>`)), /starts from it/],
    ['the Dock names it', (m) => { m.installed(); m.put('Library/Preferences/com.apple.dock.plist', `bplist\0file://${encodeURI(m.app('Developer/my old one/Kingmaker.app'))}/`); }, /starts from it/],
    ['a command leads to it', old((m, app) => { mkdirSync(m.at('.local/bin'), { recursive: true }); symlinkSync(join(app, 'Contents', 'MacOS', 'Kingmaker'), m.at('.local/bin/kingmaker')); }), /starts from it/],
    ['made this week', old((m) => m.touch('Developer/old/Kingmaker.app')), /last three days/],
    ['a release starts from it', (m) => { m.installed(); m.repo('Developer/maker', { 'package.json': '{"version":"4.6.4"}', 'scripts/mac-release.mjs': '', '.gitignore': 'dist/\n' }); m.app('Developer/maker/dist/from/v4.6.3/Kingmaker.app'); m.app('Developer/maker/dist/app/Kingmaker.app'); }, /A release still needs it/],
    ['in the app data of an older Kingmaker', (m) => { m.installed(); m.put('Developer/old/server/data/solomon.db'); m.app('Developer/old/dist/Kingmaker.app'); }, /keeps data/],
    ['a project with unsaved work around it', (m) => { m.installed(); m.repo('Developer/x', { '.gitignore': 'dist/\n' }); m.put('Developer/x/new.txt'); m.app('Developer/x/dist/Kingmaker.app'); }, /not saved/],
  ]);
});

test('the packed copy made for Apple goes only when the app beside it holds every byte of it', async (t) => {
  const own = (change, how) => async (m) => { const app = m.app('Developer/n/Kingmaker.app', { hash: 'c'.repeat(40) }); writeFileSync(`${app}.notarize.zip`, zipOf(app, how)); await change?.(m, app); };
  const control = mac(t); control.npmCache(); await own((m, app) => put(join(app, 'Contents', 'CodeResources'), 'Apple\'s ticket came later'), { add: { 'Kingmaker.app/Contents/MacOS/._Kingmaker': 'labels of the file beside it' } })(control);
  assert.deepEqual((await press(control)).gone, ['.npm/_cacache', 'Developer/n/Kingmaker.app.notarize.zip']);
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
  const shipped = (change) => async (m) => { m.repo('Developer/s', files, { url: 'git@github.com:ronininc/kingmaker.git' }); m.put(`Developer/s/dist/release/v4.6.1/${name}`, 'part'); await change(m); };
  const control = mac(t); control.npmCache(); await shipped((m) => m.online.push(line()))(control);
  assert.deepEqual((await press(control)).gone, ['.npm/_cacache', `Developer/s/dist/release/v4.6.1/${name}`]); assert.ok(control.ran.some((l) => l.startsWith('gh api repos/ronininc/kingmaker/releases')));
  await mustStay(t, [
    ['the same size, other bytes', shipped((m) => m.online.push(line('trap'))), /GitHub does not have the same file/],
    ['another size', shipped((m) => m.online.push(line('parts'))), /GitHub does not have the same file/],
    ['not published', shipped(() => {}), /GitHub does not have the same file/],
    ['GitHub gives no checksum', shipped((m) => m.online.push([name, 4, ''])), /GitHub does not have the same file/],
    ['GitHub does not answer', shipped((m) => { m.offline = true; }), /GitHub could not be asked/],
    ['a project with unsaved work', shipped((m) => { m.online.push(line()); m.put('Developer/s/new.txt'); }), /not saved/],
    ['a release is being made', shipped((m) => { m.online.push(line()); m.programs.push('node scripts/release-parts.mjs --app x'); }), /A release is running/],
    ['a download that is still going on', (m) => { m.repo('Developer/s', { ...files, 'scripts/mac-release.mjs': '' }, { url: 'https://github.com/ronininc/kingmaker' }); m.put(`Developer/s/dist/from/v4.6.1/${name}`, 'part'); m.online.push(line()); }, /A release still needs it/],
    ['no server on GitHub', (m) => { m.repo('Developer/s', files); m.put(`Developer/s/dist/${name}`, 'part'); m.online.push(line()); }, /GitHub does not have the same file/],
  ]);
});

test('what developer tools keep goes only when it is exactly what the tool puts there', async (t) => {
  const brew = (m) => m.put(`Library/Caches/Homebrew/downloads/${HEX}--a.tar.gz`), mods = (m) => { m.put('go/pkg/mod/cache/download/x'); m.put('go/pkg/mod/github.com/a@v1.0.0/a.go'); }, uv = (m) => { m.put('.cache/uv/CACHEDIR.TAG'); m.put('.cache/uv/wheels-v5/a'); };
  const parts = 'Library/Caches/Kingmaker Installer/v4.6.4/parts', derived = `Library/Developer/Xcode/DerivedData/App-${LETTERS}`, xcode = (m) => { m.put(`${derived}/info.plist`, '<key>WorkspacePath</key><string>/x</string>'); m.put(`${derived}/Index.noindex/a`); };
  await mustStay(t, [
    ['Homebrew: a file of somebody else', (m) => { brew(m); m.put('Library/Caches/Homebrew/downloads/my-own.dmg'); }, /Homebrew did not put there/],
    ['Homebrew is working', (m) => { brew(m); m.programs.push('/bin/bash /opt/homebrew/Library/Homebrew/brew.sh install x'); }, /Homebrew is running/],
    ['Homebrew: the folder is a link', (m) => { m.put(`elsewhere/${HEX}--a`); mkdirSync(m.at('Library/Caches/Homebrew'), { recursive: true }); symlinkSync(m.at('elsewhere'), m.at('Library/Caches/Homebrew/downloads')); }, /only a link/],
    ['Homebrew: a folder above is a link', (m) => { m.put(`elsewhere/downloads/${HEX}--a`); mkdirSync(m.at('Library/Caches'), { recursive: true }); symlinkSync(m.at('elsewhere'), m.at('Library/Caches/Homebrew')); }, /A link leads to it/],
    ['Go: no word from Go in it', (m) => { m.put('Library/Caches/go-build/README', 'mine'); m.put('Library/Caches/go-build/00/a'); }, /Go did not mark it/],
    ['Go is building', (m) => { m.put('Library/Caches/go-build/README', 'This directory holds cached build artifacts from the Go build system.'); m.put('Library/Caches/go-build/00/a'); m.programs.push('/opt/homebrew/bin/go build ./...'); }, /Go is running/],
    ['Go keeps its modules elsewhere', (m) => { mods(m); m.goEnv = { GOMODCACHE: '/somewhere/else' }; }, /Go keeps them somewhere else/],
    ['Go: private modules', (m) => { mods(m); m.goEnv = { GOPRIVATE: 'git.example.com' }; }, /private/],
    ['Go: something of the owner in it', (m) => { mods(m); m.put('go/pkg/mod/notes/a.txt'); }, /Go did not put there/],
    ['Go is not here', (m) => { mods(m); m.noGo = true; }, /go command/],
    ['Rust packages from a private server only', (m) => { m.put('.cargo/registry/CACHEDIR.TAG', CARGO); m.put('.cargo/registry/src/crates.example.com-0123456789abcdef/a/lib.rs'); }],
    ['Rust packages without cargo\'s mark', (m) => { m.crates(); unlinkSync(m.at('.cargo/registry/CACHEDIR.TAG')); }, /Cargo did not mark it/],
    ['Rust packages while cargo works', (m) => { m.crates(); m.programs.push('cargo test'); }, /A build is running/],
    ['Python: something of the owner in it', (m) => { m.put('Library/Caches/pip/http/a/b'); m.put('Library/Caches/pip/http/notes.txt'); }, /pip did not put there/],
    ['uv keeps its files elsewhere', (m) => { uv(m); m.uvDir = 'other'; }, /uv keeps them somewhere else/],
    ['uv: programs run from it', (m) => { uv(m); m.open.push(m.at('.cache/uv/wheels-v5/a')); }, /is open/],
    ['uv: programs are only linked to it', (m) => { uv(m); m.put('.config/uv/uv.toml', 'link-mode = "symlink"\n'); }, /linked/],
    ['uv says no', (m) => { uv(m); m.uvBusy = true; }],
    ['Python: something is being installed', (m) => { m.put('Library/Caches/pip/http/a/b'); m.programs.push('/opt/homebrew/bin/python3 /opt/homebrew/bin/pip3 install x'); }, /pip is installing/],
    ['the installer is running', (m) => { m.put(`${parts}/Kingmaker-4.6.4.tar.gz.part01`); m.programs.push('/bin/bash /x/Kingmaker Installer.app/Contents/Resources/engine.sh'); }, /installer is running/],
    ['the installer was used today', (m) => { m.put(`${parts}/Kingmaker-4.6.4.tar.gz.part01`); m.touch(parts); }, /used today/],
    ['something else among the installer\'s parts', (m) => { m.put(`${parts}/Kingmaker-4.6.4.tar.gz.part01`); m.put(`${parts}/notes.txt`); }, /installer did not put there/],
    ['Xcode is open', (m) => { xcode(m); m.programs.push('/Applications/Xcode.app/Contents/MacOS/Xcode'); }, /Xcode is running/],
    ['a folder Xcode does not describe', (m) => { xcode(m); unlinkSync(m.at(`${derived}/info.plist`)); }, /Xcode did not mark it/],
    ['a project used last week', (m) => { xcode(m); m.touch(`${derived}/Index.noindex`, Date.now() + 33 * DAY); }, /last two weeks/],
    ['a name that only begins the same', (m) => { m.put(`Library/Caches/Homebrew-mine/downloads/${HEX}--a`); m.put('.npm/_cacache-old/content-v2/a'); m.put('.npm/_cacache-old/index-v5/a'); }],
    ['models', (m) => { m.put('.cache/huggingface/hub/CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55\n'); m.put('.cache/huggingface/hub/blobs/a'); m.put('.lmstudio/models/a.gguf'); }],
  ]);
  const own = mac(t), crate = own.crates(); await new Promise((r) => setTimeout(r, 20)); own.put(`${crate}/src/lib.rs`, 'my own fix'); own.touch(`${crate}/src/lib.rs`, 0);
  assert.deepEqual((await press(own)).gone, ['.cargo/registry/cache/index.crates.io-1949cf8c6b5b557f'], 'a source fixed by hand stays, the packed downloads go');
  const cut = mac(t); unlinkSync(cut.at(`${cut.crates()}/.cargo-ok`)); assert.deepEqual((await press(cut)).gone, ['.cargo/registry/cache/index.crates.io-1949cf8c6b5b557f'], 'a source that is not whole stays');
  const m = mac(t); m.put('.npm/_cacache/content-v2/a'); m.put('.npm/_cacache/index-v5/a'); m.put('.npm/_cacache/my-notes.txt'); assert.deepEqual((await press(m)).gone, [], 'npm\'s own folder with a file of the owner in it');
  const n = mac(t); n.npmCache(); n.programs = ['npm install left']; assert.deepEqual((await press(n)).gone, [], 'npm is at work'); n.programs = ['npm exec a-tool-server']; n.answers = ['Make room']; assert.deepEqual((await press(n)).gone, ['.npm/_cacache'], 'a tool that npx keeps running is no obstacle');
  const late = mac(t); uv(late); let looks = 0; const run = late.run; assert.deepEqual((await press(late, { run: (c, a, o) => { if (c === '/usr/sbin/lsof' && ++looks > 1) late.open = [late.at('.cache/uv/wheels-v5/a')]; return run(c, a, o); } })).gone, [], 'opened after the window came up: uv is not told to clear it'); assert.ok(!late.ran.includes('uv cache clean'));
});

test('every folder is looked at again just before it goes, and what changed since the list stays', async (t) => {
  const paths = ['Developer/a', 'Developer/b', 'Developer/c', 'Developer/d', 'Developer/e', 'Developer/f', 'Developer/g'], deps = (p) => `${p}/target/debug/deps`;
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
  assert.ok(!after.has('.npm/_cacache'), 'the rest still goes');
  for (const p of ['Developer/moved/tool-1/made.o', 'Developer/first/tool-1/made.o', `${deps(paths[1])}/mine.txt`, `${paths[2]}/idea.txt`, `${deps(paths[2])}/tool-1/made.o`, `${deps(paths[3])}/release.key`, `Developer/real/target/debug/deps/tool-1/made.o`]) assert.ok(existsSync(m.at(p)), p);
  assert.match(m.text(), /6 of these changed or could not be removed/); assert.equal(code, 1);
  const why = readFileSync(m.at('make-room-list.txt'), 'utf8').split('LEFT ALONE')[1]; for (const says of [/only a link/, /Something else has taken its place/, /not saved/, /looks like a key/, /A link leads to it/]) assert.match(why, says);
});

test('what somebody opened at the last moment is put back', async (t) => {
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); m.rust('Developer/b'); let looks = 0; const run = m.run;
  // The last look comes after the folders were set aside: the file is then found under its new name.
  const r = await press(m, { run: async (cmd, args, o) => { if (cmd === '/usr/sbin/lsof' && ++looks > 1) { const aside = readdirSync(m.home).find((n) => n.startsWith('.kingmaker-make-room-')); const held = [...tree(m.at(aside)).keys()].filter((p) => p.endsWith('made.o')).map((p) => join(m.at(aside), p)); m.open = held.slice(0, 1); } return run(cmd, args, o); } });
  assert.equal(r.gone.filter((p) => p.startsWith('Developer/')).length, 4, 'one project went'); assert.equal(r.other.length, 0, 'the other is back exactly as it was'); assert.ok(r.gone.includes('.npm/_cacache'));
  for (const how of ['blind', 'noDisks', 'blindToPrograms']) { const b = mac(t); b.npmCache(); b[how] = true; assert.deepEqual([(await press(b)).gone, b.asked.length], [[], 0], `${how}: when macOS cannot say, nothing is even offered`); }
  const self = mac(t); self.npmCache(); self.rust('Developer/a'); self.ownOpen = [self.at('.npm/_cacache/index-v5'), self.at('Developer/a/target/debug/deps')]; assert.equal((await press(self)).gone.length, 5, 'what this script has open itself does not count');
});

test('what cannot go back, because its place was taken again, is kept and it is said where', async (t) => {
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); let looks = 0; const run = m.run, deps = 'Developer/a/target/debug/deps';
  const aside = () => readdirSync(m.home).find((n) => n.startsWith('.kingmaker-make-room-'));
  const r = await press(m, { run: async (cmd, args, o) => { if (cmd === '/usr/sbin/lsof' && ++looks > 1) { m.put(`${deps}/new.o`, 'a new build'); m.open = [m.at(deps)]; } return run(cmd, args, o); } });
  assert.equal(readFileSync(m.at(`${deps}/new.o`), 'utf8'), 'a new build', 'the new one is not touched'); assert.ok([...tree(m.at(aside())).values()].includes(tree(m.home).get(`${deps}/new.o`)) === false && [...tree(m.at(aside())).keys()].some((p) => p.endsWith('tool-1/made.o')), 'the old one is kept');
  assert.match(readFileSync(m.at('make-room-list.txt'), 'utf8'), new RegExp(`is open\\. It is now in ~/${aside().replace('.', '\\.')}, and agreed\\.jsonl there says where it was`)); assert.ok(r.gone.includes('.npm/_cacache'));
  assert.match(readFileSync(join(m.at(aside()), 'agreed.jsonl'), 'utf8'), /target\/debug\/deps/);
});

test('what lies on another disk or belongs to another account stays', async (t) => {
  for (const [how, says] of [[{ disk: 1 }, /on another disk/], [{ uid: 987_654 }, /belongs to another account/]]) { const m = mac(t); m.npmCache(); m.rust('Developer/a'); assert.deepEqual((await press(m, how)).gone, []); m.said.length = 0; await m.go({ ...how, look: true }); assert.match(m.text(), says); }
});

test('a text file of the owner with the same name as the list is not replaced', async (t) => {
  const m = mac(t, { answers: ['Show the list', 'Make room'] }); m.npmCache(); m.put('make-room-list.txt', 'things to do'); await m.go(); assert.equal(readFileSync(m.at('make-room-list.txt'), 'utf8'), 'things to do'); assert.match(m.text(), /~\/make-room-list-2\.txt/);
  const l = mac(t); l.npmCache(); l.put('Documents/diary.txt', 'dear diary'); symlinkSync(l.at('Documents/diary.txt'), l.at('make-room-list.txt')); await l.go(); assert.equal(readFileSync(l.at('Documents/diary.txt'), 'utf8'), 'dear diary', 'nor written through a link');
});

test('small things are counted, not offered', async (t) => {
  const m = mac(t); m.npmCache(); m.weigh('.npm/_cacache', 0.02); await m.go({ look: true, worth: 50e6 }); assert.match(m.text(), /1 more could go, but each is smaller than 50 MB/); assert.match(m.text(), /Nothing\./);
});

test('a folder that is swapped in the very last moment is put back, and nothing is written over', async (t) => {
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); const deps = m.at('Developer/a/target/debug/deps'); let swapped = false;
  const r = await press(m, { move: (from, to) => { if (from === deps && !swapped) { swapped = true; renameSync(deps, m.at('Developer/first')); put(join(deps, 'mine.txt'), 'mine'); } renameSync(from, to); } });
  assert.equal(readFileSync(join(deps, 'mine.txt'), 'utf8'), 'mine', 'what was not agreed to is back in its place'); assert.ok(existsSync(m.at('Developer/first/tool-1/made.o'))); assert.deepEqual(r.gone.filter((p) => p !== 'Developer/a/target/debug/deps/tool-1'), ['.npm/_cacache']);
  const z = mac(t), app = z.app('Developer/n/Kingmaker.app', { hash: 'c'.repeat(40) }), zip = `${app}.notarize.zip`, run = z.run; z.npmCache(); writeFileSync(zip, zipOf(app)); let looks = 0;
  await press(z, { run: async (cmd, args, o) => { if (cmd === '/usr/sbin/lsof' && ++looks > 1) { writeFileSync(zip, 'a new one'); z.open = [zip]; } return run(cmd, args, o); } }); assert.equal(readFileSync(zip, 'utf8'), 'a new one');
});

test('one thing that cannot be removed does not stop the others', async (t) => {
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); m.put('.cache/uv/CACHEDIR.TAG'); m.uvBusy = true;
  const r = await press(m, { move: (from, to) => { if (from.endsWith('/deps')) throw Object.assign(Error('EPERM: operation not permitted'), { code: 'EPERM' }); renameSync(from, to); } });
  assert.deepEqual([r.gone, r.other], [['.npm/_cacache'], []], 'a project is taken whole or not at all'); assert.match(m.text(), /2 of these changed or could not be removed/); assert.match(readFileSync(m.at('make-room-list.txt'), 'utf8'), /macOS did not allow it/);
});

test('a run that was cut off is finished the next time, and only with what was agreed to', async (t) => {
  const m = mac(t); m.npmCache(); m.rust('Developer/a'); const before = tree(m.home); let looks = 0, stuck; const cut = new Promise((r) => { stuck = r; }), run = m.run;
  m.go({ run: (cmd, args, o) => { if (cmd === '/usr/sbin/lsof' && ++looks > 1) { stuck(); return new Promise(() => {}); } return run(cmd, args, o); } }); await cut;
  const aside = readdirSync(m.home).find((n) => n.startsWith('.kingmaker-make-room-')); assert.ok(aside, 'the first run was cut off with the folders set aside');
  const busy = m.programs; m.programs = ['node /x/make-room.mjs']; assert.equal(await m.go({ look: true }), 0); assert.match(m.text(), /still at work in another window/); m.programs = busy;
  const strange = mac(t); strange.npmCache(); strange.put('.kingmaker-make-room-Abc123/1/mine.txt'); assert.deepEqual((await press(strange)).gone, ['.npm/_cacache'], 'a folder that only has the name stays');
  const first = m.at(`${aside}/1`); renameSync(first, m.at('was-1')); put(join(first, 'mine.txt'), 'mine'); m.answers = ['Make room']; const other = await press(m); assert.deepEqual(other.gone, [], 'something else lies there now, so nothing of it goes'); rmSync(first, { recursive: true }); renameSync(m.at('was-1'), first);
  m.asked.length = 0; m.answers = ['Show the list', 'Make room']; await m.go(); assert.match(m.lists.at(-1), /_cacache/, 'the list says where it came from');
  assert.deepEqual(changes(before, tree(m.home)).gone, ['.npm/_cacache', ...CUTS.map((c) => `Developer/a/target/debug/${c}`)].sort()); assert.ok(!existsSync(m.at(aside)));
});

test('only as much as makes sense is offered: the safest first, and the home folder is searched only when that is not enough', async (t) => {
  const m = mac(t, { answers: ['Stop'] }); plantEverything(m); m.weigh('.npm/_cacache', 20); m.weigh('Library/Caches/Homebrew/downloads', 9); await m.go();
  assert.equal(m.asked[0][0].split('\n').filter((l) => /^\d+ GB {2}/.test(l)).length, 1); assert.match(m.asked[0][0], /More could go, but this is enough\./); assert.ok(!m.ran.some((l) => l.startsWith('git ')), 'no project was opened for it');
  const none = mac(t); assert.equal(await none.go(), 1); assert.equal(none.asked.length, 0); assert.match(none.text(), /Nothing was found that can go\./);
  const few = mac(t, { answers: ['Make room', 'Make room'], gain: 0.1 }); plantEverything(few); few.weigh('.npm/_cacache', 40); const r = await press(few);
  assert.equal(few.asked.length, 2, 'less came back than hoped, so the rest is offered'); assert.match(few.asked[1][0], /^That was not quite enough: 8 GB is free now\./); assert.ok(r.gone.includes('Projects/site/node_modules'));
});

test('newer build leftovers are offered only when nothing else is enough, and it is said', async (t) => {
  const plant = (m) => { m.npmCache(); m.rust('Developer/new'); for (const c of CUTS) m.touch(`Developer/new/target/debug/${c}/tool-1`, Date.now() + 35 * DAY); };
  const m = mac(t, { answers: ['Stop'] }); plant(m); await m.go(); assert.match(m.asked[0][0], /used in the last two weeks/i);
  const enough = mac(t, { answers: ['Stop'] }); plant(enough); enough.rust('Developer/old'); enough.weigh('Developer/old/target/debug/deps', 30); await enough.go(); assert.doesNotMatch(enough.asked[0][0], /last two weeks/i);
});

test('it says the space that was measured, not the sum of the sizes', async (t) => {
  const m = mac(t, { gain: 0.5, snapshots: 'Snapshots for disk /:\ncom.apple.TimeMachine.2026-12-25-080000.local' }); m.npmCache(); m.weigh('.npm/_cacache', 40); await m.go();
  assert.match(m.text(), /✓ 24 GB is free now\. It was 4 GB\./); assert.doesNotMatch(m.text(), /40 GB/);
  const held = mac(t, { gain: 0.1, snapshots: 'com.apple.TimeMachine.2026-12-25-080000.local' }); held.npmCache(); held.weigh('.npm/_cacache', 40); await held.go(); assert.match(held.text(), /snapshot/);
});

test('when it is not enough it says how much is missing and names the three biggest things it left alone', async (t) => {
  const m = mac(t, { swap: 'total = 3072.00M  used = 2100.00M  free = 972.00M  (encrypted)' }); m.npmCache(); m.installed();
  for (const [p, gb] of [['a', 5], ['b', 7], ['c', 2], ['d', 9]]) { m.app(`Developer/${p}/Kingmaker.app`, { hash: 'c'.repeat(40), version: '4.6.2' }); m.weigh(`Developer/${p}/Kingmaker.app`, gb); }
  const kept = put(join(m.apps, '.Kingmaker.before.app', 'Contents', 'a')); m.sizes.set(join(m.apps, '.Kingmaker.before.app'), 6); m.put('Library/Application Support/org.ronininc.launcher/downloads/v4.6.3/a');
  const code = await m.go(), text = m.text();
  assert.equal(code, 1); assert.match(m.asked[0][0], /not enough by itself/); assert.match(text, /5 GB is free now\. It was 4 GB\./); assert.match(text, /15 GB is still missing/);
  const named = [...text.matchAll(/^ {2}(\d+) GB {2}(\S+)/gm)].map((x) => [Number(x[1]), x[2]]); assert.deepEqual(named, [[9, '~/Developer/d/Kingmaker.app'], [7, '~/Developer/b/Kingmaker.app'], [6, join(m.apps, '.Kingmaker.before.app')]]);
  assert.ok(existsSync(kept)); assert.match(text, /[Rr]estart.*3 GB/); assert.match(text, /Trash/);
  m.said.length = 0; m.npmCache(); m.answers = [async () => { await new Promise((r) => setTimeout(r, 100)); return 'Stop'; }]; await m.go(); assert.match(m.text(), /9 GB {2}~\/Developer\/d/, 'also after a stop, when it was measured while the window was open');
});

test('with enough room there is no window, only the next step', async (t) => {
  const m = mac(t, { free: 23 }); plantEverything(m); const r = await press(m); assert.deepEqual([r.code, r.gone, r.other, m.asked.length], [0, [], [], 0]); assert.match(m.text(), /23 GB is free/);
});

test('it ends with the exact line that starts the build, for the folder the release is made in', async (t) => {
  const maker = (m, rel) => m.repo(rel, { 'package.json': '{"version":"4.6.4"}', 'scripts/mac-release.mjs': '', '.gitignore': 'dist/\nnode_modules\n' }), line = (m) => /^ *(cd .*)$/m.exec(m.text())?.[1];
  const m = mac(t, { free: 23 }); maker(m, 'making'); maker(m, 'older'); put(m.at('older/.git/FETCH_HEAD')); m.touch('older/.git/FETCH_HEAD', 0); put(m.at('making/.git/FETCH_HEAD')); await m.go();
  assert.equal(line(m), 'cd ~/making && node scripts/mac-release.mjs build', 'the one that asked the server last');
  m.said.length = 0; await m.go({ cwd: m.at('older/scripts') }); assert.equal(line(m), 'cd ~/older && node scripts/mac-release.mjs build', 'the one Terminal is in');
  git(m.at('older'), 'checkout', '-qb', 'idea'); m.said.length = 0; await m.go({ cwd: m.at('older/scripts') }); assert.equal(line(m), 'cd ~/making && node scripts/mac-release.mjs build', 'but not when that one is not on main');
  const odd = mac(t, { free: 23 }); maker(odd, 'my release\'s folder'); await odd.go(); assert.equal(execFileSync('/bin/sh', ['-c', `${line(odd).replace('&& node scripts/mac-release.mjs build', '&& pwd')}`], { encoding: 'utf8' }).trim(), odd.at('my release\'s folder'), 'a line that can be pasted');
  const none = mac(t, { free: 23 }); await none.go(); assert.match(none.text(), /node scripts\/mac-release\.mjs build/);
  const own = mac(t); own.npmCache(); own.installed(); maker(own, 'making'); own.app('making/dist/old/Kingmaker.app'); assert.deepEqual((await press(own)).gone, ['.npm/_cacache'], 'nothing is taken from the folder the release is made in');
});

test('it is for a Mac, for its owner and without sudo', async (t) => {
  for (const [how, says] of [[{ platform: 'linux' }, /Mac/], [{ root: true }, /sudo/]]) { const m = mac(t); m.npmCache(); const before = tree(m.home); assert.equal(await m.go(how), 1); assert.match(m.text(), says); assert.deepEqual(changes(before, tree(m.home)), { gone: [], other: [] }); }
});

test('where nothing may ever be taken from', () => {
  const home = '/Users/someone', no = (p) => forbidden(p.startsWith('/') ? p : join(home, p), home);
  for (const p of ['/', '/Users', home, '/Applications/Kingmaker.app', '/Volumes/Disk/target', '/Users/someone-else/x/target', 'Developer', 'Documents', '.ssh/x', '.codex/worktrees/a/target', '.claude/a/node_modules', '.config/a/target', '.kingmaker/a/target', 'Developer/a/.keys/target', 'Developer/two\nlines/target', 'Developer/back\\slash/target', '.npm', '.npm/_npx', '.npm/_cacache-old', '.cargo', '.cargo/bin', '.cache', '.cache/huggingface/hub', '.ollama/models', 'go/pkg', 'go/bin', 'Library', 'Library/Caches', 'Library/Caches/Homebrew', 'Library/Caches/llama.cpp', 'Library/Application Support/a/target', 'Library/Developer/Xcode/Archives/a', 'Library/Developer/Xcode/DerivedData', 'Applications/Kingmaker.app', 'Pictures/a/target', 'Developer/Kingmaker.app/Contents/Resources/node_modules', 'Developer/a/identity/target', 'Developer/keys/a/target', 'Developer/a/backups/node_modules']) assert.ok(no(p), p);
  for (const p of ['Developer/a/target/debug/deps', 'Documents/a/b/node_modules', 'Developer/a/Kingmaker.app', '.npm/_cacache', 'go/pkg/mod', '.cache/uv', 'Library/Caches/Homebrew/downloads', 'Library/Caches/go-build/0a']) assert.equal(no(p), null, p);
});

test('it asks for as much room as "check" does in the folder the release is made in', async (t) => {
  const asks = async (source, { installed = true, folder = true } = {}) => {
    const m = mac(t, { answers: ['Stop'] }); m.npmCache(); if (installed) m.installed(); if (folder) m.repo('making', { 'scripts/mac-release.mjs': source });
    await m.go(); return Number(/Building Kingmaker needs about (\d+) GB/.exec(m.asked[0][0])[1]);
  };
  assert.equal(await asks('const FREE_GB = 20;\n'), 20, 'an older release script has a fixed number'); assert.equal(await asks('', { folder: false }), 20, 'nothing known: the most it ever was');
  assert.deepEqual([await asks('// works it out'), await asks('// works it out', { installed: false })], [12, 16], 'newer ones work it out: less when a Kingmaker is in Applications');
  // And that is what this very checkout asks for, whichever of the two it is.
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8'), source = read('../scripts/mac-release.mjs'), fixed = /const FREE_GB = (\d+);/.exec(source)?.[1];
  const said = /About (\d+) GB free, or (\d+) on a Mac that has no Kingmaker in Applications/.exec(read('../docs/OWNER-MAC-RELEASE.md'));
  assert.ok(fixed || said, 'the release guide says it differently now: make NEED_GB in make-room.mjs say the same as "check"');
  assert.deepEqual([await asks(source), await asks(source, { installed: false })], fixed ? [Number(fixed), Number(fixed)] : said.slice(1).map(Number));
});

test('one file is all it takes: fetched alone, it starts and says what it is for', (t) => {
  const d = mkdtempSync(join(tmpdir(), 'km-make-room-alone-')), copy = join(d, 'make-room.mjs'); t.after(() => rmSync(d, { recursive: true, force: true })); copyFileSync(SCRIPT, copy);
  for (const [, from] of readFileSync(SCRIPT, 'utf8').matchAll(/^import .* from '([^']+)'/gm)) assert.match(from, /^node:/);
  const start = (...args) => spawnSync(process.execPath, [copy, ...args], { cwd: d, encoding: 'utf8', env: { ...process.env, HOME: d }, timeout: 120_000 });
  const wrong = start('--delete-all'); assert.equal(wrong.status, 2); assert.match(wrong.stderr, /usage/);
  const r = start('--look'); if (process.platform !== 'darwin' || process.getuid() === 0) assert.equal(r.status, 1); assert.match(r.stdout, /Mac/); assert.deepEqual(readdirSync(d), ['make-room.mjs']);
});

test('only the words on the buttons are an answer', async () => {
  const says = (r) => askInWindow('text', { run: async () => r });
  assert.equal(await says({ ok: true, out: 'Make room\n', err: '' }), 'go'); assert.equal(await says({ ok: true, out: 'Show the list', err: '' }), 'list');
  for (const r of [{ ok: true, out: 'Stop', err: '' }, { ok: false, out: 'Make room', err: '' }, { ok: false, out: '', err: 'User canceled. (-128)' }, { ok: true, out: 'make room', err: '' }]) assert.equal(await says(r), 'stop');
  assert.equal(await says({ ok: false, out: '', err: 'execution error: No user interaction allowed. (-1713)' }), 'no window');
});

// From here on with real tools. On Linux the ones that both have: lsof, ps, mount, du and git.
const onMac = { skip: process.platform !== 'darwin' && 'needs a Mac' }, onGitHubsMac = { skip: onMac.skip || (process.env.RUNNER_ENVIRONMENT !== 'github-hosted' && 'only on GitHub\'s own Mac') }, tool = (cmd) => (process.platform === 'darwin' ? cmd : basename(cmd));
const real = (t) => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'km-make-room-real-'))); t.after(() => { if (onMac.skip === false) spawnSync('/usr/bin/chflags', ['-R', 'nouchg', d]); rmSync(d, { recursive: true, force: true }); }); return d; };
const say = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** A whole run with every real tool but the window. */
async function realRun(home, extra = {}) {
  const said = [], run = (cmd, args, o) => { if (cmd === '/usr/bin/osascript') return Promise.resolve({ ok: true, code: 0, out: 'Make room', err: '' }); assert.notEqual(cmd, '/usr/bin/open'); return shell(tool(cmd), args, o); };
  const code = await makeRoom({ home, applications: [join(home, 'Applications')], run, print: (x) => said.push(x), now: () => Date.now() + 40 * DAY, need: 1e6, worth: 1, platform: 'darwin', root: false, cwd: home, script: join(home, 'x.mjs'), wait: async () => {}, ...extra });
  return { code, said: said.join('\n') };
}
const realRust = (home, name) => { const d = join(home, 'Developer', name); put(join(d, 'Cargo.toml')); put(join(d, 'target', 'CACHEDIR.TAG'), CARGO); put(join(d, 'target', '.rustc_info.json'), '{}'); for (const c of CUTS) put(join(d, 'target', 'debug', c, 'x', 'made.o'), 'm'.repeat(2_000_000)); return join(d, 'target', 'debug'); };

test('with real tools: a folder with an open file stays, a plain one goes, and this program is no obstacle to itself', { skip: process.platform !== 'darwin' && spawnSync('lsof', ['-v']).error && 'needs lsof' }, async (t) => {
  const home = real(t), held = realRust(home, 'held'), inside = realRust(home, 'inside'), free = realRust(home, 'free'), start = (cmd, args, cwd) => { const p = spawn(cmd, args, { stdio: 'ignore', cwd, detached: true }); t.after(() => process.kill(-p.pid)); };
  // Started through a shell, so that they are not children of this program: those do not count.
  start('/bin/sh', ['-c', 'tail -f "$0" & wait', join(held, 'deps', 'x', 'made.o')]); start('/bin/sh', ['-c', 'sleep 60 & wait'], join(inside, 'build')); await new Promise((r) => setTimeout(r, 500));
  const r = await realRun(home), there = (d) => CUTS.map((c) => existsSync(join(d, c, 'x', 'made.o')));
  assert.deepEqual([there(held), there(inside), there(free)], [[true, true, true, true], [true, true, true, true], [false, false, false, false]], r.said);
  assert.deepEqual(readdirSync(home).sort(), ['Developer', 'make-room-list.txt']); assert.match(readFileSync(join(home, 'make-room-list.txt'), 'utf8'), /Something in it is open\. \(2\)/);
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
  assert.deepEqual(['old', 'twin', 'zipped'].map((n) => existsSync(join(home, 'Developer', n, 'Kingmaker.app'))), [false, true, false], r.said); assert.ok(existsSync(join(home, 'Applications/Kingmaker.app'))); assert.ok(!existsSync(`${zipped}.notarize.zip`)); assert.ok(!readdirSync(home).some((n) => n.startsWith('.kingmaker')));
});

test('on a Mac: a locked file is not forced, the rest goes, and it is said', onMac, async (t) => {
  const home = real(t), locked = realRust(home, 'locked'), free = realRust(home, 'free'), file = join(locked, 'deps', 'x', 'made.o'); say('/usr/bin/chflags', 'uchg', file);
  const r = await realRun(home); assert.ok(!existsSync(join(free, 'deps')), r.said); assert.match(r.said, /1 of these changed or could not be removed/);
  const aside = readdirSync(home).find((n) => n.startsWith('.kingmaker-make-room-')); assert.ok(aside && [...tree(join(home, aside)).keys()].some((p) => p.endsWith('x/made.o')), 'the locked file is still there'); assert.match(readFileSync(join(home, 'make-room-list.txt'), 'utf8'), /macOS did not allow it/);
});

test('on a Mac: the script of the window compiles', onMac, async (t) => {
  const script = []; await askInWindow('text', { run: async (cmd, args) => { script.push(cmd, ...args); return { ok: true, code: 0, out: '', err: '' }; } }); assert.equal(script[0], '/usr/bin/osascript');
  say('/usr/bin/osacompile', '-o', join(real(t), 'window.scpt'), '-e', script[2]);
});

test('on GitHub\'s Mac: the window itself comes up, and when nobody answers it that is not a yes', onGitHubsMac, async () => {
  const last = ' cancel button (item 3 of argv)', run = (cmd, args) => shell(cmd, args.map((a) => a.replace(last, `${last} giving up after 2`)), { timeout: 60_000 });
  const answer = await askInWindow('This window closes by itself.', { run }); assert.ok(['stop', 'no window'].includes(answer), answer);
});

test('on GitHub\'s Mac: the list for that computer itself can be made', onGitHubsMac, async () => {
  const said = [], code = await makeRoom({ look: true, print: (x) => said.push(x) }); assert.equal(code, 0); assert.match(said.join('\n'), /WHAT CAN GO/); console.log(said.join('\n'));
});

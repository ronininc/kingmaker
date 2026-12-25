// scripts/make-room.mjs on a real Mac, with real leftovers: npm, Homebrew, pip, Go, cargo (the newest and an older one) and
// Xcode fill a home folder of their own, beside a published Kingmaker from GitHub and everything that has to stay. Every tool
// the script asks is the real one; only the window is answered here, and the clock is put 40 days ahead, because everything
// was made a minute ago. Then: what is gone, what is still there byte for byte, and is the free space it says the real one?
//
//   node test/make-room-mac.proof.mjs        needs a Mac, about 15 GB, and gh. GitHub runs it: Actions, Make room proof.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { CARGO_NAMES, askInWindow, makeRoom, shell } from '../scripts/make-room.mjs';

if (process.platform !== 'darwin') { console.error('This proof needs a Mac.'); process.exit(2); }
const began = Date.now(), step = (text) => console.log(`\n== ${text} (${Math.round((Date.now() - began) / 1000)} s)`), done = (text) => console.log(`✓ ${text}`);
/** One thing that has to be so. What is not is said, and the rest is looked at all the same: a Mac is not free every day. */
const failed = [], check = async (text, look) => { try { await look(); done(text); } catch (error) { failed.push(text); console.log(`✗ ${text}\n${String(error.stack ?? error).slice(0, 3000)}`); } };
const SAMPLE = '4 GB is free on this Mac. Building Kingmaker needs about 12 GB.\n\nPress "Make room" to remove it.';
const real = homedir(), box = mkdtempSync(join(real, 'make-room-proof-')), home = join(box, 'home'), at = (rel) => join(home, rel), DAY = 86_400_000, VERSION = '4.5.3';
const free = () => { const s = statfsSync(box); return s.bavail * s.bsize; }, pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const put = (rel, text = 'x') => { const p = at(rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); return p; };
// Every tool works in that home folder, and keeps its downloads there.
Object.assign(process.env, { GOPATH: at('go'), GOCACHE: at('Library/Caches/go-build'), GOFLAGS: '', GOTOOLCHAIN: 'local', CARGO_HOME: at('.cargo'), CARGO_INCREMENTAL: '1', PIP_CACHE_DIR: at('Library/Caches/pip'), npm_config_cache: at('.npm'), HOMEBREW_CACHE: at('Library/Caches/Homebrew'), HOMEBREW_NO_AUTO_UPDATE: '1' });
const sh = (script, { cwd = home, env = {} } = {}) => { const r = spawnSync('/bin/bash', ['-c', `set -eo pipefail; ${script}`], { cwd, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, ...env } }); if (r.status !== 0) throw new Error(`${script.slice(0, 200)}\nended with ${r.status ?? r.signal}\n${r.stdout}${r.stderr}`); return r.stdout.trim(); };
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@a', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** A project that is saved, and as far as git knows also on a server. */
const saved = (dir, url = 'https://git.example.com/a.git') => { git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'work'); git(dir, 'remote', 'add', 'origin', url); git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); return dir; };
function tree(root) {
  const all = new Map(); (function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n), s = lstatSync(p); if (n === 'card') all.set(relative(root, p), 'another disk'); else if (s.isDirectory()) { all.set(relative(root, p), 'folder'); walk(p); } else all.set(relative(root, p), s.isSymbolicLink() ? `link to ${readlinkSync(p)}` : s.size > 5e7 ? `${s.size} ${s.mtimeMs}` : createHash('sha256').update(readFileSync(p)).digest('hex')); } })(root); return all;
}

try {
  step('real leftovers');
  mkdirSync(at('Projects/site'), { recursive: true }); mkdirSync(at('Developer'), { recursive: true });
  put('Projects/site/.gitignore', 'node_modules\n'); sh('npm init -y >/dev/null; npm install --no-audit --no-fund semver@7.7.2 rimraf@6.0.1', { cwd: at('Projects/site') }); saved(at('Projects/site')); appendFileSync(at('Projects/site/node_modules/semver/index.js'), '// my own fix\n');
  sh('brew fetch jq'); sh('dd if=/dev/urandom of=big bs=1m count=2500 2>/dev/null'); const big = `Library/Caches/Homebrew/downloads/${'0123456789abcdef'.repeat(4)}--big--1.0.tar.gz`; renameSync(at('big'), at(big));
  sh('python3 -m pip download -q --no-deps -d "$OUT" six idna', { env: { OUT: join(box, 'wheels') } });
  put('Developer/gopher/go.mod', 'module example.com/gopher\n\ngo 1.21\n'); put('Developer/gopher/main.go', 'package main\n\nimport (\n\t"fmt"\n\t"github.com/BurntSushi/toml"\n\t"rsc.io/quote"\n)\n\nfunc main() { var x struct{ A int }; toml.Decode("A = 7", &x); fmt.Println(quote.Hello(), x.A) }\n'); sh('go mod tidy; go run . ; go build -o gopher .', { cwd: at('Developer/gopher') });
  const crate = (name) => { put(`Developer/${name}/Cargo.toml`, '[package]\nname = "my-tool"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\nserde_json = "1"\n'); put(`Developer/${name}/build.rs`, 'fn main() { let o = std::env::var("OUT_DIR").unwrap(); std::fs::write(format!("{o}/made.rs"), "pub const N: u32 = 7;").unwrap(); }'); put(`Developer/${name}/src/main.rs`, 'include!(concat!(env!("OUT_DIR"), "/made.rs"));\nfn main() { println!("{}", serde_json::json!({ "n": N })); }\n#[test] fn t() { assert_eq!(N, 7); }\n'); put(`Developer/${name}/examples/show.rs`, 'fn main() {}'); put(`Developer/${name}/.gitignore`, 'target\n'); return at(`Developer/${name}`); };
  const older = '1.90.0'; sh(`rustup toolchain install ${older} --profile minimal --no-self-update 2>&1 | tail -1`, { env: { CARGO_HOME: join(real, '.cargo') } });
  for (const [name, which] of [['rust', ''], ['rust-older', `+${older}`]]) { const d = crate(name); sh(`cargo ${which} build -q; cargo ${which} test -q --no-run; cargo ${which} build -q --release`, { cwd: d }); saved(d); }
  console.log(sh('cargo --version; ls -a Developer/rust/target/debug Developer/rust-older/target/debug'));
  put('xc/Package.swift', '// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "Demo", platforms: [.macOS(.v14)], products: [.library(name: "Demo", targets: ["Demo"])], targets: [.target(name: "Demo")])\n'); put('xc/Sources/Demo/a.swift', 'public let a = 1\n');
  sh('xcodebuild build -quiet -scheme Demo -destination "platform=macOS,arch=arm64" 2>/dev/null', { cwd: at('xc') }); const DERIVED = 'Library/Developer/Xcode/DerivedData', derived = readdirSync(join(real, DERIVED)).find((n) => /^xc-[a-z]{28}$/.test(n) && sh(`plutil -extract WorkspacePath raw -o - "${join(real, DERIVED, n, 'info.plist')}"`) === at('xc')); mkdirSync(at(DERIVED), { recursive: true }); renameSync(join(real, DERIVED, derived), at(`${DERIVED}/${derived}`));
  done('npm, Homebrew, pip, Go, two versions of cargo and Xcode have left what they leave');

  step(`Kingmaker ${VERSION} from GitHub`);
  const parts = at(`Library/Caches/Kingmaker Installer/v${VERSION}/parts`), dmg = `Kingmaker-Installer-v${VERSION}.dmg`; mkdirSync(parts, { recursive: true }); mkdirSync(at('Applications'));
  /** File by file, and once more when the connection breaks: it is 3 GB. */
  const fetched = (dir, like) => { for (const name of sh(`gh api repos/ronininc/kingmaker/releases/tags/v${VERSION} --jq ".assets[].name"`).split('\n').filter((n) => like.test(n))) for (let n = 1; ; n++) try { sh(`gh release download v${VERSION} --repo ronininc/kingmaker --dir "${dir}" --clobber --pattern "${name}"`); break; } catch (error) { if (n === 5) throw error; console.log(`${name} once more: ${error.message.trim().split('\n').at(-1)}`); } };
  fetched(parts, /\.tar\.gz\.part\d+$/); sh(`cat "${parts}"/*.part* | tar -xzf - -C Applications`);
  const shipped = at('Developer/shipped'); put('Developer/shipped/.gitignore', 'dist/\n'); saved(shipped, 'https://github.com/ronininc/kingmaker.git'); mkdirSync(join(shipped, 'dist')); fetched(join(shipped, 'dist'), new RegExp(`^${dmg.replaceAll('.', '\\.')}$`)); put('Developer/shipped/dist/notes.json', '{}');
  const clone = (rel) => { mkdirSync(dirname(at(rel)), { recursive: true }); const before = free(); sh(`/bin/cp -cRp Applications/Kingmaker.app "${at(rel)}"`); return before - free(); };
  const took = clone('Developer/old/Kingmaker.app'); console.log(`a clone of it took ${(took / 1e9).toFixed(2)} GB`); clone('Developer/old-data/dist/Kingmaker.app'); put('Developer/old-data/server/data/kingmaker.db', 'mine'); clone('Developer/changed/Kingmaker.app'); appendFileSync(at('Developer/changed/Kingmaker.app/Contents/Resources/sol-ghost/package.json'), ' ');
  const own = 'Developer/own/Kingmaker.app'; mkdirSync(at(`${own}/Contents/MacOS`), { recursive: true }); cpSync('/usr/bin/true', at(`${own}/Contents/MacOS/Kingmaker`)); put(`${own}/Contents/Info.plist`, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Kingmaker</string><key>CFBundleIdentifier</key><string>com.ronininc.solghost</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>${VERSION}</string></dict></plist>`); put(`${own}/Contents/Resources/data`, 'd'.repeat(3e6)); sh(`codesign --force --sign - "${own}"; ditto -c -k --keepParent "${own}" "${own}.notarize.zip"`);

  step('things that have to stay');
  const dirs = (from) => ['debug', 'release'].flatMap((p) => ['build', 'deps', 'incremental', '.fingerprint'].map((n) => `${from}/target/${p}/${n}`)).filter((p) => existsSync(at(p)));
  const also = (name, more = () => {}) => { cpSync(at('Developer/rust'), at(`Developer/${name}`), { recursive: true, preserveTimestamps: true, verbatimSymlinks: true }); more(at(`Developer/${name}`)); };
  also('unsaved', (d) => appendFileSync(join(d, 'src/main.rs'), '// more\n')); also('unpushed', (d) => git(d, 'commit', '-q', '--allow-empty', '-m', 'more')); also('second', (d) => { git(d, 'worktree', 'add', '-q', '--detach', at('Developer/second-folder')); appendFileSync(at('Developer/second-folder/src/main.rs'), '// more\n'); });
  also('box/tool'); put('Developer/box/release.pem', '-----BEGIN PRIVATE KEY-----\n'); also('noted', (d) => writeFileSync(join(d, 'target/debug/build/notes.txt'), 'mine')); also('locked', (d) => { const f = readdirSync(join(d, 'target/debug/build'), { recursive: true }).find((n) => /\/fingerprint\/.*\.json$/.test(n)); sh(`chflags uchg "${join(d, 'target/debug/build', f)}"`); });
  also('used', () => {}); put('Library/LaunchAgents/a.plist', `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>a</string><key>WorkingDirectory</key><string>${at('Developer/used')}</string></dict></plist>`); sh('plutil -convert binary1 Library/LaunchAgents/a.plist');
  also('open 🚀 café', () => {}); const held = spawn('/bin/sh', ['-c', 'exec 3< "$0"; sleep 600 & wait', at('Developer/open 🚀 café/src/main.rs')], { detached: true, stdio: 'ignore' });
  mkdirSync(at('Developer/linked')); put('Developer/linked/Cargo.toml'); renameSync(at('Developer/unsaved/target'), at('elsewhere')); symlinkSync(at('elsewhere'), at('Developer/linked/target')); cpSync(at('elsewhere'), at('Developer/unsaved/target'), { recursive: true, preserveTimestamps: true });
  for (const p of ['Documents/letter.txt', '.ssh/id_ed25519', '.ollama/models/blobs/sha256-1', 'Models/tiny.gguf', '.cache/uv/archive-v0/a/memory.sqlite3', '.cache/huggingface/hub/a.safetensors', 'Library/Application Support/sol-ghost/daemon.json', 'Library/Caches/pip/wheels/a/built-here.whl', 'go/bin/tool', '.cargo/bin/tool', '.npm/_npx/a/index.js']) put(p, 'mine');
  also('with-a-disk', (d) => { const where = join(d, 'target/debug/build/card'); mkdirSync(where); sh(`hdiutil create -quiet -size 30m -fs APFS -volname card "${join(box, 'card.dmg')}"; hdiutil attach -quiet -nobrowse -mountpoint "${where}" "${join(box, 'card.dmg')}"; echo keep > "${where}/photo.jpg"`); });
  done('unsaved work, a second folder, a key, data, a link, a lock, a service, an open file, another disk, models and more');

  const goes = [...dirs('Developer/rust'), ...dirs('Developer/rust-older'), '.npm/_cacache/content-v2', '.npm/_cacache/index-v5', 'Library/Caches/Homebrew/downloads', 'Library/Caches/pip/http-v2', 'go/pkg/mod', ...readdirSync(at('.cargo/registry/src')).map((n) => `.cargo/registry/src/${n}`), ...readdirSync(at('.cargo/registry/cache')).map((n) => `.cargo/registry/cache/${n}`),
    ...readdirSync(at('Library/Caches/go-build')).filter((n) => /^[0-9a-f]{2}$/.test(n)).map((n) => `Library/Caches/go-build/${n}`), ...['Build/Intermediates.noindex', 'Index.noindex'].map((n) => `${DERIVED}/${derived}/${n}`).filter((p) => existsSync(at(p))), relative(home, parts), 'Developer/old/Kingmaker.app', `${own}.notarize.zip`, `Developer/shipped/dist/${dmg}`].sort();
  const texts = [], said = []; let buttons = [], lists = 0;
  const run = async (cmd, args, options) => {
    if (cmd === '/usr/bin/osascript') { texts.push(args[2]); return { ok: true, code: 0, out: `${buttons.shift() ?? 'Stop'}\n`, err: '' }; }
    if (cmd === '/usr/bin/open') { lists += 1; return { ok: true, code: 0, out: '', err: '' }; } // the list itself is read below
    return shell(cmd, args, options);
  };
  const go = (more = {}) => makeRoom({ home, account: home, applications: [at('Applications')], run, worth: 1e4, now: () => Date.now() + 40 * DAY, cwd: home, script: at('make-room.mjs'), env: { KINGMAKER_RELEASE_SIGNING_KEY: '/key' }, print: (x) => { said.push(x); console.log(x.replace(/^(.{0,6000})[^]*$/, '$1')); }, live: { say() {}, clear() {} }, ...more });

  const filesIn = (rel) => readdirSync(at(rel), { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => relative(at(rel), join(e.parentPath, e.name)));
  await check('every file cargo made here is called what the script expects', () => assert.deepEqual(['rust', 'rust-older'].flatMap((n) => dirs(`Developer/${n}`)).flatMap((p) => filesIn(p).filter((f) => !CARGO_NAMES[basename(p)].test(f)).map((f) => `${p}/${f}`)), []));
  console.log(`databases of Xcode: ${filesIn(`${DERIVED}/${derived}`).filter((f) => /\.(db|mdb|sqlite3?)$/i.test(f)).join(', ') || 'none'}`);

  step('looking only');
  const before = tree(home), same = (list) => assert.deepEqual([...list], [...before], 'something changed'); await check('--look changes nothing', async () => { assert.equal(await go({ look: true }), 0); same(tree(home)); });

  step('"Stop", and then "Show the list" and "Make room"');
  buttons = ['Stop']; await check('"Stop" changes nothing', async () => { assert.equal(await go({ need: 1e6 }), 1); same(tree(home)); });
  await pause(3000); const start = free(), need = Math.ceil(start / 1e9) + 2; said.length = 0; texts.length = 0; lists = 0; buttons = ['Show the list', 'Make room']; const code = await go({ need }); await pause(3000); const end = free(), after = tree(home);
  const page = readFileSync(at('make-room-list.txt'), 'utf8'), left = page.split('LEFT ALONE')[1] ?? '', gone = [...before.keys()].filter((p) => !after.has(p)), top = gone.filter((p) => !gone.includes(dirname(p))).sort(); console.log(page);
  /** Is this thing in the list of what was left alone, below this reason? */
  const stays = (why, rel) => check(`${rel} stays: ${why.source}`, () => { let reason = ''; for (const line of left.split('\n')) { if (/^\S.* \(\d+\)$/.test(line)) reason = line; else if (line.endsWith(`  ~/${rel}`)) { assert.match(reason, why); return; } } assert.fail('it is not in the list'); });
  await check(`${goes.length} things are gone, and exactly the right ones`, () => assert.deepEqual({ goneToo: top.filter((p) => !goes.includes(p)), stillThere: goes.filter((p) => !top.includes(p)) }, { goneToo: [], stillThere: [] }));
  await check(`all other ${after.size - 1} files and folders are as they were`, () => assert.deepEqual([...after].filter(([p, v]) => before.get(p) !== v && p !== 'make-room-list.txt').map(([p]) => p), []));
  await check('the other disk is untouched', () => assert.equal(readFileSync(at('Developer/with-a-disk/target/debug/build/card/photo.jpg'), 'utf8'), 'keep\n'));
  await check('the window came twice, the list once', () => { assert.equal(lists, 1); assert.equal(texts.length, 2); assert.match(texts[0], new RegExp(`^${Math.floor(start / 1e9)} GB is free on this Mac\\.`)); });
  console.log(`measured here: ${(start / 1e9).toFixed(1)} GB before, ${(end / 1e9).toFixed(1)} GB after`);
  await check('the free space it says is the real one', () => { const [, now, was] = /✓ (\d+) GB is free now\. It was (\d+) GB\./.exec(said.join('\n')) ?? assert.fail('it does not say how much is free'); assert.ok(Math.abs(Number(now) - end / 1e9) < 1.2 && Math.abs(Number(was) - start / 1e9) < 1.2, `${was} and ${now}`); assert.ok(end - start > 2.5e9); assert.equal(code, 0); });
  for (const [why, what] of [[/not saved/, 'unsaved'], [/not saved/, 'second'], [/not pushed/, 'unpushed'], [/A key lies/, 'box/tool'], [/did not put there/, 'noted'], [/is locked/, 'locked'], [/starts from it/, 'used'], [/is open/, 'open 🚀 café'], [/another disk/, 'with-a-disk']]) await stays(why, `Developer/${what}/target`);
  for (const [why, what] of [[/keeps data/, 'old-data/dist'], [/seal is broken|cannot be downloaded/, 'changed'], [/cannot be downloaded/, 'own']]) await stays(why, `Developer/${what}/Kingmaker.app`);
  await check('the finished programs still start', () => { for (const name of ['rust', 'rust-older']) for (const p of ['debug', 'release']) assert.equal(sh(`./target/${p}/my-tool`, { cwd: at(`Developer/${name}`) }), '{"n":7}', `${name} ${p}`); assert.match(sh('./gopher', { cwd: at('Developer/gopher') }), /Hello, world\. 7/); });
  await check('and they can be built again', () => { sh('cargo build -q', { cwd: at('Developer/rust') }); sh('go build -o gopher .', { cwd: at('Developer/gopher') }); });

  step('the real window, with the list open in TextEdit');
  const list = join(real, 'make-room-list-proof.txt'); writeFileSync(list, page); sh(`open -e "${list}"`); await pause(4000);
  put('front.swift', 'import CoreGraphics\nfor w in (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as! [[String: Any]]) { let b = w["kCGWindowBounds"] as! [String: Any]; print("\\(w["kCGWindowOwnerName"] ?? "?") \\(b["Width"] ?? 0)x\\(b["Height"] ?? 0) layer \\(w["kCGWindowLayer"] ?? 0) number \\(w["kCGWindowNumber"] ?? 0)") }\n'); sh('xcrun swiftc -o front front.swift');
  put('letters.swift', 'import AppKit\nimport Vision\nlet picture = NSImage(contentsOfFile: CommandLine.arguments[1])!.cgImage(forProposedRect: nil, context: nil, hints: nil)!, ask = VNRecognizeTextRequest()\nask.usesLanguageCorrection = false\ntry VNImageRequestHandler(cgImage: picture).perform([ask])\nfor r in ask.results ?? [] { print(r.topCandidates(1)[0].string) }\n');
  const lettersIn = (picture) => { try { return sh(`[ -x letters ] || xcrun swiftc -o letters letters.swift; ./letters "${picture}"`); } catch (error) { console.log(error.message.slice(0, 2000)); return ''; } };
  for (const listed of [false, true]) {
    const last = 'cancel button (item 3 of argv)', shown = askInWindow(texts[0] ?? SAMPLE, { listed, run: (cmd, args) => shell(cmd, args.map((a) => a.replace(last, `${last} giving up after 6`)), { timeout: 60_000 }) }); await pause(3500);
    const windows = sh('./front').split('\n'), mine = windows.findIndex((w) => w.startsWith('osascript')), text = windows.findIndex((w) => w.startsWith('TextEdit')); console.log(`front to back: ${windows.slice(0, 6).join(' | ')}`);
    const pictures = process.env.PICTURES ?? box, picture = join(pictures, `window-${listed ? 'after' : 'before'}-the-list.png`), number = /number (\d+)/.exec(windows[mine])?.[1]; mkdirSync(pictures, { recursive: true });
    spawnSync('/usr/sbin/screencapture', ['-x', picture.replace('window', 'screen')]); const taken = number && spawnSync('/usr/sbin/screencapture', ['-x', '-o', `-l${number}`, picture]).status === 0 && existsSync(picture);
    const letters = taken ? lettersIn(picture) : ''; console.log(letters ? `what can be read in it:\n  ${letters.replaceAll('\n', '\n  ')}` : 'No picture of it could be read.');
    if (letters) await check('the whole text and all three buttons can be read', () => { for (const part of [/freeonthisMac/, /toremoveit/, /Stop/, /Showthelist/, /Makeroom/]) assert.match(letters.replace(/\s+/g, ''), part); }); // spaces are not read for certain
    const answer = await shown; await check('nobody pressed anything, and that is not a yes', () => assert.equal(answer, 'stop')); await check(`the window ${listed ? 'comes back in front of the list' : 'comes up in front of the list'}`, () => { assert.ok(mine >= 0, 'it is not there'); assert.ok(text < 0 || mine < text, 'it is behind the list'); });
  }
  spawnSync('killall', ['TextEdit']); rmSync(list, { force: true }); process.kill(-held.pid);
  console.log(failed.length ? `\n✗ Not as it should be: ${failed.join('; ')}` : `\n✓ make-room.mjs works on this Mac (${Math.round((Date.now() - began) / 1000)} s)`); process.exitCode = failed.length ? 1 : 0;
} finally {
  spawnSync('/bin/sh', ['-c', 'hdiutil detach -quiet -force "$1/Developer/with-a-disk/target/debug/build/card"; chflags -R nouchg "$1"; chmod -R u+w "$1"', 'sh', home]); chmodSync(box, 0o755); rmSync(box, { recursive: true, force: true });
}

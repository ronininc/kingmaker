// How a real Mac answers what make-room.mjs asks. For one look on one of GitHub's Macs; it proves nothing by itself.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const OUT = process.env.FACTS_OUT ?? join(tmpdir(), 'facts'), WORK = mkdtempSync(join(homedir(), 'facts-')); mkdirSync(OUT, { recursive: true });
const put = (path, text = 'x') => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };
const sh = (script, env = {}) => { const r = spawnSync('/bin/bash', ['-c', script], { cwd: WORK, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, ...env }, timeout: 600_000 }); return `${r.stdout ?? ''}${r.stderr ?? ''}${r.status ? `\n(ended with ${r.status ?? r.signal})` : ''}`.trim(); };
const free = () => { const s = statfsSync(WORK); return s.bavail * s.bsize; }, gb = (n) => `${(n / 1e9).toFixed(2)} GB`, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const began = Date.now(), only = process.argv.slice(2);
async function fact(name, look) {
  if (only.length && !only.includes(name)) return;
  console.log(`\n::group::${name} (${Math.round((Date.now() - began) / 1000)} s)`);
  try { const said = await look(); if (said !== undefined) console.log(typeof said === 'string' ? said : JSON.stringify(said, null, 1)); } catch (error) { console.log(`FAILED: ${error.stack}`); }
  console.log('::endgroup::');
}
const shape = (dir, depth = 9) => { const seen = new Map(); (function walk(d, n) { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory() && n < depth) walk(p, n + 1); else { const k = relative(dir, p).replace(/[0-9a-f]{40,}/g, 'HEX').replace(/[0-9a-f]{16}/g, 'H16').replace(/\/[0-9a-f]{2}(?=\/)/g, '/XX').replace(/^[0-9a-f]{2}\//, 'XX/').replace(/[0-9a-z]{22,28}(?=[./]|$)/g, 'B25'); seen.set(k, (seen.get(k) ?? 0) + 1); } } })(dir, 0); return [...seen].sort((a, b) => b[1] - a[1]).slice(0, 70).map(([k, n]) => `${String(n).padStart(6)} ${k}`).join('\n'); };

await fact('the machine', () => sh('sw_vers; uname -m; node --version; df -g / | tail -1; for t in cargo go brew pip3 uv npm gh xcodebuild git; do printf "%s " $t; command -v $t || echo none; done; id -un; echo "TERM=$TERM"; ls ~; ls ~/Library/Caches | head -40; ls ~/Library/Developer/Xcode 2>/dev/null; ls /Library/LaunchDaemons /Library/LaunchAgents ~/Library/LaunchAgents; ls -la /Library/LaunchDaemons | head -20'));
await fact('small answers', () => sh('tmutil listlocalsnapshots /; sysctl -n vm.swapusage; crontab -l; mount; launchctl managername'));
await fact('renaming a file changes its ctime', () => { const a = put(join(WORK, 'ct', 'a')), before = lstatSync(a).ctimeMs; execFileSync('/bin/sleep', ['1.2']); renameSync(a, join(WORK, 'ct', 'b')); const s = lstatSync(join(WORK, 'ct', 'b')); return { moved: s.ctimeMs - before, mtime: s.mtimeMs - before }; });
await fact('find sees locked files and read-only folders', () => { const d = join(WORK, 'locks'); put(join(d, 'free', 'a')); put(join(d, 'locked', 'a')); put(join(d, 'closed', 'a')); put(join(d, 'app', 'a')); sh(`chflags uchg locks/locked/a; chmod 555 locks/closed; chflags uappnd locks/app/a`); return sh(`for d in free locked closed app; do echo "$d: $(/usr/bin/find ${d}/$d '(' -flags +uchg,uappnd,schg,sappnd -o -type d ! -perm -0300 ')' -print -quit) ended $?"; done; ls -lO locks/locked; chflags -R nouchg,nouappnd locks; chmod -R u+w locks`); });
await fact('lsof and ps with unusual names', async () => {
  const d = join(WORK, 'Größe café 👩‍💻 o\u0308'), f = put(join(d, 'open file.txt')), p = spawn('/bin/sh', ['-c', 'tail -f "$0" & wait', f], { stdio: 'ignore', detached: true }); await sleep(700);
  const said = `${sh(`/usr/sbin/lsof -w -nP -F pRn | grep -a "facts-" | head`)}\n--- with LC_ALL\n${sh('LC_ALL=en_US.UTF-8 /usr/sbin/lsof -w -nP -F pRn | grep -a "facts-" | head')}\n--- ps\n${sh('LC_ALL=en_US.UTF-8 /bin/ps -axww -o pid= -o ppid= -o command= | grep -a "facts-" | grep -v grep | head -5')}`; process.kill(-p.pid); return `${said}\n--- as node reads the folder: ${JSON.stringify(readdirSync(WORK).filter((n) => /Gr/.test(n)).map((n) => [n, n === n.normalize('NFC')]))}`;
});
await fact('a clone and the free space', async () => { const a = join(WORK, 'clone', 'a'); mkdirSync(dirname(a)); sh('dd if=/dev/urandom of=clone/a bs=1m count=2000 2>/dev/null'); await sleep(3000); const one = free(); sh('/bin/cp -c clone/a clone/b'); await sleep(3000); const two = free(); unlinkSync(a); await sleep(6000); const three = free(); unlinkSync(join(WORK, 'clone', 'b')); const marks = []; for (let i = 0; i < 12; i++) { await sleep(1000); marks.push(gb(free() - three)); } return { cloneTook: gb(one - two), removingOneGave: gb(three - two), removingTheLastGave: marks }; });
await fact('cp -c onto a disk that cannot clone', () => sh('hdiutil create -quiet -size 60m -fs HFS+ -volname plain plain.dmg && hdiutil attach -quiet -nobrowse -mountpoint "$PWD/plain" plain.dmg; echo hello > small; /bin/cp -c small plain/small; echo "cp ended $?"; ls -la plain; mount | grep facts-; hdiutil detach -quiet "$PWD/plain"'));
await fact('a disk inside a folder', async () => { const inside = join(WORK, 'proj', 'build', 'card'); mkdirSync(inside, { recursive: true }); const said = sh(`hdiutil create -quiet -size 40m -fs APFS -volname card card.dmg && hdiutil attach -quiet -nobrowse -mountpoint "${inside}" card.dmg; echo keep > "${inside}/keep.txt"; mount | grep facts-`), dev = [lstatSync(dirname(inside)).dev, lstatSync(inside).dev]; sh(`hdiutil detach -quiet "${inside}"`); return `${said}\ndisk numbers around and inside: ${dev}`; });
await fact('names in a Rust build folder', () => {
  put(join(WORK, 'rs/Cargo.toml'), '[package]\nname = "demo-tool"\nversion = "0.1.0"\nedition = "2021"\nbuild = "build.rs"\n[lib]\nname = "demo_lib"\npath = "src/lib.rs"\ncrate-type = ["rlib", "cdylib", "staticlib"]\n[dependencies]\nserde = { version = "1", features = ["derive"] }\nitoa = "1"\n[profile.release]\ndebug = true\n');
  put(join(WORK, 'rs/build.rs'), 'fn main() { let o = std::env::var("OUT_DIR").unwrap(); std::fs::write(format!("{o}/made.rs"), "pub const N: u32 = 7;").unwrap(); }');
  put(join(WORK, 'rs/src/lib.rs'), 'include!(concat!(env!("OUT_DIR"), "/made.rs")); #[derive(serde::Serialize)] pub struct A { pub n: u32 }\n#[test] fn t() { assert_eq!(N, 7); }'); put(join(WORK, 'rs/src/main.rs'), 'fn main() { println!("{}", demo_lib::N); }'); put(join(WORK, 'rs/examples/show.rs'), 'fn main() {}'); put(join(WORK, 'rs/tests/whole.rs'), '#[test] fn a() {}');
  const said = sh('cd rs && cargo --version && cargo build -q && cargo test -q --no-run && cargo build -q --release && ls -la target target/debug target/release'); sh('tar -czf "$OUT/rust-names.txt.gz" -C . --files-from /dev/null; cd rs && find target -print > "$OUT/rust-names.txt"', { OUT });
  return `${said}\n${['debug', 'release'].map((p) => `== ${p}\n${shape(join(WORK, 'rs/target', p), 6)}`).join('\n')}`;
});
await fact('names Xcode uses', () => {
  put(join(WORK, 'xc/Package.swift'), '// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "Demo", platforms: [.macOS(.v14)], products: [.library(name: "Demo", targets: ["Demo"]), .executable(name: "demo-run", targets: ["DemoRun"])], targets: [.target(name: "Demo"), .executableTarget(name: "DemoRun", dependencies: ["Demo"]), .testTarget(name: "DemoTests", dependencies: ["Demo"])])\n');
  put(join(WORK, 'xc/Sources/Demo/a.swift'), 'public let a = 1\n'); put(join(WORK, 'xc/Sources/DemoRun/main.swift'), 'import Demo\nprint(a)\n'); put(join(WORK, 'xc/Tests/DemoTests/t.swift'), 'import XCTest\n@testable import Demo\nfinal class T: XCTestCase { func testA() { XCTAssertEqual(a, 1) } }\n');
  const said = sh('cd xc && xcodebuild -version && xcodebuild build-for-testing -quiet -scheme Demo-Package -destination "platform=macOS,arch=arm64" 2>&1 | tail -15; ls ~/Library/Developer/Xcode/DerivedData; D=$(ls -d ~/Library/Developer/Xcode/DerivedData/xc-* | head -1); plutil -p "$D/info.plist"; ls -la "$D" "$D"/Build "$D"/Build/Intermediates.noindex "$D"/Index.noindex; find "$D" -print > "$OUT/xcode-names.txt"', { OUT });
  const dd = join(homedir(), 'Library/Developer/Xcode/DerivedData'), one = existsSync(dd) && readdirSync(dd).find((n) => n.startsWith('xc-')); return `${said}\n${one ? shape(join(dd, one), 5) : ''}`;
});
await fact('names Go uses', () => { put(join(WORK, 'go/app/go.mod'), 'module example.com/app\n\ngo 1.21\n'); put(join(WORK, 'go/app/main.go'), 'package main\n\nimport (\n\t"fmt"\n\t"github.com/BurntSushi/toml"\n\t"rsc.io/quote"\n)\n\nfunc main() { var x struct{ A int }; toml.Decode("A = 1", &x); fmt.Println(quote.Hello(), x.A) }\n'); const env = { GOPATH: join(WORK, 'go/path'), GOCACHE: join(WORK, 'go/cache') }; const said = sh('cd go/app && go version && go mod tidy && go run . && go build -o app .', env); return `${said}\n== cache\n${shape(join(WORK, 'go/cache'), 3)}\n== modules\n${sh('find go/path/pkg/mod -maxdepth 5 | head -40; ls -la go/path/pkg/mod/cache')}`; });
await fact('names Homebrew, pip and npm use', () => { const env = { HOMEBREW_CACHE: join(WORK, 'brew'), PIP_CACHE_DIR: join(WORK, 'pip'), npm_config_cache: join(WORK, 'npm'), HOMEBREW_NO_AUTO_UPDATE: '1' }; return `${sh('brew fetch jq 2>&1 | tail -5; ls -la "$HOMEBREW_CACHE" "$HOMEBREW_CACHE/downloads"; ls -la ~/Library/Caches/Homebrew/downloads | head -5; python3 -m pip download -q --no-deps -d wheels six 2>&1 | tail -2', env)}\n${existsSync(join(WORK, 'pip')) ? shape(join(WORK, 'pip')) : 'no pip folder'}\n${sh('mkdir -p site && cd site && npm init -y >/dev/null && npm install --no-audit --no-fund ms@2.1.3 semver 2>&1 | tail -2', env)}\n${shape(join(WORK, 'npm'))}`; });
await fact('how fast many small files go', async () => {
  const plant = (d) => { for (let i = 0; i < 200; i++) { mkdirSync(join(WORK, d, String(i)), { recursive: true }); for (let j = 0; j < 200; j++) writeFileSync(join(WORK, d, String(i), `${j}.o`), 'x'.repeat(300)); } }, said = {};
  plant('many1'); let t = Date.now(); for (const i of readdirSync(join(WORK, 'many1'))) { for (const j of readdirSync(join(WORK, 'many1', i))) unlinkSync(join(WORK, 'many1', i, j)); } said.oneByOne = Date.now() - t;
  plant('many2'); t = Date.now(); await rm(join(WORK, 'many2'), { recursive: true }); said.nodeRm = Date.now() - t;
  plant('many3'); t = Date.now(); const rest = readdirSync(join(WORK, 'many3')); await Promise.all(Array.from({ length: 8 }, async () => { while (rest.length) await rm(join(WORK, 'many3', rest.shift()), { recursive: true }); })); said.nodeRmEightAtOnce = Date.now() - t; plant('many4'); t = Date.now(); sh('rm -rf many4'); said.rmCommand = Date.now() - t; return said;
});

// ---- The window ----
const shot = (name) => sh(`/usr/sbin/screencapture -x "$OUT/${name}.png"; echo "picture ended $?"`, { OUT });
const windowOf = (lead, tail) => `on run argv\n${lead}\nset r to display dialog (item 1 of argv) with title (item 2 of argv) buttons {item 3 of argv, item 4 of argv, item 5 of argv} ${tail} giving up after 8\nreturn (button returned of r) & "|" & (gave up of r)\nend run`;
const TEXT = '4 GB is free on this Mac. Building Kingmaker needs about 12 GB.\n\nThis can go. Nothing you made is in it:\n\n11 GB  Downloads that developer tools keep. They fetch them again when needed.\n6 GB  Build leftovers. The next build makes them again.\nup to 7 GB  Spare copies of Kingmaker. The same is on GitHub or in the folder next to it.\n\nTogether that is up to 24 GB. What you made, your keys, your models and the apps in Applications stay as they are.\nMore could go, but this should be enough.\n\nPress "Make room" to remove it.';
const ask = async (name, lead, tail, list) => { if (list) { sh('/usr/bin/open -e "$LIST"', { LIST: list }); await sleep(2500); } const p = spawn('/usr/bin/osascript', ['-e', windowOf(lead, tail), TEXT, 'Kingmaker', 'Stop', 'Show the list', 'Make room']); let out = ''; for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; }); await sleep(5000); const pic = shot(name); await new Promise((r) => p.once('exit', r)); return `${name}: ${out.trim()} (${pic})`; };
await fact('the window', async () => {
  const list = put(join(WORK, 'make-room-list.txt'), `Making room on this Mac\n${'  1.2 GB  ~/some/folder\n'.repeat(60)}`), CANCEL = 'cancel button (item 3 of argv)';
  return [await ask('1-default-list', '', `default button (item 4 of argv) ${CANCEL}`), await ask('2-no-default', '', CANCEL), await ask('3-after-list-plain', '', `default button (item 4 of argv) ${CANCEL}`, list), sh('killall TextEdit'), await ask('4-after-list-activate', 'tell current application to activate', CANCEL, list), sh('killall TextEdit')].join('\n');
});

// ---- Real published copies of Kingmaker ----
await fact('running from a hidden copy (App Translocation)', async () => {
  const app = join(WORK, 'Downloads', 'Thing.app'), c = join(app, 'Contents'); mkdirSync(join(c, 'MacOS'), { recursive: true }); cpSync('/bin/sleep', join(c, 'MacOS', 'Thing')); put(join(c, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Thing</string><key>CFBundleIdentifier</key><string>com.example.thing</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
  sh(`codesign --force --deep --sign - "${app}"; xattr -w com.apple.quarantine "0081;$(printf %x $(date +%s));Safari;" "${app}"`);
  put(join(WORK, 'tl.swift'), 'import Foundation\ntypealias Make = @convention(c) (CFURL, CFURL?, UnsafeMutablePointer<Unmanaged<CFError>?>?) -> Unmanaged<CFURL>?\nlet h = dlopen("/System/Library/Frameworks/Security.framework/Security", RTLD_LAZY)\nguard let s = dlsym(h, "SecTranslocateCreateSecureDirectoryForURL") else { print("no such call"); exit(1) }\nlet make = unsafeBitCast(s, to: Make.self); var e: Unmanaged<CFError>?\nif let u = make(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL, nil, &e) { print((u.takeRetainedValue() as URL).path) } else { print("refused: \\(String(describing: e?.takeRetainedValue()))") }\n');
  const at = sh(`xcrun swiftc -o tl tl.swift 2>&1 | tail -3; ./tl "${app}"`).split('\n').at(-1); let said = `translocated to: ${at}\n${sh('mount | grep -i -e translocation -e facts-')}`;
  if (at.startsWith('/')) { const p = spawn(join(at, 'Contents/MacOS/Thing'), ['30'], { detached: true, stdio: 'ignore' }); await sleep(800); said += `\n--- ps\n${sh('ps -axww -o pid= -o ppid= -o command= | grep Thing | grep -v grep')}\n--- lsof\n${sh('/usr/sbin/lsof -w -nP -F pRn | grep -a Thing')}`; process.kill(p.pid); }
  return said;
});
await fact('the published copies and their hashes', async () => {
  const said = [];
  for (const tag of ['v4.6.3', 'v4.5.3', 'v4.6.0', 'v4.6.1']) {
    const d = join(WORK, tag), t = Date.now(), app = join(d, 'Kingmaker.app'); mkdirSync(d);
    said.push(`== ${tag}`, sh(`cd "${d}" && gh release download ${tag} --repo ronininc/kingmaker --pattern '*.tar.gz.part*' && cat *.part* | tar -xzf - && rm *.part*`)); const got = Date.now();
    said.push(`downloaded and unpacked in ${Math.round((got - t) / 1000)} s; ${sh(`codesign -dv --verbose=4 "${app}" 2>&1 | grep -E '^(CDHash|Identifier|Authority|Sealed|CodeDirectory)'`)}`); const v = Date.now(); said.push(`verify: ${sh(`codesign --verify --deep --strict "${app}" && echo whole`)} in ${Math.round((Date.now() - v) / 1000)} s; ticket ${createHash('sha256').update(existsSync(join(app, 'Contents/CodeResources')) ? readFileSync(join(app, 'Contents/CodeResources')) : '').digest('hex').slice(0, 12)}; ${sh(`xattr -l "${app}" | head -3; ls -la "${app}" "${app}/Contents" | head -20; du -sk "${app}"; plutil -extract CFBundleShortVersionString raw -o - "${app}/Contents/Info.plist"`)}`);
    if (tag === 'v4.6.3') {
      said.push('-- language folders', sh(`cd "${app}" && find . -name '*.lproj' -type d | wc -l; find . -name _CodeSignature | head; /usr/bin/plutil -convert xml1 -o - Contents/_CodeSignature/CodeResources | head -c 1500; for f in $(find . -path '*_CodeSignature/CodeResources' | head -30); do echo "$f $(/usr/bin/plutil -convert xml1 -o - "$f" | grep -c '<key>optional</key>')"; done`));
      const lp = sh(`find "${app}" -name 'de.lproj' -type d | head -1`); if (lp.startsWith('/')) { sh(`mv "${lp}" "${d}/kept.lproj"`); said.push(`without ${relative(app, lp)}: ${sh(`codesign --verify --deep --strict "${app}" && echo "still counts as whole"`)}`); sh(`mv "${d}/kept.lproj" "${lp}"; printf x > "${app}/Contents/Resources/.DS_Store"`); said.push(`with a .DS_Store: ${sh(`codesign --verify --deep --strict "${app}" && echo "still counts as whole"`)}`); unlinkSync(join(app, 'Contents/Resources/.DS_Store')); }
      sh(`open -g -n "${app}"`); await sleep(9000); said.push(`after it was started: ${sh('ps -axww -o pid= -o command= | grep -i "facts-.*Kingmaker" | grep -v grep | head -4 | cut -c1-200')}\n${sh('mount | grep -i -e transloc')}`); sh('pkill -f "facts-.*Kingmaker"; pkill -f AppTranslocation'); await sleep(2000);
      said.push(`verify after the start: ${sh(`codesign --verify --deep --strict "${app}" && echo whole`)}`);
      try { renameSync(app, join(d, 'moved')); said.push('moving it: allowed'); } catch (e) { said.push(`moving it: ${e.message}`); } const at = existsSync(app) ? app : join(d, 'moved'); try { appendFileSync(join(at, 'Contents/Resources/x.txt'), 'x'); said.push('writing in it: allowed'); } catch (e) { said.push(`writing in it: ${e.message}`); }
      const b = free(), t2 = Date.now(); try { await rm(at, { recursive: true }); said.push(`removing it: allowed, ${Math.round((Date.now() - t2) / 1000)} s`); } catch (e) { said.push(`removing it: ${e.message}`); } const marks = []; for (let i = 0; i < 8; i++) { await sleep(1000); marks.push(gb(free() - b)); } said.push(`given back, second by second: ${marks.join(', ')}`);
    }
    rmSync(d, { recursive: true, force: true });
  }
  return said.join('\n');
});
chmodSync(WORK, 0o755); sh(`chmod -R u+w "${WORK}"`); rmSync(WORK, { recursive: true, force: true });
console.log(`\nDone after ${Math.round((Date.now() - began) / 1000)} s`);

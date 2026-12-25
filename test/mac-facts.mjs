// How a real Mac answers what make-room.mjs asks. For one look on one of GitHub's Macs; it proves nothing by itself.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
const WORK = mkdtempSync(join(homedir(), 'facts-')), put = (rel, text) => { const p = join(WORK, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); return p; };
const sh = (script) => { const r = spawnSync('/bin/bash', ['-c', script], { cwd: WORK, encoding: 'utf8', maxBuffer: 1 << 28, env: process.env, timeout: 300_000 }); return `${r.stdout ?? ''}${r.stderr ?? ''}${r.status ? `\n(ended with ${r.status ?? r.signal})` : ''}`.trim(); };
const fact = (name, look) => { console.log(`\n::group::${name}`); try { console.log(look()); } catch (e) { console.log(`FAILED: ${e.stack}`); } console.log('::endgroup::'); };
fact('a published app, downloaded with a browser and opened where it lies', () => sh(`spctl --status; mkdir Downloads; cd Downloads; gh release download v4.5.3 --repo ronininc/kingmaker --pattern '*.tar.gz.part*' && cat *.part* | tar -xzf - && rm *.part*
xattr -w com.apple.quarantine "0083;$(printf %x $(date +%s));Safari;$(uuidgen)" Kingmaker.app; find Kingmaker.app -maxdepth 3 -exec xattr -w com.apple.quarantine "0083;$(printf %x $(date +%s));Safari;11111111-2222-3333-4444-555555555555" {} \\; 2>/dev/null
open Kingmaker.app; for i in 1 2 3 4; do sleep 4; echo "--- after $((i * 4)) s"; mount | grep -i -e translo; ps -axww -o pid= -o ppid= -o command= | grep -i kingmaker | grep -v -e grep -e bash | cut -c1-220 | head -4; done; /usr/sbin/lsof -w -nP -F pRn | grep -a -i "kingmaker.app" | sort | uniq | head -4
osascript -e 'tell application "System Events" to get name of every process whose visible is true' 2>&1 | head -2; pkill -i -f 'Kingmaker.app/Contents/MacOS'; pkill CoreServicesUIAgent; true`));
fact('object files of a release build without debug symbols', () => { put('rs/Cargo.toml', '[package]\nname = "a-tool"\nversion = "0.1.0"\nedition = "2021"\n'); put('rs/src/main.rs', 'fn main() { println!("x"); }'); return sh('cd rs && cargo build -q --release && find target/release -name "*.o" | wc -l; find target/release -type f | head -20'); });
fact('who starts what at login', () => sh('ls -la ~/Library/Preferences/ByHost | head; ls ~/Library/Preferences/com.apple.dock.plist; plutil -p ~/Library/Preferences/com.apple.dock.plist | head -5; sfltool dumpbtm 2>&1 | head -5'));
sh('chmod -R u+w .'); rmSync(WORK, { recursive: true, force: true }); void readdirSync;

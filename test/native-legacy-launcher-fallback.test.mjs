import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
const source = fs.readFileSync(new URL('../app/Kingmaker.swift',import.meta.url),'utf8');
test('legacy optional Launcher fallback is narrowly gated, and retries direct exactly once', {skip:process.platform!=='darwin'},()=>{
 const body=source.split('// BEGIN LEGACY_LAUNCHER_ENGINE_FALLBACK\n')[1].split('// END LEGACY_LAUNCHER_ENGINE_FALLBACK')[0];
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'legacy-launcher-fallback-'));
 try {
  fs.writeFileSync(path.join(root,'main.swift'),'import Foundation\n'+body+`
let marker = "kingmaker-engine: embedded resource is omitted"
func permits(_ used: Bool = true, _ tried: Bool = false, _ output: Bool = false, _ code: Int32 = 1, _ error: String = marker) -> Bool {
  legacyLauncherEngineFallback(usedLauncher: used, alreadyRetried: tried, receivedOutput: output, exitStatus: code, stderr: error)
}
precondition(permits())
precondition(permits(true, false, false, 1, marker + "\\n"))
precondition(!permits(false))
precondition(!permits(true, true))
precondition(!permits(true, false, true))
for code: Int32 in [0, 2, 15, 78] { precondition(!permits(true, false, false, code)) }
for error in ["", "invalid signature", "authorization denied", "owner approval required", marker + "\\nauthorization denied", "unrelated " + marker] {
  precondition(!permits(true, false, false, 1, error))
}
print("PASS narrow fallback predicate")
`);
  execFileSync('swiftc',[path.join(root,'main.swift'),'-o',path.join(root,'proof')],{timeout:60000,stdio:'pipe'});
  assert.match(execFileSync(path.join(root,'proof'),{encoding:'utf8',timeout:5000}),/PASS narrow fallback predicate/);
 } finally {fs.rmSync(root,{recursive:true,force:true});}
 assert.match(source,/if bundled && !legacyLauncherEngineRetried/);
 assert.match(source,/self\.legacyLauncherEngineRetried = true[\s\S]*?self\.launch\(\)\s*return/);
 assert.match(source,/if !chunk\.isEmpty \{ engineReceivedOutput = true \}/);
});

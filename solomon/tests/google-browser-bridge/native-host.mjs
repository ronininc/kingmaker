import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { setupChromeConnector } from '../../desktop/chrome-connector-setup.mjs';
const root = mkdtempSync(join(tmpdir(), "solomon chrome's "));
const result = setupChromeConnector({ home: root, platform: 'darwin', source: fileURLToPath(new URL('../../extensions/solomon-google-browser', import.meta.url)), nativeSource: fileURLToPath(new URL('../../desktop/chrome-native-host.mjs', import.meta.url)) });
const manifest = JSON.parse(readFileSync(join(root, 'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.ronin.solomon.json')));
assert.equal(manifest.allowed_origins.length, 1);
assert.equal(result.installedInChrome, false);
assert.match(readFileSync(manifest.path, 'utf8'), /exec '/);
const fixture = join(root, 'mock-fetch.mjs');
writeFileSync(fixture, `
import assert from 'node:assert/strict';
let issued = false;
globalThis.fetch = async (url, options) => {
  assert.equal(options.redirect, 'error');
  const body = JSON.parse(options.body);
  if (url === 'http://127.0.0.1:3001/api/google-browser/poll') {
    assert.equal(body.account, 'owner@example.com');
    const job = issued ? null : { id:'test-job', account:body.account, services:['gmail'], query:'' }; issued = true;
    return { ok:true, json:async()=>({job}) };
  }
  assert.equal(url, 'http://127.0.0.1:3001/api/google-browser/result/test-job');
  assert.equal(body.pages[0].state, 'BLOCKED');
  process.stderr.write('RESULT_VERIFIED');
  return { ok:true, json:async()=>({ok:true}) };
};`);
const hostPath = join(root, 'Library/Application Support/Solomon/Chrome Connector/chrome-native-host.mjs');
const origin = manifest.allowed_origins[0];
const frame = value => { const b = Buffer.from(JSON.stringify(value)); const h = Buffer.alloc(4); h.writeUInt32LE(b.length); return Buffer.concat([h,b]); };
const child = spawn(process.execPath, ['--import', fixture, hostPath, origin], { stdio:['pipe','pipe','pipe'] });
const messages = []; let buf = Buffer.alloc(0); let stderr = '';
child.stderr.on('data', c => { stderr += c; });
child.stdout.on('data', c => { buf=Buffer.concat([buf,c]); while (buf.length>=4 && buf.length>=buf.readUInt32LE(0)+4) { const n=buf.readUInt32LE(0); messages.push(JSON.parse(buf.subarray(4,n+4))); buf=buf.subarray(n+4); } });
const until = async predicate => { const end=Date.now()+5000; while(!predicate()) { if(Date.now()>end) throw new Error('timeout '+stderr); await new Promise(r=>setTimeout(r,20)); } };
try {
  // Fragmented framing, Unicode, no data lost between chunks.
  const connect=frame({kind:'connect',account:'owner@example.com'});
  child.stdin.write(connect.subarray(0,2)); child.stdin.write(connect.subarray(2));
  await until(()=>messages.some(m=>m.kind==='google-read'));
  assert.ok(messages.some(m=>m.kind==='status' && m.connected));
  child.stdin.write(frame({kind:'result',id:'wrong-job',pages:[]}));
  await until(()=>messages.some(m=>m.kind==='error'));
  child.stdin.write(frame({kind:'result',id:'test-job',pages:[{service:'gmail',state:'BLOCKED',reason:'No access — checked'}]}));
  await until(()=>stderr.includes('RESULT_VERIFIED'));
  child.stdin.write(frame({kind:'eval',script:'fetch("https://example.com")'}));
  await until(()=>messages.filter(m=>m.kind==='error').length===2);
} finally { child.stdin.end(); child.kill(); }
for (const [caller, bytes] of [[ 'chrome-extension://wrong/', null ], [origin, Buffer.from([0xff,0xff,0xff,0x7f])]]) {
  const denied=spawn(process.execPath,[hostPath,caller],{stdio:['pipe','ignore','pipe']});
  if(bytes) denied.stdin.write(bytes);
  const code=await new Promise(resolve=>denied.on('exit',resolve)); assert.equal(code,1);
}
// Execute the generated launcher to check shell quoting with spaces/apostrophes.
const launcher = spawn(manifest.path, ['chrome-extension://wrong/'], {stdio:'ignore'});
assert.equal(await new Promise(resolve=>launcher.on('exit',resolve)),1);
console.log('Native host: isolated install, exact extension identity, framing, results, rejected arbitrary commands, caller rejection, size limit and quoted launcher passed. HTTP provider is simulated.');

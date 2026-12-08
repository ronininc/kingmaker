import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { signManifestBytes } from '../lib/release-signing.mjs';
import { fakeTools, makeFixtureApp } from './fixtures/installer-fixtures.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
test('signed local Kingmaker release refuses install when the pinned Launcher archive is missing', {skip: process.platform !== 'darwin', timeout: 60_000}, (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'km-standalone-local-')));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const resources = join(dir,'resources'), payload = join(dir,'payload'), home = join(dir,'home');
  for (const d of [resources,payload,home]) mkdirSync(d);
  const env = {HOME:home, PATH: process.env.PATH, KINGMAKER_PATH:fakeTools(join(dir,'bin'), {
    'xcode-select':'echo /Library/Developer/CommandLineTools', brew:'exit 0', ollama:'exit 0',
    peekaboo:'exit 0', sox:'exit 0', 'python3.12':'exit 0',
    curl:'printf "unexpected network access in offline installer fixture\\n" >&2; exit 77'
  }), KINGMAKER_OLLAMA_URL:'http://127.0.0.1:9/none'};
  const app = makeFixtureApp(join(dir,'build'), {padBytes: 4096});
  const name = 'Kingmaker-0.2.0.tar.gz.part01', file = join(payload,name);
  execFileSync('/usr/bin/tar', ['-czf', file, '-C', dirname(app), 'Kingmaker.app'], { timeout: 12_000 });
  const bytes = readFileSync(file);
  const launcher = {archive:'Ronin-Launcher-0.1.0-arm64.zip', size:23, sha256:'a'.repeat(64), bundleId:'com.ronininc.ronin-launcher', required:true};
  assert.equal(existsSync(join(payload,launcher.archive)), false, 'the required Launcher asset is missing');
  const manifest = Buffer.from(JSON.stringify({
    schema:'kingmaker.release/1', tag:'v0.2.0', version:'0.2.0', repo:'ronininc/kingmaker',
    app:{bundleId:'com.ronininc.solghost', format:'tar+gzip', size:bytes.length, sha256:sha(bytes)},
    parts:[{name,size:bytes.length,sha256:sha(bytes)}], launcher,
    searxng:{script:'Contents/Resources/kingmaker-runtime/scripts/solomon-searxng-native-setup.mjs'},
    knowledge:{script:'Contents/Resources/kingmaker-runtime/scripts/solomon-bootstrap-corpus.mjs', totalMB:3, corpora:[]}
  }));
  const {publicKey,privateKey} = generateKeyPairSync('rsa',{modulusLength:2048});
  // Ephemeral fixture key lives only in a temporary resource bundle. The unmodified
  // engine still runs its real detached-signature, content hash and codesign gates.
  cpSync(new URL('../installer/engine.sh', import.meta.url), join(resources,'engine.sh'));
  writeFileSync(join(resources,'kingmaker-release-public.pem'), publicKey.export({format:'pem',type:'spki'}));
  writeFileSync(join(resources,'kingmaker-manifest.json'),manifest);
  const sigFile = join(resources,'kingmaker-manifest.json.sig');
  writeFileSync(sigFile,signManifestBytes(manifest,privateKey));
  // Use files rather than pipes so an installer descendant cannot keep the
  // test's output streams open after the installer exits or is killed.
  const run = (prefix) => {
    const outPath = prefix + '.stdout';
    const errPath = prefix + '.stderr';
    const out = openSync(outPath, 'w', 0o600);
    const err = openSync(errPath, 'w', 0o600);
    let result;
    try {
      result = spawnSync('/bin/bash', [
        join(resources,'engine.sh'),'--wake-word','Kingmaker','--prefix',prefix,'--source',payload,'--no-launch'
      ],{env, timeout: 15_000, killSignal:'SIGKILL', stdio:['ignore',out,err]});
    } finally {
      closeSync(out);
      closeSync(err);
    }
    const stdout = readFileSync(outPath,'utf8');
    const stderr = readFileSync(errPath,'utf8');
    const diagnostic = [result.error?.message, stdout, stderr].filter(Boolean).join('\n').slice(-8000);
    assert.ok(!result.error, diagnostic);
    assert.equal(result.signal, null, diagnostic);
    assert.equal(result.status, 1, diagnostic);
    assert.equal(existsSync(join(prefix,'Applications','Kingmaker.app')),false);
    assert.equal(existsSync(join(prefix,'Applications','Ronin Launcher.app')),false);
    return stdout;
  };
  const signed = run(join(dir,'first'));
  assert.match(signed, /Release signature verified/);
  assert.match(signed, /The Ronin Launcher failed to download/);
  // A nonmatching bundled pin must still stop the same otherwise valid fixture.
  writeFileSync(join(resources,'release-identity.json'), JSON.stringify({sha1:'f'.repeat(40),alsoAccepted:[]}));
  assert.match(run(join(dir,'wrong-pin')), /not signed by a pinned Ronin Inc\. signing certificate/);
  rmSync(sigFile);
  assert.match(run(join(dir,'unsigned')), /This release is not signed/);
});

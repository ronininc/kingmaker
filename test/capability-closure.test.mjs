import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { validateProductionCapabilityClosure } from '../scripts/capability-closure.mjs';
function write(file, data) { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, data); }
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kingmaker-capabilities-'));
  const dir = join(root, 'knowledge-runtime/models/static-embedding');
  const header = Buffer.from(JSON.stringify({ embeddings: { dtype: 'F32', shape: [2,2], data_offsets: [0,16] } }));
  const size = Buffer.alloc(8); size.writeBigUInt64LE(BigInt(header.length));
  write(join(dir,'model.safetensors'), Buffer.concat([size,header,Buffer.alloc(16)]));
  write(join(dir,'tokenizer.json'), JSON.stringify({model:{vocab:{'[UNK]':0,fixture:1}}}));
  write(join(root,'kingmaker-runtime/server/node_modules/playwright-core/browsers.json'), JSON.stringify({browsers:[{name:'chromium-headless-shell',revision:'1228'}]}));
  const shell = join(root,'playwright-browsers/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell');
  write(shell,'#!/bin/sh\nexit 0\n');chmodSync(shell,0o755);
  write(join(root,'app.asar/desktop/headless-server.mjs'),'// fixture dependency-layout marker: SOLOMON_STATIC_EMBEDDING_DIR');
  return {root,dir,shell,check:()=>validateProductionCapabilityClosure(root,{platform:'darwin',arch:'arm64'})};
}
test('production closure requires a parseable shared tensor/tokenizer, pinned executable and launcher wiring', () => {
  const f=fixture();try {const result=f.check();assert.equal(result.embedding.dimensions,2);assert.equal(result.browserRevision,'1228');assert.match(result.scope,/dependency-layout-only/);}finally{rmSync(f.root,{recursive:true,force:true});}
});
test('missing or truncated embedding assets and tokenizer mismatch are fatal', () => {
  for (const kind of ['missing','truncated','vocab']) {
    const f=fixture();try {
      if(kind==='missing')rmSync(join(f.dir,'model.safetensors'));
      if(kind==='truncated')writeFileSync(join(f.dir,'model.safetensors'),Buffer.from('bad'));
      if(kind==='vocab')writeFileSync(join(f.dir,'tokenizer.json'),JSON.stringify({model:{vocab:{bad:9}}}));
      assert.throws(f.check,/missing|invalid|vocabulary/);
    }finally{rmSync(f.root,{recursive:true,force:true});}
  }
});
test('wrong browser revision, architecture, permissions and old headless wiring cannot pass production closure', () => {
  for(const kind of ['revision','architecture','permissions','wiring']) {
    const f=fixture();try {
      if(kind==='revision')writeFileSync(join(f.root,'kingmaker-runtime/server/node_modules/playwright-core/browsers.json'),JSON.stringify({browsers:[{name:'chromium-headless-shell',revision:'1229'}]}));
      if(kind==='architecture'){assert.throws(()=>validateProductionCapabilityClosure(f.root,{platform:'darwin',arch:'x64'}),/missing/);continue;}
      if(kind==='permissions')chmodSync(f.shell,0o644);
      if(kind==='wiring')writeFileSync(join(f.root,'app.asar/desktop/headless-server.mjs'),'// previous launcher');
      assert.throws(f.check,/missing|executable|does not resolve/);
    }finally{rmSync(f.root,{recursive:true,force:true});}
  }
});


function packHeadless(file, data) {
  const sha256=createHash('sha256').update(data).digest('hex');
  const header=Buffer.from(JSON.stringify({files:{desktop:{files:{'headless-server.mjs':{offset:'0',size:data.length,integrity:{algorithm:'SHA256',hash:sha256}}}}}}));
  const headerPadded=Math.ceil(header.length/4)*4;
  const bytes=Buffer.alloc(16+headerPadded+data.length);
  bytes.writeUInt32LE(4,0);bytes.writeUInt32LE(8+headerPadded,4);
  bytes.writeUInt32LE(4+headerPadded,8);bytes.writeUInt32LE(header.length,12);
  header.copy(bytes,16);data.copy(bytes,16+headerPadded);
  writeFileSync(file,bytes);return bytes;
}
test('real ASAR shape uses verified entry bytes; unmodified older launchers and changed bytes still fail', () => {
  const f=fixture();
  try {
    const path=join(f.root,'app.asar');
    rmSync(path,{recursive:true,force:true});
    packHeadless(path,Buffer.from('process.env.SOLOMON_STATIC_EMBEDDING_DIR = modelDir'));
    assert.equal(f.check().embedding.dimensions,2);
    packHeadless(path,Buffer.from('process.env.OLD_EMBEDDING_DIR = modelDir'));
    assert.throws(f.check,/does not resolve/);
    const modified=packHeadless(path,Buffer.from('process.env.SOLOMON_STATIC_EMBEDDING_DIR = modelDir'));
    modified[modified.length-1]^=1;writeFileSync(path,modified);
    assert.throws(f.check,/invalid packed app.asar headless runtime marker/);
  } finally {rmSync(f.root,{recursive:true,force:true});}
});

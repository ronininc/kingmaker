import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { stageStaticEmbedding, verifyStaticEmbeddingPin } from '../scripts/stage-static-embedding.mjs';

const stagedSource=process.env.KINGMAKER_PINNED_EMBEDDING_DIR;
test('actual pinned MIT model is staged in its runtime path without a network or app install', {skip:!stagedSource}, ()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'embedding-stage-')));
  try {
    const output=stageStaticEmbedding(stagedSource,root);
    assert.equal(output.target,join(root,'knowledge-runtime/models/static-embedding'));
    assert.equal(output.license,'MIT');
    assert.deepEqual(readdirSync(output.target).sort(),['README.md','model.safetensors','tokenizer.json']);
    assert.equal(verifyStaticEmbeddingPin(output.target).revision,'bf8b056651a2c21b8d2565580b8569da283cab23');
    assert.throws(()=>stageStaticEmbedding(stagedSource,root),/Refusing to replace/);
    assert.equal(readdirSync(join(root,'knowledge-runtime/models')).length,1);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('same-length changed source and a redirected destination fail without installing', {skip:!stagedSource}, ()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'embedding-stage-')));
  const source=join(root,'wrong'),out=join(root,'out'),outside=join(root,'outside');
  try {
    mkdirSync(source);mkdirSync(out);mkdirSync(outside);
    for(const name of ['README.md','model.safetensors','tokenizer.json'])copyFileSync(join(stagedSource,name),join(source,name));
    const file=join(source,'tokenizer.json'),bytes=readFileSync(file);bytes[0]^=1;writeFileSync(file,bytes);
    assert.throws(()=>stageStaticEmbedding(source,out),/digest mismatch/);
    assert.equal(existsSync(join(out,'knowledge-runtime')),false);
    symlinkSync(outside,join(out,'knowledge-runtime'));
    assert.throws(()=>stageStaticEmbedding(stagedSource,out),/not a direct directory/);
    assert.equal(readdirSync(outside).length,0);
  } finally {rmSync(root,{recursive:true,force:true});}
});

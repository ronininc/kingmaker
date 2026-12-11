#!/usr/bin/env node
// The pinned MIT-licensed MinishLab model is a build input, never a runtime download.
import { createHash } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const STATIC_EMBEDDING_MODEL = Object.freeze({
  upstream:'minishlab/potion-base-8M', revision:'bf8b056651a2c21b8d2565580b8569da283cab23',license:'MIT',
});
const files=Object.freeze({
  'README.md':[5203,'de8ec91bf63c5f4c0e20751c227b2d049953e1cab5f8d5d44211c59a44795bdd'],
  'model.safetensors':[30236760,'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2'],
  'tokenizer.json':[683666,'e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50'],
});
function canonicalDirectory(path) {
  if (!lstatSync(path).isDirectory() || realpathSync(path)!==path) throw new Error('Embedding path is not a direct directory');
  return path;
}
export function verifyStaticEmbeddingPin(input) {
  const folder=canonicalDirectory(resolve(input));
  for (const [name,[size,expected]] of Object.entries(files)) {
    const path=join(folder,name), st=lstatSync(path);
    if(!st.isFile()||st.size!==size)throw new Error('Static embedding file type or length mismatch: '+name);
    if(createHash('sha256').update(readFileSync(path)).digest('hex')!==expected)throw new Error('Static embedding digest mismatch: '+name);
  }
  return STATIC_EMBEDDING_MODEL;
}
export function stageStaticEmbedding(input,resourceRoot) {
  const source=resolve(input);
  verifyStaticEmbeddingPin(source);
  const root=canonicalDirectory(resolve(resourceRoot));
  let parent=root;
  for(const level of ['knowledge-runtime','models']) {
    parent=join(parent,level);
    try { mkdirSync(parent,{mode:0o755}); } catch(e){if(e.code!=='EEXIST')throw e;}
    canonicalDirectory(parent);
  }
  const target=join(parent,'static-embedding');
  try{lstatSync(target);throw new Error('Refusing to replace an existing static embedding directory');}
  catch(e){if(e.code!=='ENOENT')throw e;}
  const staging=mkdtempSync(join(parent,'.static-embedding-'));
  try {
    for(const name of Object.keys(files))copyFileSync(join(source,name),join(staging,name),constants.COPYFILE_EXCL);
    verifyStaticEmbeddingPin(staging);
    renameSync(staging,target);
  } finally {rmSync(staging,{recursive:true,force:true});}
  return {target,...STATIC_EMBEDDING_MODEL};
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [source,out,...more]=process.argv.slice(2);
  if(!source||!out||more.length){console.error('Usage: stage-static-embedding.mjs <pinned-source-dir> <new-candidate-resources-dir>');process.exitCode=2;}
  else try{console.log(JSON.stringify(stageStaticEmbedding(source,out)));}
  catch(error){console.error(error.message);process.exitCode=1;}
}

#!/usr/bin/env tsx
// Bootstrap the static-embedding weights (potion-retrieval-32M, MIT — model2vec) used by the advisory
// retrieval re-rank in grounded-answer.ts. Idempotent: skips if the weights already parse.
//
// Target: SOLOMON_STATIC_EMBEDDING_DIR when set (`npm run setup` sets it to the desktop app's
// <userData>/runtime/data/models/static-embedding, the directory the desktop backend actually reads),
// else <dataRoot>/models/static-embedding. Until the weights are present the re-rank is a safe no-op
// (keyword order); after it, the re-rank is active.
//
// ATOMIC: everything is downloaded into "<target>.partial" and only renamed to <target> after the
// weights PARSE (loadStaticModel().ok). A failed or interrupted download leaves NO target directory
// behind, so readers never mistake an empty/half-written dir for installed weights.
// Mirror: HF_ENDPOINT (the standard Hugging Face mirror variable) replaces https://huggingface.co.
import { mkdirSync, statSync, createWriteStream, renameSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getDataRoot } from '../src/utils/runtime-paths.js';
import { loadStaticModel } from '../src/intelligence/static-embedding.js';

const REPO = 'minishlab/potion-retrieval-32M';
const FILES = ['model.safetensors', 'tokenizer.json', 'config.json'];
const HF = (process.env.HF_ENDPOINT?.trim() || 'https://huggingface.co').replace(/\/+$/, '');
const target = process.env.SOLOMON_STATIC_EMBEDDING_DIR?.trim() || join(getDataRoot(), 'models', 'static-embedding');
const staging = `${target}.partial`;

async function download(url: string, dest: string): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const expected = Number(res.headers.get('content-length') ?? NaN);
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), createWriteStream(dest));
  const got = statSync(dest).size;
  if (Number.isFinite(expected) && expected > 0 && got !== expected) throw new Error(`truncated download of ${url}: ${got} of ${expected} bytes`);
}

async function main(): Promise<void> {
  if (existsSync(target)) {
    const existing = loadStaticModel(target);
    if (existing.ok) { console.log(`static-embedding already present at ${target} — ${existing.reason}`); return; }
    console.log(`Existing ${target} does not load (${existing.reason}) — re-fetching into ${staging}`);
  }
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  mkdirSync(staging, { recursive: true });
  try {
    console.log(`Fetching ${REPO} -> ${target}`);
    for (const file of FILES) {
      const dest = join(staging, file);
      await download(`${HF}/${REPO}/resolve/main/${file}`, dest);
      console.log(`  got ${file} (${statSync(dest).size.toLocaleString()} bytes)`);
    }
    const check = loadStaticModel(staging);
    if (!check.ok) throw new Error(`downloaded weights did not parse: ${check.reason}`);
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
    console.log(`OK — ${check.reason} Installed at ${target}. The retrieval re-rank is now active.`);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}
main().catch((error) => {
  console.error('bootstrap failed:', error instanceof Error ? error.message : String(error));
  console.error(`Nothing was installed at ${target}. Retry when ${HF} is reachable (or set HF_ENDPOINT to a mirror): npm --prefix server run bootstrap:embeddings`);
  process.exit(1);
});

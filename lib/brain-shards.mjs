// lib/brain-shards.mjs — read-only search over the installed knowledge library (one SQLite full-text file per field),
// for the Brain Library connector (lib/brain-gateway.mjs). It needs no engine. The search runs in its own thread with a
// time limit: a question is answered without the library rather than kept waiting for it.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const COMMON = new Set('about after again also and any are because been before being between both but can could did does doing down each few for from further had has have having her here him his how into its just more most much name need not now off once one only other our out over own please same she should show some such tell than that the their them then there these they this those through too under until use using very want was were what when where which while who why will with would you your'.split(' '));
export const queryTerms = (text) => [...new Set((String(text).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !COMMON.has(w)))].slice(0, 12);
export const shardFiles = (dir) => readdirSync(dir).filter((f) => f.endsWith('.db') && !f.endsWith('.vec.db')).sort();

/** Best passages across every field. A passage must hold at least two of the question's words, and half of them. */
export function searchShards(dir, query, { limit = 2, open = new Map() } = {}) {
  const terms = queryTerms(query); if (terms.length < 2) return [];
  const need = Math.max(2, Math.ceil(terms.length / 2)), hits = [];
  for (const file of shardFiles(dir)) {
    try {
      if (!open.has(file)) open.set(file, new DatabaseSync(join(dir, file), { readOnly: true }));
      const ask = open.get(file).prepare('SELECT title, sourceId, chunkNo, text FROM chunks WHERE chunks MATCH ? ORDER BY bm25(chunks) LIMIT 4');
      const quoted = terms.map((t) => `"${t}"`); let rows = ask.all(quoted.join(' AND ')); // the narrow search first: it is much cheaper
      if (!rows.length) rows = ask.all(quoted.join(' OR '));
      rows.forEach((row, rank) => { const words = new Set(`${row.title} ${row.text}`.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []), matched = terms.filter((t) => words.has(t)).length;
        if (matched >= need) hits.push({ field: file.slice(0, -3), title: String(row.title ?? ''), source: `${row.sourceId}#${row.chunkNo}`, text: String(row.text), matched, rank }); });
    } catch { open.delete(file); /* a file being rebuilt is skipped, the others still answer */ }
  }
  return hits.sort((a, b) => b.matched - a.matched || a.rank - b.rank).slice(0, limit);
}

export function createShardSearch(dir, { timeoutMs = 3000 } = {}) {
  let worker = null, next = 0; const waiting = new Map();
  const drop = (error) => { const old = worker; worker = null; for (const w of waiting.values()) w.no(error); waiting.clear(); void old?.terminate(); };
  const start = () => { const w = new Worker(new URL(import.meta.url), { workerData: { shardDir: dir } }); w.unref();
    w.on('message', ({ id, hits, error }) => { const p = waiting.get(id); waiting.delete(id); if (error) p?.no(new Error(error)); else p?.done(hits); }); w.on('error', (e) => { if (worker === w) drop(e); }); return w; };
  return {
    fields: () => shardFiles(dir).map((f) => f.slice(0, -3)),
    search: (query, opts = {}) => new Promise((done, no) => {
      worker ??= start(); const id = next += 1, timer = setTimeout(() => drop(new Error('the knowledge library took too long')), timeoutMs);
      waiting.set(id, { done: (v) => { clearTimeout(timer); done(v); }, no: (e) => { clearTimeout(timer); no(e); } }); worker.postMessage({ id, query, opts });
    }),
    close: () => drop(new Error('closed')),
  };
}
if (!isMainThread && workerData?.shardDir) {
  const open = new Map();
  parentPort.on('message', ({ id, query, opts }) => { try { parentPort.postMessage({ id, hits: searchShards(workerData.shardDir, query, { ...opts, open }) }); } catch (error) { parentPort.postMessage({ id, error: error.message }); } });
}

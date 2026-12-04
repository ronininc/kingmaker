// Diagnosis helper: per-term score breakdown for chosen entries on a request.
// Usage: node test/diagnose.js "<request>" <entryId> [entryId...]
'use strict';
const { loadIndex, loadSynonyms, expandRequest } = require('../src/mapper');
const { levenshtein } = require('../src/tokenize');

const request = process.argv[2];
const ids = process.argv.slice(3);
const index = loadIndex();
const syn = loadSynonyms();
const hits = expandRequest(request, syn);

// rebuild the fuzzy map exactly as mapper.js does
const fuzzy = new Map();
for (const canon of hits.keys()) {
  if (canon.length < 3) continue;
  const near = [];
  for (const term of Object.keys(index.idf || {})) {
    if (term === canon || term.length < 3) continue;
    if (Math.abs(term.length - canon.length) > 1) continue;
    if (term[0] !== canon[0] && term[term.length - 1] !== canon[canon.length - 1]) continue;
    if (canon.length <= 4 && term[0] !== canon[0]) continue;
    if (levenshtein(canon, term) === 1) near.push(term);
  }
  if (near.length) fuzzy.set(canon, near);
}

for (const id of ids) {
  const e = index.entries.find(x => x.id === id);
  if (!e) { console.log(`NOT FOUND: ${id}`); continue; }
  const rows = [];
  let score = 0;
  for (const [canon, h] of hits) {
    let w = e.terms[canon]; let via = canon;
    if (w === undefined && fuzzy.has(canon)) {
      for (const term of fuzzy.get(canon)) {
        if (e.terms[term] !== undefined) { w = e.terms[term]; via = `${canon}~${term} (typo)`; break; }
      }
    }
    if (w !== undefined) {
      const isTypo = via.includes('~');
      const typoF = isTypo ? (via.replace(/.*~/, '').replace(/ \(typo\)$/, '').length >= 5 ? 0.85 : 0.42) : 1;
      const idfF = (index.idf && index.idf[via.replace(/.*~/, '')]) || 1;
      let pts = 0, winKind = null;
      for (const [kind, ks] of Object.entries(h.kinds)) {
        const effW = (kind === 'literal' && !isTypo) ? w : Math.min(w, 2);
        const p = ks * effW * typoF * idfF;
        if (p > pts) { pts = p; winKind = kind; }
      }
      score += pts;
      rows.push({ canon, via, kind: winKind, kinds: h.kinds, w, effW: (winKind === 'literal' && !isTypo) ? w : Math.min(w, 2), idfF: +idfF.toFixed(3), pts: +pts.toFixed(2), why: h.whys[winKind] });
    }
  }
  const tc = Object.keys(e.terms).length;
  const adj = Math.min(1.25, Math.max(0.8, Math.pow(120 / Math.max(tc, 40), 0.25)));
  rows.sort((a, b) => b.pts - a.pts);
  console.log(`\n=== ${e.id} (terms=${tc}, adj=${adj.toFixed(3)}) raw=${score.toFixed(2)} adjusted=${(score * adj).toFixed(2)}`);
  for (const r of rows) console.log(`  ${String(r.pts).padStart(6)}  canon=${r.canon} via=${r.via} kind=${r.kind} w=${r.w} effW=${r.effW} idf=${r.idfF} :: ${r.why}`);
}

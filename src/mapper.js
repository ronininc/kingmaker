// W4 colloquial mapper: plain-English request -> ranked method candidates
// with match evidence. Deterministic: term/synonym matching over method
// metadata + bounded edit-distance typo tolerance. No LLM, no network.
'use strict';
const fs = require('fs');
const path = require('path');
const { tokenize, stem, levenshtein, STOPWORDS } = require('./tokenize');

const DATA = path.join(__dirname, '..', 'data');
const CONFIDENT_MIN = 5.5;    // minimum score for a confident selection
const AMBIG_MARGIN = 0.20;    // #2 within 20% of #1 (and >= floor) => ambiguous
const AMBIG_FLOOR = 5;
// Pipeline prior (W4-PRIOR-DESIGN.md): a bounded bonus for a method whose
// own data declares a fixed stage chain (entry.pipeline, derived at index
// time) when the speaker's own words name that method's stages. Per-stage
// weight is inference-grade (below one strong phrase hit), capped at 3
// stages, plus a small amplifier when the phrasing also carries process
// sequencing language. Hard gates keep it a tie-breaker, never a selector:
// the candidate must already stand on base evidence at/above AMBIG_FLOOR,
// and eligibility (below) is computed on the base score only.
const PIPE_PER_STAGE = 0.75;
const PIPE_MAX_STAGES = 3;
const PIPE_SEQ_BONUS = 0.5;

function loadSynonyms() {
  const s = JSON.parse(fs.readFileSync(path.join(DATA, 'synonyms.json'), 'utf8'));
  const wordMap = new Map();   // plain word (stem) -> Set of canonical stems
  for (const [plain, canon] of Object.entries(s.words || {})) {
    const key = stem(plain);
    if (!wordMap.has(key)) wordMap.set(key, new Set());
    for (const c of canon) wordMap.get(key).add(stem(c));
  }
  const directMap = new Map(); // identity-grade equivalents: score as literal words
  for (const [plain, canon] of Object.entries(s.directWords || {})) {
    directMap.set(stem(plain), canon.map(stem));
  }
  const phrases = Object.entries(s.phrases || {})
    .map(([p, canon]) => ({ phrase: p, tokens: tokenize(p), canon: canon.map(stem) }))
    .sort((a, b) => b.tokens.length - a.tokens.length);
  // Process-structure phrases ("step by step", "in stages", ...): evidence
  // that a phrasing describes a staged process. Data, like the rest of the
  // plain-language layer — extend in synonyms.json, never in code.
  const processPhrases = (s.processPhrases || [])
    .map(p => ({ phrase: p, tokens: tokenize(p) }))
    .sort((a, b) => b.tokens.length - a.tokens.length);
  return { wordMap, directMap, phrases, processPhrases };
}

// Expand a request into canonical scored terms, keeping evidence of origin.
function expandRequest(request, syn) {
  const rawTokens = tokenize(request);
  const lower = ' ' + rawTokens.join(' ') + ' ';
  const hits = new Map(); // canonicalStem -> {kinds:{kind:score}, whys:{kind:why}, evidence:[{why, origin}]}
  const add = (canon, score, why, origin, kind) => {
    const cur = hits.get(canon) || { kinds: {}, whys: {}, evidence: [] };
    if (score > (cur.kinds[kind] || 0)) { cur.kinds[kind] = score; cur.whys[kind] = why; }
    cur.evidence.push({ why, origin });
    hits.set(canon, cur);
  };
  // 1. multi-word plain phrases (strongest signal)
  for (const p of syn.phrases) {
    const needle = ' ' + p.tokens.join(' ') + ' ';
    if (lower.includes(needle)) {
      for (const c of p.canon) add(c, 3, `phrase "${p.phrase}" -> ${c}`, `phrase:${p.phrase}`, 'phrase');
    }
  }
  // 2. single words: literal words weigh more than synonym expansions —
  //    one everyday word must not be able to select a method by itself.
  rawTokens.forEach((tok) => {
    if (STOPWORDS.has(tok)) return;
    const st = stem(tok);
    add(st, 2, `word "${tok}"`, `word:${tok}`, 'literal');
    const direct = syn.directMap.get(tok) || syn.directMap.get(st);
    if (direct) for (const c of direct) add(c, 2, `plain word "${tok}" is "${c}" (direct equivalent)`, `word:${tok}`, 'literal');
    const syns = syn.wordMap.get(tok) || syn.wordMap.get(st);
    if (syns) for (const c of syns) add(c, 1.25, `plain word "${tok}" means ${c} (synonym layer)`, `word:${tok}`, 'synonym');
  });
  return hits;
}

function loadIndex() {
  return JSON.parse(fs.readFileSync(path.join(DATA, 'method-index.json'), 'utf8'));
}

function map(request, opts = {}) {
  const index = opts.index || loadIndex();
  const syn = opts.syn || loadSynonyms();
  const hits = expandRequest(request, syn);
  // Does the phrasing itself describe a staged process? (Sequencing /
  // hand-off language.) This only ever AMPLIFIES a structural stage match
  // (see the pipeline prior below); on its own it scores nothing.
  const paddedReq = ' ' + tokenize(request).join(' ') + ' ';
  const seqPhrases = (syn.processPhrases || []).filter(p => paddedReq.includes(' ' + p.tokens.join(' ') + ' '));
  // Typo tolerance, computed ONCE per request against the whole vocabulary,
  // bucketed by length + first/last letter so it stays cheap on a tiny brain.
  const vocabAll = opts._vocab || Object.keys(index.idf || {});
  const fuzzy = new Map(); // canonical -> [vocabTerm,...] at edit distance 1
  for (const canon of hits.keys()) {
    if (canon.length < 3) continue;
    const near = [];
    for (const term of vocabAll) {
      if (term === canon || term.length < 3) continue;
      if (Math.abs(term.length - canon.length) > 1) continue;
      if (term[0] !== canon[0] && term[term.length - 1] !== canon[canon.length - 1]) continue;
      if (canon.length <= 4 && term[0] !== canon[0]) continue; // short words: first letter must survive
      if (levenshtein(canon, term) === 1) near.push(term);
    }
    if (near.length) fuzzy.set(canon, near);
  }

  const scored = [];
  for (const e of index.entries) {
    let score = 0; const evidence = [];
    const originSet = new Set(); let bestEv = null; let maxFW = 0;
    const originPts = new Map(); // origin -> {pts, nonTypo}
    const stageSet = e.pipeline ? new Set(e.pipeline.stages) : null;
    const stageHits = new Set(); // stage stems the speaker named (literal/phrase, non-typo)
    for (const [canon, h] of hits) {
      let w = e.terms[canon];
      let via = canon;
      if (w === undefined && fuzzy.has(canon)) {
        for (const term of fuzzy.get(canon)) {
          if (e.terms[term] !== undefined) { w = e.terms[term]; via = `${canon}~${term} (typo)`; break; }
        }
      }
      if (w !== undefined) {
        // Only the speaker's own literal words score at full field weight.
        // Everything the layer INFERS — phrase expansions, synonyms, typo
        // reads — caps at field weight 2: an inference ("look up" -> search)
        // must not fire a method's name ("home search") at full strength,
        // and one everyday word ("show") must not fire "event tickets".
        // Each kind the canonical arrived by competes; the best contribution
        // wins (a word said literally AND inside a phrase scores as literal).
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
        const why = h.whys[winKind] || h.evidence[0].why;
        const effW = (winKind === 'literal' && !isTypo) ? w : Math.min(w, 2);
        // credit EVERY origin that produced this canonical, not just the
        // strongest line: "french" (word) and "what does this say" (phrase)
        // are two independent pieces of evidence for the same term.
        for (const ev of h.evidence) {
          originSet.add(ev.origin);
          const op = originPts.get(ev.origin) || { pts: 0, nonTypo: false };
          op.pts += pts / h.evidence.length; if (!isTypo) op.nonTypo = true;
          originPts.set(ev.origin, op);
        }
        // Structural pipeline evidence: the speaker named one of this
        // method's declared stages in their own words (literal or phrase
        // evidence, exact term — typo and synonym reads do not count).
        if (stageSet && via === canon && stageSet.has(canon) &&
            (h.kinds.literal !== undefined || h.kinds.phrase !== undefined)) stageHits.add(canon);
        if (!bestEv || pts > bestEv.points) bestEv = { requestSide: why, origin: h.evidence[0].origin, methodTerm: via, fieldWeight: effW, points: Math.round(pts * 10) / 10 };
        evidence.push({ requestSide: why, origin: h.evidence[0].origin, methodTerm: via, fieldWeight: effW, points: Math.round(pts * 10) / 10 });
        if (effW > maxFW) maxFW = effW;
      }
    }
    if (score > 0) {
      // Pivoted length normalization: long playbooks accumulate incidental
      // matches on long requests; a short focused method whose vocabulary
      // concentrates on the request should not lose on bulk alone.
      const tc = Object.keys(e.terms).length;
      const adj = Math.min(1.25, Math.max(0.8, Math.pow(120 / Math.max(tc, 40), 0.25)));
      const baseScore = Math.round(score * adj * 10) / 10;
      // Pipeline prior: re-ranks evidenced candidates only. Requires a
      // declared pipeline, >= 1 stage named in the speaker's own words,
      // and a base score already at the ambiguity floor — a method that
      // merely shares vocabulary with a process description gets nothing,
      // and no candidate becomes eligible (below) on prior points.
      let prior = 0;
      if (stageSet && stageHits.size >= 1 && baseScore >= AMBIG_FLOOR) {
        prior = PIPE_PER_STAGE * Math.min(stageHits.size, PIPE_MAX_STAGES) +
          (seqPhrases.length ? PIPE_SEQ_BONUS : 0);
        evidence.push({ requestSide: `pipeline prior: request names stage(s) [${[...stageHits].join(', ')}] of this method's declared fixed-order pipeline` +
            (seqPhrases.length ? `; process phrasing "${seqPhrases[0].phrase}"` : ''),
          origin: 'pipeline-prior', methodTerm: [...stageHits].join(','), fieldWeight: 0,
          points: Math.round(prior * 10) / 10 });
      }
      scored.push({ id: e.id, name: e.name, title: e.title, source: e.source,
        score: Math.round((baseScore + prior) * 10) / 10, baseScore, prior,
        origins: originSet.size, maxFieldWeight: maxFW, bestPoints: bestEv ? bestEv.points : 0,
        strongOrigin: [...originPts.values()].some(o => o.pts >= 5 && o.nonTypo), evidence });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  // Eligibility: a candidate counts only with evidence from 2+ distinct
  // request words/phrases including a name/trigger-grade hit, OR one single
  // very strong hit. This is what keeps coincidental typo piles
  // ("teach"~each, "dog"~doc, "play"~plan) from becoming methods.
  // Eligibility paths: (a) 2+ origins incl. a name/trigger-grade hit;
  // (b) one very strong hit; (c) one origin carrying 5+ pts of non-typo
  // evidence ("grocries"); (d) 3+ independent origins converging at a
  // confident total — the weights-hunter methods live entirely in
  // description vocabulary, and convergence is their evidence.
  // Path (d) reads the BASE score: pipeline-prior points re-rank eligible
  // candidates, they never make one eligible.
  const eligible = s => (s.origins >= 2 && s.maxFieldWeight >= 2) || s.bestPoints >= 6 ||
    s.strongOrigin || (s.origins >= 3 && s.baseScore >= CONFIDENT_MIN);
  const pool = scored.filter(eligible);
  const top = pool[0];
  const plain = e => ({ method: e.id, name: e.name, title: e.title, source: e.source, score: e.score, baseScore: e.baseScore, prior: e.prior, evidence: e.evidence });

  if (!top || top.score < AMBIG_FLOOR) {
    return { kind: 'no-method', request,
      seam: 'W2 safe-box intake: no method exists for this request -> an attached cloud brain authors a method MD, Kingmaker reads it inside the armor-wrapped safe box, then executes with its own weights.',
      nearMisses: scored.slice(0, 3).map(plain) };
  }
  // Ambiguity is real only when a rival is plausibly NAMED by the request:
  // within the margin, above the floor, with a name/trigger-weight hit and
  // evidence from 2+ distinct request words/phrases. Description-word
  // accumulation alone is noise, not a rival.
  // Pipeline-prior interplay: the margin is proportional, so at the high
  // totals a long phrasing produces it would swallow any bounded prior and
  // make the prior decorative. The prior's job is to break evidential
  // near-ties for a structurally corroborated pipeline — so a rival with
  // no structural corroboration of its own forces a clarification against
  // a prior-backed leader only if its own reading of the request beats
  // the leader's UNPRIORED evidence (its base score). A rival that
  // out-evidences the pipeline still clarifies (or outranks it outright).
  const rivals = pool.slice(1).filter(s => {
    if (s.score < AMBIG_FLOOR || s.score < top.score * (1 - AMBIG_MARGIN)) return false;
    if (top.prior > 0 && !(s.prior > 0) && s.score < top.baseScore) return false;
    return true;
  });
  if (top && rivals.length) {
    const cands = [top, ...rivals].slice(0, 4);
    return { kind: 'clarification', request,
      question: 'Which one did you mean?',
      candidates: cands.map(c => ({ ...plain(c), plainName: c.title })),
      ranked: scored.slice(0, 6).map(plain) };
  }
  if (top.score < CONFIDENT_MIN) {
    return { kind: 'no-method', request,
      seam: 'W2 safe-box intake: best match too weak to trust -> treat as no method; cloud authors one via safe-box intake.',
      nearMisses: scored.slice(0, 3).map(plain) };
  }
  const entry = index.entries.find(e => e.id === top.id);
  return { kind: 'selected', request, selected: plain(top),
    contract: entry.contract, ranked: pool.slice(0, 5).map(plain) };
}

module.exports = { map, loadIndex, loadSynonyms, expandRequest };

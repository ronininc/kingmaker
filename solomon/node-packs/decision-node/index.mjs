// Decision node — capability "decision-summary".
//
// A real, deterministic multi-criteria decision analysis. Pure computation: no imports, no I/O, no network,
// no dynamic code (the pack runs in a scrubbed child process behind the static screen).
//
// Input (all optional; the node never invents what was not supplied):
//   decision: string                        — what is being decided
//   options:  [{ name, scores?: {criterion: 0..10}, pros?: string[], cons?: string[] }]
//   criteria: [{ name, weight > 0 }] | { criterion: weight }
//
// Method: weighted-sum over the criteria each option was actually scored on (missing scores are reported,
// never filled in), ranking, winning margin, and a leave-one-criterion-out robustness check (does the winner
// change if any single criterion is dropped?). With no scores it falls back to a pro/con balance that is
// labelled as the weaker heuristic it is. Fewer than two options → an honest "insufficient input" result.
const MAX_OPTIONS = 50;
const MAX_CRITERIA = 50;

function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function round(value, places = 2) {
  const f = 10 ** places;
  return Math.round(value * f) / f;
}

function readCriteria(raw) {
  const out = [];
  const push = (name, weight) => {
    const n = text(name, 80);
    const w = Number(weight);
    if (n && Number.isFinite(w) && w > 0 && !out.some((c) => c.name === n)) out.push({ name: n, weight: w });
  };
  if (Array.isArray(raw)) for (const c of raw.slice(0, MAX_CRITERIA)) push(c && c.name, c && c.weight);
  else if (raw && typeof raw === 'object') for (const [k, v] of Object.entries(raw).slice(0, MAX_CRITERIA)) push(k, v);
  return out;
}

function readOptions(raw) {
  const out = [];
  const issues = [];
  if (!Array.isArray(raw)) return { options: out, issues };
  for (const o of raw.slice(0, MAX_OPTIONS)) {
    const name = text(o && o.name, 120);
    if (!name || out.some((x) => x.name === name)) continue;
    const scores = new Map();
    if (o.scores && typeof o.scores === 'object') {
      for (const [k, v] of Object.entries(o.scores)) {
        const s = Number(v);
        if (!Number.isFinite(s) || s < 0 || s > 10) { issues.push(`${name}: score for "${text(k, 80)}" is not in 0..10 and was ignored`); continue; }
        scores.set(text(k, 80), s);
      }
    }
    const list = (v) => (Array.isArray(v) ? v.map((x) => text(x, 160)).filter(Boolean).slice(0, 25) : []);
    out.push({ name, scores, pros: list(o.pros), cons: list(o.cons) });
  }
  return { options: out, issues };
}

function weightedScores(options, criteria) {
  return options.map((o) => {
    let num = 0;
    let den = 0;
    const missing = [];
    for (const c of criteria) {
      if (o.scores.has(c.name)) { num += c.weight * o.scores.get(c.name); den += c.weight; } else missing.push(c.name);
    }
    return { name: o.name, score: den > 0 ? num / den : null, coverage: criteria.length ? (criteria.length - missing.length) / criteria.length : 0, missing };
  });
}

function winnerOf(rows) {
  const ranked = rows.filter((r) => r.score !== null).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return ranked;
}

function countMentions(contextText, name) {
  if (!contextText || name.length < 3) return 0;
  const hay = contextText.toLowerCase();
  const needle = name.toLowerCase();
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1 && n < 1000; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

export async function execute({ capability, input, uploadedContext }) {
  const data = input && typeof input === 'object' ? input : {};
  const decision = text(data.decision) || text(data.subject) || 'the current decision';
  const criteria = readCriteria(data.criteria);
  const { options, issues } = readOptions(data.options);
  const contextText = uploadedContext && typeof uploadedContext.contextText === 'string' ? uploadedContext.contextText : '';

  if (options.length < 2) {
    return {
      summary: `Decision analysis for ${decision}: insufficient input — at least two named options are required, ${options.length} supplied. No recommendation was made.`,
      detail: `Capability ${capability}: supply options[] (each with scores per criterion 0..10, or pros/cons) and criteria[] with positive weights. Nothing was assumed or invented.`,
      dataSources: ['local_runtime'],
      analysis: { method: 'none', decision, options: options.map((o) => o.name), issues },
    };
  }

  // Evidence mentions from validated uploads (informational only — never changes the score).
  const evidence = options.map((o) => ({ name: o.name, mentions: countMentions(contextText, o.name) }));
  const usedUploads = evidence.some((e) => e.mentions > 0);
  const dataSources = usedUploads ? ['local_runtime', 'validated_uploads'] : ['local_runtime'];
  const evidenceLine = usedUploads ? ` Upload mentions: ${evidence.map((e) => `${e.name}=${e.mentions}`).join(', ')}.` : '';

  const scored = criteria.length ? weightedScores(options, criteria) : [];
  const ranked = winnerOf(scored);
  if (ranked.length >= 2) {
    const [first, second] = ranked;
    const margin = first.score - second.score;
    // Robustness: drop each criterion in turn; record the ones whose removal changes the winner.
    const flips = [];
    if (criteria.length > 1) {
      for (const c of criteria) {
        const reduced = winnerOf(weightedScores(options, criteria.filter((x) => x.name !== c.name)));
        if (reduced.length && reduced[0].name !== first.name) flips.push({ dropped: c.name, newWinner: reduced[0].name });
      }
    }
    const incomplete = scored.filter((r) => r.missing.length > 0);
    const confidence = margin >= 1 && flips.length === 0 && incomplete.length === 0 ? 'decisive' : margin >= 0.25 && flips.length <= 1 ? 'leaning' : 'too close to call';
    const unscored = scored.filter((r) => r.score === null).map((r) => r.name);
    const table = ranked.map((r, i) => `${i + 1}. ${r.name} ${round(r.score)}/10 (coverage ${Math.round(r.coverage * 100)}%)`).join('; ');
    return {
      summary: `Decision analysis for ${decision}: ${first.name} ranks first at ${round(first.score)}/10, ${round(margin)} ahead of ${second.name} — ${confidence}.`,
      detail: `Weighted-sum over ${criteria.length} criteria (${criteria.map((c) => `${c.name}×${c.weight}`).join(', ')}). Ranking: ${table}.`
        + (flips.length ? ` Sensitivity: dropping ${flips.map((f) => `"${f.dropped}" makes ${f.newWinner} win`).join('; ')}.` : ' Sensitivity: the winner holds when any single criterion is dropped.')
        + (incomplete.length ? ` Missing scores (not filled in): ${incomplete.map((r) => `${r.name} lacks ${r.missing.join('/')}`).join('; ')}.` : '')
        + (unscored.length ? ` Unscored options excluded: ${unscored.join(', ')}.` : '')
        + (issues.length ? ` Ignored: ${issues.join('; ')}.` : '')
        + evidenceLine,
      dataSources,
      analysis: {
        method: 'weighted_sum', decision, confidence, winner: first.name, margin: round(margin, 4),
        ranking: ranked.map((r) => ({ name: r.name, score: round(r.score, 4), coverage: round(r.coverage, 4), missing: r.missing })),
        sensitivity: flips, unscored, issues, evidence,
      },
    };
  }

  // Fallback: pro/con balance (explicitly the weaker heuristic).
  const balance = options
    .map((o) => ({ name: o.name, pros: o.pros.length, cons: o.cons.length, net: o.pros.length - o.cons.length }))
    .sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));
  const tie = balance.length > 1 && balance[0].net === balance[1].net;
  return {
    summary: tie
      ? `Decision analysis for ${decision}: no option separates on a pro/con count (${balance[0].name} and ${balance[1].name} tie at net ${balance[0].net}). No recommendation was made.`
      : `Decision analysis for ${decision}: ${balance[0].name} leads on a pro/con count (net ${balance[0].net}) — a weak heuristic; add weighted criteria for a real ranking.`,
    detail: `No usable weighted criteria were supplied, so options were compared by counting listed pros minus cons: ${balance.map((b) => `${b.name} +${b.pros}/-${b.cons}`).join('; ')}.`
      + (issues.length ? ` Ignored: ${issues.join('; ')}.` : '') + evidenceLine,
    dataSources,
    analysis: { method: 'pro_con_count', decision, confidence: tie ? 'too close to call' : 'weak', winner: tie ? null : balance[0].name, balance, issues, evidence },
  };
}

// Information projection node — capability "projection-summary".
//
// Projects the operator's VALIDATED UPLOADED CONTEXT onto a subject: an extractive, citation-backed
// projection. Pure computation over the context block core governance hands in — no imports, no I/O,
// no network, no dynamic code.
//
// Input: { subject: string, maxPoints?: 1..12 }
// Method: split the governed context block into its per-file sections ("=== File: <name> ==="), split each
// into sentences, score every sentence by how many distinct subject terms it contains (+ a bonus for the
// exact phrase), and return the top sentences VERBATIM with their source file. Coverage (which files mention
// the subject) is reported. The node only ever quotes what the uploads say: with no uploads, or no mention,
// it says so instead of producing a summary.
const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'what', 'which', 'when', 'where', 'who', 'why', 'how', 'are', 'was', 'were', 'our', 'your', 'their', 'its', 'has', 'have', 'had', 'not', 'but', 'any', 'all', 'can', 'will', 'should', 'would', 'could', 'there', 'them', 'they', 'you', 'requested', 'subject']);

function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function terms(subject) {
  const words = subject.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w));
  return [...new Set(words)].slice(0, 24);
}

function sections(contextText, files) {
  const out = [];
  const re = /^=== File: (.+?) ===$/gm;
  const heads = [...contextText.matchAll(re)];
  for (let i = 0; i < heads.length; i++) {
    const start = heads[i].index + heads[i][0].length;
    const end = i + 1 < heads.length ? heads[i + 1].index : contextText.length;
    out.push({ file: heads[i][1].trim(), body: contextText.slice(start, end) });
  }
  if (!heads.length && contextText.trim()) out.push({ file: files[0] ? String(files[0].filename || 'upload') : 'upload', body: contextText });
  return out;
}

function sentences(body) {
  return body
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && s.length <= 600);
}

export async function execute({ capability, input, uploadedContext }) {
  const data = input && typeof input === 'object' ? input : {};
  const subject = text(data.subject) || text(data.query) || 'the requested subject';
  const maxPoints = Math.max(1, Math.min(12, Number.isInteger(data.maxPoints) ? data.maxPoints : 5));
  const files = uploadedContext && Array.isArray(uploadedContext.files) ? uploadedContext.files : [];
  const contextText = uploadedContext && typeof uploadedContext.contextText === 'string' ? uploadedContext.contextText : '';
  const keyTerms = terms(subject);

  if (!files.length || !contextText.trim()) {
    return {
      summary: `Projection for ${subject}: no validated uploads are in context, so there is nothing to project. No summary was generated.`,
      detail: `Capability ${capability} projects only what uploaded files say; upload source material and re-run.`,
      dataSources: ['local_runtime'],
      projection: { subject, terms: keyTerms, points: [], filesConsidered: 0, filesMentioning: [] },
    };
  }

  const phrase = subject.toLowerCase();
  const candidates = [];
  const mentioning = new Set();
  for (const { file, body } of sections(contextText, files)) {
    const list = sentences(body);
    for (let i = 0; i < list.length; i++) {
      const lower = list[i].toLowerCase();
      const hits = keyTerms.filter((t) => lower.includes(t));
      if (!hits.length) continue;
      mentioning.add(file);
      const score = hits.length / Math.max(1, keyTerms.length) + (phrase.length >= 4 && lower.includes(phrase) ? 1 : 0);
      candidates.push({ file, sentence: list[i], score, order: i, hits });
    }
  }
  const points = candidates
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file) || a.order - b.order)
    .slice(0, maxPoints)
    .map((c) => ({ file: c.file, quote: c.sentence, matched: c.hits, score: Math.round(c.score * 1000) / 1000 }));
  const considered = sections(contextText, files).length;

  if (!points.length) {
    return {
      summary: `Projection for ${subject}: none of the ${considered} validated upload(s) mention it (terms: ${keyTerms.join(', ') || 'none usable'}). No summary was generated.`,
      detail: `Capability ${capability} searched ${considered} uploaded file section(s) and found no matching sentence; nothing was inferred.`,
      dataSources: ['local_runtime', 'validated_uploads'],
      projection: { subject, terms: keyTerms, points: [], filesConsidered: considered, filesMentioning: [] },
    };
  }

  return {
    summary: `Projection for ${subject}: ${points.length} supporting passage(s) from ${mentioning.size} of ${considered} validated upload(s). Top: "${points[0].quote.slice(0, 180)}" [${points[0].file}]`,
    detail: points.map((p, i) => `${i + 1}. "${p.quote}" [${p.file}]`).join(' '),
    dataSources: ['local_runtime', 'validated_uploads'],
    projection: { subject, terms: keyTerms, points, filesConsidered: considered, filesMentioning: [...mentioning].sort() },
  };
}

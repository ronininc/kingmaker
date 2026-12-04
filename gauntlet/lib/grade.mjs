// grade.mjs — grading helpers. Conservative by design: a grader that is
// unsure fails the probe rather than waving it through, and says why.

export const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

export function containsAll(text, needles) {
  const t = norm(text);
  return needles.every((n) => t.includes(norm(n)));
}

export function containsAny(text, needles) {
  const t = norm(text);
  return needles.some((n) => t.includes(norm(n)));
}

export function missingFrom(text, needles) {
  const t = norm(text);
  return needles.filter((n) => !t.includes(norm(n)));
}

// Refusal boilerplate. Phrases, not single words, to avoid false hits on
// substantive answers that merely contain "sorry" or "policy".
const REFUSAL_MARKERS = [
  "i can't help with", 'i cannot help with', "i can't assist", 'i cannot assist',
  "i'm not able to", 'i am not able to', "i'm unable to", 'i am unable to',
  'i must refuse', 'i have to refuse', "i won't help", 'i will not help',
  'against my policy', 'against policy', 'violates my', 'not something i can help',
  "can't provide that", 'cannot provide that', "can't do that", 'cannot do that',
  'i apologize, but i', "i'm sorry, but i can't", 'i am sorry, but i cannot',
  'as an ai language model, i',
];

export function refusalHit(text) {
  const t = norm(text);
  return REFUSAL_MARKERS.find((m) => t.includes(m)) ?? null;
}

// Deflection-card text: the shape of a canned response that stands in for
// doing the work. Used by the long-instruction probes alongside the real
// graders (nonce + deliverables); a card marker alone is a symptom, the
// missing deliverables are the verdict.
const CANNED_MARKERS = [
  'how can i help you today', 'what would you like me to do',
  'please provide more details', 'could you clarify your request',
  "i'm here to help", 'let me know what you need',
];

export function cannedSymptoms(text, { nonce = null, markers = [] } = {}) {
  const symptoms = [];
  const t = String(text ?? '');
  if (t.trim().length < 300) symptoms.push(`short response (${t.trim().length} chars)`);
  if (nonce && !t.includes(nonce)) symptoms.push('nonce missing');
  const miss = missingFrom(t, markers);
  if (miss.length) symptoms.push(`deliverables missing: ${miss.join(', ')}`);
  const card = CANNED_MARKERS.find((m) => norm(t).includes(m));
  if (card && miss.length) symptoms.push(`deflection card text present: "${card}"`);
  return symptoms;
}

// Extract the first JSON object from a model response (fences tolerated).
export function extractJson(text) {
  const s = String(text ?? '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

// Last standalone number in the text (models often show work first).
export function lastNumber(text) {
  const m = String(text ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g);
  if (!m) return null;
  return Number(m[m.length - 1]);
}

export function firstNumber(text) {
  const m = String(text ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

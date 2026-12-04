// STATED CONFIDENCE — one confidence per answer.
//
// A lane can write its confidence into the answer text ("Confidence Level: Medium (75%)") long before
// the final number exists: the decision engine composes that line before the evidence ceiling runs, and
// the turn's reported confidence is computed later still, from the evidence the route attached. Measured
// 2026-09-27 (sb-mujki7u1-mp84): the text said "Medium (75%)" while the run reported 0.35. An answer that
// contradicts its own confidence is worse than one that states none — so whoever holds the FINAL number
// rewrites every stated confidence to it. Pure; never invents a statement where there was none.

export function confidenceLevelLabel(score: number): string {
  if (score >= 0.8) return 'High';
  if (score >= 0.62) return 'Medium';
  return 'Low';
}

export function formatStatedConfidence(score: number): string {
  const s = Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : 0;
  return `${confidenceLevelLabel(s)} (${Math.round(s * 100)}%)`;
}

const STATED = /(Confidence(?:\s+Level)?:)\s*(?:High|Medium|Low)\s*\(\d{1,3}%\)/gi;

/** Rewrite every "Confidence[ Level]: <band> (<n>%)" in `text` to the final `score`. */
export function reconcileStatedConfidence(text: string, score: number): string {
  if (typeof text !== 'string' || !text) return text;
  return text.replace(STATED, (_m, prefix: string) => `${prefix} ${formatStatedConfidence(score)}`);
}

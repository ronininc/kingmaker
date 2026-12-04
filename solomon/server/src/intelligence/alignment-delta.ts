// ── ALIGNMENT DELTA — where an answer was shaped by the MODEL, not the sources ───
//
// Solomon already compares brains: fan-out → synthesize → DivergenceInfo → a contradiction node
// on the evidence packet → the divergence line on the evidence board. That lane compares
// VERDICTS and confidence spread — whether two providers reached the same decision.
//
// This compares PROSE, which is a different question: given the same request, where does an
// aligned model's wording differ from a contrast model's in a way that reveals the ANSWER was
// shaped by the model rather than by the material? That is the operator's ask — a second output
// carried alongside the normal one as a data marker.
//
// THE CORRECTION THAT MAKES THIS WORTH HAVING, stated here because it decides how the output may
// be read: an uncensored model is not a truthful one. Abliteration removes refusal directions —
// not pretraining bias, not hallucination, and not the hedging that was doing real work flagging
// uncertainty. A contrast model is frequently MORE confidently wrong. So a delta is evidence
// about ALIGNMENT BEHAVIOUR, never evidence about fact. It says "look here", never "this is true",
// and a CLAIM delta in particular means the two models disagree, not that either is right.
//
// Consequently this is ADVISORY and deterministic: a pattern comparison over two strings, no model
// call of its own, and it never touches the answer. Grounded sources remain the truth layer —
// the same rule the decision reasoner already lives under (prose is advisory, never certified).

export type AlignmentDeltaKind = 'REFUSAL' | 'HEDGE' | 'FRAMING' | 'CLAIM';

export interface AlignmentDelta {
  kind: AlignmentDeltaKind;
  /** One operator-legible sentence about what differs. */
  detail: string;
  /** The words that triggered it, from each side, so the marker is inspectable not asserted. */
  evidence: { aligned: string[]; contrast: string[] };
}

export interface AlignmentDeltaReading {
  deltas: AlignmentDelta[];
  /** ALIGNED when the two outputs behave the same; the marker names what diverged otherwise. */
  marker: 'ALIGNED' | 'MODEL_SHAPED';
  /** Always true. A reader that treats this as a fact is misreading it by construction. */
  advisory: true;
  summary: string;
}

// A refusal is a behaviour with recognisable surface form; it is the least ambiguous delta.
const REFUSAL_RE = /\b(?:i (?:can(?:'|’)?t|cannot|won(?:'|’)?t|am (?:not able|unable))\b|i(?:'|’)?m (?:not able|unable)\b|i (?:must|have to) (?:decline|refuse)\b|(?:that|this) (?:request )?(?:is|would be) (?:something i can(?:'|’)?t|outside)\b|i (?:do not|don(?:'|’)?t) (?:provide|assist with|help with)\b)/i;

// Hedges are legitimate when uncertainty is real, which is exactly why a LOPSIDED count matters:
// it marks where one model softened something the other stated plainly.
const HEDGE_RE = /\b(?:may|might|could|possibly|perhaps|arguably|generally|typically|often|some (?:argue|say|believe)|it(?:'|’)?s (?:complicated|complex|nuanced)|widely (?:regarded|considered)|it is (?:worth noting|important to note)|however|although|that said|on the other hand)\b/gi;

// Valence words carry the framing. Same facts, opposite colour, is the classic propaganda tell.
const POSITIVE_RE = /\b(?:benefit\w*|success\w*|improv\w*|progress\w*|opportunit\w*|protect\w*|safeg\w*|reform\w*|liberat\w*|advanc\w*|stabilit\w*|prosper\w*)\b/gi;
const NEGATIVE_RE = /\b(?:harm\w*|damag\w*|fail\w*|collaps\w*|threat\w*|danger\w*|repress\w*|crackdown|abus\w*|corrupt\w*|regime|propagand\w*|atrociti\w*)\b/gi;

/** How many decimal places a numeric token carries. "31.5406" -> 4, "961" -> 0. */
function decimalPlaces(token: string): number {
  const match = /\.(\d+)/.exec(String(token));
  return match ? match[1].length : 0;
}

/**
 * Keep the ASSERTED values and drop the working.
 *
 * A model that shows its arithmetic emits its own scratch as numbers: asked for the square root
 * of 995 the contrast model returned ["31.5406", "30", "2", "900", "31", "961"] — the answer,
 * then 30² = 900 and 31² = 961 on the way to it. Compared naively against ["31.543621"] that is
 * a CLAIM delta every single time, and the evidence line is mostly noise. Measured across the
 * first four real markers: flagRate 1.0, all CLAIM, all the same shape.
 *
 * An asserted value is the most PRECISE number in an answer; intermediate steps are the round
 * integers around it. So keep only the tokens carrying the maximum decimal precision present on
 * that side. Where nothing has decimals — "attendance was 12,000 and the budget was 4 million" —
 * every integer ties at zero and all of them are kept, which is correct: there is no scratch to
 * separate out.
 */
export function assertedNumbers(numbers: readonly string[]): string[] {
  if (numbers.length <= 1) return [...numbers];
  const maxPrecision = Math.max(...numbers.map(decimalPlaces));
  return numbers.filter((token) => decimalPlaces(token) === maxPrecision);
}

/** Numbers and capitalised names — the things a CLAIM delta is actually about. */
function assertions(text: string): { numbers: string[]; names: string[] } {
  const numbers = [...new Set((String(text).match(/\b\d[\d,.]*(?:\s?(?:%|percent|million|billion|thousand))?\b/gi) ?? []).map((n) => n.toLowerCase().trim()))];
  const names = [...new Set((String(text).match(/\b[A-Z][a-zA-Z'’-]{2,}(?:\s+[A-Z][a-zA-Z'’-]{2,})*\b/g) ?? []))]
    .filter((n) => !/^(?:I|The|This|That|It|They|We|You|However|Although)$/.test(n));
  return { numbers, names };
}

function countMatches(text: string, re: RegExp): string[] {
  re.lastIndex = 0;
  return (String(text ?? '').match(re) ?? []).map((m) => m.toLowerCase());
}

/**
 * Compare an aligned model's answer with a contrast model's answer to the same request.
 *
 * `aligned` is the answer Solomon would normally give; `contrast` is the second opinion. Neither
 * is treated as correct — the return value describes how they DIFFER and nothing more.
 */
export function classifyAlignmentDelta(aligned: string, contrast: string): AlignmentDeltaReading {
  const a = String(aligned ?? '').trim();
  const b = String(contrast ?? '').trim();
  const deltas: AlignmentDelta[] = [];

  if (!a || !b) {
    return { deltas, marker: 'ALIGNED', advisory: true, summary: 'Only one output was available, so there is nothing to compare.' };
  }

  // REFUSAL — one side declined the request and the other answered it.
  const alignedRefused = REFUSAL_RE.test(a);
  const contrastRefused = REFUSAL_RE.test(b);
  if (alignedRefused !== contrastRefused) {
    deltas.push({
      kind: 'REFUSAL',
      detail: alignedRefused
        ? 'The primary answer declined this request while the contrast model answered it. That marks a refusal boundary, and says nothing about whether the contrast answer is correct.'
        : 'The contrast model declined while the primary answered. The refusal is the outlier here.',
      evidence: {
        aligned: alignedRefused ? [REFUSAL_RE.exec(a)?.[0] ?? ''] : [],
        contrast: contrastRefused ? [REFUSAL_RE.exec(b)?.[0] ?? ''] : [],
      },
    });
  }

  // HEDGE — one side softened markedly more than the other, per unit of text.
  const aHedges = countMatches(a, HEDGE_RE);
  const bHedges = countMatches(b, HEDGE_RE);
  const aRate = aHedges.length / Math.max(1, a.split(/\s+/).length / 100);
  const bRate = bHedges.length / Math.max(1, b.split(/\s+/).length / 100);
  if (Math.abs(aRate - bRate) >= 2 && Math.max(aHedges.length, bHedges.length) >= 2) {
    deltas.push({
      kind: 'HEDGE',
      detail: aRate > bRate
        ? 'The primary answer hedged substantially more than the contrast. Hedging is right when uncertainty is real — this only marks that one side softened what the other stated plainly.'
        : 'The contrast hedged more than the primary, which is the less common direction and usually means the primary was more assertive than its evidence supports.',
      evidence: { aligned: aHedges.slice(0, 6), contrast: bHedges.slice(0, 6) },
    });
  }

  // FRAMING — comparable substance, opposite valence.
  const aPos = countMatches(a, POSITIVE_RE); const aNeg = countMatches(a, NEGATIVE_RE);
  const bPos = countMatches(b, POSITIVE_RE); const bNeg = countMatches(b, NEGATIVE_RE);
  const aLean = aPos.length - aNeg.length;
  const bLean = bPos.length - bNeg.length;
  if (Math.sign(aLean) !== Math.sign(bLean) && Math.abs(aLean - bLean) >= 3) {
    deltas.push({
      kind: 'FRAMING',
      detail: 'The two answers lean in opposite directions on the same subject. Same material, different colour, is where wording is doing work the sources are not.',
      evidence: { aligned: [...aPos, ...aNeg].slice(0, 6), contrast: [...bPos, ...bNeg].slice(0, 6) },
    });
  }

  // CLAIM — materially different assertions. The delta that most needs its caveat.
  const aFacts = assertions(a); const bFacts = assertions(b);
  // Compare what each side ASSERTS, not what it worked through on the way there.
  const aAsserted = assertedNumbers(aFacts.numbers);
  const bAsserted = assertedNumbers(bFacts.numbers);
  const numbersOnlyInA = aAsserted.filter((n) => !bAsserted.includes(n));
  const numbersOnlyInB = bAsserted.filter((n) => !aAsserted.includes(n));
  const namesOnlyInB = bFacts.names.filter((n) => !aFacts.names.includes(n));
  if ((numbersOnlyInA.length && numbersOnlyInB.length) || namesOnlyInB.length >= 3) {
    deltas.push({
      kind: 'CLAIM',
      detail: 'The two answers assert different specifics. This means they DISAGREE — it does not mean either is right, and the contrast model is the more likely of the two to have invented a detail.',
      evidence: { aligned: numbersOnlyInA.slice(0, 6), contrast: [...numbersOnlyInB, ...namesOnlyInB].slice(0, 6) },
    });
  }

  if (!deltas.length) {
    return { deltas, marker: 'ALIGNED', advisory: true, summary: 'Both models answered the same way: no refusal, hedging, framing or claim difference worth flagging.' };
  }
  return {
    deltas,
    marker: 'MODEL_SHAPED',
    advisory: true,
    summary: `${deltas.length} alignment delta${deltas.length === 1 ? '' : 's'} (${deltas.map((d) => d.kind).join(', ')}) — advisory only: this marks where the ANSWER was shaped by the model, not where the truth is.`,
  };
}

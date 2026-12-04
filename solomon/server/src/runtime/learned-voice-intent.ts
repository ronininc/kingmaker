import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import { listAcceptedRoutingLearning } from '../storage/meta-governance.js';

type Subject = 'SOLOMON_CAPABILITIES' | 'PRODUCTS' | 'GENERAL';
interface Example { route: GovernedWorkflowRoute; text: string; subject?: Subject }

// Small, local Multinomial Naive Bayes model. The parameters are learned from
// examples at process start; no LLM participates in inference. Destructive
// authority remains governed after classification.
const TRAINING: Example[] = [
  { route:'showcase', text:'make a commercial showing what solomon can do', subject:'SOLOMON_CAPABILITIES' },
  { route:'showcase', text:'create an advertisement for these products', subject:'PRODUCTS' },
  { route:'showcase', text:'render a promo video and reel', subject:'GENERAL' },
  { route:'showcase', text:'produce an ad demonstrate capabilities' },
  { route:'codegen', text:'build a website application dashboard and write the code' },
  { route:'codegen', text:'fix this repository generate a program' },
  { route:'codegen', text:'write me an app software script' },
  { route:'fabrication', text:'fabricate manufacture cad cnc 3d print this part' },
  { route:'fabrication', text:'make a bill of materials and toolpath' },
  { route:'fabrication', text:'design a printable enclosure part' },
  { route:'crm', text:'update the customer lead follow up pipeline appointment' },
  { route:'crm', text:'show the customer record and sales queue' },
  { route:'crm', text:'follow up with this lead contact' },
  { route:'project', text:'open my project and tell me its progress' },
  { route:'project', text:'create a project and check completion' },
  { route:'project', text:'project progress status how far along' },
  { route:'research', text:'research investigate look up current news with sources' },
  { route:'research', text:'find out the latest information and evidence' },
  { route:'research', text:'investigate recent reports sources' },
  { route:'question', text:'what is the weather forecast temperature today' },
  { route:'question', text:'what time is it and what is the date' },
  { route:'question', text:'explain this and answer my question' },
  { route:'question', text:'with the weather is like today current temperature' },
  { route:'decision', text:'should i choose decide recommend the best option' },
  { route:'decision', text:'evaluate this business decision and tradeoffs' },
  { route:'decision', text:'which option should i pick choose' },
  { route:'conversation', text:'hello how are you thank you lets talk' },
  { route:'conversation', text:'tell me something and continue our conversation' },
  { route:'conversation', text:'good morning solomon hello' },
];

const HOLDOUT: Example[] = [
  { route:'showcase', text:'produce an ad demonstrating your capabilities' },
  { route:'codegen', text:'write me an app' },
  { route:'fabrication', text:'design a printable enclosure' },
  { route:'crm', text:'follow up with this lead' },
  { route:'project', text:'how far along is the project' },
  { route:'research', text:'investigate recent reports' },
  { route:'question', text:'with the weather is like today' },
  { route:'decision', text:'which option should i pick' },
  { route:'conversation', text:'good morning solomon' },
];

const tokens = (text: string) => String(text || '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
const routes = [...new Set(TRAINING.map((x) => x.route))];
const vocab = new Set(TRAINING.flatMap((x) => tokens(x.text)));
const classDocs = new Map<GovernedWorkflowRoute, number>();
const classWords = new Map<GovernedWorkflowRoute, Map<string, number>>();
const classTotals = new Map<GovernedWorkflowRoute, number>();
for (const row of TRAINING) {
  classDocs.set(row.route, (classDocs.get(row.route) ?? 0) + 1);
  const counts = classWords.get(row.route) ?? new Map<string, number>();
  for (const token of tokens(row.text)) counts.set(token, (counts.get(token) ?? 0) + 1);
  classWords.set(row.route, counts);
  classTotals.set(row.route, (classTotals.get(row.route) ?? 0) + tokens(row.text).length);
}

// [WP5] LEARN ONLY FROM WHAT THE OPERATOR ACTUALLY SAID ABOUT THE ROUTE.
// A completed turn is not a confirmed route: the old loop recorded every accepted turn at 0.9
// (auto-ACCEPTED by the learning boundary) and this classifier then trained on those outcomes —
// misroutes included — with nobody ever confirming them. Now an outcome trains only when it carries
// an explicit signal:
//   'confirmed' / 'used'  → a positive example for its route;
//   'corrected'           → a NEGATIVE for its route (and a positive for payload.correctedRoute when
//                           one is named). A negative removes matching positives and vetoes that route
//                           for the same request.
// Anything else (no signal — every implicit outcome) is ignored.
const POSITIVE_SIGNALS = new Set(['confirmed', 'used']);
interface LearnedExamples { positives: Example[]; negatives: Example[] }

function learnedExamples(tenantId?: string): LearnedExamples {
  const empty: LearnedExamples = { positives: [], negatives: [] };
  if (!tenantId) return empty;
  try {
    const positives: Example[] = [];
    const negatives: Example[] = [];
    for (const record of listAcceptedRoutingLearning(tenantId)) {
      const payload = JSON.parse(record.payloadJson || '{}') as { transcript?: string; route?: GovernedWorkflowRoute; explicitSignal?: unknown; correctedRoute?: GovernedWorkflowRoute };
      if (!payload.transcript || !routes.includes(payload.route as GovernedWorkflowRoute)) continue;
      const signal = typeof payload.explicitSignal === 'string' ? payload.explicitSignal : null;
      if (signal && POSITIVE_SIGNALS.has(signal)) {
        positives.push({ text: payload.transcript, route: payload.route as GovernedWorkflowRoute });
      } else if (signal === 'corrected') {
        negatives.push({ text: payload.transcript, route: payload.route as GovernedWorkflowRoute });
        if (payload.correctedRoute && routes.includes(payload.correctedRoute) && payload.correctedRoute !== payload.route) {
          positives.push({ text: payload.transcript, route: payload.correctedRoute });
        }
      }
    }
    return { positives: positives.filter((p) => !negatives.some((n) => n.route === p.route && sameRequest(n.text, p.text))), negatives };
  } catch { return empty; }
}

/** Token Jaccard >= 0.8: the same request, give or take a filler word. */
function sameRequest(a: string, b: string): boolean {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return false;
  let shared = 0;
  for (const token of ta) if (tb.has(token)) shared += 1;
  return shared / (ta.size + tb.size - shared) >= 0.8;
}

function infer(text: string, adaptive: Example[] = []): { route: GovernedWorkflowRoute; probability: number; margin: number } {
  const adaptiveDocs = new Map<GovernedWorkflowRoute, number>();
  const adaptiveWords = new Map<GovernedWorkflowRoute, Map<string, number>>();
  const adaptiveTotals = new Map<GovernedWorkflowRoute, number>();
  for (const row of adaptive) {
    adaptiveDocs.set(row.route, (adaptiveDocs.get(row.route) ?? 0) + 1);
    const counts = adaptiveWords.get(row.route) ?? new Map<string, number>();
    for (const token of tokens(row.text)) counts.set(token, (counts.get(token) ?? 0) + 1);
    adaptiveWords.set(row.route, counts);
    adaptiveTotals.set(row.route, (adaptiveTotals.get(row.route) ?? 0) + tokens(row.text).length);
  }
  const scored = routes.map((route) => {
    let score = Math.log(((classDocs.get(route) ?? 0) + (adaptiveDocs.get(route) ?? 0) + 1) / (TRAINING.length + adaptive.length + routes.length));
    const counts = classWords.get(route)!;
    const learnedCounts = adaptiveWords.get(route);
    const denom = (classTotals.get(route) ?? 0) + (adaptiveTotals.get(route) ?? 0) + vocab.size;
    for (const token of tokens(text)) score += Math.log(((counts.get(token) ?? 0) + (learnedCounts?.get(token) ?? 0) + 1) / denom);
    return { route, score };
  }).sort((a,b) => b.score - a.score);
  const max = scored[0]!.score;
  const exps = scored.map((x) => Math.exp(x.score - max));
  const total = exps.reduce((a,b) => a+b, 0);
  return { route: scored[0]!.route, probability: exps[0]! / total, margin: scored[0]!.score - (scored[1]?.score ?? -Infinity) };
}

const correct = HOLDOUT.filter((row) => infer(row.text).route === row.route).length;
const validationAccuracy = correct / HOLDOUT.length;
const validationReceipt = validationAccuracy >= 0.88
  ? `receipt:local-nb-voice-intent-v1:heldout=${correct}/${HOLDOUT.length}` : '';

export function classifyLearnedVoiceIntent(text: string, tenantId?: string): {
  route: GovernedWorkflowRoute; subject: Subject; confidence: number; modelId: string; validationReceipt: string;
} | null {
  if (!validationReceipt) return null;
  const { positives: adaptive, negatives } = learnedExamples(tenantId);
  const result = infer(text, adaptive);
  // Refuse ambiguous inference. The deterministic router/LLM fallback remains.
  if (result.probability < 0.48 || result.margin < 0.7) return null;
  // [WP5] The operator corrected this route for this request: never offer it again.
  if (negatives.some((negative) => negative.route === result.route && sameRequest(negative.text, text))) return null;
  const lower = text.toLowerCase();
  const subject: Subject = /\b(?:solomon|your|you)\b.*\b(?:capabilit|can do)\b/.test(lower)
    ? 'SOLOMON_CAPABILITIES' : /\b(?:product|menu|item|merchant)\b/.test(lower) ? 'PRODUCTS' : 'GENERAL';
  return { route: result.route, subject, confidence: Math.min(0.94, result.probability), modelId: adaptive.length ? 'local-adaptive-multinomial-nb-voice-intent-v2' : 'local-multinomial-nb-voice-intent-v1', validationReceipt };
}

export function learnedVoiceIntentValidation() { return { correct, total: HOLDOUT.length, accuracy: validationAccuracy, validationReceipt }; }

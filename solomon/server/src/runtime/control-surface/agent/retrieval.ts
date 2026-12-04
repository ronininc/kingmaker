// Tool retrieval for the WP2 agent loop: BM25F over each descriptor's name, verbs, keywords and description.
//
// Field weights / boosts (spec): name ×3, verb ×1.5, keywords and description ×1; a query that mentions the
// tool's app/provider (e.g. "github" for mcp:github:*) multiplies the score by 2; a descriptor that matches an
// active goal keyword multiplies it by 1.2. Deterministic: ties break on toolId.
//
// Descriptions of MCP tools are third-party text. Here they are only matched lexically (never executed or
// followed), and the loop never auto-picks a retrieval hit that needs arguments, so keyword-stuffing can at
// most surface a zero-argument tool as a PROPOSAL the owner still confirms.
import type { ToolDescriptor } from '../contracts.js';

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'about', 'from', 'by', 'into', 'onto', 'up', 'as',
  'is', 'are', 'be', 'was', 'were', 'it', 'its', 'this', 'that', 'these', 'those', 'my', 'me', 'i', 'you', 'your', 'our', 'we', 'us',
  'please', 'can', 'could', 'would', 'will', 'hey', 'ok', 'okay', 'solomon', 'some', 'any', 'all', 'just', 'now', 'then', 'll', 's', 't', 'd',
  'new', 'tool', 'using', 'use', 'via',
]);

export function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && /(sh|ch|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) return w.slice(0, -1);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  return w;
}

/** Lowercase, split snake_case/camelCase/punctuation, drop stopwords, stem. */
export function tokenize(text: string): string[] {
  return String(text ?? '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !STOPWORDS.has(t))
    .map(stem)
    .filter((t) => t && !STOPWORDS.has(t));
}

type Field = 'name' | 'verbs' | 'keywords' | 'description';
const FIELD_WEIGHT: Record<Field, number> = { name: 3, verbs: 1.5, keywords: 1, description: 1 };
const K1 = 1.2;
const B = 0.75;
export const APP_MENTION_BOOST = 2;
export const GOAL_KEYWORD_BOOST = 1.2;

export interface IndexedTool { descriptor: ToolDescriptor; fields: Record<Field, string[]>; appTerms: Set<string>; all: Set<string> }

function toolName(toolId: string): string {
  const parts = toolId.split(/[:.]/);
  return parts[parts.length - 1] ?? toolId;
}
export function appTermsOf(d: ToolDescriptor): Set<string> {
  const terms = new Set<string>();
  for (const part of String(d.providerId ?? '').split(/[:.]/)) for (const t of tokenize(part)) if (t !== 'mcp') terms.add(t);
  return terms;
}
export function indexTool(d: ToolDescriptor): IndexedTool {
  const fields: Record<Field, string[]> = {
    name: tokenize(`${d.title} ${toolName(d.toolId)}`),
    verbs: (d.verbs ?? []).flatMap((v) => tokenize(v)),
    keywords: (d.keywords ?? []).flatMap((k) => tokenize(k)),
    description: tokenize(d.description ?? '').slice(0, 200),
  };
  return { descriptor: d, fields, appTerms: appTermsOf(d), all: new Set(Object.values(fields).flat()) };
}

export interface RankedTool { descriptor: ToolDescriptor; score: number; matchedFields: Field[] }

export function rankTools(descriptors: ToolDescriptor[], text: string, k: number, opts: { goalKeywords?: string[] } = {}): RankedTool[] {
  const docs = descriptors.map(indexTool);
  const query = [...new Set(tokenize(text))];
  if (!docs.length || !query.length) return [];
  const n = docs.length;
  const avg: Record<Field, number> = { name: 0, verbs: 0, keywords: 0, description: 0 };
  for (const f of Object.keys(avg) as Field[]) avg[f] = docs.reduce((s, d) => s + d.fields[f].length, 0) / n || 1;
  const df = new Map<string, number>();
  for (const q of query) df.set(q, docs.filter((d) => d.all.has(q)).length);
  const goalTerms = new Set((opts.goalKeywords ?? []).flatMap((g) => tokenize(g)));
  const queryTerms = new Set(query);
  const ranked: RankedTool[] = [];
  for (const doc of docs) {
    let score = 0;
    const matched = new Set<Field>();
    for (const q of query) {
      const d = df.get(q) ?? 0;
      if (!d) continue;
      const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
      for (const f of Object.keys(FIELD_WEIGHT) as Field[]) {
        const tf = doc.fields[f].filter((t) => t === q).length;
        if (!tf) continue;
        matched.add(f);
        score += FIELD_WEIGHT[f] * idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.fields[f].length) / avg[f])));
      }
    }
    if (score <= 0) continue;
    if ([...doc.appTerms].some((t) => queryTerms.has(t))) score *= APP_MENTION_BOOST;
    if (goalTerms.size && [...doc.all].some((t) => goalTerms.has(t))) score *= GOAL_KEYWORD_BOOST;
    ranked.push({ descriptor: doc.descriptor, score: Math.round(score * 1000) / 1000, matchedFields: [...matched] });
  }
  ranked.sort((a, b) => b.score - a.score || a.descriptor.toolId.localeCompare(b.descriptor.toolId));
  return ranked.slice(0, Math.max(0, k));
}

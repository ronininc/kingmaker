// The model-backed CAD code generator: Solomon's commercial-safe coding model
// (qwen2.5-coder:7b, wired via SOLOMON_LOCAL_CODING_MODEL) writes the parametric
// build123d script. Reuses the SAME local coding provider that produces code
// elsewhere, so there is one coding lane, not a parallel one. Returns null when
// no coding model is configured (honest — the fabrication lane then fails closed
// instead of pretending) or when the model produced nothing usable.

import { localModelCodingProvider } from '../coding/local-model-provider.js';
import type { CadCodeGenerator } from './cad-fabrication.js';

/** Strip a markdown code fence / reasoning block if the model wrapped its script. */
function unwrapScript(raw: string): string {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const fenced = withoutThink.match(/```(?:python|py)?\r?\n([\s\S]*?)```/);
  return (fenced?.[1] ?? withoutThink).trim();
}

export const modelCadCodeGenerator: CadCodeGenerator = async (prompt: string) => {
  const ctx = { repoRoot: process.cwd(), env: process.env };
  if (!localModelCodingProvider.available(ctx)) return null;
  const request = { kind: 'GENERATE' as const, intent: prompt, outputPath: 'part.py' };
  if (!localModelCodingProvider.handles(request)) return null;
  const generate = localModelCodingProvider.generateAsync;
  if (!generate) return null;
  const result = await generate(request, ctx);
  if (!result.ok) return null;
  const content = result.changes[0]?.content ?? '';
  const script = unwrapScript(content);
  return script.length > 0 ? script : null;
};

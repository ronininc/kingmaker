// LIVE wiring for the first-launch installer. The planner in first-launch-installer.ts is
// pure over injected facts; this is the impure edge that gathers the REAL host facts and
// feeds them in, so the pure planner has a live caller (the /api/onboarding/launch-plan
// route). It reuses the existing primitives end to end — os memory/cores, the existing
// GPU probe, the existing live Ollama model set (the same source computeRuntimeCapacityPlan
// consumes), and the knowledge-fields contract — and invents no new detector.

import { totalmem, cpus, homedir } from 'node:os';
import { statfsSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeGpu } from './gpu-probe.js';
import { modelCandidatesFromStatus } from './runtime-capacity-plan.js';
import { getOllamaLocalProviderStatus } from './ollama-local-provider.js';
import { buildFirstLaunchPlan, type FirstLaunchPlan } from './first-launch-installer.js';

const HERE = dirname(fileURLToPath(import.meta.url));

interface KnowledgeFieldContract {
  field?: string;
  subdir?: string;
  optional?: boolean;
  required?: boolean;
  languageEngine?: boolean;
}

/** The knowledge bases a complete library must hold, in contract order, with the mandatory
 *  subset flagged. Mirrors desktop/knowledge-provision.mjs targetFields (non-optional
 *  fields) and its REQUIRED_CORPUS_RECEIPTS (the language decryption engine is mandatory). */
export function loadKnowledgeFieldPlan(env: NodeJS.ProcessEnv = process.env): { knowledgeFields: string[]; requiredFields: string[] } {
  const candidates = [
    env.SOLOMON_KNOWLEDGE_FIELDS,
    join(process.cwd(), 'contracts', 'knowledge-fields.json'),
    join(HERE, '..', '..', '..', 'contracts', 'knowledge-fields.json'),
    join(HERE, '..', '..', '..', '..', 'contracts', 'knowledge-fields.json'),
  ].filter(Boolean) as string[];
  for (const path of candidates) {
    try {
      if (!existsSync(path)) continue;
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { fields?: KnowledgeFieldContract[] } | KnowledgeFieldContract[];
      const fields = Array.isArray(parsed) ? parsed : parsed.fields ?? [];
      const usable = fields.filter((f) => !f.optional && (f.field ?? f.subdir));
      const knowledgeFields = usable.map((f) => String(f.field ?? f.subdir));
      const requiredFields = usable.filter((f) => f.required === true || f.languageEngine === true).map((f) => String(f.field ?? f.subdir));
      if (knowledgeFields.length) return { knowledgeFields, requiredFields };
    } catch { /* try the next candidate path */ }
  }
  // Fallback core set (mirrors the provisioner's FALLBACK_CORE) if the contract can't be read.
  const knowledgeFields = ['software', 'language', 'primary-documents', 'religion', 'classics', 'history', 'philosophy', 'encyclopedia'];
  return { knowledgeFields, requiredFields: ['language'] };
}

function diskFreeBytes(): number {
  try {
    const s = statfsSync(homedir());
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return 0;
  }
}

/** Compute the first-launch plan from the REAL host. Bounded — never throws; if Ollama is
 *  unreachable the plan still builds from host facts alone (empty model set). */
export async function computeLiveFirstLaunchPlan(options: { timeoutMs?: number } = {}): Promise<FirstLaunchPlan> {
  let installedModels: ReturnType<typeof modelCandidatesFromStatus> = [];
  try {
    const status = await getOllamaLocalProviderStatus({ timeoutMs: options.timeoutMs ?? 1500 });
    installedModels = modelCandidatesFromStatus(status.models, status.modelSizes ?? {});
  } catch { /* Ollama unavailable — plan is still valid from host facts alone. */ }

  const { knowledgeFields, requiredFields } = loadKnowledgeFieldPlan();
  return buildFirstLaunchPlan({
    host: {
      totalMemoryBytes: totalmem(),
      performanceCores: Math.max(1, cpus().length),
      installedModels,
      gpu: probeGpu(),
      diskFreeBytes: diskFreeBytes(),
    },
    knowledgeFields,
    requiredFields,
  });
}

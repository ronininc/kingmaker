import { isAbsolute } from 'node:path';
import { statSync } from 'node:fs';
import type { ProductionJob, ProductionStage, ProductionEngine, StageResult } from './production-jobs.js';

export function upstreamArtifacts(job: ProductionJob, stage: ProductionStage): Partial<Record<ProductionEngine, string>> {
  const byId = new Map(job.stages.map(s => [s.id, s]));
  const out: Partial<Record<ProductionEngine, string>> = {};
  for (const id of new Set([...stage.dependsOn, ...(stage.enhancedBy ?? [])])) {
    const source = byId.get(id);
    if (source?.status === 'COMPLETE' && source.artifact) out[source.engine] = source.artifact;
  }
  return out;
}

/** A project handle or failed validation is never a completed production artifact. */
export function codegenArtifactResult(result: {
  outputTruth?: string; artifactOpenPath?: string; blockedReasons?: string[];
  completionBlockedUntilPreview?: boolean;
}): StageResult {
  const blocked = result.blockedReasons?.filter(Boolean) ?? [];
  if (result.outputTruth !== 'TESTED' || blocked.length || result.completionBlockedUntilPreview) {
    return { ok: false, reason: blocked.length ? `CodeGen blocked: ${blocked.join('; ').slice(0, 300)}`
      : `CodeGen validation incomplete (outputTruth ${result.outputTruth ?? 'unknown'})` };
  }
  const path = result.artifactOpenPath;
  try {
    if (path && isAbsolute(path)) {
      const stat = statSync(path);
      if (stat.isFile() && stat.size > 0) return { ok: true, artifact: path };
    }
  } catch { /* Missing files remain failed even when an old validation receipt passed. */ }
  return { ok: false, reason: 'CodeGen produced no readable, nonempty local artifact.' };
}

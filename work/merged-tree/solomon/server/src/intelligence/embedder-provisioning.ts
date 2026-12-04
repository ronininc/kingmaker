// ── UNIFIED EMBEDDER PROVISIONING — wired, dormant-until-weights, consent-gated ────
//
// The grounding path's semantic re-rank (grounded-answer.ts semanticRerank) is ALREADY
// wired to the model2vec static embedder (static-embedding.ts). It is ADVISORY: it
// reorders already-gated passages only and returns the keyword order unchanged whenever
// no embedder is loaded — so the path is safe and inert until weights exist, and lights
// up automatically once they do (defaultPassageEmbedder retries the weights dir on an
// interval, no restart needed).
//
// The WEIGHTS are a consent-gated install (`npm --prefix server run bootstrap:embeddings` from the repo root fetches the
// MIT-licensed potion-retrieval-32M into the data dir). This module DISCLOSES that
// provisioning state WITHOUT downloading anything: it reports the resolved weights dir,
// whether weights are present on disk, and the exact operator command to provision them.
// It performs NO network access and never loads the model — a pure readiness readout.

import { statSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';

export interface EmbedderProvisioning {
  /** The unified embedder the grounding re-rank binds to. */
  embedder: 'model2vec/potion-retrieval-32M';
  /** Resolved weights directory (SOLOMON_STATIC_EMBEDDING_DIR override, else data dir). */
  weightsDir: string;
  /** Whether the weight files (model.safetensors + tokenizer.json, both non-empty) are on disk right now
   *  (checked, never downloaded). An existing but EMPTY directory — e.g. left by a failed download — is NOT present. */
  weightsPresent: boolean;
  /** The seam is wired regardless of weight presence — it is inert, not broken, when absent. */
  wired: true;
  /** ACTIVE once weights are present; DORMANT (keyword-order no-op) until then. */
  status: 'ACTIVE' | 'DORMANT_UNTIL_WEIGHTS';
  /** The re-rank is advisory: reorder-only, never gates evidence, fail-safe to keyword order. */
  advisoryOnly: true;
  /** The consent-gated install command — disclosed, NOT executed here. */
  provisionCommand: 'npm --prefix server run bootstrap:embeddings';
  /** True: provisioning requires an explicit operator step; no auto-download. */
  consentGated: true;
  /** Human-readable disclosure. */
  disclosure: string;
}

/** Resolve the weights directory the grounding re-rank reads (same resolution as grounded-answer). */
export function resolveEmbedderWeightsDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.SOLOMON_STATIC_EMBEDDING_DIR?.trim();
  return override && override.length > 0 ? override : join(getDataRoot(), 'models', 'static-embedding');
}

/** The files static-embedding.ts loadStaticModel() needs; each must exist and be non-empty. */
export const EMBEDDER_WEIGHT_FILES = ['model.safetensors', 'tokenizer.json'] as const;

function nonEmptyFile(path: string): boolean {
  try { const st = statSync(path); return st.isFile() && st.size > 0; } catch { return false; }
}

/** True only when every required weight file exists and is non-empty (a bare/empty dir is NOT weights). */
export function embedderWeightsPresent(weightsDir: string): boolean {
  return EMBEDDER_WEIGHT_FILES.every((file) => nonEmptyFile(join(weightsDir, file)));
}

/**
 * Report the unified-embedder provisioning state. Pure + read-only: no network, no model
 * load — it only checks whether the weight FILES are present (non-empty) and discloses how to
 * provision them. An empty directory (e.g. left behind by a failed download) reports DORMANT.
 */
export function describeEmbedderProvisioning(env: NodeJS.ProcessEnv = process.env): EmbedderProvisioning {
  const weightsDir = resolveEmbedderWeightsDir(env);
  const weightsPresent = embedderWeightsPresent(weightsDir);
  return {
    embedder: 'model2vec/potion-retrieval-32M',
    weightsDir,
    weightsPresent,
    wired: true,
    status: weightsPresent ? 'ACTIVE' : 'DORMANT_UNTIL_WEIGHTS',
    advisoryOnly: true,
    provisionCommand: 'npm --prefix server run bootstrap:embeddings',
    consentGated: true,
    disclosure: weightsPresent
      ? 'Unified embedder weights present — the advisory semantic re-rank is ACTIVE (reorder-only; never gates evidence).'
      : 'Unified embedder is WIRED and READY for weight-provision but DORMANT: no weights on disk, so the advisory ' +
        're-rank is a safe keyword-order no-op. Provision the consent-gated weights with `npm --prefix server run bootstrap:embeddings` (from the repo root) ' +
        '(MIT potion-retrieval-32M); the re-rank then activates automatically, no restart. Weights are NOT downloaded here.',
  };
}

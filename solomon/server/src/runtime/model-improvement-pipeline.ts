// THE MODEL-IMPROVEMENT PIPELINE — "tools that teach Solomon to do its job better."
//
// Every other acquisition tool in the spine widens what Solomon CAN reach. This one raises the
// QUALITY of the local brains Solomon already puppets: it describes the concrete, licensed methods
// for turning the operator's own captured data into a stronger model — fine-tuning and weight
// souping — and gates each method to the hardware that can actually run it.
//
// The operator's hardware reality (from the repo owner's notes):
//   • MLX fine-tuning runs on the Mac (Apple Silicon), today, no CUDA.
//   • Unsloth fine-tuning needs an NVIDIA GPU (CUDA).
//   • "Soup" = MODEL SOUPING — averaging several fine-tuned checkpoints' WEIGHTS into one stronger
//     model. It is CUDA-only. The owner's coming hardware upgrade (NVIDIA / a Studio) unlocks CUDA
//     and, with it, both Unsloth and souping.
//
// This module is a pure, deterministic DESCRIPTOR + HARD GATE. It never touches disk or network and
// NOTHING here executes training — planModelImprovement() only says which methods the given hardware
// may run and which stay gated (with the reason), so Solomon proposes the right ladder and never
// promises a CUDA-only step on a Mac.

/** How a model-improvement method reaches the local brain: the training approach it implements. */
export type ModelImprovementMethodId = 'mlx-finetune' | 'unsloth-finetune' | 'model-soup';

/** The training technique a method implements. */
export type ModelImprovementTechnique = 'fine-tune' | 'weight-averaging';

/** A single licensed, hardware-bound way to raise a local model's quality. Pure data — describing a
 *  method never runs it. */
export interface ModelImprovementMethod {
  /** Stable id, also the ladder key. */
  id: ModelImprovementMethodId;
  /** The technique this method implements. */
  method: ModelImprovementTechnique;
  /** HARD gate flag: true means the method cannot run without a CUDA (NVIDIA) GPU. */
  requiresCuda: boolean;
  /** The platform family the method runs on, in plain terms Solomon can show the operator. */
  platform: 'darwin/apple-silicon' | 'cuda/nvidia';
  /** Runnable on the operator's CURRENT (non-CUDA) hardware? Only mlx-finetune is true today. */
  localRunnable: boolean;
  /** What improving the model this way actually buys Solomon. */
  whatItImproves: string;
  /** What the method consumes to produce the stronger model. */
  inputs: string[];
  /** The ordered, human-readable steps — a plan, not an executor. */
  steps: string[];
  /** The concrete, observable proof that the improvement is real (never a self-reported PASS). */
  acceptanceProof: string;
  /** The license of the training tool, so the output boundary stays honest. */
  license: string;
}

/** The reason a method is withheld on the current hardware. */
export interface GatedModelImprovementMethod {
  method: ModelImprovementMethodId;
  reason: string;
}

/** The plan for a given machine: what it may run now, and what waits on the CUDA upgrade. */
export interface ModelImprovementPlan {
  available: ModelImprovementMethod[];
  gated: GatedModelImprovementMethod[];
}

/** The single reason string every CUDA-gated method reports on non-CUDA hardware. */
export const CUDA_GATE_REASON =
  'requires CUDA GPU — activates on the NVIDIA/Studio upgrade' as const;

// ── The catalog. Frozen, deterministic, declaration-order stable. ─────────────────────────────────

const MLX_FINETUNE: ModelImprovementMethod = {
  id: 'mlx-finetune',
  method: 'fine-tune',
  requiresCuda: false,
  platform: 'darwin/apple-silicon',
  localRunnable: true,
  whatItImproves:
    'Teaches the local base model Solomon\'s own job — house voice, governance phrasing, tool-call ' +
    'and answer shapes — by LoRA/QLoRA fine-tuning on the operator\'s captured turns, on the Mac, offline.',
  inputs: [
    'Base model weights (a local open-weight checkpoint, e.g. a Qwen/Llama variant)',
    'A curated instruction dataset built from Solomon\'s captured turns (prompt → accepted output)',
    'Apple Silicon with unified memory (no CUDA, no cloud)',
  ],
  steps: [
    'Assemble and de-duplicate the instruction dataset from captured, operator-approved turns.',
    'Hold out a fixed evaluation slice that never enters training.',
    'Run mlx_lm LoRA/QLoRA fine-tuning on the Mac against the base checkpoint.',
    'Fuse the adapter into a standalone local checkpoint (or keep the adapter for hot-swap).',
    'Score the fused model on the held-out slice and compare against the base model.',
  ],
  acceptanceProof:
    'The fused model beats the base model on the held-out eval slice by a recorded margin, and a ' +
    'sample of its outputs pass Solomon\'s own answer-contract checks — measured, not asserted.',
  license: 'MLX — MIT (Apple); runs fully local on Apple Silicon.',
};

const UNSLOTH_FINETUNE: ModelImprovementMethod = {
  id: 'unsloth-finetune',
  method: 'fine-tune',
  requiresCuda: true,
  platform: 'cuda/nvidia',
  localRunnable: false,
  whatItImproves:
    'Same job-teaching fine-tune as MLX, but on NVIDIA hardware — faster and to larger context/' +
    'model sizes than the Mac can reach, so Solomon\'s local brain can be trained harder after the upgrade.',
  inputs: [
    'Base model weights (a local open-weight checkpoint)',
    'A curated instruction dataset built from Solomon\'s captured turns',
    'An NVIDIA GPU with CUDA (the coming hardware upgrade)',
  ],
  steps: [
    'Assemble and de-duplicate the instruction dataset (shared with the MLX lane).',
    'Hold out a fixed evaluation slice that never enters training.',
    'Run Unsloth LoRA/QLoRA fine-tuning on the CUDA GPU against the base checkpoint.',
    'Merge the adapter into a standalone checkpoint (and optionally export GGUF for local serving).',
    'Score the merged model on the held-out slice and compare against the base model.',
  ],
  acceptanceProof:
    'The merged model beats the base model on the held-out eval slice by a recorded margin, and a ' +
    'sample of its outputs pass Solomon\'s answer-contract checks — measured on the NVIDIA box, not asserted.',
  license: 'Unsloth — Apache-2.0; requires an NVIDIA/CUDA GPU.',
};

const MODEL_SOUP: ModelImprovementMethod = {
  id: 'model-soup',
  method: 'weight-averaging',
  requiresCuda: true,
  platform: 'cuda/nvidia',
  localRunnable: false,
  whatItImproves:
    'Averages the WEIGHTS of several fine-tuned checkpoints (a "soup") into one model that is more ' +
    'robust than any single ingredient — a stronger local brain with no extra inference cost.',
  inputs: [
    'Two or more fine-tuned checkpoints of the SAME architecture (e.g. MLX/Unsloth runs)',
    'A fixed evaluation slice to select ingredients and prove the blend',
    'An NVIDIA GPU with CUDA (souping is CUDA-only)',
  ],
  steps: [
    'Collect the candidate fine-tuned checkpoints (same base architecture and shape).',
    'Score each candidate on the fixed evaluation slice.',
    'Average the weights — uniform, or greedy-soup adding a candidate only when it raises the eval score.',
    'Serialize the averaged weights into one checkpoint.',
    'Score the soup on the eval slice and confirm it beats the best single ingredient.',
  ],
  acceptanceProof:
    'The souped checkpoint scores at or above the best single ingredient on the fixed eval slice — ' +
    'a recorded, reproducible number, never a self-reported PASS.',
  license: 'Model souping (weight averaging) — method is open; the CUDA tooling used to run it is CUDA-only.',
};

/** The full, frozen catalog in stable declaration order (mlx, unsloth, soup). */
export const MODEL_IMPROVEMENT_METHODS: readonly ModelImprovementMethod[] = Object.freeze([
  MLX_FINETUNE,
  UNSLOTH_FINETUNE,
  MODEL_SOUP,
]);

/** True only for real Apple-Silicon Macs (darwin on arm64). */
function isAppleSilicon(hw: { platform: string; arch?: string }): boolean {
  return hw.platform === 'darwin' && (hw.arch === undefined || hw.arch === 'arm64');
}

/**
 * HARD gate. Given the machine's hardware, split the catalog into what may run now and what waits on
 * CUDA. Pure and deterministic — no I/O, and nothing here executes training.
 *
 *   • Non-CUDA hardware → only mlx-finetune is available (and only on Apple Silicon); unsloth-finetune
 *     and model-soup are gated with the CUDA reason.
 *   • CUDA hardware → all three are available.
 */
export function planModelImprovement(hw: {
  platform: string;
  hasCuda: boolean;
  gpu?: string;
  arch?: string;
}): ModelImprovementPlan {
  const available: ModelImprovementMethod[] = [];
  const gated: GatedModelImprovementMethod[] = [];

  for (const method of MODEL_IMPROVEMENT_METHODS) {
    if (method.requiresCuda) {
      // CUDA-only methods (unsloth, soup): available ONLY on real CUDA hardware.
      if (hw.hasCuda) available.push(method);
      else gated.push({ method: method.id, reason: CUDA_GATE_REASON });
      continue;
    }
    // Non-CUDA methods (mlx): runnable on Apple Silicon now; on CUDA boxes still offered as an option.
    if (isAppleSilicon(hw) || hw.hasCuda) {
      available.push(method);
    } else {
      gated.push({
        method: method.id,
        reason: 'requires an Apple Silicon Mac (MLX) — no supported local fine-tune lane on this hardware',
      });
    }
  }

  return { available, gated };
}

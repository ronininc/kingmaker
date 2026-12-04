/**
 * CodeGen model-lane truth classifier.
 *
 * The template lane and the model lane are two different claims. A GREEN codegen
 * suite proves the TEMPLATE lane (CDG-08). It must NEVER be read as proof that a
 * model wrote and passed source unless the model lane is explicitly PROVEN.
 *
 * This pure function encodes that honesty so it is unit-testable without a model
 * or hardware, and so the run.ts wiring cannot silently skip the model lane on a
 * model-capable host: a resolved model is always exercised and its result is
 * classified PROVEN / DEFERRED / FAILED — never quietly counted as a pass.
 */

export type ModelLaneVerdict = 'PROVEN' | 'DEFERRED' | 'FAILED';

export interface ModelLaneInputs {
  /** A coding model actually resolved at the endpoint (the host is model-capable). */
  modelResolved: boolean;
  /** Provenance from the generation result, present only when the lane was exercised. */
  provenance?: { modelGenerated?: boolean; providerId?: string; authority?: string } | null;
  /** outputTruth from the generation result, present only when the lane was exercised. */
  outputTruth?: string | null;
}

export interface ModelLaneClassification {
  verdict: ModelLaneVerdict;
  /**
   * The ONLY signal a reader may treat as "model generation proven". True only
   * for PROVEN, so a DEFERRED (no model, or model that under-delivered) can never
   * be mistaken for a model-lane pass.
   */
  modelGenerationProven: boolean;
  /** Whether this verdict must fail the suite. Only a contract violation (FAILED) does. */
  fatal: boolean;
  label: string;
}

export function classifyModelLaneVerdict(input: ModelLaneInputs): ModelLaneClassification {
  if (!input.modelResolved) {
    return {
      verdict: 'DEFERRED',
      modelGenerationProven: false,
      fatal: false,
      label: 'no coding model resolved at the Ollama endpoint; the model lane was NOT exercised — model generation is NOT proven on this host',
    };
  }

  const provenance = input.provenance ?? {};
  const modelGenerated = provenance.modelGenerated === true;
  if (modelGenerated) {
    // The model's source was KEPT. That is PROVEN only when the whole model-lane
    // contract holds. A kept "model" artifact that is not local-model /
    // MODEL_ASSISTED / TESTED is a Solomon contract violation (e.g. the template
    // mislabelled as a model), not a model-capability shortfall — so it FAILS.
    const contractHeld = provenance.providerId === 'local-model'
      && provenance.authority === 'MODEL_ASSISTED'
      && input.outputTruth === 'TESTED';
    if (contractHeld) {
      return {
        verdict: 'PROVEN',
        modelGenerationProven: true,
        fatal: false,
        label: 'a configured local model wrote the emitted source and it passed the generated-artifact validation',
      };
    }
    return {
      verdict: 'FAILED',
      modelGenerationProven: false,
      fatal: true,
      label: `model source was kept but the model-lane contract did not hold (providerId=${String(provenance.providerId)}, authority=${String(provenance.authority)}, outputTruth=${String(input.outputTruth)})`,
    };
  }

  // A model resolved and was exercised, but its output was rejected and the
  // template was used instead. Model capability is explicitly out of scope, so
  // this is an exercised-but-DEFERRED result: labelled loudly, never a silent
  // skip, and never read as proven.
  return {
    verdict: 'DEFERRED',
    modelGenerationProven: false,
    fatal: false,
    label: 'a coding model was exercised but did not deliver a valid artifact (fell back to the template); model generation is NOT proven on this host',
  };
}
